// spec: UC-APP-004
import { describe, expect, test, vi } from 'vitest';
import { MemoryLinkingAdapter } from '../src/platform/linking';
import { MemoryNetworkMonitor } from '../src/platform/network';
import {
  ExternalRedirectPaymentAdapter,
  SandboxPaymentAdapter,
  UnsupportedPaymentProviderError,
  createPaymentAdapterRegistry,
  type PlatformPaymentAdapter,
} from '../src/platform/payment';
import {
  createInitialPaymentFlowState,
  createPaymentController,
  type PaymentFlowDeps,
} from '../src/features/payments/paymentFlow';
import {
  apiErrorBody,
  createFakeClock,
  createRecordingSleep,
  createTestAuth,
  loginTestSession,
  makeOrder,
  makePayment,
  type MockReply,
} from './helpers/mockApi';

function sequentialKeys(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}${String(counter).padStart(6, '0')}`;
  };
}

interface PaymentTestHarness {
  ctx: ReturnType<typeof createTestAuth>;
  clock: ReturnType<typeof createFakeClock>;
  delays: number[];
  network: MemoryNetworkMonitor;
  keyGen: () => string;
  makeDeps: (overrides?: Partial<PaymentFlowDeps>) => PaymentFlowDeps;
}

async function createPaymentHarness(options: { login?: boolean; retry?: boolean } = {}): Promise<PaymentTestHarness> {
  const clock = createFakeClock();
  const { sleep, delays } = createRecordingSleep(clock);
  const ctx = createTestAuth({ retry: options.retry ?? false, clock });
  if (options.login !== false) await loginTestSession(ctx);
  const network = new MemoryNetworkMonitor('online');
  const keyGen = sequentialKeys('payment-key-');
  const makeDeps = (overrides: Partial<PaymentFlowDeps> = {}): PaymentFlowDeps => ({
    client: ctx.client,
    adapters: [new SandboxPaymentAdapter()],
    network,
    now: () => clock.now(),
    sleep,
    generateIdempotencyKey: keyGen,
    pollIntervalMs: 1500,
    ...overrides,
  });
  return { ctx, clock, delays, network, keyGen, makeDeps };
}

function registerSucceededOrderRoutes(harness: PaymentTestHarness, orderId = 'order-1'): void {
  harness.ctx.server.handle('GET', `/api/v1/orders/${orderId}`, () => ({
    status: 200,
    body: makeOrder({ id: orderId, status: 'paid', payment_status: 'succeeded' }),
  }));
}

describe('支付适配器与注册表', () => {
  test('SandboxPaymentAdapter 默认返回 completed 并在支付单已失败或过期时返回失败', async () => {
    const adapter = new SandboxPaymentAdapter();
    expect(adapter.provider).toBe('sandbox');
    const completed = await adapter.pay(makePayment({ status: 'pending' }));
    expect(completed.kind).toBe('completed');
    const alreadyDone = await adapter.pay(makePayment({ status: 'succeeded' }));
    expect(alreadyDone.kind).toBe('completed');
    const failed = await adapter.pay(makePayment({ status: 'failed', failure_reason: '渠道拒绝' }));
    expect(failed).toEqual({ kind: 'failed', reason: '渠道拒绝' });
    const expired = await adapter.pay(makePayment({ status: 'expired' }));
    expect(expired).toEqual({ kind: 'failed', reason: '支付单已过期' });
  });

  test('SandboxPaymentAdapter 支持 cancel 与 fail 结果模拟', async () => {
    const cancelAdapter = new SandboxPaymentAdapter({ outcome: 'cancel' });
    expect(await cancelAdapter.pay(makePayment({ status: 'created' }))).toEqual({
      kind: 'cancelled',
      reason: '用户在沙箱支付页取消支付',
    });
    const failAdapter = new SandboxPaymentAdapter({ outcome: 'fail' });
    expect(await failAdapter.pay(makePayment({ status: 'created' }))).toEqual({ kind: 'failed', reason: '沙箱模拟支付失败' });
    const customProvider = new SandboxPaymentAdapter({ provider: 'sandbox-eu' });
    expect(customProvider.provider).toBe('sandbox-eu');
  });

  test('ExternalRedirectPaymentAdapter 与注册表解析 provider 并对未知 provider 抛错', async () => {
    const sandbox = new SandboxPaymentAdapter();
    const external = new ExternalRedirectPaymentAdapter('external');
    const withRedirect = await external.pay(makePayment({ status: 'pending', redirect_url: 'https://pay.example.com/checkout/abc' }));
    expect(withRedirect).toEqual({ kind: 'redirect', url: 'https://pay.example.com/checkout/abc' });
    const withoutRedirect = await external.pay(makePayment({ status: 'pending' }));
    expect(withoutRedirect).toEqual({ kind: 'failed', reason: '支付网关未返回可用的跳转地址' });
    const failedPayment = await external.pay(makePayment({ status: 'failed', failure_reason: '网关错误' }));
    expect(failedPayment).toEqual({ kind: 'failed', reason: '网关错误' });

    const registry = createPaymentAdapterRegistry([sandbox, external]);
    expect(registry.resolve(undefined)).toBe(sandbox);
    expect(registry.resolve('  ')).toBe(sandbox);
    expect(registry.resolve('external')).toBe(external);
    expect(registry.get('external')).toBe(external);
    expect(registry.get('unknown')).toBeNull();
    expect(() => registry.resolve('unknown')).toThrow(UnsupportedPaymentProviderError);
    expect(() => registry.resolve('unknown')).toThrow('不支持的支付方式：unknown');
  });
});

describe('支付流程（创建意图 → 调起 → 服务端轮询）', () => {
  test('pay 创建支付意图 POST /api/v1/orders/{orderId}/payments 并轮询至 succeeded', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    let paymentGets = 0;
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => {
      paymentGets += 1;
      return { status: 200, body: makePayment({ status: paymentGets >= 2 ? 'succeeded' : 'pending' }) };
    });
    registerSucceededOrderRoutes(harness);
    const onOrderRefresh = vi.fn();
    const statuses: string[] = [];
    const controller = createPaymentController(
      harness.makeDeps({ onOrderRefresh, onStateChange: (state) => statuses.push(state.status) }),
    );
    const state = await controller.pay(makeOrder());
    expect(state.status).toBe('succeeded');
    expect(state.payment?.status).toBe('succeeded');
    expect(state.order?.status).toBe('paid');
    expect(state.error).toBeNull();
    expect(state.pollAttempts).toBe(2);
    expect(statuses).toEqual(['creating', 'invoking', 'polling', 'polling', 'succeeded']);
    expect(harness.delays).toEqual([1500, 1500]);
    expect(onOrderRefresh).toHaveBeenCalledTimes(1);
    expect(paymentGets).toBe(2);
    const createReq = ctx.server.requests('POST', '/api/v1/orders/order-1/payments')[0];
    expect(createReq?.body).toEqual({ provider: 'sandbox' });
    expect(createReq?.headers['idempotency-key']).toBe('payment-key-000001');
    expect(createReq?.headers.authorization).toBe('Bearer access-token-1');
  });

  test('pay 创建支付失败后同一订单重试复用幂等键且切换订单使用新键', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    let creates = 0;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => {
      creates += 1;
      if (creates === 1) return { status: 503, body: apiErrorBody(503, 'UPSTREAM_UNAVAILABLE', 'down') };
      return { status: 201, body: makePayment({ status: 'pending' }) };
    });
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'succeeded' }) }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(harness.makeDeps());

    let state = await controller.pay(makeOrder());
    expect(state.status).toBe('error');
    expect(state.error).toBe('支付或外部服务暂时不可用，请稍后重试');
    expect(state.payment).toBeNull();

    state = await controller.pay(makeOrder());
    expect(state.status).toBe('succeeded');
    const createReqs = ctx.server.requests('POST', '/api/v1/orders/order-1/payments');
    expect(createReqs).toHaveLength(2);
    expect(createReqs[0]?.headers['idempotency-key']).toBe('payment-key-000001');
    expect(createReqs[1]?.headers['idempotency-key']).toBe('payment-key-000001');

    // 切换订单：创建支付意图使用新的幂等键
    ctx.server.handle('POST', '/api/v1/orders/order-2/payments', () => ({
      status: 201,
      body: makePayment({ id: 'pay-2', order_id: 'order-2', status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-2', () => ({
      status: 200,
      body: makePayment({ id: 'pay-2', order_id: 'order-2', status: 'succeeded' }),
    }));
    registerSucceededOrderRoutes(harness, 'order-2');
    state = await controller.pay(makeOrder({ id: 'order-2' }));
    expect(state.status).toBe('succeeded');
    const order2Req = ctx.server.requests('POST', '/api/v1/orders/order-2/payments')[0];
    expect(order2Req?.headers['idempotency-key']).toBe('payment-key-000002');
  });

  test('pay 最终状态以服务端支付单为准（适配器 completed 但服务端 failed）', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({
      status: 200,
      body: makePayment({ status: 'failed', failure_reason: '银行卡被拒' }),
    }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(harness.makeDeps());
    const state = await controller.pay(makeOrder());
    expect(state.status).toBe('failed');
    expect(state.error).toBe('银行卡被拒');
    expect(state.payment?.status).toBe('failed');
    expect(state.pollAttempts).toBe(1);
    // 失败不刷新订单
    expect(ctx.server.requests('GET', '/api/v1/orders/order-1')).toHaveLength(0);
  });

  test('pay 适配器返回 cancelled 时核对一次服务端状态并进入 cancelled', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'pending' }) }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(
      harness.makeDeps({ adapters: [new SandboxPaymentAdapter({ outcome: 'cancel' })] }),
    );
    const state = await controller.pay(makeOrder());
    expect(state.status).toBe('cancelled');
    expect(state.error).toBe('已取消支付，可稍后在订单中继续支付');
    expect(state.payment?.status).toBe('pending');
    expect(ctx.server.requests('GET', '/api/v1/payments/pay-1')).toHaveLength(1);
    expect(harness.delays).toEqual([]);
  });

  test('pay 适配器 cancelled 但服务端已 succeeded 时按服务端成功处理', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'succeeded' }) }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(
      harness.makeDeps({ adapters: [new SandboxPaymentAdapter({ outcome: 'cancel' })] }),
    );
    const state = await controller.pay(makeOrder());
    expect(state.status).toBe('succeeded');
    expect(state.order?.status).toBe('paid');
    expect(state.error).toBeNull();
  });

  test('pay 轮询达到最大次数或截止时间时进入 timeout 且不宣称支付成功', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'pending' }) }));
    registerSucceededOrderRoutes(harness);
    const byAttempts = createPaymentController(harness.makeDeps({ maxPollAttempts: 2, pollIntervalMs: 1000 }));
    const attemptsState = await byAttempts.pay(makeOrder());
    expect(attemptsState.status).toBe('timeout');
    expect(attemptsState.error).toBe('支付结果确认超时，请稍后在订单中查看支付状态');
    expect(attemptsState.pollAttempts).toBe(2);
    expect(attemptsState.payment?.status).toBe('pending');
    expect(harness.delays).toEqual([1000, 1000]);

    const clock2 = createFakeClock();
    const recording2 = createRecordingSleep(clock2);
    const byDeadline = createPaymentController({
      ...harness.makeDeps({ maxPollAttempts: 10, pollIntervalMs: 1000, pollTimeoutMs: 1000 }),
      now: () => clock2.now(),
      sleep: recording2.sleep,
    });
    const deadlineState = await byDeadline.pay(makeOrder());
    expect(deadlineState.status).toBe('timeout');
    expect(deadlineState.pollAttempts).toBe(1);
    expect(recording2.delays).toEqual([1000]);
    expect(ctx.server.requests('GET', '/api/v1/orders/order-1')).toHaveLength(0);
  });

  test('pay 轮询遇到可重试网络错误继续轮询并在不可重试错误时终止', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    let gets = 0;
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => {
      gets += 1;
      if (gets === 1) throw new TypeError('Network request failed');
      return { status: 200, body: makePayment({ status: 'succeeded' }) };
    });
    registerSucceededOrderRoutes(harness);
    const retrying = createPaymentController(harness.makeDeps());
    const retriedState = await retrying.pay(makeOrder());
    expect(retriedState.status).toBe('succeeded');
    expect(retriedState.pollAttempts).toBe(2);
    expect(gets).toBe(2);

    const harness2 = await createPaymentHarness();
    harness2.ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    harness2.ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({
      status: 403,
      body: apiErrorBody(403, 'AUTH_FORBIDDEN', 'forbidden'),
    }));
    const forbidden = createPaymentController(harness2.makeDeps());
    const forbiddenState = await forbidden.pay(makeOrder());
    expect(forbiddenState.status).toBe('error');
    expect(forbiddenState.error).toBe('没有权限执行此操作');
    expect(forbiddenState.pollAttempts).toBe(1);
    expect(harness2.ctx.server.requests('GET', '/api/v1/payments/pay-1')).toHaveLength(1);
  });

  test('pay 离线时禁止支付且不发起任何请求', async () => {
    const harness = await createPaymentHarness();
    const { ctx, network } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'succeeded' }) }));
    registerSucceededOrderRoutes(harness);
    network.setStatus('offline');
    const controller = createPaymentController(harness.makeDeps());
    let state = await controller.pay(makeOrder());
    expect(state.status).toBe('error');
    expect(state.error).toBe('当前网络不可用，暂不能支付（请联网后重试）');
    expect(ctx.server.calls).toHaveLength(0);

    network.setStatus('online');
    state = await controller.pay(makeOrder());
    expect(state.status).toBe('succeeded');
    expect(ctx.server.requests('POST', '/api/v1/orders/order-1/payments')).toHaveLength(1);
  });

  test('pay 对非待支付订单拒绝支付并给出提示', async () => {
    const harness = await createPaymentHarness();
    const controller = createPaymentController(harness.makeDeps());
    const paid = await controller.pay(makeOrder({ status: 'paid', payment_status: 'succeeded' }));
    expect(paid.status).toBe('error');
    expect(paid.error).toBe('订单已支付，无需重复支付');
    const completed = await controller.pay(makeOrder({ status: 'completed', payment_status: 'succeeded', fulfillment_status: 'fulfilled' }));
    expect(completed.error).toBe('订单已支付，无需重复支付');
    const cancelled = await controller.pay(makeOrder({ status: 'cancelled', payment_status: 'unpaid' }));
    expect(cancelled.error).toBe('订单当前状态无需支付');
    expect(harness.ctx.server.calls).toHaveLength(0);
  });

  test('pay 进行中重复点击复用同一 Promise 且成功后重复支付直接返回成功', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    let resolveCreate!: (reply: MockReply) => void;
    ctx.server.handle(
      'POST',
      '/api/v1/orders/order-1/payments',
      () =>
        new Promise<MockReply>((resolve) => {
          resolveCreate = resolve;
        }),
    );
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'succeeded' }) }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(harness.makeDeps());
    const order = makeOrder();
    const first = controller.pay(order);
    const second = controller.pay(order);
    expect(second).toBe(first);
    expect(controller.getState().status).toBe('creating');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.server.requests('POST', '/api/v1/orders/order-1/payments')).toHaveLength(1);
    resolveCreate({ status: 201, body: makePayment({ status: 'pending' }) });
    const [firstState, secondState] = await Promise.all([first, second]);
    expect(firstState.status).toBe('succeeded');
    expect(secondState.status).toBe('succeeded');

    const again = await controller.pay(order);
    expect(again.status).toBe('succeeded');
    expect(ctx.server.requests('POST', '/api/v1/orders/order-1/payments')).toHaveLength(1);
  });

  test('pay 未知 provider 在创建支付单前即报错且不发请求', async () => {
    const harness = await createPaymentHarness();
    const controller = createPaymentController(harness.makeDeps());
    const state = await controller.pay(makeOrder(), { provider: 'unknown-pay' });
    expect(state.status).toBe('error');
    expect(state.error).toBe('不支持的支付方式：unknown-pay');
    expect(harness.ctx.server.calls).toHaveLength(0);
  });

  test('pay 重定向支付打开 redirect_url 后轮询并携带 return_url', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    const linking = new MemoryLinkingAdapter();
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({
        id: 'pay-2',
        provider: 'external',
        status: 'pending',
        redirect_url: 'https://pay.example.com/checkout/abc',
      }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-2', () => ({
      status: 200,
      body: makePayment({ id: 'pay-2', provider: 'external', status: 'succeeded' }),
    }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(
      harness.makeDeps({
        adapters: createPaymentAdapterRegistry([new SandboxPaymentAdapter(), new ExternalRedirectPaymentAdapter('external')]),
        linking,
      }),
    );
    const state = await controller.pay(makeOrder(), {
      provider: 'external',
      returnUrl: 'niceshoplyapp://payments/return',
    });
    expect(state.status).toBe('succeeded');
    expect(linking.openedUrls).toEqual(['https://pay.example.com/checkout/abc']);
    const createReq = ctx.server.requests('POST', '/api/v1/orders/order-1/payments')[0];
    expect(createReq?.body).toEqual({ provider: 'external', return_url: 'niceshoplyapp://payments/return' });
  });

  test('pay 重定向缺少跳转适配或打开失败时返回错误', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({
        id: 'pay-2',
        provider: 'external',
        status: 'pending',
        redirect_url: 'https://pay.example.com/checkout/abc',
      }),
    }));
    const adapters = createPaymentAdapterRegistry([new ExternalRedirectPaymentAdapter('external')]);
    const noLinking = createPaymentController(harness.makeDeps({ adapters }));
    let state = await noLinking.pay(makeOrder(), { provider: 'external' });
    expect(state.status).toBe('error');
    expect(state.error).toBe('当前平台不支持跳转支付');

    const failingLinking = {
      openUrl: async (): Promise<void> => {
        throw new Error('cannot open');
      },
    };
    const brokenLinking = createPaymentController(harness.makeDeps({ adapters, linking: failingLinking }));
    state = await brokenLinking.pay(makeOrder(), { provider: 'external' });
    expect(state.status).toBe('error');
    expect(state.error).toBe('无法打开支付页面，请稍后重试');
    expect(ctx.server.requests('GET', '/api/v1/payments/pay-2')).toHaveLength(0);
  });

  test('pay 创建支付单已返回终态时直接结束且不再调起适配器', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    const spyPay = vi.fn(async () => ({ kind: 'completed' as const }));
    const spyAdapter: PlatformPaymentAdapter = { provider: 'spy', pay: spyPay };
    let creates = 0;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => {
      creates += 1;
      if (creates === 1) return { status: 201, body: makePayment({ provider: 'spy', status: 'succeeded' }) };
      return { status: 201, body: makePayment({ provider: 'spy', status: 'failed', failure_reason: '渠道拒绝' }) };
    });
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(harness.makeDeps({ adapters: [spyAdapter] }));

    let state = await controller.pay(makeOrder(), { provider: 'spy' });
    expect(state.status).toBe('succeeded');
    expect(state.order?.status).toBe('paid');
    expect(spyPay).not.toHaveBeenCalled();
    expect(ctx.server.requests('GET', '/api/v1/payments/pay-1')).toHaveLength(0);
    expect(ctx.server.requests('GET', '/api/v1/orders/order-1')).toHaveLength(1);

    controller.reset();
    state = await controller.pay(makeOrder(), { provider: 'spy' });
    expect(state.status).toBe('failed');
    expect(state.error).toBe('渠道拒绝');
    expect(spyPay).not.toHaveBeenCalled();
  });

  test('pay 适配器调起抛错时返回错误提示', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    const brokenAdapter: PlatformPaymentAdapter = {
      provider: 'broken',
      pay: async () => {
        throw new Error('sdk crash');
      },
    };
    const controller = createPaymentController(harness.makeDeps({ adapters: [brokenAdapter] }));
    const state = await controller.pay(makeOrder(), { provider: 'broken' });
    expect(state.status).toBe('error');
    expect(state.error).toBe('调起支付失败，请稍后重试');
    expect(state.payment?.id).toBe('pay-1');
    expect(ctx.server.requests('GET', '/api/v1/payments/pay-1')).toHaveLength(0);
  });

  test('refreshPayment 仅查询服务端支付单并在成功时刷新订单', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('GET', /^\/api\/v1\/payments\/.+/, (req) => {
      const id = req.pathname.split('/').pop() ?? '';
      if (id === 'pay-9') return { status: 200, body: makePayment({ id, status: 'succeeded' }) };
      if (id === 'pay-10') return { status: 200, body: makePayment({ id, status: 'pending' }) };
      if (id === 'pay-11') return { status: 200, body: makePayment({ id, status: 'failed', failure_reason: '余额不足' }) };
      if (id === 'pay-12') return { status: 200, body: makePayment({ id, status: 'expired' }) };
      return { status: 404, body: apiErrorBody(404, 'NOT_FOUND', 'not found') };
    });
    registerSucceededOrderRoutes(harness);
    const onOrderRefresh = vi.fn();
    const controller = createPaymentController(harness.makeDeps({ adapters: [], onOrderRefresh }));

    let state = await controller.refreshPayment('pay-9', 'order-1');
    expect(state.status).toBe('succeeded');
    expect(state.payment?.status).toBe('succeeded');
    expect(state.order?.status).toBe('paid');
    expect(onOrderRefresh).toHaveBeenCalledTimes(1);
    expect(ctx.server.requests('POST', '/api/v1/orders/order-1/payments')).toHaveLength(0);

    state = await controller.refreshPayment('pay-10');
    expect(state.payment?.status).toBe('pending');
    expect(state.error).toBeNull();

    state = await controller.refreshPayment('pay-11');
    expect(state.status).toBe('failed');
    expect(state.error).toBe('余额不足');

    state = await controller.refreshPayment('pay-12');
    expect(state.status).toBe('expired');
    expect(state.error).toBe('支付单已过期，请重新发起支付');

    state = await controller.refreshPayment('pay-missing');
    expect(state.status).toBe('error');
    expect(state.error).toBe('请求的内容不存在或已下架');
  });

  test('createPaymentController 通过适配器数组自动注册并支持 reset 后使用新幂等键', async () => {
    const harness = await createPaymentHarness();
    const { ctx } = harness;
    ctx.server.handle('POST', '/api/v1/orders/order-1/payments', () => ({
      status: 201,
      body: makePayment({ status: 'pending' }),
    }));
    ctx.server.handle('GET', '/api/v1/payments/pay-1', () => ({ status: 200, body: makePayment({ status: 'succeeded' }) }));
    registerSucceededOrderRoutes(harness);
    const controller = createPaymentController(harness.makeDeps({ adapters: [new SandboxPaymentAdapter()] }));
    let state = await controller.pay(makeOrder());
    expect(state.status).toBe('succeeded');
    controller.reset();
    expect(controller.getState()).toEqual(createInitialPaymentFlowState());
    state = await controller.pay(makeOrder());
    expect(state.status).toBe('succeeded');
    const createReqs = ctx.server.requests('POST', '/api/v1/orders/order-1/payments');
    expect(createReqs).toHaveLength(2);
    expect(createReqs[0]?.headers['idempotency-key']).toBe('payment-key-000001');
    expect(createReqs[1]?.headers['idempotency-key']).toBe('payment-key-000002');
  });
});
