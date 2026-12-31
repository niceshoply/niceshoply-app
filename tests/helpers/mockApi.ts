// 测试公共工具：可编程 mock fetch、契约夹具、测试用配置与会话上下文。
// 不访问真实网络；所有断言基于 mock fetch 记录的请求（method/path/query/headers/body）。

import type { FetchLike, FetchResponseLike, TokenSet } from '@niceshoply/sdk-ts';
import { createAppClient, type AppClient } from '../../src/api/client';
import { createSessionManager, type SessionManager } from '../../src/api/session';
import type {
  Address,
  Cart,
  CartItem,
  CheckoutQuote,
  CustomerProfile,
  Money,
  Order,
  OrderItem,
  Payment,
  Product,
  ProductSummary,
  Sku,
  ShippingOption,
  UpdateCartItemRequest,
  AddCartItemRequest,
} from '../../src/api/types';
import { validateAppConfig, type AppConfig } from '../../src/platform/config';
import { MemoryLinkingAdapter } from '../../src/platform/linking';
import type { RetryPolicy } from '../../src/api/retry';
import { MemorySecureStorage } from '../../src/platform/secureStorage';

export interface RecordedRequest {
  method: string;
  url: string;
  /** pathname + search */
  path: string;
  pathname: string;
  query: URLSearchParams;
  /** 小写 header 名 */
  headers: Record<string, string>;
  bodyText: string | undefined;
  body: unknown;
}

export interface MockReply {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type MockHandler = (req: RecordedRequest) => MockReply | Promise<MockReply>;

export interface MockRoute {
  method?: string;
  path: string | RegExp;
  handler: MockHandler;
}

export function jsonResponse(status: number, body: unknown, headers?: Record<string, string>): FetchResponseLike {
  const map = new Map<string, string>();
  map.set('content-type', 'application/json');
  for (const [key, value] of Object.entries(headers ?? {})) map.set(key.toLowerCase(), value);
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name: string) => map.get(name.toLowerCase()) ?? null },
    text: async () => text,
  };
}

export interface MockServer {
  fetch: FetchLike;
  calls: RecordedRequest[];
  handle(method: string, path: string | RegExp, handler: MockHandler): void;
  requests(method: string, path?: string | RegExp): RecordedRequest[];
}

export function createMockServer(routes: MockRoute[] = []): MockServer {
  const calls: RecordedRequest[] = [];
  const routeList: MockRoute[] = [...routes];
  const server: MockServer = {
    calls,
    fetch: async (input, init) => {
      const url = new URL(input);
      const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
      const headers: Record<string, string> = {};
      for (const [key, value] of Object.entries(rawHeaders)) headers[key.toLowerCase()] = String(value);
      const bodyText = typeof init?.body === 'string' ? init.body : undefined;
      let body: unknown;
      if (bodyText !== undefined) {
        try {
          body = JSON.parse(bodyText);
        } catch {
          body = bodyText;
        }
      }
      const req: RecordedRequest = {
        method: (init?.method ?? 'GET').toUpperCase(),
        url: input,
        path: `${url.pathname}${url.search}`,
        pathname: url.pathname,
        query: url.searchParams,
        headers,
        bodyText,
        body,
      };
      calls.push(req);
      const route = routeList.find(
        (item) =>
          (!item.method || item.method.toUpperCase() === req.method) &&
          (typeof item.path === 'string' ? item.path === req.pathname : item.path.test(req.pathname)),
      );
      if (!route) {
        return jsonResponse(404, { code: 'NOT_FOUND', message: '未匹配到 mock 路由', request_id: 'mock-missing-route' });
      }
      const reply = await route.handler(req);
      return jsonResponse(reply.status, reply.body, reply.headers);
    },
    handle: (method, path, handler) => {
      routeList.push({ method, path, handler });
    },
    requests: (method, path) =>
      calls.filter(
        (call) =>
          call.method === method.toUpperCase() &&
          (!path || (typeof path === 'string' ? call.pathname === path : path.test(call.pathname))),
      ),
  };
  return server;
}

export function apiErrorBody(status: number, code: string, message: string): { code: string; message: string; request_id: string } {
  return { code, message, request_id: `req-${status}-${code}` };
}

export function networkError(message = 'Network request failed'): Error {
  const error = new TypeError(message);
  return error;
}

/** 简易虚拟时钟（epoch 毫秒）。 */
export interface FakeClock {
  now(): number;
  advance(ms: number): void;
  set(value: number): void;
}

export function createFakeClock(start = 1_767_225_600_000): FakeClock {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
    set: (value: number) => {
      current = value;
    },
  };
}

/** 记录延迟并可选推进虚拟时钟的 sleep。 */
export function createRecordingSleep(clock?: FakeClock): { sleep: (ms: number) => Promise<void>; delays: number[] } {
  const delays: number[] = [];
  return {
    delays,
    sleep: async (ms: number) => {
      delays.push(ms);
      clock?.advance(ms);
    },
  };
}

// ---------------------------------------------------------------------------
// 配置与鉴权上下文
// ---------------------------------------------------------------------------

export function createTestConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  const result = validateAppConfig({
    env: 'development',
    apiBaseUrl: 'http://localhost:8080',
    oidcClientId: 'niceshoply-app',
    oidcRedirectUri: 'niceshoplyapp://oauth/callback',
    deepLinkHost: 'shop.example.com',
    locale: 'zh-CN',
    currency: 'USD',
  });
  if (!result.ok) throw new Error(`测试配置非法: ${result.errors.join('; ')}`);
  return { ...result.config, ...overrides };
}

export const TEST_CONFIG: AppConfig = createTestConfig();

export interface TestAuthContext {
  config: AppConfig;
  server: MockServer;
  secureStorage: MemorySecureStorage;
  clock: FakeClock;
  linking: MemoryLinkingAdapter;
  sessionManager: SessionManager;
  client: AppClient;
}

export interface CreateTestAuthOptions {
  routes?: MockRoute[];
  config?: Partial<AppConfig>;
  clock?: FakeClock;
  connectingLinking?: MemoryLinkingAdapter;
  retryPolicy?: RetryPolicy;
  retry?: boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  generateIdempotencyKey?: () => string;
  guestCartToken?: () => string | null | Promise<string | null>;
}

export function createTestAuth(options: CreateTestAuthOptions = {}): TestAuthContext {
  const config = createTestConfig(options.config);
  const server = createMockServer(options.routes ?? []);
  const secureStorage = new MemorySecureStorage();
  const clock = options.clock ?? createFakeClock();
  const linking = options.connectingLinking ?? new MemoryLinkingAdapter();
  const logs: string[] = [];
  const sessionManager = createSessionManager({
    config,
    secureStorage,
    fetch: server.fetch,
    linking,
    now: () => clock.now(),
    logger: (message) => {
      logs.push(message);
    },
  });
  const client = createAppClient({
    config,
    sessionManager,
    fetch: server.fetch,
    guestCartToken: options.guestCartToken,
    retryPolicy: options.retryPolicy,
    retry: options.retry,
    sleep: options.sleep,
    random: options.random,
    generateIdempotencyKey: options.generateIdempotencyKey,
    logger: (message) => {
      logs.push(message);
    },
  });
  return { config, server, secureStorage, clock, linking, sessionManager, client };
}

export function makeTokenSet(overrides: Partial<TokenSet> = {}): TokenSet {
  return {
    access_token: 'access-token-1',
    refresh_token: 'refresh-token-1',
    token_type: 'Bearer',
    expires_in: 900,
    scope: 'openid profile email offline_access',
    ...overrides,
  };
}

/** 直接建立已登录会话（不经过网络），用于业务层测试。 */
export async function loginTestSession(ctx: Pick<TestAuthContext, 'sessionManager'>, overrides: Partial<TokenSet> = {}) {
  return ctx.sessionManager.adoptTokenSet(makeTokenSet(overrides), { fetchCustomer: false });
}

/** 注册 OIDC token 端点成功响应。 */
export function handleTokenEndpoint(server: MockServer, tokens: TokenSet = makeTokenSet()): void {
  server.handle('POST', '/oauth2/token', () => ({ status: 200, body: tokens }));
}

// ---------------------------------------------------------------------------
// 契约夹具
// ---------------------------------------------------------------------------

export function makeMoney(amountMinor: number, currency = 'USD'): Money {
  return { amount_minor: amountMinor, currency };
}

const NOW_ISO = '2027-01-01T00:00:00Z';

export function makeProductSummary(overrides: Partial<ProductSummary> = {}): ProductSummary {
  return {
    id: 'prod-1',
    handle: 'cotton-tee',
    name: '基础纯棉 T 恤',
    summary: '100% 纯棉',
    status: 'published',
    price_range: { min: makeMoney(1299), max: makeMoney(1399) },
    available: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    ...overrides,
  };
}

export function makeProduct(overrides: Partial<Product> = {}): Product {
  return {
    id: 'prod-simple',
    handle: 'simple-mug',
    name: '简约马克杯',
    description: '一只简单好用的马克杯',
    status: 'published',
    images: [],
    options: [],
    attributes: [],
    skus: [
      {
        id: 'sku-simple',
        sku_code: 'MUG-001',
        name: '简约马克杯 默认',
        price: makeMoney(990),
        available: true,
        option_values: [],
      },
    ],
    seo: {},
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    ...overrides,
  };
}

/** 多规格商品：颜色（黑/白）× 尺码（M/L）；黑/L 缺货；另有自由文本「刻字」选项。 */
export function makeOptionsProduct(): Product {
  const colorBlack = { option_id: 'opt-color', option_name: '颜色', value_id: 'val-black', value: '黑色' };
  const colorWhite = { option_id: 'opt-color', option_name: '颜色', value_id: 'val-white', value: '白色' };
  const sizeM = { option_id: 'opt-size', option_name: '尺码', value_id: 'val-m', value: 'M' };
  const sizeL = { option_id: 'opt-size', option_name: '尺码', value_id: 'val-l', value: 'L' };
  const skus: Sku[] = [
    {
      id: 'sku-black-m',
      sku_code: 'TEE-BLK-M',
      name: '基础纯棉 T 恤 黑色 M',
      price: makeMoney(1299),
      available: true,
      option_values: [colorBlack, sizeM],
    },
    {
      id: 'sku-black-l',
      sku_code: 'TEE-BLK-L',
      name: '基础纯棉 T 恤 黑色 L',
      price: makeMoney(1299),
      available: false,
      option_values: [colorBlack, sizeL],
    },
    {
      id: 'sku-white-m',
      sku_code: 'TEE-WHT-M',
      name: '基础纯棉 T 恤 白色 M',
      price: makeMoney(1399),
      available: true,
      option_values: [colorWhite, sizeM],
    },
    {
      id: 'sku-white-l',
      sku_code: 'TEE-WHT-L',
      name: '基础纯棉 T 恤 白色 L',
      price: makeMoney(1399),
      available: true,
      option_values: [colorWhite, sizeL],
    },
  ];
  return {
    id: 'prod-tee',
    handle: 'cotton-tee',
    name: '基础纯棉 T 恤',
    description: '100% 纯棉',
    status: 'published',
    images: [],
    options: [
      {
        id: 'opt-color',
        name: '颜色',
        type: 'select',
        values: [
          { id: 'val-black', value: '黑色', position: 1 },
          { id: 'val-white', value: '白色', position: 2 },
        ],
      },
      {
        id: 'opt-size',
        name: '尺码',
        type: 'select',
        values: [
          { id: 'val-m', value: 'M', position: 1 },
          { id: 'val-l', value: 'L', position: 2 },
        ],
      },
      { id: 'opt-engrave', name: '刻字', type: 'input', values: [] },
    ],
    attributes: [],
    skus,
    seo: {},
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
  };
}

export function makeCartItem(overrides: Partial<CartItem> = {}): CartItem {
  return {
    id: 'item-1',
    sku_id: 'sku-black-m',
    product_id: 'prod-tee',
    product_name: '基础纯棉 T 恤',
    sku_code: 'TEE-BLK-M',
    quantity: 1,
    unit_price: makeMoney(1299),
    line_total: makeMoney(1299),
    options: [],
    available: true,
    price_changed: false,
    ...overrides,
  };
}

export function makeCart(overrides: Partial<Cart> = {}): Cart {
  return {
    id: 'cart-1',
    cart_token: '',
    currency: 'USD',
    items: [],
    subtotal: makeMoney(0),
    discount_total: makeMoney(0),
    tax_total: makeMoney(0),
    shipping_total: makeMoney(0),
    grand_total: makeMoney(0),
    pricing_version: 'pv-1',
    updated_at: NOW_ISO,
    ...overrides,
  };
}

export function makeAddress(overrides: Partial<Address> = {}): Address {
  return {
    id: 'addr-1',
    recipient_name: '张三',
    phone: '13812345678',
    line1: '人民路 1 号',
    line2: '2 单元 301',
    city: '上海',
    province: '上海',
    postal_code: '200000',
    country_code: 'CN',
    is_default: true,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    ...overrides,
  };
}

export function makeShippingOption(overrides: Partial<ShippingOption> = {}): ShippingOption {
  return { id: 'standard', label: '标准配送（3-5 天）', amount: makeMoney(500), ...overrides };
}

export function makeQuote(overrides: Partial<CheckoutQuote> = {}): CheckoutQuote {
  return {
    quote_id: 'quote-1',
    pricing_version: 'pv-1',
    currency: 'USD',
    lines: [
      {
        sku_id: 'sku-black-m',
        sku_code: 'TEE-BLK-M',
        product_name: '基础纯棉 T 恤',
        quantity: 1,
        unit_price: makeMoney(1299),
        line_subtotal: makeMoney(1299),
        discount_total: makeMoney(0),
        tax_total: makeMoney(0),
        line_total: makeMoney(1299),
        adjustments: [],
      },
    ],
    shipping_options: [makeShippingOption()],
    subtotal: makeMoney(1299),
    discount_total: makeMoney(0),
    tax_total: makeMoney(0),
    shipping_total: makeMoney(500),
    grand_total: makeMoney(1799),
    price_changed: false,
    expires_at: '2027-01-01T00:15:00Z',
    ...overrides,
  };
}

export function makeOrderItem(overrides: Partial<OrderItem> = {}): OrderItem {
  return {
    id: 'oi-1',
    sku_id: 'sku-black-m',
    product_id: 'prod-tee',
    product_name: '基础纯棉 T 恤',
    sku_code: 'TEE-BLK-M',
    quantity: 1,
    unit_price: makeMoney(1299),
    line_subtotal: makeMoney(1299),
    discount_total: makeMoney(0),
    tax_total: makeMoney(0),
    line_total: makeMoney(1299),
    options: [],
    ...overrides,
  };
}

export function makeOrder(overrides: Partial<Order> = {}): Order {
  return {
    id: 'order-1',
    order_number: 'NS-20270101-0001',
    status: 'pending_payment',
    payment_status: 'unpaid',
    fulfillment_status: 'unfulfilled',
    refund_status: 'none',
    currency: 'USD',
    items: [makeOrderItem()],
    subtotal: makeMoney(1299),
    discount_total: makeMoney(0),
    tax_total: makeMoney(0),
    shipping_total: makeMoney(500),
    grand_total: makeMoney(1799),
    email: 'buyer@example.com',
    shipping_address: makeAddress(),
    shipping_method_id: 'standard',
    shipments: [],
    paid_at: null,
    fulfilled_at: null,
    completed_at: null,
    cancelled_at: null,
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    version: 1,
    ...overrides,
  };
}

export function makePayment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: 'pay-1',
    order_id: 'order-1',
    provider: 'sandbox',
    status: 'created',
    amount: makeMoney(1799),
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    ...overrides,
  };
}

export function makeCustomer(overrides: Partial<CustomerProfile> = {}): CustomerProfile {
  return {
    id: 'cust-1',
    email: 'buyer@example.com',
    name: '测试用户',
    phone: null,
    locale: 'zh-CN',
    currency: 'USD',
    created_at: NOW_ISO,
    updated_at: NOW_ISO,
    ...overrides,
  };
}

export function makeUpdateCartBody(quantity: number): UpdateCartItemRequest {
  return { quantity };
}

export function makeAddCartBody(skuId: string, quantity: number, options?: AddCartItemRequest['options']): AddCartItemRequest {
  return { sku_id: skuId, quantity, ...(options ? { options } : {}) };
}
