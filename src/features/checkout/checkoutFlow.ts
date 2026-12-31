// 结算与下单流程（REQ-APP-006）：
// 购物车 → 报价（POST /api/v1/checkout/quote）→ 选地址/配送方式 → 幂等下单（POST /api/v1/orders）。
// 关键规则：
// - 同一逻辑提交的重试（网络错误/超时/5xx）复用同一个 Idempotency-Key；
// - 报价或提交内容变化、下单成功、业务冲突（PRICE_CHANGED/STOCK_UNAVAILABLE）后轮换/清除幂等键；
// - 进行中/已成功时重复点击 submit 不会再次发起请求；
// - 离线时本地拦截并提示，绝不入离线队列、绝不脱机提交。

import type { AppClient } from '../../api/client';
import { normalizeError } from '../../api/errors';
import { createIdempotencyScope, withIdempotencyKey, type IdempotencyScope } from '../../api/idempotency';
import type { AddressInput, CheckoutQuote, CheckoutQuoteRequest, CreateOrderRequest, Order } from '../../api/types';
import type { NetworkMonitor } from '../../platform/network';
import { formatDiscountMoney, formatMoneyValue, type FormatMoneyOptions } from '../../shared/money';
import { validateEmail } from '../../shared/validation';

export interface CheckoutState {
  status: 'idle' | 'quoting' | 'quoted' | 'submitting' | 'submitted';
  error: string | null;
  offlineBlocked: boolean;
  address: AddressInput | null;
  shippingMethodId: string | null;
  email: string;
  quote: CheckoutQuote | null;
  order: Order | null;
}

export function createInitialCheckoutState(overrides: Partial<CheckoutState> = {}): CheckoutState {
  return {
    status: 'idle',
    error: null,
    offlineBlocked: false,
    address: null,
    shippingMethodId: null,
    email: '',
    quote: null,
    order: null,
    ...overrides,
  };
}

export interface CheckoutControllerDeps {
  client: AppClient;
  network: NetworkMonitor;
  generateIdempotencyKey?: () => string;
  /** 下单成功回调（用于清理购物车等服务层状态） */
  onOrderCreated?: (order: Order) => void | Promise<void>;
  onStateChange?: (state: CheckoutState) => void;
}

export interface CheckoutController {
  getState(): CheckoutState;
  subscribe(listener: (state: CheckoutState) => void): () => void;
  setAddress(address: AddressInput | null): void;
  setEmail(email: string): void;
  /** 选择配送方式（会清除旧报价，需要重新 quote 以取得该配送方式对应运费） */
  selectShippingMethod(shippingMethodId: string | null): void;
  /** 获取结算报价（离线时本地拦截） */
  quote(): Promise<CheckoutState>;
  /** 提交订单（幂等、防重复提交、离线拦截） */
  submit(): Promise<CheckoutState>;
  reset(): void;
}

interface KeyBinding {
  signature: string;
  quoteId: string;
  pricingVersion: string;
}

export function createCheckoutController(deps: CheckoutControllerDeps): CheckoutController {
  const { client, network } = deps;
  const generateKey = deps.generateIdempotencyKey ?? withIdempotencyKey;
  const scope: IdempotencyScope = createIdempotencyScope(generateKey);
  let state: CheckoutState = createInitialCheckoutState();
  let binding: KeyBinding | null = null;
  let submitting: Promise<CheckoutState> | null = null;
  const listeners = new Set<(state: CheckoutState) => void>();

  const setState = (next: CheckoutState): CheckoutState => {
    state = next;
    try {
      deps.onStateChange?.(state);
    } catch {
      // 回调异常不影响流程
    }
    for (const listener of Array.from(listeners)) listener(state);
    return state;
  };

  const clearBinding = (): void => {
    binding = null;
    scope.clear();
  };

  /** 同一 (报价 id + pricing_version + 请求体签名) 复用键；否则轮换新键。 */
  const resolveKey = (signature: string, quote: CheckoutQuote): string => {
    if (
      binding &&
      binding.signature === signature &&
      binding.quoteId === quote.quote_id &&
      binding.pricingVersion === quote.pricing_version
    ) {
      return scope.acquire();
    }
    binding = { signature, quoteId: quote.quote_id, pricingVersion: quote.pricing_version };
    return scope.rotate();
  };

  const failLocal = (message: string): CheckoutState => setState({ ...state, error: message });

  const controller: CheckoutController = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    setAddress: (address) => {
      // 提交进行中或已成功下单后忽略输入变更（需 reset 开启新的结算）。
      if (submitting || state.status === 'submitted') return;
      clearBinding();
      setState({ ...state, address, quote: null, status: 'idle', error: null, offlineBlocked: false });
    },

    setEmail: (email) => {
      if (submitting || state.status === 'submitted') return;
      clearBinding();
      setState({ ...state, email, quote: null, status: 'idle', error: null, offlineBlocked: false });
    },

    selectShippingMethod: (shippingMethodId) => {
      if (submitting || state.status === 'submitted') return;
      clearBinding();
      setState({ ...state, shippingMethodId, quote: null, status: 'idle', error: null, offlineBlocked: false });
    },

    quote: async () => {
      if (submitting || state.status === 'quoting' || state.status === 'submitted') return state;
      if (!state.address) return failLocal('请选择收货地址');
      const emailError = validateEmail(state.email);
      if (emailError) return failLocal(emailError);
      if (network.getStatus() !== 'online') {
        return setState({
          ...state,
          error: '当前网络不可用，暂不能获取结算报价（请联网后重试）',
          offlineBlocked: true,
        });
      }
      const address = state.address;
      const shippingMethodId = state.shippingMethodId;
      const email = state.email.trim();
      setState({ ...state, status: 'quoting', error: null, offlineBlocked: false });
      try {
        const body: CheckoutQuoteRequest = {
          address,
          email,
          ...(shippingMethodId ? { shipping_method_id: shippingMethodId } : {}),
        };
        const quote = await client.quoteCheckout(body);
        // 新的报价视为新的计价版本：如旧幂等键绑定的报价不同则清除
        if (binding && (binding.quoteId !== quote.quote_id || binding.pricingVersion !== quote.pricing_version)) {
          clearBinding();
        }
        setState({ ...state, status: 'quoted', quote, error: null, offlineBlocked: false });
        return state;
      } catch (error) {
        const normalized = normalizeError(error);
        if (normalized.code === 'PRICE_CHANGED') {
          clearBinding();
          setState({ ...state, status: 'idle', quote: null, error: normalized.message });
        } else {
          setState({ ...state, status: state.quote ? 'quoted' : 'idle', error: normalized.message });
        }
        return state;
      }
    },

    submit: () => {
      // 双击/并发守卫：进行中的提交直接复用同一个 Promise，不发起第二次请求。
      if (submitting) return submitting;
      if (state.status === 'submitted' && state.order) return Promise.resolve(state);

      // 离线拦截：结算/下单绝不脱机提交。
      if (network.getStatus() !== 'online') {
        setState({ ...state, error: '当前网络不可用，暂不能提交订单（请联网后重试）', offlineBlocked: true });
        return Promise.resolve(state);
      }
      if (!state.quote) return Promise.resolve(failLocal('请先获取结算报价，再提交订单'));
      if (!state.address) return Promise.resolve(failLocal('请选择收货地址'));
      if (!state.shippingMethodId) return Promise.resolve(failLocal('请选择配送方式'));
      const emailError = validateEmail(state.email);
      if (emailError) return Promise.resolve(failLocal(emailError));
      const quote = state.quote;
      if (!quote.shipping_options.some((option) => option.id === state.shippingMethodId)) {
        return Promise.resolve(failLocal('所选配送方式已失效，请重新获取结算报价'));
      }
      const address = state.address;
      const shippingMethodId = state.shippingMethodId;
      const email = state.email.trim();
      const body: CreateOrderRequest = {
        pricing_version: quote.pricing_version,
        shipping_method_id: shippingMethodId,
        shipping_address: address,
        email,
      };
      const signature = JSON.stringify(body);
      const idempotencyKey = resolveKey(signature, quote);

      submitting = (async () => {
        setState({ ...state, status: 'submitting', error: null, offlineBlocked: false });
        try {
          const order = await client.createOrder(body, { idempotencyKey });
          // 成功：清除幂等键绑定，下一次逻辑结算必须使用新键（成功不复用）。
          clearBinding();
          setState({ ...state, status: 'submitted', order, error: null, offlineBlocked: false });
          try {
            await deps.onOrderCreated?.(order);
          } catch {
            // 回调异常不影响下单结果
          }
          return state;
        } catch (error) {
          const normalized = normalizeError(error);
          if (normalized.code === 'PRICE_CHANGED') {
            clearBinding();
            setState({ ...state, status: 'idle', quote: null, error: normalized.message });
          } else if (normalized.code === 'STOCK_UNAVAILABLE') {
            clearBinding();
            setState({ ...state, status: state.quote ? 'quoted' : 'idle', error: normalized.message });
          } else if (normalized.retryable) {
            // 网络错误/超时/5xx：保留幂等键绑定，下一次提交复用同一键，避免重复订单。
            setState({ ...state, status: state.quote ? 'quoted' : 'idle', error: normalized.message });
          } else {
            clearBinding();
            setState({ ...state, status: state.quote ? 'quoted' : 'idle', error: normalized.message });
          }
          return state;
        } finally {
          submitting = null;
        }
      })();
      return submitting;
    },

    reset: () => {
      if (submitting) return;
      clearBinding();
      setState(createInitialCheckoutState());
    },
  };

  return controller;
}

export interface QuoteAmountRow {
  key: 'subtotal' | 'discount' | 'tax' | 'shipping' | 'grand_total';
  label: string;
  amountText: string;
  emphasis: boolean;
}

/** 结算报价金额明细（直接展示 API 返回的 Money 字段）。 */
export function quoteAmountRows(quote: CheckoutQuote, options: FormatMoneyOptions = {}): QuoteAmountRow[] {
  return [
    { key: 'subtotal', label: '商品小计', amountText: formatMoneyValue(quote.subtotal, options), emphasis: false },
    { key: 'discount', label: '优惠', amountText: formatDiscountMoney(quote.discount_total, options), emphasis: false },
    { key: 'tax', label: '税费', amountText: formatMoneyValue(quote.tax_total, options), emphasis: false },
    { key: 'shipping', label: '运费', amountText: formatMoneyValue(quote.shipping_total, options), emphasis: false },
    { key: 'grand_total', label: '应付合计', amountText: formatMoneyValue(quote.grand_total, options), emphasis: true },
  ];
}

/** 报价变化提示（price_changed 由服务端给出）。 */
export function quotePriceChangedNotice(quote: CheckoutQuote | null): string | null {
  return quote && quote.price_changed ? '价格或优惠已变化，请确认最新应付金额' : null;
}
