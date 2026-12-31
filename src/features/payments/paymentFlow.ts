// 支付流程状态机（REQ-APP-007）：
// 创建支付意图（POST /api/v1/orders/{orderId}/payments，幂等键）→ 调起平台支付适配器 →
// 轮询查询支付单（GET /api/v1/payments/{paymentId}）直到终态。
// 关键规则：
// - 最终状态一律以 NiceShoply 返回的支付单状态为准（平台适配器结果只代表客户端动作）；
// - 创建支付意图的幂等键在同一订单的重试之间复用；创建成功后清除；
// - 进行中的 pay() 防抖（重复调用复用同一 Promise，不重复创建支付单）；
// - 离线时禁止支付，不发起任何请求；
// - 轮询超时进入 timeout（不宣称成功），不无限等待。

import type { AppClient } from '../../api/client';
import { normalizeError } from '../../api/errors';
import { createIdempotencyScope, withIdempotencyKey, type IdempotencyScope } from '../../api/idempotency';
import type { CreatePaymentRequest, Order, Payment, PaymentIntentStatus } from '../../api/types';
import type { LinkingAdapter } from '../../platform/linking';
import type { NetworkMonitor } from '../../platform/network';
import {
  UnsupportedPaymentProviderError,
  createPaymentAdapterRegistry,
  type PaymentAdapterRegistry,
  type PlatformPaymentAdapter,
  type PlatformPaymentResult,
} from '../../platform/payment';
import { sleep as defaultSleep } from '../../shared/async';

export type PaymentFlowStatus =
  | 'idle'
  | 'creating'
  | 'invoking'
  | 'polling'
  | 'succeeded'
  | 'failed'
  | 'expired'
  | 'cancelled'
  | 'timeout'
  | 'error';

export interface PaymentFlowState {
  status: PaymentFlowStatus;
  orderId: string | null;
  payment: Payment | null;
  order: Order | null;
  error: string | null;
  /** 已执行的支付状态查询次数 */
  pollAttempts: number;
}

export function createInitialPaymentFlowState(): PaymentFlowState {
  return { status: 'idle', orderId: null, payment: null, order: null, error: null, pollAttempts: 0 };
}

export interface PaymentFlowDeps {
  client: AppClient;
  adapters: PaymentAdapterRegistry | ReadonlyArray<PlatformPaymentAdapter>;
  linking?: Pick<LinkingAdapter, 'openUrl'>;
  network: Pick<NetworkMonitor, 'getStatus'>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  generateIdempotencyKey?: () => string;
  pollIntervalMs?: number;
  maxPollAttempts?: number;
  pollTimeoutMs?: number;
  onStateChange?: (state: PaymentFlowState) => void;
  onOrderRefresh?: (order: Order) => void;
}

export interface PayOptions {
  /** 支付渠道 provider（默认 sandbox） */
  provider?: string;
  /** 重定向支付完成后的回跳地址（可选） */
  returnUrl?: string;
}

export interface PaymentController {
  getState(): PaymentFlowState;
  subscribe(listener: (state: PaymentFlowState) => void): () => void;
  /** 发起支付（幂等、防重复提交、离线拦截） */
  pay(order: Order, options?: PayOptions): Promise<PaymentFlowState>;
  /** 仅向服务端查询支付单状态（用于“刷新支付结果”） */
  refreshPayment(paymentId: string, orderId?: string): Promise<PaymentFlowState>;
  reset(): void;
}

type TerminalStatus = 'succeeded' | 'failed' | 'expired';

function terminalOf(status: PaymentIntentStatus | string): TerminalStatus | null {
  if (status === 'succeeded') return 'succeeded';
  if (status === 'failed') return 'failed';
  if (status === 'expired') return 'expired';
  return null;
}

export function createPaymentController(deps: PaymentFlowDeps): PaymentController {
  const registry: PaymentAdapterRegistry = Array.isArray(deps.adapters)
    ? createPaymentAdapterRegistry(deps.adapters)
    : (deps.adapters as PaymentAdapterRegistry);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? defaultSleep;
  const pollIntervalMs = deps.pollIntervalMs ?? 1500;
  const maxPollAttempts = deps.maxPollAttempts ?? 10;
  const pollTimeoutMs = deps.pollTimeoutMs ?? 30_000;
  const scope: IdempotencyScope = createIdempotencyScope(deps.generateIdempotencyKey ?? withIdempotencyKey);

  let state: PaymentFlowState = createInitialPaymentFlowState();
  let inFlight: Promise<PaymentFlowState> | null = null;
  let keyBoundOrderId: string | null = null;
  const listeners = new Set<(state: PaymentFlowState) => void>();

  const setState = (next: PaymentFlowState): PaymentFlowState => {
    state = next;
    try {
      deps.onStateChange?.(state);
    } catch {
      // ignore
    }
    for (const listener of Array.from(listeners)) listener(state);
    return state;
  };

  const syncOrderBestEffort = async (orderId: string): Promise<Order | null> => {
    try {
      const order = await deps.client.getOrder(orderId);
      try {
        deps.onOrderRefresh?.(order);
      } catch {
        // ignore
      }
      return order;
    } catch {
      return null;
    }
  };

  const finalizeTerminal = async (order: Order, payment: Payment, terminal: TerminalStatus): Promise<PaymentFlowState> => {
    if (terminal === 'succeeded') {
      const refreshed = await syncOrderBestEffort(order.id);
      return setState({ ...state, status: 'succeeded', payment, order: refreshed ?? state.order, error: null });
    }
    if (terminal === 'failed') {
      return setState({ ...state, status: 'failed', payment, error: payment.failure_reason ?? '支付失败，请重试' });
    }
    return setState({ ...state, status: 'expired', payment, error: '支付单已过期，请重新发起支付' });
  };

  const pollUntilTerminal = async (order: Order, payment: Payment, deadline: number): Promise<PaymentFlowState> => {
    let attempts = state.pollAttempts;
    for (;;) {
      if (attempts >= maxPollAttempts || now() >= deadline) {
        return setState({ ...state, status: 'timeout', pollAttempts: attempts, error: '支付结果确认超时，请稍后在订单中查看支付状态' });
      }
      await sleep(pollIntervalMs);
      attempts += 1;
      try {
        const latest = await deps.client.getPayment(payment.id);
        const terminal = terminalOf(latest.status);
        if (terminal) {
          setState({ ...state, status: 'polling', payment: latest, pollAttempts: attempts });
          return finalizeTerminal(order, latest, terminal);
        }
        setState({ ...state, status: 'polling', payment: latest, pollAttempts: attempts });
      } catch (error) {
        const normalized = normalizeError(error);
        if (!normalized.retryable) {
          return setState({ ...state, status: 'error', pollAttempts: attempts, error: normalized.message });
        }
        // 网络抖动等可重试错误：计入一次查询尝试后继续轮询
        setState({ ...state, status: 'polling', pollAttempts: attempts });
      }
    }
  };

  const controller: PaymentController = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    pay: (order, options = {}) => {
      // 进行中防抖：重复点击复用同一个 Promise，不会重复创建支付单。
      if (inFlight) return inFlight;
      if (state.status === 'succeeded' && state.orderId === order.id) return Promise.resolve(state);

      if (order.status !== 'pending_payment') {
        const message = order.payment_status === 'succeeded' || order.status === 'paid' ? '订单已支付，无需重复支付' : '订单当前状态无需支付';
        return Promise.resolve(setState({ ...state, status: 'error', orderId: order.id, order, error: message }));
      }
      if (deps.network.getStatus() !== 'online') {
        return Promise.resolve(
          setState({ ...state, status: 'error', orderId: order.id, order, error: '当前网络不可用，暂不能支付（请联网后重试）' }),
        );
      }

      const provider = typeof options.provider === 'string' && options.provider.trim().length > 0 ? options.provider.trim() : 'sandbox';
      let adapter: PlatformPaymentAdapter;
      try {
        adapter = registry.resolve(provider);
      } catch (error) {
        const message = error instanceof UnsupportedPaymentProviderError ? error.message : '不支持的支付方式';
        return Promise.resolve(setState({ ...state, status: 'error', orderId: order.id, order, error: message }));
      }

      // 同一订单的“创建支付意图”重试复用同一幂等键；切换订单时轮换。
      if (keyBoundOrderId !== order.id) {
        keyBoundOrderId = order.id;
        scope.rotate();
      }
      const idempotencyKey = scope.acquire();

      inFlight = (async (): Promise<PaymentFlowState> => {
        setState({ ...state, status: 'creating', orderId: order.id, order, payment: null, error: null, pollAttempts: 0 });

        let payment: Payment;
        try {
          const body: CreatePaymentRequest = {
            provider: adapter.provider,
            ...(options.returnUrl ? { return_url: options.returnUrl } : {}),
          };
          payment = await deps.client.createPayment(order.id, body, { idempotencyKey });
        } catch (error) {
          // 失败保留幂等键绑定：同一订单再次点击支付时复用同一个键（服务端幂等复用支付意图）。
          const normalized = normalizeError(error);
          return setState({ ...state, status: 'error', error: normalized.message });
        }
        // 创建成功后清除幂等键作用域：后续新的支付尝试生成新键。
        scope.clear();
        keyBoundOrderId = null;

        const immediate = terminalOf(payment.status);
        if (immediate) {
          setState({ ...state, status: 'creating', payment });
          return finalizeTerminal(order, payment, immediate);
        }

        setState({ ...state, status: 'invoking', payment });
        let action: PlatformPaymentResult;
        try {
          action = await adapter.pay(payment);
        } catch {
          return setState({ ...state, status: 'error', error: '调起支付失败，请稍后重试' });
        }

        const deadline = now() + pollTimeoutMs;

        if (action.kind === 'redirect') {
          if (!deps.linking) {
            return setState({ ...state, status: 'error', error: '当前平台不支持跳转支付' });
          }
          try {
            await deps.linking.openUrl(action.url);
          } catch {
            return setState({ ...state, status: 'error', error: '无法打开支付页面，请稍后重试' });
          }
          return pollUntilTerminal(order, payment, deadline);
        }

        if (action.kind === 'completed') {
          // 平台适配器返回 completed 只代表客户端动作完成，最终状态仍以服务端查询为准。
          return pollUntilTerminal(order, payment, deadline);
        }

        // cancelled / failed：向服务端核对一次支付单状态（以服务端为准）。
        const resultKind = action.kind;
        const fallbackMessage = resultKind === 'cancelled' ? '已取消支付，可稍后在订单中继续支付' : action.reason ?? '支付失败，请重试';
        try {
          const latest = await deps.client.getPayment(payment.id);
          const terminal = terminalOf(latest.status);
          if (terminal) {
            setState({ ...state, status: 'polling', payment: latest });
            return finalizeTerminal(order, latest, terminal);
          }
          return setState({ ...state, status: resultKind, payment: latest, error: fallbackMessage });
        } catch {
          return setState({ ...state, status: resultKind, payment, error: fallbackMessage });
        }
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },

    refreshPayment: async (paymentId, orderId) => {
      try {
        const latest = await deps.client.getPayment(paymentId);
        const terminal = terminalOf(latest.status);
        if (terminal) {
          const refreshed = terminal === 'succeeded' && orderId ? await syncOrderBestEffort(orderId) : null;
          if (terminal === 'succeeded') {
            return setState({ ...state, status: 'succeeded', payment: latest, order: refreshed ?? state.order, error: null });
          }
          if (terminal === 'failed') return setState({ ...state, status: 'failed', payment: latest, error: latest.failure_reason ?? '支付失败，请重试' });
          return setState({ ...state, status: 'expired', payment: latest, error: '支付单已过期，请重新发起支付' });
        }
        return setState({ ...state, payment: latest, error: null });
      } catch (error) {
        const normalized = normalizeError(error);
        return setState({ ...state, status: 'error', error: normalized.message });
      }
    },

    reset: () => {
      if (inFlight) return;
      scope.clear();
      keyBoundOrderId = null;
      setState(createInitialPaymentFlowState());
    },
  };

  return controller;
}
