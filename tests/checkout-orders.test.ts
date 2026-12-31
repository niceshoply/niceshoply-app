// spec: UC-APP-003
import { describe, expect, test, vi } from 'vitest';
import { toUserMessage } from '../src/api/errors';
import type { AddressInput, OrderPublicStatus } from '../src/api/types';
import {
  createCheckoutController,
  quoteAmountRows,
  quotePriceChangedNotice,
  type CheckoutController,
} from '../src/features/checkout/checkoutFlow';
import { createOrdersService, ordersPageFetcher } from '../src/features/orders/ordersService';
import {
  canCancelOrder,
  canConfirmReceipt,
  canPayOrder,
  fulfillmentStatusLabel,
  orderActionHint,
  orderStatusLabel,
  orderTotalQuantity,
  paymentStatusLabel,
  refundStatusLabel,
  refundSummaryText,
} from '../src/features/orders/orderStatus';
import { MemoryNetworkMonitor } from '../src/platform/network';
import {
  addressReducer,
  createInitialAddressState,
  pickDefaultAddress,
  sortAddressesDefaultFirst,
} from '../src/features/addresses/addressState';
import { createAddressService } from '../src/features/addresses/addressService';
import {
  formatAddressLine,
  toAddressFormInput,
  toAddressInput,
  validateAddressInput,
} from '../src/features/addresses/addressValidation';
import { createAccountService } from '../src/features/account/accountService';
import {
  apiErrorBody,
  createTestAuth,
  loginTestSession,
  makeAddress,
  makeCustomer,
  makeMoney,
  makeOrder,
  makeQuote,
  type MockReply,
} from './helpers/mockApi';

function sequentialKeys(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}${String(counter).padStart(6, '0')}`;
  };
}

function validAddressInput(): AddressInput {
  const result = validateAddressInput({
    recipientName: '张三',
    phone: '13812345678',
    line1: '人民路 1 号',
    line2: '2 单元 301',
    city: '上海',
    province: '上海',
    postalCode: '200000',
    countryCode: 'cn',
    isDefault: true,
  });
  if (!result.ok) throw new Error('测试地址夹具不合法');
  return result.value;
}

async function prepareQuote(controller: CheckoutController, address: AddressInput = validAddressInput()): Promise<void> {
  controller.setAddress(address);
  controller.setEmail('buyer@example.com');
  controller.selectShippingMethod('standard');
  const state = await controller.quote();
  expect(state.status).toBe('quoted');
}

function quoteRoute(server: ReturnType<typeof createTestAuth>['server'], quote = makeQuote()): void {
  server.handle('POST', '/api/v1/checkout/quote', () => ({ status: 200, body: quote }));
}

describe('结算报价与幂等下单', () => {
  test('checkout 报价请求 POST /api/v1/checkout/quote 并携带地址、邮箱与配送方式', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    quoteRoute(ctx.server);
    const address = validAddressInput();
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    controller.setAddress(address);
    controller.setEmail('  buyer@example.com  ');
    controller.selectShippingMethod('standard');
    const state = await controller.quote();
    expect(state.status).toBe('quoted');
    expect(state.quote?.quote_id).toBe('quote-1');
    expect(state.error).toBeNull();
    expect(state.offlineBlocked).toBe(false);
    const req = ctx.server.requests('POST', '/api/v1/checkout/quote')[0];
    expect(req?.body).toEqual({ address, email: 'buyer@example.com', shipping_method_id: 'standard' });
    expect(req?.headers.authorization).toBe('Bearer access-token-1');
    expect(typeof req?.headers['idempotency-key']).toBe('string');
  });

  test('checkout 报价前校验地址与邮箱格式且不发请求', async () => {
    const ctx = createTestAuth({ retry: false });
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    let state = await controller.quote();
    expect(state.error).toBe('请选择收货地址');
    expect(state.status).toBe('idle');
    expect(ctx.server.calls).toHaveLength(0);

    controller.setAddress(validAddressInput());
    controller.setEmail('not-an-email');
    state = await controller.quote();
    expect(state.error).toBe('邮箱格式不正确');
    expect(ctx.server.calls).toHaveLength(0);
  });

  test('checkout 修改地址、邮箱或配送方式会清除旧报价并需要重新报价', async () => {
    const ctx = createTestAuth({ retry: false });
    quoteRoute(ctx.server);
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    await prepareQuote(controller);
    expect(controller.getState().quote?.quote_id).toBe('quote-1');

    controller.setEmail('other@example.com');
    expect(controller.getState()).toMatchObject({ quote: null, status: 'idle', error: null });

    await controller.quote();
    expect(controller.getState().quote?.quote_id).toBe('quote-1');
    controller.selectShippingMethod('express');
    expect(controller.getState()).toMatchObject({ quote: null, status: 'idle', shippingMethodId: 'express' });

    await controller.quote();
    controller.setAddress({ ...validAddressInput(), city: '北京' });
    expect(controller.getState()).toMatchObject({ quote: null, status: 'idle', error: null });
    expect(ctx.server.requests('POST', '/api/v1/checkout/quote')).toHaveLength(3);
  });

  test('checkout 提交订单发送 POST /api/v1/orders 与 Idempotency-Key 并记录成功订单', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    quoteRoute(ctx.server);
    const order = makeOrder();
    ctx.server.handle('POST', '/api/v1/orders', () => ({ status: 201, body: order }));
    const onOrderCreated = vi.fn();
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
      onOrderCreated,
    });
    const address = validAddressInput();
    await prepareQuote(controller, address);
    const state = await controller.submit();
    expect(state.status).toBe('submitted');
    expect(state.order?.id).toBe('order-1');
    expect(state.error).toBeNull();
    expect(onOrderCreated).toHaveBeenCalledWith(order);
    const req = ctx.server.requests('POST', '/api/v1/orders')[0];
    expect(req?.body).toEqual({
      pricing_version: 'pv-1',
      shipping_method_id: 'standard',
      shipping_address: address,
      email: 'buyer@example.com',
    });
    expect(req?.headers['idempotency-key']).toBe('checkout-key-000001');
    expect(req?.headers.authorization).toBe('Bearer access-token-1');
  });

  test('checkout 网络错误后重试提交复用同一个 Idempotency-Key', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    quoteRoute(ctx.server);
    let attempts = 0;
    ctx.server.handle('POST', '/api/v1/orders', () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Network request failed');
      return { status: 201, body: makeOrder() };
    });
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    await prepareQuote(controller);
    let state = await controller.submit();
    expect(state.status).toBe('quoted');
    expect(state.error).toBe('网络连接失败，请检查网络后重试');
    expect(state.order).toBeNull();

    state = await controller.submit();
    expect(state.status).toBe('submitted');
    const reqs = ctx.server.requests('POST', '/api/v1/orders');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]?.headers['idempotency-key']).toBe('checkout-key-000001');
    expect(reqs[1]?.headers['idempotency-key']).toBe(reqs[0]?.headers['idempotency-key']);
  });

  test('checkout 5xx 失败后重试复用幂等键且新的一次结算轮换新键', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    quoteRoute(ctx.server);
    let orderAttempts = 0;
    ctx.server.handle('POST', '/api/v1/orders', () => {
      orderAttempts += 1;
      if (orderAttempts === 1) return { status: 503, body: apiErrorBody(503, 'UPSTREAM_UNAVAILABLE', 'busy') };
      return { status: 201, body: makeOrder() };
    });
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    await prepareQuote(controller);
    let state = await controller.submit();
    expect(state.status).toBe('quoted');
    expect(state.error).toBe('支付或外部服务暂时不可用，请稍后重试');

    state = await controller.submit();
    expect(state.status).toBe('submitted');
    let reqs = ctx.server.requests('POST', '/api/v1/orders');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]?.headers['idempotency-key']).toBe('checkout-key-000001');
    expect(reqs[1]?.headers['idempotency-key']).toBe('checkout-key-000001');

    // 成功后重新开启一次逻辑结算：必须使用新的幂等键
    controller.reset();
    await prepareQuote(controller);
    state = await controller.submit();
    expect(state.status).toBe('submitted');
    reqs = ctx.server.requests('POST', '/api/v1/orders');
    expect(reqs).toHaveLength(3);
    expect(reqs[2]?.headers['idempotency-key']).toBe('checkout-key-000002');
  });

  test('checkout 进行中并发提交只发出一次请求且成功后不再重复提交', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    quoteRoute(ctx.server);
    let resolveOrder!: (reply: MockReply) => void;
    ctx.server.handle(
      'POST',
      '/api/v1/orders',
      () =>
        new Promise<MockReply>((resolve) => {
          resolveOrder = resolve;
        }),
    );
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    await prepareQuote(controller);
    const first = controller.submit();
    const second = controller.submit();
    expect(controller.getState().status).toBe('submitting');
    expect(second).toBe(first);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(ctx.server.requests('POST', '/api/v1/orders')).toHaveLength(1);
    resolveOrder({ status: 201, body: makeOrder() });
    const [firstState, secondState] = await Promise.all([first, second]);
    expect(firstState.status).toBe('submitted');
    expect(secondState.status).toBe('submitted');

    const after = await controller.submit();
    expect(after.status).toBe('submitted');
    expect(ctx.server.requests('POST', '/api/v1/orders')).toHaveLength(1);
    // 已成功下单后输入变更被忽略
    controller.setEmail('changed@example.com');
    expect(controller.getState().email).toBe('buyer@example.com');
  });

  test('checkout 离线时拦截报价与提交且不发起请求', async () => {
    const ctx = createTestAuth({ retry: false });
    quoteRoute(ctx.server);
    ctx.server.handle('POST', '/api/v1/orders', () => ({ status: 201, body: makeOrder() }));
    const network = new MemoryNetworkMonitor('offline');
    const controller = createCheckoutController({
      client: ctx.client,
      network,
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    controller.setAddress(validAddressInput());
    controller.setEmail('buyer@example.com');
    controller.selectShippingMethod('standard');
    let state = await controller.quote();
    expect(state.offlineBlocked).toBe(true);
    expect(state.error).toContain('当前网络不可用');
    expect(state.quote).toBeNull();
    state = await controller.submit();
    expect(state.offlineBlocked).toBe(true);
    expect(state.error).toContain('当前网络不可用');
    expect(state.order).toBeNull();
    expect(ctx.server.calls).toHaveLength(0);

    // 恢复联网后可以正常报价
    network.setStatus('online');
    state = await controller.quote();
    expect(state.status).toBe('quoted');
    expect(state.offlineBlocked).toBe(false);
  });

  test('checkout PRICE_CHANGED 时清除报价并要求重新报价且轮换幂等键', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    let quoteCount = 0;
    ctx.server.handle('POST', '/api/v1/checkout/quote', () => {
      quoteCount += 1;
      return { status: 200, body: makeQuote({ quote_id: `quote-${quoteCount}`, pricing_version: `pv-${quoteCount}` }) };
    });
    let orderAttempts = 0;
    ctx.server.handle('POST', '/api/v1/orders', () => {
      orderAttempts += 1;
      if (orderAttempts === 1) return { status: 409, body: apiErrorBody(409, 'PRICE_CHANGED', 'price changed') };
      return { status: 201, body: makeOrder() };
    });
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    await prepareQuote(controller);
    let state = await controller.submit();
    expect(state.status).toBe('idle');
    expect(state.quote).toBeNull();
    expect(state.error).toBe('价格已变化，请重新确认结算金额');

    await prepareQuote(controller);
    state = await controller.submit();
    expect(state.status).toBe('submitted');
    expect(state.order?.id).toBe('order-1');
    const reqs = ctx.server.requests('POST', '/api/v1/orders');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]?.headers['idempotency-key']).toBe('checkout-key-000001');
    expect(reqs[1]?.headers['idempotency-key']).toBe('checkout-key-000002');
    expect((reqs[1]?.body as { pricing_version: string }).pricing_version).toBe('pv-2');
  });

  test('checkout STOCK_UNAVAILABLE 时保留报价并轮换幂等键', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    quoteRoute(ctx.server);
    let orderAttempts = 0;
    ctx.server.handle('POST', '/api/v1/orders', () => {
      orderAttempts += 1;
      if (orderAttempts === 1) return { status: 409, body: apiErrorBody(409, 'STOCK_UNAVAILABLE', 'out of stock') };
      return { status: 201, body: makeOrder() };
    });
    const controller = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    await prepareQuote(controller);
    let state = await controller.submit();
    expect(state.status).toBe('quoted');
    expect(state.quote?.quote_id).toBe('quote-1');
    expect(state.error).toBe('部分商品库存不足，请调整数量后重试');

    state = await controller.submit();
    expect(state.status).toBe('submitted');
    const reqs = ctx.server.requests('POST', '/api/v1/orders');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]?.headers['idempotency-key']).toBe('checkout-key-000001');
    expect(reqs[1]?.headers['idempotency-key']).toBe('checkout-key-000002');
  });

  test('checkout 未报价或缺少配送方式时拦截提交', async () => {
    const ctx = createTestAuth({ retry: false });
    quoteRoute(ctx.server);
    ctx.server.handle('POST', '/api/v1/orders', () => ({ status: 201, body: makeOrder() }));

    const withoutQuote = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    withoutQuote.setAddress(validAddressInput());
    withoutQuote.setEmail('buyer@example.com');
    let state = await withoutQuote.submit();
    expect(state.error).toBe('请先获取结算报价，再提交订单');
    expect(state.status).toBe('idle');

    const withoutShipping = createCheckoutController({
      client: ctx.client,
      network: new MemoryNetworkMonitor('online'),
      generateIdempotencyKey: sequentialKeys('checkout-key-'),
    });
    withoutShipping.setAddress(validAddressInput());
    withoutShipping.setEmail('buyer@example.com');
    state = await withoutShipping.quote();
    expect(state.status).toBe('quoted');
    const quoteReq = ctx.server.requests('POST', '/api/v1/checkout/quote')[0];
    expect(quoteReq?.body).toEqual({ address: validAddressInput(), email: 'buyer@example.com' });
    state = await withoutShipping.submit();
    expect(state.error).toBe('请选择配送方式');
    expect(ctx.server.requests('POST', '/api/v1/orders')).toHaveLength(0);
  });

  test('checkout quoteAmountRows 展示 API 报价金额且价格变化时给出提示', () => {
    const quote = makeQuote({ discount_total: makeMoney(300), grand_total: makeMoney(1499) });
    const rows = quoteAmountRows(quote, { locale: 'en-US' });
    expect(rows.map((row) => row.key)).toEqual(['subtotal', 'discount', 'tax', 'shipping', 'grand_total']);
    expect(rows[0]?.amountText).toBe('$12.99');
    expect(rows[1]?.amountText).toBe('-$3.00');
    expect(rows[2]?.amountText).toBe('$0.00');
    expect(rows[3]?.amountText).toBe('$5.00');
    expect(rows[4]?.amountText).toBe('$14.99');
    expect(rows[4]?.emphasis).toBe(true);
    expect(quotePriceChangedNotice(makeQuote({ price_changed: true }))).toBe('价格或优惠已变化，请确认最新应付金额');
    expect(quotePriceChangedNotice(quote)).toBeNull();
    expect(quotePriceChangedNotice(null)).toBeNull();
  });
});

describe('订单中心与订单查询', () => {
  test('orders listOrders 请求 GET /api/v1/orders 并透传状态筛选与分页游标', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    ctx.server.handle('GET', '/api/v1/orders', () => ({
      status: 200,
      body: { items: [makeOrder()], next_cursor: 'c2' },
    }));
    const service = createOrdersService(ctx.client);
    const response = await service.list({ status: 'paid', limit: 10, cursor: 'c1' });
    expect(response.next_cursor).toBe('c2');
    const req = ctx.server.requests('GET', '/api/v1/orders')[0];
    expect(req?.query.get('status')).toBe('paid');
    expect(req?.query.get('limit')).toBe('10');
    expect(req?.query.get('cursor')).toBe('c1');
    expect(req?.headers.authorization).toBe('Bearer access-token-1');
  });

  test('orders getOrder 请求 GET /api/v1/orders/{orderId} 并将 404 映射为用户提示', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    ctx.server.handle('GET', '/api/v1/orders/order-1', () => ({ status: 200, body: makeOrder() }));
    ctx.server.handle('GET', '/api/v1/orders/missing', () => ({ status: 404, body: apiErrorBody(404, 'NOT_FOUND', 'not found') }));
    const service = createOrdersService(ctx.client);
    const order = await service.get('order-1');
    expect(order.order_number).toBe('NS-20270101-0001');
    expect(order.grand_total).toEqual(makeMoney(1799));

    let caught: unknown;
    try {
      await service.get('missing');
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(toUserMessage(caught)).toBe('请求的内容不存在或已下架');
  });

  test('orders cancelOrder 发送取消原因与幂等键并返回取消后的订单', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    ctx.server.handle('POST', '/api/v1/orders/order-1/cancel', (req) => ({
      status: 200,
      body: makeOrder({
        status: 'cancelled',
        cancelled_at: '2027-01-01T01:00:00Z',
        ...(req.body === undefined ? {} : {}),
      }),
    }));
    const service = createOrdersService(ctx.client);
    const cancelled = await service.cancel('order-1', '  不想要了  ');
    expect(cancelled.status).toBe('cancelled');
    const first = ctx.server.requests('POST', '/api/v1/orders/order-1/cancel')[0];
    expect(first?.body).toEqual({ reason: '不想要了' });
    expect(typeof first?.headers['idempotency-key']).toBe('string');
    expect(first?.headers.authorization).toBe('Bearer access-token-1');

    await service.cancel('order-1');
    const second = ctx.server.requests('POST', '/api/v1/orders/order-1/cancel')[1];
    expect(second?.body).toBeUndefined();
    expect(second?.headers['idempotency-key']).not.toBe(first?.headers['idempotency-key']);

    expect(() => service.cancel('order-1', 'x'.repeat(501))).toThrow('取消原因不能超过 500 个字符');
  });

  test('orders confirmOrder 发送 POST /api/v1/orders/{orderId}/confirm 并返回已完成订单', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    ctx.server.handle('POST', '/api/v1/orders/order-1/confirm', () => ({
      status: 200,
      body: makeOrder({ status: 'completed', payment_status: 'succeeded', fulfillment_status: 'fulfilled', completed_at: '2027-01-02T00:00:00Z' }),
    }));
    const service = createOrdersService(ctx.client);
    const confirmed = await service.confirm('order-1');
    expect(confirmed.status).toBe('completed');
    expect(confirmed.completed_at).toBe('2027-01-02T00:00:00Z');
    const req = ctx.server.requests('POST', '/api/v1/orders/order-1/confirm')[0];
    expect(req?.method).toBe('POST');
    expect(typeof req?.headers['idempotency-key']).toBe('string');
    expect(req?.headers.authorization).toBe('Bearer access-token-1');
  });

  test('orders lookupOrders 使用订单号与邮箱查询且不携带 Authorization 头', async () => {
    const ctx = createTestAuth({ retry: false });
    const publicStatus: OrderPublicStatus = {
      order_number: 'NS-20270101-0001',
      status: 'paid',
      payment_status: 'succeeded',
      fulfillment_status: 'unfulfilled',
      currency: 'USD',
      grand_total: makeMoney(1799),
      items: [{ product_name: '基础纯棉 T 恤', sku_code: 'TEE-BLK-M', quantity: 1, line_total: makeMoney(1299) }],
      shipments: [],
      created_at: '2027-01-01T00:00:00Z',
    };
    ctx.server.handle('POST', '/api/v1/orders/lookup', () => ({ status: 200, body: publicStatus }));
    const service = createOrdersService(ctx.client);
    const result = await service.lookup({ orderNumber: '  NS-20270101-0001  ', email: '  buyer@example.com  ' });
    expect(result.order_number).toBe('NS-20270101-0001');
    expect(result.status).toBe('paid');
    const req = ctx.server.requests('POST', '/api/v1/orders/lookup')[0];
    expect(req?.body).toEqual({ order_number: 'NS-20270101-0001', email: 'buyer@example.com' });
    expect(req?.headers.authorization).toBeUndefined();
  });

  test('orders lookupOrders 校验订单号与邮箱格式且无效时抛错不发请求', async () => {
    const ctx = createTestAuth({ retry: false });
    const service = createOrdersService(ctx.client);
    await expect(service.lookup({ orderNumber: '   ', email: 'buyer@example.com' })).rejects.toThrow('请输入订单号');
    await expect(service.lookup({ orderNumber: 'NS-1', email: 'not-an-email' })).rejects.toThrow('邮箱格式不正确');
    await expect(service.lookup({ orderNumber: 'x'.repeat(65), email: 'buyer@example.com' })).rejects.toThrow('订单号不能超过 64 个字符');
    expect(ctx.server.calls).toHaveLength(0);
  });

  test('orderStatus 状态标签与可取消、可确认收货、可支付判断', () => {
    expect(orderStatusLabel('pending_payment')).toBe('待支付');
    expect(orderStatusLabel('paid')).toBe('已支付');
    expect(orderStatusLabel('processing')).toBe('处理中');
    expect(orderStatusLabel('fulfilled')).toBe('已发货');
    expect(orderStatusLabel('completed')).toBe('已完成');
    expect(orderStatusLabel('cancelled')).toBe('已取消');
    expect(orderStatusLabel('unknown_status')).toBe('unknown_status');
    expect(paymentStatusLabel('succeeded')).toBe('已支付');
    expect(paymentStatusLabel('partially_refunded')).toBe('部分退款');
    expect(fulfillmentStatusLabel('partially_fulfilled')).toBe('部分发货');
    expect(refundStatusLabel('requested')).toBe('退款申请中');

    for (const status of ['pending_payment', 'paid', 'processing'] as const) {
      expect(canCancelOrder({ status })).toBe(true);
    }
    for (const status of ['fulfilled', 'completed', 'cancelled'] as const) {
      expect(canCancelOrder({ status })).toBe(false);
    }
    expect(canConfirmReceipt({ status: 'fulfilled', fulfillment_status: 'fulfilled' })).toBe(true);
    expect(canConfirmReceipt({ status: 'completed', fulfillment_status: 'fulfilled' })).toBe(false);
    expect(canConfirmReceipt({ status: 'paid', fulfillment_status: 'partially_fulfilled' })).toBe(false);
    expect(canPayOrder({ status: 'pending_payment' })).toBe(true);
    expect(canPayOrder({ status: 'paid' })).toBe(false);

    const order = makeOrder();
    expect(orderTotalQuantity(order)).toBe(1);
    expect(orderActionHint(order)).toBe('请尽快完成支付');
    expect(orderActionHint(makeOrder({ status: 'paid', fulfillment_status: 'partially_fulfilled' }))).toBe('包裹运输中，收货后请确认收货');
    expect(orderActionHint(makeOrder({ status: 'paid', fulfillment_status: 'unfulfilled' }))).toBe('等待商家发货');
    expect(orderActionHint(makeOrder({ status: 'fulfilled', fulfillment_status: 'fulfilled' }))).toBe('已发货，收货后请确认收货');
    expect(orderActionHint(makeOrder({ status: 'completed', fulfillment_status: 'fulfilled' }))).toBe('订单已完成');
    expect(orderActionHint(makeOrder({ status: 'cancelled' }))).toBe('订单已取消');
    expect(refundSummaryText(order)).toBeNull();
    expect(refundSummaryText(makeOrder({ refund_status: 'refunded' }))).toBe('退款状态：已退款');
  });

  test('ordersPageFetcher 按 next_cursor 分页并去重追加订单', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    ctx.server.handle('GET', '/api/v1/orders', (req) => {
      if (req.query.get('cursor') === 'cur-2') {
        return { status: 200, body: { items: [makeOrder({ id: 'order-2' }), makeOrder({ id: 'order-3' })], next_cursor: null } };
      }
      return { status: 200, body: { items: [makeOrder({ id: 'order-1' }), makeOrder({ id: 'order-2' })], next_cursor: 'cur-2' } };
    });
    const controller = createOrdersService(ctx.client).createOrdersController();
    const fetcher = ordersPageFetcher(ctx.client, { status: 'paid' });
    let state = await controller.loadFirst(fetcher);
    expect(state.items.map((order) => order.id)).toEqual(['order-1', 'order-2']);
    expect(state.hasMore).toBe(true);
    state = await controller.loadMore(fetcher);
    expect(state.items.map((order) => order.id)).toEqual(['order-1', 'order-2', 'order-3']);
    expect(state.hasMore).toBe(false);
    const reqs = ctx.server.requests('GET', '/api/v1/orders');
    expect(reqs).toHaveLength(2);
    expect(reqs[0]?.query.get('status')).toBe('paid');
    expect(reqs[0]?.query.get('cursor')).toBeNull();
    expect(reqs[1]?.query.get('cursor')).toBe('cur-2');
  });
});

describe('地址簿与个人资料', () => {
  test('addresses listAddresses 与 createAddress 请求地址簿并更新状态', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    const addr1 = makeAddress();
    const addr2 = makeAddress({ id: 'addr-2', recipient_name: '李四', is_default: false });
    ctx.server.handle('GET', '/api/v1/customers/me/addresses', () => ({ status: 200, body: { items: [addr1] } }));
    ctx.server.handle('POST', '/api/v1/customers/me/addresses', () => ({ status: 201, body: addr2 }));
    const service = createAddressService({ client: ctx.client, generateIdempotencyKey: sequentialKeys('address-key-') });
    const loaded = await service.load();
    expect(loaded.map((address) => address.id)).toEqual(['addr-1']);
    expect(service.getState().status).toBe('ready');

    const created = await service.create({
      recipientName: '李四',
      phone: '13900001111',
      line1: '南京路 2 号',
      city: '上海',
      countryCode: 'cn',
      isDefault: false,
    });
    expect(created.id).toBe('addr-2');
    expect(service.getState().items.map((address) => address.id)).toEqual(['addr-1', 'addr-2']);
    expect(service.pickDefault()?.id).toBe('addr-1');
    const postReq = ctx.server.requests('POST', '/api/v1/customers/me/addresses')[0];
    expect(postReq?.body).toEqual({
      recipient_name: '李四',
      phone: '13900001111',
      line1: '南京路 2 号',
      city: '上海',
      country_code: 'CN',
      is_default: false,
    });
    expect(postReq?.headers['idempotency-key']).toBe('address-key-000001');
    expect(postReq?.headers.authorization).toBe('Bearer access-token-1');
  });

  test('addresses updateAddress 与 setDefault 以完整 AddressInput 提交 PATCH', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    const addr1 = makeAddress();
    const addr2 = makeAddress({ id: 'addr-2', recipient_name: '李四', phone: '13900001111', is_default: false });
    ctx.server.handle('GET', '/api/v1/customers/me/addresses', () => ({ status: 200, body: { items: [addr1, addr2] } }));
    ctx.server.handle('PATCH', '/api/v1/customers/me/addresses/addr-2', (req) => ({
      status: 200,
      body: { ...addr2, ...(req.body as AddressInput) },
    }));
    const service = createAddressService({ client: ctx.client, generateIdempotencyKey: sequentialKeys('address-key-') });
    await service.load();
    const updated = await service.update('addr-2', {
      recipientName: ' 李四四 ',
      phone: '13900001111',
      line1: '南京路 2 号',
      city: '上海',
      countryCode: 'cn',
      isDefault: true,
    });
    expect(updated.recipient_name).toBe('李四四');
    const patchReqs = ctx.server.requests('PATCH', '/api/v1/customers/me/addresses/addr-2');
    expect(patchReqs[0]?.body).toEqual({
      recipient_name: '李四四',
      phone: '13900001111',
      line1: '南京路 2 号',
      city: '上海',
      country_code: 'CN',
      is_default: true,
    });
    // 设为默认后地址簿中只保留一个默认地址
    expect(service.getState().items.filter((address) => address.is_default).map((address) => address.id)).toEqual(['addr-2']);

    const defaulted = await service.setDefault({ ...updated, is_default: false });
    expect(defaulted.is_default).toBe(true);
    const setDefaultReq = ctx.server.requests('PATCH', '/api/v1/customers/me/addresses/addr-2')[1];
    const body = setDefaultReq?.body as Record<string, unknown>;
    expect(body).toMatchObject({ recipient_name: '李四四', country_code: 'CN', is_default: true });
    expect(body.id).toBeUndefined();
    expect(body.created_at).toBeUndefined();
    expect(setDefaultReq?.headers['idempotency-key']).toBe('address-key-000002');
  });

  test('addresses deleteAddress 发送 DELETE 并从状态移除地址', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    const addr1 = makeAddress();
    const addr2 = makeAddress({ id: 'addr-2', recipient_name: '李四', is_default: false });
    ctx.server.handle('GET', '/api/v1/customers/me/addresses', () => ({ status: 200, body: { items: [addr1, addr2] } }));
    ctx.server.handle('DELETE', '/api/v1/customers/me/addresses/addr-1', () => ({ status: 204 }));
    const service = createAddressService({ client: ctx.client });
    await service.load();
    await service.remove('addr-1');
    expect(service.getState().items.map((address) => address.id)).toEqual(['addr-2']);
    expect(service.getState().saving).toBe(false);
    const del = ctx.server.requests('DELETE', '/api/v1/customers/me/addresses/addr-1')[0];
    expect(del?.method).toBe('DELETE');
    expect(typeof del?.headers['idempotency-key']).toBe('string');
  });

  test('addresses validateAddressInput 校验必填字段、国家代码与手机号并规范化空白', () => {
    const empty = validateAddressInput({ recipientName: '  ', line1: '', city: '', countryCode: '' });
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors.recipientName).toBe('请输入收货人姓名');
      expect(empty.errors.line1).toBe('请输入详细地址');
      expect(empty.errors.city).toBe('请输入城市');
      expect(empty.errors.countryCode).toBe('请输入国家/地区代码');
    }
    const bad = validateAddressInput({ recipientName: '张三', phone: 'abc', line1: 'x', city: 'y', countryCode: 'china' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors.phone).toBe('手机号格式不正确');
      expect(bad.errors.countryCode).toBe('国家/地区代码必须为 2 位字母（ISO 3166-1 alpha-2）');
    }
    const longName = validateAddressInput({ recipientName: 'x'.repeat(101), line1: 'a', city: 'b', countryCode: 'CN' });
    expect(longName.ok).toBe(false);
    if (!longName.ok) expect(longName.errors.recipientName).toBe('收货人姓名不能超过 100 个字符');

    const good = validateAddressInput({
      recipientName: ' 张三 ',
      phone: ' 13812345678 ',
      line1: ' 人民路 1 号 ',
      line2: '   ',
      city: '上海',
      province: '',
      postalCode: '',
      countryCode: 'cn',
      isDefault: true,
    });
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.value).toEqual({
        recipient_name: '张三',
        phone: '13812345678',
        line1: '人民路 1 号',
        city: '上海',
        country_code: 'CN',
        is_default: true,
      });
    }
  });

  test('addresses addressReducer 维护唯一默认地址且 pickDefaultAddress 优先默认地址', () => {
    let state = createInitialAddressState();
    const a1 = makeAddress({ id: 'a1', is_default: true });
    const a2 = makeAddress({ id: 'a2', is_default: false });
    state = addressReducer(state, { type: 'LOAD_SUCCESS', items: [a1, a2] });
    expect(state.status).toBe('ready');
    expect(state.items).toHaveLength(2);

    // 新建默认地址会取消其它默认地址
    state = addressReducer(state, { type: 'ADDRESS_CREATED', address: { ...a2, is_default: true } });
    expect(state.items.filter((address) => address.is_default).map((address) => address.id)).toEqual(['a2']);
    state = addressReducer(state, { type: 'ADDRESS_DELETED', id: 'a1' });
    expect(state.items.map((address) => address.id)).toEqual(['a2']);
    state = addressReducer(state, { type: 'SAVE_ERROR', message: '保存失败' });
    expect(state.error).toBe('保存失败');

    expect(pickDefaultAddress(null)).toBeNull();
    expect(pickDefaultAddress([])).toBeNull();
    expect(pickDefaultAddress([{ ...a1, is_default: false }, { ...a2, is_default: false }])?.id).toBe('a1');
    expect(pickDefaultAddress([{ ...a1, is_default: false }, { ...a2, is_default: true }])?.id).toBe('a2');
    const sorted = sortAddressesDefaultFirst([
      { ...a1, is_default: false },
      { ...a2, is_default: true },
      { ...a1, id: 'a3', is_default: false },
    ]);
    expect(sorted.map((address) => address.id)).toEqual(['a2', 'a1', 'a3']);

    const input = toAddressInput(makeAddress());
    expect(input).toEqual({
      recipient_name: '张三',
      phone: '13812345678',
      line1: '人民路 1 号',
      line2: '2 单元 301',
      city: '上海',
      province: '上海',
      postal_code: '200000',
      country_code: 'CN',
      is_default: true,
    });
    expect('id' in input).toBe(false);
    expect(toAddressFormInput(makeAddress())).toEqual({
      recipientName: '张三',
      phone: '13812345678',
      line1: '人民路 1 号',
      line2: '2 单元 301',
      city: '上海',
      province: '上海',
      postalCode: '200000',
      countryCode: 'CN',
      isDefault: true,
    });
    expect(formatAddressLine(makeAddress())).toBe('张三 138****5678 · 上海 上海 人民路 1 号 2 单元 301（默认）');
    expect(formatAddressLine(makeAddress({ is_default: false, phone: undefined }))).toBe('张三 · 上海 上海 人民路 1 号 2 单元 301');
  });

  test('addresses 表单校验失败时 createAddress 抛错且不发请求', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    const service = createAddressService({ client: ctx.client });
    await expect(service.create({ recipientName: '张三', line1: '', city: '上海', countryCode: 'CN' })).rejects.toThrow('请输入详细地址');
    expect(ctx.server.calls).toHaveLength(0);
    expect(service.getState().saving).toBe(false);
  });

  test('account getProfile 与 updateProfile 请求 /api/v1/customers/me 并校验字段', async () => {
    const ctx = createTestAuth({ retry: false });
    await loginTestSession(ctx);
    ctx.server.handle('GET', '/api/v1/customers/me', () => ({ status: 200, body: makeCustomer() }));
    ctx.server.handle('PATCH', '/api/v1/customers/me', (req) => ({
      status: 200,
      body: { ...makeCustomer(), ...(req.body as object) },
    }));
    const account = createAccountService(ctx.client);
    const profile = await account.getProfile();
    expect(profile.email).toBe('buyer@example.com');
    const updated = await account.updateProfile({ name: '  新名字  ', phone: ' 13800000000 ', locale: 'en', currency: 'usd' });
    expect(updated.name).toBe('新名字');
    const patch = ctx.server.requests('PATCH', '/api/v1/customers/me')[0];
    expect(patch?.body).toEqual({ name: '新名字', phone: '13800000000', locale: 'en', currency: 'USD' });
    expect(patch?.headers.authorization).toBe('Bearer access-token-1');
    expect(typeof patch?.headers['idempotency-key']).toBe('string');

    await expect(account.updateProfile({ name: '   ' })).rejects.toThrow('姓名不能为空');
    await expect(account.updateProfile({ phone: 'abc' })).rejects.toThrow('手机号格式不正确');
    await expect(account.updateProfile({ currency: 'US' })).rejects.toThrow('币种必须为 3 位 ISO 4217 代码');
    await expect(account.updateProfile({})).rejects.toThrow('没有需要更新的字段');
    expect(ctx.server.requests('PATCH', '/api/v1/customers/me')).toHaveLength(1);
  });
});
