// 平台支付适配（REQ-APP-007）：可插拔的支付适配器接口 + 默认沙箱适配器。
// 注意：平台支付结果只代表“调起/用户操作结果”，订单与支付最终状态一律以 NiceShoply 回调/查询为准。

export type PlatformPaymentStatus = 'created' | 'pending' | 'succeeded' | 'failed' | 'expired';

/** 平台适配器只需要的最小支付单结构（SDK 的 Payment 结构可直接传入）。 */
export interface PlatformPaymentLike {
  id: string;
  order_id: string;
  provider: string;
  status: PlatformPaymentStatus;
  redirect_url?: string;
  failure_reason?: string;
  amount?: { amount_minor: number; currency: string };
}

export type PlatformPaymentResult =
  | { kind: 'completed'; detail?: string }
  | { kind: 'redirect'; url: string }
  | { kind: 'cancelled'; reason?: string }
  | { kind: 'failed'; reason?: string };

export interface PlatformPaymentAdapter {
  readonly provider: string;
  /** 调起平台支付流程；返回值只作为客户端动作结果，最终状态由服务端查询确认。 */
  pay(payment: PlatformPaymentLike): Promise<PlatformPaymentResult>;
}

export type SandboxPaymentOutcome = 'succeed' | 'cancel' | 'fail';

export interface SandboxPaymentAdapterOptions {
  outcome?: SandboxPaymentOutcome;
  provider?: string;
}

/**
 * 沙箱支付适配器（默认）：不出网、不调起真实 SDK。
 * 默认 outcome='succeed' 返回 completed，随后由支付流程轮询 GET /api/v1/payments/{id} 确认服务端状态。
 */
export class SandboxPaymentAdapter implements PlatformPaymentAdapter {
  readonly provider: string;
  private readonly outcome: SandboxPaymentOutcome;

  constructor(options: SandboxPaymentAdapterOptions = {}) {
    this.provider = options.provider ?? 'sandbox';
    this.outcome = options.outcome ?? 'succeed';
  }

  async pay(payment: PlatformPaymentLike): Promise<PlatformPaymentResult> {
    if (payment.status === 'succeeded') return { kind: 'completed' };
    if (payment.status === 'failed') {
      return { kind: 'failed', reason: payment.failure_reason ?? '支付单已失败' };
    }
    if (payment.status === 'expired') {
      return { kind: 'failed', reason: payment.failure_reason ?? '支付单已过期' };
    }
    switch (this.outcome) {
      case 'cancel':
        return { kind: 'cancelled', reason: '用户在沙箱支付页取消支付' };
      case 'fail':
        return { kind: 'failed', reason: '沙箱模拟支付失败' };
      case 'succeed':
      default:
        return { kind: 'completed', detail: '沙箱支付已完成，等待服务端确认' };
    }
  }
}

/**
 * 外部重定向支付适配器：适用于返回 redirect_url 的支付网关（跳系统浏览器/第三方 App），
 * 跳转后仍由支付流程轮询 GET /api/v1/payments/{id} 确认最终状态。
 */
export class ExternalRedirectPaymentAdapter implements PlatformPaymentAdapter {
  readonly provider: string;

  constructor(provider: string) {
    this.provider = provider;
  }

  async pay(payment: PlatformPaymentLike): Promise<PlatformPaymentResult> {
    if (payment.status === 'succeeded') return { kind: 'completed' };
    if (payment.status === 'failed') return { kind: 'failed', reason: payment.failure_reason ?? '支付单已失败' };
    if (payment.status === 'expired') return { kind: 'failed', reason: payment.failure_reason ?? '支付单已过期' };
    if (typeof payment.redirect_url === 'string' && /^https?:\/\//.test(payment.redirect_url)) {
      return { kind: 'redirect', url: payment.redirect_url };
    }
    return { kind: 'failed', reason: '支付网关未返回可用的跳转地址' };
  }
}

export class UnsupportedPaymentProviderError extends Error {
  readonly provider: string;

  constructor(provider: string) {
    super(`不支持的支付方式：${provider}`);
    this.name = 'UnsupportedPaymentProviderError';
    this.provider = provider;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface PaymentAdapterRegistry {
  register(adapter: PlatformPaymentAdapter): void;
  get(provider: string): PlatformPaymentAdapter | null;
  /** 解析 provider 对应适配器；未知 provider 抛 UnsupportedPaymentProviderError。 */
  resolve(provider: string | undefined): PlatformPaymentAdapter;
}

export function createPaymentAdapterRegistry(adapters: ReadonlyArray<PlatformPaymentAdapter> = []): PaymentAdapterRegistry {
  const map = new Map<string, PlatformPaymentAdapter>();
  const registry: PaymentAdapterRegistry = {
    register(adapter) {
      map.set(adapter.provider, adapter);
    },
    get(provider) {
      return map.get(provider) ?? null;
    },
    resolve(provider) {
      const key = provider && provider.trim().length > 0 ? provider.trim() : 'sandbox';
      const adapter = map.get(key);
      if (!adapter) throw new UnsupportedPaymentProviderError(key);
      return adapter;
    },
  };
  for (const adapter of adapters) registry.register(adapter);
  return registry;
}
