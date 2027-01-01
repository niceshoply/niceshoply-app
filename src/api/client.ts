// App API 客户端：封装 @niceshoply/sdk-ts 的 createPublicClient：
// - 会话令牌注入（经 SessionManager 过期前自动刷新）；
// - 401 时刷新令牌并重试原请求一次，刷新失败则清除会话并通知重新登录；
// - 读/写请求的幂等键管理（写请求在重试间复用同一个显式 Idempotency-Key）；
// - 弱网/5xx/429 指数退避重试（只重试安全或带幂等键的请求）；
// - 游客购物车令牌（X-Cart-Token）自动注入；登录会员不发送。

import { createPublicClient, type ApiCallOptions, type FetchLike, type ListBrandsQuery, type ListOrdersQuery, type ListProductsQuery, type PublicClient, type SearchProductsQuery } from '@niceshoply/sdk-ts';
import type { AppConfig } from '../platform/config';
import { isRetryableError, isUnauthorizedError } from './errors';
import { DEFAULT_RETRY_POLICY, withRetry, type RetryInfo, type RetryPolicy } from './retry';
import { isValidIdempotencyKey, withIdempotencyKey } from './idempotency';
import type { SessionManager } from './session';
import type {
  Address,
  AddressInput,
  AddressList,
  BrandList,
  Cart,
  CheckoutQuote,
  Collection,
  CollectionList,
  CreateOrderRequest,
  CreatePaymentRequest,
  CustomerProfile,
  MergeCartRequest,
  Order,
  OrderList,
  OrderLookupRequest,
  OrderPublicStatus,
  Payment,
  Product,
  ProductList,
  UpdateCartItemRequest,
  UpdateCustomerRequest,
  AddCartItemRequest,
  CancelOrderRequest,
  ClientFlags,
} from './types';

export interface IdempotentCallOptions {
  /** 显式幂等键（同一逻辑提交的重试必须复用同一个键） */
  idempotencyKey?: string;
}

export interface AppClientDeps {
  config: AppConfig;
  sessionManager: SessionManager;
  /** 可注入 fetch（测试使用 mock；运行时用平台 fetch） */
  fetch?: FetchLike;
  /** 游客购物车令牌提供者（存储在 secureStorage；登录后不发送） */
  guestCartToken?: () => string | null | Promise<string | null>;
  retryPolicy?: RetryPolicy;
  /** 是否启用重试（默认 true；测试可关闭） */
  retry?: boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  generateIdempotencyKey?: () => string;
  onRetry?: (info: RetryInfo) => void;
  logger?: (message: string, detail?: unknown) => void;
}

export type AuthMode = 'optional' | 'required' | 'none';

export interface AppClient {
  /** 低层 SDK 客户端（仅用于测试断言/高级场景，业务代码应使用下方封装方法） */
  readonly raw: PublicClient;

  // catalog
  listProducts(query?: ListProductsQuery): Promise<ProductList>;
  getProduct(productId: string): Promise<Product>;
  searchProducts(query: SearchProductsQuery): Promise<ProductList>;
  listCollections(): Promise<CollectionList>;
  getCollection(handle: string): Promise<Collection>;
  listBrands(query?: ListBrandsQuery): Promise<BrandList>;

  // cart
  getCart(): Promise<Cart>;
  addCartItem(body: AddCartItemRequest, opts?: IdempotentCallOptions): Promise<Cart>;
  updateCartItem(itemId: string, body: UpdateCartItemRequest, opts?: IdempotentCallOptions): Promise<Cart>;
  removeCartItem(itemId: string, opts?: IdempotentCallOptions): Promise<Cart>;
  mergeCart(body: MergeCartRequest, opts?: IdempotentCallOptions): Promise<Cart>;

  // checkout
  quoteCheckout(body: import('./types').CheckoutQuoteRequest): Promise<CheckoutQuote>;

  // orders
  createOrder(body: CreateOrderRequest, opts: Required<IdempotentCallOptions>): Promise<Order>;
  listOrders(query?: ListOrdersQuery): Promise<OrderList>;
  getOrder(orderId: string): Promise<Order>;
  cancelOrder(orderId: string, body?: CancelOrderRequest, opts?: IdempotentCallOptions): Promise<Order>;
  confirmOrder(orderId: string, opts?: IdempotentCallOptions): Promise<Order>;
  lookupOrders(body: OrderLookupRequest): Promise<OrderPublicStatus>;

  // payments
  createPayment(orderId: string, body: CreatePaymentRequest, opts: Required<IdempotentCallOptions>): Promise<Payment>;
  getPayment(paymentId: string): Promise<Payment>;

  // customers
  getCustomerProfile(): Promise<CustomerProfile>;
  updateCustomerProfile(body: UpdateCustomerRequest, opts?: IdempotentCallOptions): Promise<CustomerProfile>;
  listAddresses(): Promise<AddressList>;
  createAddress(body: AddressInput, opts?: IdempotentCallOptions): Promise<Address>;
  updateAddress(addressId: string, body: AddressInput, opts?: IdempotentCallOptions): Promise<Address>;
  deleteAddress(addressId: string, opts?: IdempotentCallOptions): Promise<void>;

  // meta
  /**
   * 拉取客户端可见特性开关（契约 operationId: getClientFlags，`GET /api/v1/meta/flags`）。
   * 匿名端点：不附带 Authorization，401 也不进入令牌刷新流程；失败由调用方（远程配置服务）回落默认值。
   */
  getFlags(): Promise<ClientFlags>;
}

interface InternalCallOptions {
  idempotencyKey?: string;
  auth?: AuthMode;
  cartToken?: boolean;
  retry?: boolean;
}

/**
 * 创建 App API 客户端。
 * 注意：SDK 在非 2xx 时抛 ApiError；401 的刷新/重试由本层统一处理（不向 SDK 传 onUnauthorized，
 * 避免 SDK 在回调里提前清会话导致无法刷新）。
 */
export function createAppClient(deps: AppClientDeps): AppClient {
  const { config, sessionManager } = deps;
  const retryPolicy = deps.retryPolicy ?? DEFAULT_RETRY_POLICY;
  const retryEnabled = deps.retry ?? true;
  const generateKey = deps.generateIdempotencyKey ?? withIdempotencyKey;

  const raw = createPublicClient({
    baseUrl: config.apiBaseUrl,
    fetch: deps.fetch,
    timeoutMs: config.requestTimeoutMs,
    defaultHeaders: { 'Accept-Language': config.locale },
    getAccessToken: async () => sessionManager.ensureFreshAccessToken(),
  });

  const log = (message: string, detail?: unknown): void => {
    try {
      deps.logger?.(message, detail);
    } catch {
      // ignore
    }
  };

  async function execute<T>(
    method: 'read' | 'write',
    invoke: (opts: ApiCallOptions) => Promise<T>,
    options: InternalCallOptions = {},
  ): Promise<T> {
    const auth: AuthMode = options.auth ?? 'optional';
    let idempotencyKey: string | undefined;
    if (method === 'write') {
      idempotencyKey = options.idempotencyKey ?? generateKey();
      if (!isValidIdempotencyKey(idempotencyKey)) {
        throw new Error('幂等键不符合契约要求（16~255 字符且不含空白）');
      }
    }

    const buildOptions = async (): Promise<ApiCallOptions> => {
      const callOptions: ApiCallOptions = {};
      if (idempotencyKey !== undefined) callOptions.idempotencyKey = idempotencyKey;
      if (options.cartToken) {
        // 仅游客发送 X-Cart-Token；登录会员由 Bearer 令牌标识购物车。
        const guestToken = sessionManager.getSession() ? null : (await deps.guestCartToken?.()) ?? null;
        if (guestToken) callOptions.cartToken = guestToken;
      }
      return callOptions;
    };

    const attemptOnce = async (): Promise<T> => {
      try {
        return await invoke(await buildOptions());
      } catch (error) {
        if (auth !== 'none' && isUnauthorizedError(error)) {
          if (sessionManager.canRefresh()) {
            const refreshed = await sessionManager.refresh();
            if (refreshed) {
              try {
                return await invoke(await buildOptions());
              } catch (retryError) {
                if (isUnauthorizedError(retryError)) await sessionManager.expireSession('unauthorized');
                throw retryError;
              }
            }
          } else {
            await sessionManager.expireSession('unauthorized');
          }
        }
        throw error;
      }
    };

    const allowRetry = retryEnabled && options.retry !== false && (method === 'read' || idempotencyKey !== undefined);
    if (!allowRetry) return attemptOnce();
    return withRetry(attemptOnce, {
      policy: retryPolicy,
      sleep: deps.sleep,
      random: deps.random,
      onRetry: (info) => {
        log('请求失败，准备重试', { attempt: info.attempt, delayMs: info.delayMs });
        deps.onRetry?.(info);
      },
      retryable: (error) => isRetryableError(error),
    });
  }

  const read = <T>(invoke: (opts: ApiCallOptions) => Promise<T>, options: InternalCallOptions = {}): Promise<T> =>
    execute('read', invoke, options);
  const write = <T>(invoke: (opts: ApiCallOptions) => Promise<T>, options: InternalCallOptions = {}): Promise<T> =>
    execute('write', invoke, options);

  return {
    raw,

    // --- catalog ---
    listProducts: (query) => read((opts) => raw.listProducts(query, opts)),
    getProduct: (productId) => read((opts) => raw.getProduct(productId, opts)),
    searchProducts: (query) => read((opts) => raw.searchProducts(query, opts)),
    listCollections: () => read((opts) => raw.listCollections(opts)),
    getCollection: (handle) => read((opts) => raw.getCollection(handle, opts)),
    listBrands: (query) => read((opts) => raw.listBrands(query, opts)),

    // --- cart ---
    getCart: () => read((opts) => raw.getCart(opts), { cartToken: true }),
    addCartItem: (body, opts) => write((callOpts) => raw.addCartItem(body, callOpts), { idempotencyKey: opts?.idempotencyKey, cartToken: true }),
    updateCartItem: (itemId, body, opts) =>
      write((callOpts) => raw.updateCartItem(itemId, body, callOpts), { idempotencyKey: opts?.idempotencyKey, cartToken: true }),
    removeCartItem: (itemId, opts) =>
      write((callOpts) => raw.removeCartItem(itemId, callOpts), { idempotencyKey: opts?.idempotencyKey, cartToken: true }),
    mergeCart: (body, opts) => write((callOpts) => raw.mergeCart(body, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),

    // --- checkout ---
    quoteCheckout: (body) => write((callOpts) => raw.quoteCheckout(body, callOpts), { cartToken: true }),

    // --- orders ---
    createOrder: (body, opts) => write((callOpts) => raw.createOrder(body, callOpts), { idempotencyKey: opts?.idempotencyKey, cartToken: true }),
    listOrders: (query) => read((opts) => raw.listOrders(query, opts), { auth: 'required' }),
    getOrder: (orderId) => read((opts) => raw.getOrder(orderId, opts), { auth: 'required' }),
    cancelOrder: (orderId, body, opts) => write((callOpts) => raw.cancelOrder(orderId, body, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),
    confirmOrder: (orderId, opts) => write((callOpts) => raw.confirmOrder(orderId, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),
    lookupOrders: (body) => read((opts) => raw.lookupOrders(body, opts), { auth: 'none' }),

    // --- payments ---
    createPayment: (orderId, body, opts) => write((callOpts) => raw.createPayment(orderId, body, callOpts), { idempotencyKey: opts?.idempotencyKey }),
    getPayment: (paymentId) => read((opts) => raw.getPayment(paymentId, opts)),

    // --- customers ---
    getCustomerProfile: () => read((opts) => raw.getCustomerProfile(opts), { auth: 'required' }),
    updateCustomerProfile: (body, opts) => write((callOpts) => raw.updateCustomerProfile(body, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),
    listAddresses: () => read((opts) => raw.listAddresses(opts), { auth: 'required' }),
    createAddress: (body, opts) => write((callOpts) => raw.createAddress(body, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),
    updateAddress: (addressId, body, opts) =>
      write((callOpts) => raw.updateAddress(addressId, body, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),
    deleteAddress: (addressId, opts) =>
      write((callOpts) => raw.deleteAddress(addressId, callOpts), { idempotencyKey: opts?.idempotencyKey, auth: 'required' }),

    // --- meta ---
    // 契约 getClientFlags（GET /api/v1/meta/flags）为匿名端点：经 SDK 低层 request 显式传 auth:false，
    // 不附带 Authorization、不触发 ensureFreshAccessToken（避免启动时因匿名 flags 请求触发令牌刷新/会话过期）；
    // AppClient 层 auth:'none' 使 401 不进入刷新重放；读请求沿默认弱网重试策略，由远程配置服务静默兜底。
    getFlags: () => read(() => raw.request<ClientFlags>('GET', '/api/v1/meta/flags', { auth: false }), { auth: 'none' }),
  };
}
