// spec: UC-APP-005
import { describe, expect, test, vi } from 'vitest';
import { ApiError, SdkConfigError } from '@niceshoply/sdk-ts';
import {
  CACHE_INDEX_KEY,
  CACHE_KEY_PREFIX,
  DENIED_CACHE_KINDS,
  OfflineCache,
  OfflineCachePolicyError,
  cacheKeyFor,
  containsSensitiveFields,
  isCacheableKind,
} from '../src/features/offline/cache';
import {
  OfflineBlockedError,
  assertOnlineForTransaction,
  bindRefreshOnReconnect,
  loadWithCache,
} from '../src/features/offline/offlineSync';
import {
  deepLinkToNavigation,
  extractDeepLinkFromNotificationData,
  parseDeepLink,
  type DeepLinkRoute,
} from '../src/platform/deepLink';
import { createDeepLinkRouter } from '../src/features/deepLink/deepLinkRouter';
import { MemoryLinkingAdapter } from '../src/platform/linking';
import { MemoryNetworkMonitor } from '../src/platform/network';
import {
  MemoryPushAdapter,
  NoopPushAdapter,
  UnavailablePushTokenRegistrar,
  registerPushTokenBestEffort,
  type PushTokenRegistrar,
} from '../src/platform/push';
import { createPushService, notificationDataToRoute } from '../src/features/push/pushService';
import {
  SUPPORTED_CURRENCIES,
  languageLabel,
  validateSettingsPreferences,
} from '../src/features/settings/settings';
import {
  COMPLIANCE_UNAVAILABLE_MESSAGES,
  createComplianceService,
  getLegalLinks,
  openLegalPage,
} from '../src/features/settings/compliance';
import { MemoryStorage } from '../src/platform/storage';
import {
  errorCode,
  isRetryableError,
  isUnauthorizedError,
  normalizeError,
} from '../src/api/errors';
import { computeBackoffDelay, withRetry } from '../src/api/retry';
import { redactForLog, redactHeaders } from '../src/api/redact';
import {
  TEST_CONFIG,
  apiErrorBody,
  createFakeClock,
  createRecordingSleep,
  createTestAuth,
  makeCart,
  makeCartItem,
} from './helpers/mockApi';

describe('离线缓存与弱网策略', () => {
  test('OfflineCache 写入可缓存数据并带 TTL 与 source=cache 读取', async () => {
    const storage = new MemoryStorage();
    const cache = new OfflineCache(storage, { defaultTtlMs: 60_000 });
    const entry = await cache.write('product-list', 'page-1', { items: [{ id: 'prod-1' }] }, { now: 1000 });
    expect(entry).toMatchObject({ kind: 'product-list', key: 'page-1', storedAt: 1000, expiresAt: 61_000, source: 'cache' });
    const storageKey = `${CACHE_KEY_PREFIX}product-list:page-1`;
    expect(storage.keys()).toContain(storageKey);
    expect(storage.keys()).toContain(CACHE_INDEX_KEY);

    const read = await cache.read<{ items: Array<{ id: string }> }>('product-list', 'page-1', 5000);
    expect(read).not.toBeNull();
    expect(read?.data).toEqual({ items: [{ id: 'prod-1' }] });
    expect(read?.source).toBe('cache');
    expect(read?.expiresAt).toBe(61_000);

    // 自定义 TTL 覆盖默认值；clear 清空所有缓存条目与索引
    const shortEntry = await cache.write('product-detail', 'prod-1', { id: 'prod-1' }, { now: 1000, ttlMs: 1000 });
    expect(shortEntry.expiresAt).toBe(2000);
    await cache.clear();
    expect(storage.keys()).not.toContain(storageKey);
    expect(await cache.read('product-list', 'page-1', 5000)).toBeNull();
    expect(await storage.getItem(CACHE_INDEX_KEY)).toBeNull();
  });

  test('OfflineCache 过期条目返回 null 并清理存储', async () => {
    const storage = new MemoryStorage();
    const cache = new OfflineCache(storage);
    await cache.write('product-detail', 'prod-1', { id: 'prod-1' }, { now: 1000, ttlMs: 5000 });
    const storageKey = `${CACHE_KEY_PREFIX}product-detail:prod-1`;
    expect(await cache.read('product-detail', 'prod-1', 5999)).not.toBeNull();
    expect(await cache.read('product-detail', 'prod-1', 6000)).toBeNull();
    expect(await storage.getItem(storageKey)).toBeNull();
    expect(storage.keys()).not.toContain(storageKey);

    // 损坏的 JSON 条目被清理并返回 null
    await storage.setItem(`${CACHE_KEY_PREFIX}product-detail:corrupt`, '{not-json');
    expect(await cache.read('product-detail', 'corrupt', 1000)).toBeNull();
    expect(await storage.getItem(`${CACHE_KEY_PREFIX}product-detail:corrupt`)).toBeNull();

    // TTL 必须大于 0
    await expect(cache.write('product-detail', 'bad-ttl', { id: 'x' }, { ttlMs: 0 })).rejects.toThrow(RangeError);
    await expect(cache.write('product-detail', '', { id: 'x' })).rejects.toThrow(OfflineCachePolicyError);
  });

  test('OfflineCache 拒绝交易类类型与含敏感字段的数据', async () => {
    const storage = new MemoryStorage();
    const cache = new OfflineCache(storage);
    for (const kind of DENIED_CACHE_KINDS) {
      await expect(cache.write(kind, 'k', { ok: true })).rejects.toThrow(OfflineCachePolicyError);
      await expect(cache.write(kind, 'k', { ok: true })).rejects.toThrow('离线缓存策略拒绝缓存');
      expect(await cache.read(kind, 'k', 1000)).toBeNull();
    }
    await expect(cache.write('product-detail', 'k', { nested: { access_token: 'secret-value' } })).rejects.toThrow(
      '敏感字段',
    );
    await expect(cache.write('orders', 'k', [{ id: 'order-1', refresh_token: 'r' }])).rejects.toThrow(OfflineCachePolicyError);
    expect(storage.keys()).toHaveLength(0);

    expect(isCacheableKind('product-detail')).toBe(true);
    expect(isCacheableKind('orders')).toBe(true);
    expect(isCacheableKind('cart')).toBe(false);
    expect(isCacheableKind('checkout-quote')).toBe(false);
    expect(containsSensitiveFields({ a: [{ card_number: '4111' }] })).toBe(true);
    expect(containsSensitiveFields({ password: 'p' })).toBe(true);
    expect(containsSensitiveFields({ items: [{ id: 'prod-1', name: 'T 恤' }] })).toBe(false);
    await expect(cache.write('product-detail', 'ok', { items: [{ id: 'prod-1', name: 'T 恤' }] })).resolves.toMatchObject({
      source: 'cache',
    });
    expect(cacheKeyFor({ collection: 'tees', cursor: undefined, sort: 'newest', limit: 20 })).toBe('collection=tees&limit=20&sort=newest');
  });

  test('loadWithCache 在线成功写缓存并在网络失败时回退到缓存', async () => {
    const storage = new MemoryStorage();
    const cache = new OfflineCache(storage, { defaultTtlMs: 60_000 });
    const online = new MemoryNetworkMonitor('online');
    let nowValue = 1000;
    const now = (): number => nowValue;
    let fetcherCalls = 0;
    const onlineResult = await loadWithCache({
      cache,
      kind: 'product-detail',
      key: 'prod-1',
      network: online,
      now,
      fetcher: async () => {
        fetcherCalls += 1;
        return { id: 'prod-1', name: 'T 恤' };
      },
    });
    expect(onlineResult).toEqual({ data: { id: 'prod-1', name: 'T 恤' }, source: 'network', stale: false });
    expect(fetcherCalls).toBe(1);
    const cachedEntry = await cache.read('product-detail', 'prod-1', 1000);
    expect(cachedEntry?.data).toEqual({ id: 'prod-1', name: 'T 恤' });

    // 可重试网络错误 → 回退到未过期缓存
    nowValue = 5000;
    const fallback = await loadWithCache({
      cache,
      kind: 'product-detail',
      key: 'prod-1',
      network: online,
      now,
      fetcher: async () => {
        throw new TypeError('Network request failed');
      },
    });
    expect(fallback).toEqual({ data: { id: 'prod-1', name: 'T 恤' }, source: 'cache', stale: true });

    // 不可重试错误（404）不回退缓存，直接抛出
    await expect(
      loadWithCache({
        cache,
        kind: 'product-detail',
        key: 'prod-1',
        network: online,
        now,
        fetcher: async () => {
          throw new ApiError(404, 'NOT_FOUND', 'gone');
        },
      }),
    ).rejects.toMatchObject({ status: 404 });

    // 网络失败且没有缓存 → 抛出原错误
    await expect(
      loadWithCache({
        cache,
        kind: 'product-detail',
        key: 'prod-2',
        network: online,
        now,
        fetcher: async () => {
          throw new TypeError('Network request failed');
        },
      }),
    ).rejects.toThrow('Network request failed');

    // 缓存过期后不再回退
    nowValue = 61_000;
    await expect(
      loadWithCache({
        cache,
        kind: 'product-detail',
        key: 'prod-1',
        network: online,
        now,
        fetcher: async () => {
          throw new TypeError('Network request failed');
        },
      }),
    ).rejects.toThrow('Network request failed');
  });

  test('loadWithCache 离线时只读缓存且未命中时抛出 OfflineBlockedError 不请求网络', async () => {
    const storage = new MemoryStorage();
    const cache = new OfflineCache(storage);
    await cache.write('orders', 'all', [{ id: 'order-1' }], { now: 1000, ttlMs: 5000 });
    const offline = new MemoryNetworkMonitor('offline');
    const fetcher = vi.fn(async () => [{ id: 'fresh' }]);
    const cached = await loadWithCache({ cache, kind: 'orders', key: 'all', network: offline, now: () => 3000, fetcher });
    expect(cached).toEqual({ data: [{ id: 'order-1' }], source: 'cache', stale: true });
    expect(fetcher).not.toHaveBeenCalled();

    await expect(
      loadWithCache({ cache, kind: 'orders', key: 'other', network: offline, now: () => 3000, fetcher }),
    ).rejects.toBeInstanceOf(OfflineBlockedError);
    await expect(
      loadWithCache({ cache, kind: 'orders', key: 'all', network: offline, now: () => 6000, fetcher }),
    ).rejects.toThrow('当前处于离线状态，且没有可用的缓存数据');
    expect(fetcher).not.toHaveBeenCalled();
  });

  test('assertOnlineForTransaction 离线时抛出 OfflineBlockedError 并带上操作名称', () => {
    expect(() => assertOnlineForTransaction(new MemoryNetworkMonitor('online'))).not.toThrow();
    expect(() => assertOnlineForTransaction(new MemoryNetworkMonitor('offline'))).toThrow(OfflineBlockedError);
    expect(() => assertOnlineForTransaction(new MemoryNetworkMonitor('offline'), '提交订单')).toThrow(
      '当前网络不可用，暂不能提交订单（请联网后重试）',
    );
    let caught: unknown;
    try {
      assertOnlineForTransaction(new MemoryNetworkMonitor('offline'));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OfflineBlockedError);
    expect((caught as Error).message).toBe('当前网络不可用，暂不能提交订单或支付（请联网后重试）');
  });

  test('bindRefreshOnReconnect 仅在离线恢复在线时触发刷新', async () => {
    const monitor = new MemoryNetworkMonitor('online');
    const refresh = vi.fn();
    const unsubscribe = bindRefreshOnReconnect(monitor, refresh);
    monitor.setStatus('offline');
    expect(refresh).not.toHaveBeenCalled();
    monitor.setStatus('online');
    expect(refresh).toHaveBeenCalledTimes(1);
    monitor.setStatus('online');
    expect(refresh).toHaveBeenCalledTimes(1);
    monitor.setStatus('offline');
    monitor.setStatus('online');
    expect(refresh).toHaveBeenCalledTimes(2);
    unsubscribe();
    monitor.setStatus('offline');
    monitor.setStatus('online');
    expect(refresh).toHaveBeenCalledTimes(2);

    // 以离线状态开始监听：恢复在线时同样触发刷新
    const monitorStartingOffline = new MemoryNetworkMonitor('offline');
    const refreshFromOffline = vi.fn();
    bindRefreshOnReconnect(monitorStartingOffline, refreshFromOffline);
    monitorStartingOffline.setStatus('online');
    expect(refreshFromOffline).toHaveBeenCalledTimes(1);

    // 刷新回调异步失败不会向外抛出
    const monitor2 = new MemoryNetworkMonitor('offline');
    const unsubscribe2 = bindRefreshOnReconnect(monitor2, async () => {
      throw new Error('refresh fail');
    });
    expect(() => monitor2.setStatus('online')).not.toThrow();
    await Promise.resolve();
    unsubscribe2();
  });
});

describe('弱网重试与错误归一', () => {
  test('withRetry 对网络错误、429 与 5xx 按指数退避重试且不超过最大次数', async () => {
    const sleeps: number[] = [];
    const retryEvents: number[] = [];
    const policy = { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000, jitterRatio: 0 };
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new TypeError('Network request failed');
        if (calls === 2) throw new ApiError(429, 'RATE_LIMITED', 'slow down');
        return 'done';
      },
      {
        policy,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
        random: () => 0,
        onRetry: (info) => retryEvents.push(info.attempt),
      },
    );
    expect(result).toBe('done');
    expect(calls).toBe(3);
    expect(sleeps).toEqual([100, 200]);
    expect(retryEvents).toEqual([1, 2]);

    // 重试耗尽后抛出最后一次错误
    const exhaustedSleeps: number[] = [];
    let failCalls = 0;
    await expect(
      withRetry(
        async () => {
          failCalls += 1;
          throw new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'down');
        },
        {
          policy,
          sleep: async (ms) => {
            exhaustedSleeps.push(ms);
          },
          random: () => 0,
        },
      ),
    ).rejects.toMatchObject({ status: 503 });
    expect(failCalls).toBe(3);
    expect(exhaustedSleeps).toEqual([100, 200]);

    // 4xx 非可重试错误只尝试一次
    let badCalls = 0;
    const noSleeps: number[] = [];
    await expect(
      withRetry(
        async () => {
          badCalls += 1;
          throw new ApiError(400, 'VALIDATION_FAILED', 'bad');
        },
        {
          policy,
          sleep: async (ms) => {
            noSleeps.push(ms);
          },
        },
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(badCalls).toBe(1);
    expect(noSleeps).toEqual([]);

    // 已取消的信号不再继续重试
    const controller = new AbortController();
    controller.abort();
    let abortedCalls = 0;
    await expect(
      withRetry(
        async () => {
          abortedCalls += 1;
          throw new TypeError('Network request failed');
        },
        { policy, signal: controller.signal, sleep: async () => undefined },
      ),
    ).rejects.toThrow('Network request failed');
    expect(abortedCalls).toBe(1);
  });

  test('computeBackoffDelay 按指数增长并受上限与抖动约束', () => {
    const policy = { maxAttempts: 5, baseDelayMs: 300, maxDelayMs: 1000, jitterRatio: 0.2 };
    expect(computeBackoffDelay(1, policy, () => 0)).toBe(300);
    expect(computeBackoffDelay(2, policy, () => 0)).toBe(600);
    expect(computeBackoffDelay(3, policy, () => 0)).toBe(1000);
    expect(computeBackoffDelay(4, policy, () => 0)).toBe(1000);
    expect(computeBackoffDelay(1, policy, () => 1)).toBe(360);
    expect(computeBackoffDelay(2, policy, () => 1)).toBe(720);
    expect(computeBackoffDelay(3, policy, () => 1)).toBe(1000);
    expect(computeBackoffDelay(1, policy, () => 0.5)).toBe(330);
    expect(computeBackoffDelay(0, policy, () => 0)).toBe(300);
    expect(computeBackoffDelay(1, policy, () => 2)).toBe(360);
    expect(computeBackoffDelay(1, { maxAttempts: 3, baseDelayMs: 300, maxDelayMs: 5000 }, () => 0)).toBe(300);
  });

  test('normalizeError 映射契约错误码、网络错误、超时与取消', () => {
    const notFound = normalizeError(new ApiError(404, 'NOT_FOUND', 'not found', undefined, 'req-404'));
    expect(notFound).toEqual({
      category: 'not_found',
      status: 404,
      code: 'NOT_FOUND',
      message: '请求的内容不存在或已下架',
      retryable: false,
      requestId: 'req-404',
    });
    const upstream = normalizeError(new ApiError(503, 'UPSTREAM_UNAVAILABLE', 'down'));
    expect(upstream.category).toBe('server');
    expect(upstream.retryable).toBe(true);
    expect(upstream.message).toBe('支付或外部服务暂时不可用，请稍后重试');
    const validation = normalizeError(
      new ApiError(400, 'VALIDATION_FAILED', 'bad', [{ field: 'email', reason: 'invalid' }]),
    );
    expect(validation.category).toBe('validation');
    expect(validation.retryable).toBe(false);
    expect(validation.message).toBe('提交的信息校验未通过，请检查后重试（字段问题：email（invalid））');
    const conflict = normalizeError(new ApiError(409, 'CONFLICT_STATE', 'conflict'));
    expect(conflict.category).toBe('conflict');
    expect(conflict.message).toBe('当前状态不支持该操作，请刷新后重试');
    const priceChanged = normalizeError(new ApiError(409, 'PRICE_CHANGED', 'changed'));
    expect(priceChanged.message).toBe('价格已变化，请重新确认结算金额');
    expect(priceChanged.retryable).toBe(false);
    const plain = normalizeError(new ApiError(418, 'SOMETHING_NEW', 'teapot'));
    expect(plain.message).toBe('请求未能完成，请检查后重试');

    const network = normalizeError(new TypeError('Network request failed'));
    expect(network).toMatchObject({ category: 'network', message: '网络连接失败，请检查网络后重试', retryable: true });
    const timeout = new Error('timed out');
    timeout.name = 'TimeoutError';
    expect(normalizeError(timeout)).toMatchObject({
      category: 'timeout',
      message: '请求超时，请检查网络后重试',
      retryable: true,
    });
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(normalizeError(abort)).toMatchObject({ category: 'cancelled', message: '请求已取消', retryable: false });
    expect(normalizeError(new SdkConfigError('bad config'))).toEqual({
      category: 'config',
      message: '应用配置有误，请稍后重试或联系客服',
      retryable: false,
    });
    expect(normalizeError(new Error('自定义错误'))).toMatchObject({ category: 'unknown', message: '自定义错误', retryable: false });
    expect(normalizeError('boom')).toEqual({ category: 'unknown', message: '发生未知错误，请稍后重试', retryable: false });

    expect(isRetryableError(new ApiError(429, 'RATE_LIMITED', 'slow'))).toBe(true);
    expect(isRetryableError(new ApiError(400, 'VALIDATION_FAILED', 'bad'))).toBe(false);
    expect(isUnauthorizedError(new ApiError(401, 'AUTH_TOKEN_EXPIRED', 'expired'))).toBe(true);
    expect(isUnauthorizedError(new ApiError(403, 'AUTH_FORBIDDEN', 'no'))).toBe(false);
    expect(errorCode(new ApiError(500, 'INTERNAL_ERROR', 'x'))).toBe('INTERNAL_ERROR');
    expect(errorCode(new Error('x'))).toBeUndefined();
  });

  test('AppClient 读请求对网络错误与 5xx 自动重试且 4xx 不重试', async () => {
    const clock = createFakeClock();
    const { sleep, delays } = createRecordingSleep(clock);
    const ctx = createTestAuth({ sleep, random: () => 0 });
    let calls = 0;
    ctx.server.handle('GET', '/api/v1/catalog/products', () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Network request failed');
      if (calls === 2) return { status: 503, body: apiErrorBody(503, 'UPSTREAM_UNAVAILABLE', 'busy') };
      return { status: 200, body: { items: [], next_cursor: null } };
    });
    const response = await ctx.client.listProducts();
    expect(response.items).toEqual([]);
    expect(calls).toBe(3);
    expect(delays).toEqual([300, 600]);
    const reqs = ctx.server.requests('GET', '/api/v1/catalog/products');
    expect(reqs).toHaveLength(3);
    expect(reqs[0]?.headers['idempotency-key']).toBeUndefined();

    ctx.server.handle('GET', '/api/v1/catalog/products/missing', () => ({
      status: 404,
      body: apiErrorBody(404, 'NOT_FOUND', 'not found'),
    }));
    await expect(ctx.client.getProduct('missing')).rejects.toMatchObject({ status: 404 });
    expect(ctx.server.requests('GET', '/api/v1/catalog/products/missing')).toHaveLength(1);
    expect(delays).toEqual([300, 600]);
  });

  test('AppClient 写请求重试复用同一个显式 Idempotency-Key 且 4xx 不重试', async () => {
    const clock = createFakeClock();
    const { sleep, delays } = createRecordingSleep(clock);
    const ctx = createTestAuth({
      sleep,
      random: () => 0,
      generateIdempotencyKey: () => 'client-generated-key-0001',
    });
    let calls = 0;
    ctx.server.handle('POST', '/api/v1/cart/items', () => {
      calls += 1;
      if (calls === 1) throw new TypeError('Network request failed');
      if (calls === 2) return { status: 503, body: apiErrorBody(503, 'UPSTREAM_UNAVAILABLE', 'busy') };
      return { status: 201, body: makeCart({ items: [makeCartItem()] }) };
    });
    const cart = await ctx.client.addCartItem({ sku_id: 'sku-black-m', quantity: 1 });
    expect(cart.items).toHaveLength(1);
    const reqs = ctx.server.requests('POST', '/api/v1/cart/items');
    expect(reqs).toHaveLength(3);
    expect(reqs.map((req) => req.headers['idempotency-key'])).toEqual([
      'client-generated-key-0001',
      'client-generated-key-0001',
      'client-generated-key-0001',
    ]);
    expect(delays).toEqual([300, 600]);

    // 显式幂等键在重试之间保持不变
    let patchCalls = 0;
    ctx.server.handle('PATCH', '/api/v1/cart/items/item-1', () => {
      patchCalls += 1;
      if (patchCalls === 1) throw new TypeError('Network request failed');
      return { status: 200, body: makeCart({ items: [makeCartItem({ quantity: 2 })] }) };
    });
    await ctx.client.updateCartItem('item-1', { quantity: 2 }, { idempotencyKey: 'explicit-key-00000001' });
    const patchReqs = ctx.server.requests('PATCH', '/api/v1/cart/items/item-1');
    expect(patchReqs).toHaveLength(2);
    expect(patchReqs[0]?.headers['idempotency-key']).toBe('explicit-key-00000001');
    expect(patchReqs[1]?.headers['idempotency-key']).toBe('explicit-key-00000001');

    // 4xx 业务错误不重试
    ctx.server.handle('POST', '/api/v1/orders/order-1/cancel', () => ({
      status: 409,
      body: apiErrorBody(409, 'CONFLICT_STATE', 'conflict'),
    }));
    await expect(
      ctx.client.cancelOrder('order-1', undefined, { idempotencyKey: 'explicit-key-00000002' }),
    ).rejects.toMatchObject({ status: 409 });
    expect(ctx.server.requests('POST', '/api/v1/orders/order-1/cancel')).toHaveLength(1);

    // 非法幂等键在发请求前即被拒绝
    const callsBefore = ctx.server.calls.length;
    await expect(
      ctx.client.addCartItem({ sku_id: 'sku-black-m', quantity: 1 }, { idempotencyKey: 'short' }),
    ).rejects.toThrow('幂等键不符合契约要求');
    expect(ctx.server.calls.length).toBe(callsBefore);
  });
});

describe('深链与推送路由', () => {
  test('parseDeepLink 解析自定义 scheme 路由', () => {
    expect(parseDeepLink('niceshoply://products/prod-123')).toEqual({
      ok: true,
      route: { name: 'product', productId: 'prod-123' },
      source: 'scheme',
    });
    expect(parseDeepLink('niceshoply://orders/order-1')).toEqual({
      ok: true,
      route: { name: 'order', orderId: 'order-1' },
      source: 'scheme',
    });
    expect(parseDeepLink('niceshoply://orders')).toEqual({ ok: true, route: { name: 'orders' }, source: 'scheme' });
    expect(parseDeepLink('niceshoply://cart')).toEqual({ ok: true, route: { name: 'cart' }, source: 'scheme' });
    expect(parseDeepLink('niceshoply://home')).toEqual({ ok: true, route: { name: 'home' }, source: 'scheme' });
    expect(parseDeepLink('niceshoply://search?q=%E8%B7%91%E9%9E%8B')).toEqual({
      ok: true,
      route: { name: 'search', query: '跑鞋' },
      source: 'scheme',
    });
    const search = parseDeepLink('niceshoply://search?query=hello%20world');
    expect(search.ok && search.route.name === 'search' ? search.route.query : null).toBe('hello world');

    const product = parseDeepLink('niceshoply://products/prod-123');
    expect(product.ok && deepLinkToNavigation(product.route)).toEqual({ screen: 'ProductDetail', params: { productId: 'prod-123' } });
    const order = parseDeepLink('niceshoply://orders/order-1');
    expect(order.ok && deepLinkToNavigation(order.route)).toEqual({ screen: 'OrderDetail', params: { orderId: 'order-1' } });
    expect(deepLinkToNavigation({ name: 'orders' })).toEqual({ screen: 'Orders', params: {} });
    expect(deepLinkToNavigation({ name: 'cart' })).toEqual({ screen: 'Cart', params: {} });
    expect(deepLinkToNavigation({ name: 'search', query: '跑鞋' })).toEqual({ screen: 'Search', params: { query: '跑鞋' } });
    expect(deepLinkToNavigation({ name: 'home' })).toEqual({ screen: 'Home', params: {} });
  });

  test('parseDeepLink 仅接受受信任域名的 https 通用链接', () => {
    const options = { universalHost: 'shop.niceshoply.example' };
    expect(parseDeepLink('https://shop.niceshoply.example/products/prod-1', options)).toEqual({
      ok: true,
      route: { name: 'product', productId: 'prod-1' },
      source: 'universal',
    });
    expect(parseDeepLink('https://shop.niceshoply.example/orders/order-1', options)).toEqual({
      ok: true,
      route: { name: 'order', orderId: 'order-1' },
      source: 'universal',
    });
    expect(parseDeepLink('https://SHOP.niceshoply.example/', options)).toEqual({
      ok: true,
      route: { name: 'home' },
      source: 'universal',
    });
    expect(parseDeepLink('https://shop.niceshoply.example/products/prod-1')).toEqual({ ok: false, reason: 'untrusted_host' });
    expect(parseDeepLink('https://evil.example/products/prod-1', options)).toEqual({ ok: false, reason: 'untrusted_host' });
    expect(parseDeepLink('https://shop.niceshoply.example:8443/products/prod-1', options)).toEqual({
      ok: false,
      reason: 'untrusted_host',
    });
    expect(parseDeepLink('https://user@shop.niceshoply.example/products/prod-1', options)).toEqual({
      ok: false,
      reason: 'invalid_url',
    });
  });

  test('parseDeepLink 安全拒绝未知、非法与不安全 URL', () => {
    expect(parseDeepLink('http://shop.niceshoply.example/products/1', { universalHost: 'shop.niceshoply.example' })).toEqual({
      ok: false,
      reason: 'insecure_url',
    });
    expect(parseDeepLink('http://shop.niceshoply.example/products/1')).toEqual({ ok: false, reason: 'insecure_url' });
    expect(parseDeepLink('ftp://shop.niceshoply.example/products/1')).toEqual({ ok: false, reason: 'unsupported_scheme' });
    expect(parseDeepLink('javascript:alert(1)')).toEqual({ ok: false, reason: 'unsupported_scheme' });
    expect(parseDeepLink('not a url')).toEqual({ ok: false, reason: 'invalid_url' });
    expect(parseDeepLink('')).toEqual({ ok: false, reason: 'invalid_url' });
    expect(parseDeepLink(null as unknown as string)).toEqual({ ok: false, reason: 'invalid_url' });
    expect(parseDeepLink('niceshoply://unknown/route')).toEqual({ ok: false, reason: 'unknown_route' });
    expect(parseDeepLink('niceshoply://products')).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://products/a/b')).toEqual({ ok: false, reason: 'unknown_route' });
    expect(parseDeepLink('niceshoply://products/..%2Fetc')).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://products/bad%20id')).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://products/%zz')).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://search')).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://search?q=bad%00value')).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://cart/extra')).toEqual({ ok: false, reason: 'unknown_route' });
    expect(parseDeepLink('niceshoply://home/extra')).toEqual({ ok: false, reason: 'unknown_route' });
    expect(parseDeepLink(`niceshoply://products/${'a'.repeat(129)}`)).toEqual({ ok: false, reason: 'invalid_param' });
    expect(parseDeepLink('niceshoply://user:pass@products/prod-1')).toEqual({ ok: false, reason: 'invalid_url' });

    // 自定义 scheme 时其它 scheme 被拒绝
    expect(parseDeepLink('shopapp://cart', { scheme: 'shopapp' })).toEqual({
      ok: true,
      route: { name: 'cart' },
      source: 'scheme',
    });
    expect(parseDeepLink('SHOPAPP://cart', { scheme: 'shopapp' })).toEqual({
      ok: true,
      route: { name: 'cart' },
      source: 'scheme',
    });
    expect(parseDeepLink('niceshoply://cart', { scheme: 'shopapp' })).toEqual({ ok: false, reason: 'unsupported_scheme' });
  });

  test('deepLinkRouter 处理冷启动与运行期深链并忽略非法 URL', async () => {
    const linking = new MemoryLinkingAdapter({ initialUrl: 'niceshoply://products/prod-1' });
    const routes: DeepLinkRoute[] = [];
    const rejects: string[] = [];
    const router = createDeepLinkRouter({
      linking,
      options: { universalHost: 'shop.example.com' },
      onRoute: (route) => routes.push(route),
      onReject: (_url, reason) => rejects.push(reason),
    });
    const unsubscribe = await router.start();
    expect(routes).toEqual([{ name: 'product', productId: 'prod-1' }]);

    expect(router.handleUrl('niceshoply://orders/order-9')).toBe(true);
    expect(router.handleUrl('niceshoply://evil')).toBe(false);
    expect(router.handleUrl('http://shop.example.com/cart')).toBe(false);
    expect(rejects).toEqual(['unknown_route', 'insecure_url']);

    linking.emitUrl('niceshoply://cart');
    linking.emitUrl('https://evil.example/cart');
    linking.emitUrl('niceshoply://not-a-route');
    linking.emitUrl('niceshoply://search?q=abc');
    expect(routes).toEqual([
      { name: 'product', productId: 'prod-1' },
      { name: 'order', orderId: 'order-9' },
      { name: 'cart' },
      { name: 'search', query: 'abc' },
    ]);
    expect(rejects).toEqual(['unknown_route', 'insecure_url', 'untrusted_host', 'unknown_route']);
    unsubscribe();
    linking.emitUrl('niceshoply://home');
    expect(routes).toHaveLength(4);

    // 路由回调异常被捕获，不影响深链处理返回
    const safeRouter = createDeepLinkRouter({
      linking: new MemoryLinkingAdapter(),
      onRoute: () => {
        throw new Error('boom');
      },
    });
    expect(safeRouter.handleUrl('niceshoply://cart')).toBe(true);
  });

  test('notificationDataToRoute 与 pushService 将通知点击路由为深链', () => {
    expect(extractDeepLinkFromNotificationData({ deepLink: 'niceshoply://orders/order-7' })).toBe('niceshoply://orders/order-7');
    expect(extractDeepLinkFromNotificationData({ data: { deep_link: 'niceshoply://products/prod-1' } })).toBe(
      'niceshoply://products/prod-1',
    );
    expect(extractDeepLinkFromNotificationData({ type: 'promo' })).toBeNull();
    expect(extractDeepLinkFromNotificationData(null)).toBeNull();

    expect(notificationDataToRoute({ deepLink: 'niceshoply://orders/order-7' })).toEqual({ name: 'order', orderId: 'order-7' });
    expect(notificationDataToRoute({ data: { deep_link: 'niceshoply://products/prod-1' } })).toEqual({
      name: 'product',
      productId: 'prod-1',
    });
    expect(notificationDataToRoute({ orderId: 'order-8' })).toEqual({ name: 'order', orderId: 'order-8' });
    expect(notificationDataToRoute({ orderId: 'bad id!' })).toBeNull();
    expect(notificationDataToRoute({ deepLink: 'https://evil.example/x', type: 'promo' })).toBeNull();
    expect(
      notificationDataToRoute(
        { deepLink: 'https://shop.niceshoply.example/orders/order-1' },
        { universalHost: 'shop.niceshoply.example' },
      ),
    ).toEqual({ name: 'order', orderId: 'order-1' });
    expect(notificationDataToRoute({})).toBeNull();
    expect(notificationDataToRoute(null)).toBeNull();

    const adapter = new MemoryPushAdapter();
    const routes: DeepLinkRoute[] = [];
    const service = createPushService({
      adapter,
      registrar: new UnavailablePushTokenRegistrar(),
      platform: 'ios',
      universalHost: 'shop.niceshoply.example',
      onNotificationRoute: (route) => routes.push(route),
    });
    const unsubscribe = service.bindNotificationRouting();
    adapter.emitNotificationOpened({ type: 'order_shipped', orderId: 'order-5' });
    adapter.emitNotificationOpened({ deepLink: 'niceshoply://orders/order-6' });
    adapter.emitNotificationOpened({ deepLink: 'niceshoply://bogus' });
    adapter.emitNotificationOpened({ deepLink: 'https://shop.niceshoply.example/products/prod-2' });
    expect(routes).toEqual([
      { name: 'order', orderId: 'order-5' },
      { name: 'order', orderId: 'order-6' },
      { name: 'product', productId: 'prod-2' },
    ]);
    unsubscribe();
    adapter.emitNotificationOpened({ deepLink: 'niceshoply://cart' });
    expect(routes).toHaveLength(3);
  });

  test('registerPushTokenBestEffort 成功注册并携带平台信息', async () => {
    const registrations: Array<{ token: string; platform: string }> = [];
    const registrar: PushTokenRegistrar = {
      registerPushToken: async (input) => {
        registrations.push(input);
      },
    };
    const granted = new MemoryPushAdapter({ permission: 'granted', token: 'push-token-1' });
    const result = await registerPushTokenBestEffort({ adapter: granted, registrar, platform: 'ios' });
    expect(result).toEqual({ registered: true, token: 'push-token-1' });
    expect(registrations).toEqual([{ token: 'push-token-1', platform: 'ios' }]);

    // 权限未决定时先申请权限，通过后继续获取 token 并注册
    const undetermined = new MemoryPushAdapter({ permission: 'undetermined', token: 'push-token-2' });
    const second = await registerPushTokenBestEffort({ adapter: undetermined, registrar, platform: 'android' });
    expect(second).toEqual({ registered: true, token: 'push-token-2' });
    expect(undetermined.permission).toBe('granted');
    expect(registrations[1]).toEqual({ token: 'push-token-2', platform: 'android' });
  });

  test('registerPushTokenBestEffort 权限拒绝或 token 不可用时返回失败不抛异常', async () => {
    let registrarCalls = 0;
    const registrar: PushTokenRegistrar = {
      registerPushToken: async () => {
        registrarCalls += 1;
      },
    };
    const denied = await registerPushTokenBestEffort({
      adapter: new MemoryPushAdapter({ permission: 'denied', token: 'push-token' }),
      registrar,
      platform: 'ios',
    });
    expect(denied).toEqual({ registered: false, reason: 'permission_denied', message: '未获得通知权限，已跳过推送注册' });

    const noToken = await registerPushTokenBestEffort({
      adapter: new MemoryPushAdapter({ permission: 'granted', token: null }),
      registrar,
      platform: 'ios',
    });
    expect(noToken).toEqual({ registered: false, reason: 'token_unavailable', message: '推送 token 不可用，已跳过推送注册' });

    const permissionBroken = new MemoryPushAdapter({ permission: 'granted', token: 'push-token' });
    permissionBroken.throwOnPermission = true;
    const unsupported = await registerPushTokenBestEffort({ adapter: permissionBroken, registrar, platform: 'ios' });
    expect(unsupported).toEqual({
      registered: false,
      reason: 'unsupported',
      message: '当前设备不支持推送或推送适配不可用（不影响使用）',
    });

    const tokenBroken = new MemoryPushAdapter({ permission: 'granted', token: 'push-token' });
    tokenBroken.throwOnToken = true;
    const tokenFailed = await registerPushTokenBestEffort({ adapter: tokenBroken, registrar, platform: 'ios' });
    expect(tokenFailed).toEqual({ registered: false, reason: 'unsupported', message: '推送 token 获取失败（不影响使用）' });

    const noop = await registerPushTokenBestEffort({ adapter: new NoopPushAdapter(), registrar, platform: 'android' });
    expect(noop).toMatchObject({ registered: false, reason: 'permission_denied' });
    expect(registrarCalls).toBe(0);
  });

  test('registerPushTokenBestEffort 注册接口失败时返回 register_failed 且不抛出', async () => {
    const logs: string[] = [];
    const broken: PushTokenRegistrar = {
      registerPushToken: async () => {
        throw new Error('no endpoint');
      },
    };
    const result = await registerPushTokenBestEffort({
      adapter: new MemoryPushAdapter({ permission: 'granted', token: 'push-token-3' }),
      registrar: broken,
      platform: 'ios',
      logger: (message) => logs.push(message),
    });
    expect(result).toEqual({ registered: false, reason: 'register_failed', message: '推送 token 注册失败（不影响主流程）' });
    expect(logs).toHaveLength(1);

    const unavailable = await registerPushTokenBestEffort({
      adapter: new MemoryPushAdapter({ permission: 'granted', token: 'push-token-4' }),
      registrar: new UnavailablePushTokenRegistrar(),
      platform: 'ios',
    });
    expect(unavailable).toEqual({
      registered: false,
      reason: 'register_failed',
      message: '推送 token 注册失败（不影响主流程）',
    });
  });
});

describe('设置、隐私合规与日志脱敏', () => {
  test('settings validateSettingsPreferences 校验语言与币种偏好', () => {
    expect(validateSettingsPreferences({ locale: 'zh-CN', currency: 'usd' })).toEqual({
      ok: true,
      value: { locale: 'zh-CN', currency: 'USD' },
    });
    expect(validateSettingsPreferences({ locale: ' en ', currency: 'CNY' })).toEqual({
      ok: true,
      value: { locale: 'en', currency: 'CNY' },
    });
    const empty = validateSettingsPreferences({});
    expect(empty).toEqual({
      ok: false,
      errors: { locale: '请选择语言', currency: '请选择币种' },
    });
    const unsupportedLocale = validateSettingsPreferences({ locale: 'fr', currency: 'JPY' });
    expect(unsupportedLocale).toEqual({ ok: false, errors: { locale: '暂不支持该语言' } });
    const unsupportedCurrency = validateSettingsPreferences({ locale: 'zh-CN', currency: 'ABC' });
    expect(unsupportedCurrency).toEqual({ ok: false, errors: { currency: '暂不支持该币种' } });
    const badFormat = validateSettingsPreferences({ locale: 'zh-CN', currency: 'US' });
    expect(badFormat).toEqual({ ok: false, errors: { currency: '币种必须为 3 位 ISO 4217 代码' } });
    expect(validateSettingsPreferences({ locale: 'en', currency: 'USD' }, { allowedCurrencies: ['CNY'] })).toEqual({
      ok: false,
      errors: { currency: '暂不支持该币种' },
    });
    expect(languageLabel('en')).toBe('English');
    expect(languageLabel('zh-CN')).toBe('简体中文');
    expect(languageLabel('fr')).toBe('fr');
    expect(SUPPORTED_CURRENCIES).toContain('CNY');
    expect(SUPPORTED_CURRENCIES).toContain('JPY');
  });

  test('compliance getLegalLinks 与 openLegalPage 仅允许 https 并默认占位不发起请求', async () => {
    const links = getLegalLinks(TEST_CONFIG);
    expect(links).toEqual({
      privacyPolicyUrl: 'https://shop.example.com/privacy-policy',
      termsUrl: 'https://shop.example.com/terms',
      supportUrl: 'https://shop.example.com/support',
    });
    expect(() => getLegalLinks({ ...TEST_CONFIG, privacyPolicyUrl: 'http://shop.example.com/privacy' })).toThrow(
      '隐私政策链接必须为 https 地址',
    );
    expect(() => getLegalLinks({ ...TEST_CONFIG, termsUrl: 'not-a-url' })).toThrow('服务条款链接必须为 https 绝对地址');

    const linking = new MemoryLinkingAdapter();
    await openLegalPage(linking, links.privacyPolicyUrl);
    expect(linking.openedUrls).toEqual(['https://shop.example.com/privacy-policy']);
    await expect(openLegalPage(linking, 'http://shop.example.com/privacy')).rejects.toThrow('页面链接必须为 https 地址');
    await expect(openLegalPage(linking, 'javascript:alert(1)')).rejects.toThrow('页面链接必须为 https 地址');
    expect(linking.openedUrls).toHaveLength(1);

    // 默认合规服务：契约无注销/导出端点时只返回占位结果，不伪造请求
    const service = createComplianceService();
    expect(await service.requestAccountDeletion()).toEqual({
      requestType: 'account_deletion',
      status: 'unavailable',
      message: COMPLIANCE_UNAVAILABLE_MESSAGES.account_deletion,
    });
    expect(await service.requestDataExport()).toEqual({
      requestType: 'data_export',
      status: 'unavailable',
      message: COMPLIANCE_UNAVAILABLE_MESSAGES.data_export,
    });
    // 注入端口后由端口处理并返回已提交
    const calls: string[] = [];
    const withPort = createComplianceService({
      port: {
        requestAccountDeletion: async () => {
          calls.push('delete');
        },
        requestDataExport: async () => {
          calls.push('export');
        },
      },
    });
    expect(await withPort.requestAccountDeletion()).toEqual({
      requestType: 'account_deletion',
      status: 'submitted',
      message: '账号注销申请已提交',
    });
    expect(await withPort.requestDataExport()).toEqual({
      requestType: 'data_export',
      status: 'submitted',
      message: '数据导出申请已提交',
    });
    expect(calls).toEqual(['delete', 'export']);
  });

  test('redactHeaders 与 redactForLog 对令牌等敏感字段脱敏', () => {
    const headers = redactHeaders({
      Authorization: 'Bearer secret-token',
      'Content-Type': 'application/json',
      'X-Api-Secret': 'top-secret',
      Cookie: 'sid=abc',
      'Accept-Language': 'zh-CN',
    });
    expect(headers).toEqual({
      Authorization: '***',
      'Content-Type': 'application/json',
      'X-Api-Secret': '***',
      Cookie: '***',
      'Accept-Language': 'zh-CN',
    });
    expect(redactHeaders(undefined)).toEqual({});

    const input = {
      access_token: 'a-token',
      nested: { refreshToken: 'r-token', password: 'p', name: '张三' },
      list: [{ card_number: '4111111111111111', cvv: '123' }],
      orderId: 'order-1',
    };
    const redacted = redactForLog(input) as Record<string, unknown>;
    expect(redacted.access_token).toBe('***');
    expect(redacted.nested).toEqual({ refreshToken: '***', password: '***', name: '张三' });
    expect(redacted.list).toEqual([{ card_number: '***', cvv: '***' }]);
    expect(redacted.orderId).toBe('order-1');
    // 不修改入参
    expect(input.access_token).toBe('a-token');
    expect(input.nested.password).toBe('p');
    // 超过深度限制的内容被截断
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } };
    const deepRedacted = redactForLog(deep) as { a: { b: { c: { d: { e: { f: { g: unknown } } } } } } };
    expect(deepRedacted.a.b.c.d.e.f.g).toBe('[truncated]');
  });
});
