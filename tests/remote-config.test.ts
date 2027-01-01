// spec: UC-APP-007
import { describe, expect, test } from 'vitest';
import type { FetchLike } from '@niceshoply/sdk-ts';
import type { ClientFlags } from '../src/api/types';
import { createAppRuntime } from '../src/app/runtime';
import {
  resolveAppFeatureFlags,
  resolveCheckoutExperience,
  resolveHomeQuickNav,
  resolveRemoteNotice,
  resolveSearchExperience,
} from '../src/features/remoteConfig/featureFlags';
import {
  createRemoteConfigService,
  type RemoteConfigState,
} from '../src/features/remoteConfig/remoteConfigService';
import {
  CLIENT_VISIBLE_FLAG_KEYS,
  DEFAULT_REMOTE_CONFIG,
  FLAG_KEYS,
  createDefaultRemoteConfig,
  isRemoteFlagEnabled,
  sanitizeFlagsPayload,
  sanitizeRemoteConfig,
} from '../src/platform/remoteConfig';
import {
  TEST_CONFIG,
  apiErrorBody,
  createMockServer,
  createTestAuth,
  jsonResponse,
  loginTestSession,
} from './helpers/mockApi';

const ALL_FLAGS_ON_PAYLOAD = {
  flags: {
    [FLAG_KEYS.storefrontNewNav]: { enabled: true, variant: { layout: 'v2' } },
    [FLAG_KEYS.catalogSearchV2]: { enabled: true },
    [FLAG_KEYS.checkoutExpress]: { enabled: true, variant: null },
  },
};

describe('远程配置 / 公开 feature flags 清洗（UC-APP-007）', () => {
  test('sanitizeFlagsPayload 仅提取客户端可见的已登记 flag 的布尔值并忽略未登记键与 variant', () => {
    const result = sanitizeFlagsPayload({
      flags: {
        [FLAG_KEYS.storefrontNewNav]: { enabled: true, variant: { color: 'red' } },
        [FLAG_KEYS.catalogSearchV2]: { enabled: false },
        [FLAG_KEYS.checkoutExpress]: { enabled: true, variant: null },
        'niceshoply.internal.secret_rollout': { enabled: true },
        'promo.banner-1': { enabled: true },
      },
    });
    expect(result.ok).toBe(true);
    expect(result.rejectedKeys).toEqual([]);
    expect(result.config).toEqual({
      flags: {
        [FLAG_KEYS.storefrontNewNav]: true,
        [FLAG_KEYS.catalogSearchV2]: false,
        [FLAG_KEYS.checkoutExpress]: true,
      },
    });
    expect(result.ignoredKeys).toEqual(['niceshoply.internal.secret_rollout', 'promo.banner-1']);
    // variant 不进入客户端安全配置
    expect(JSON.stringify(result.config)).not.toContain('red');
    expect(CLIENT_VISIBLE_FLAG_KEYS).toEqual([
      'niceshoply.storefront.new_nav',
      'niceshoply.catalog.search_v2',
      'niceshoply.checkout.express',
    ]);
    expect(sanitizeFlagsPayload({ flags: {} })).toMatchObject({ ok: true, config: { flags: {} } });
  });

  test('sanitizeFlagsPayload 拒绝非对象响应、缺失 flags 对象与 enabled 非布尔的项', () => {
    for (const bad of [null, undefined, 'not-object', 42, [], {}, { flags: [] }, { flags: null }, { flags: 'x' }]) {
      const result = sanitizeFlagsPayload(bad);
      expect(result.ok).toBe(false);
      expect(result.config).toEqual({});
      expect(result.errors[0]).toContain('flags 响应必须是包含 flags 对象的 JSON 对象');
    }
    const badEnabled = sanitizeFlagsPayload({ flags: { [FLAG_KEYS.checkoutExpress]: { enabled: 'yes' } } });
    expect(badEnabled.ok).toBe(false);
    expect(badEnabled.config).toEqual({});
    expect(badEnabled.errors).toEqual([`flags.${FLAG_KEYS.checkoutExpress}.enabled 必须为布尔值`]);

    const missingEnabled = sanitizeFlagsPayload({ flags: { [FLAG_KEYS.checkoutExpress]: { variant: { a: 1 } } } });
    expect(missingEnabled.ok).toBe(false);
    expect(missingEnabled.errors).toEqual([`flags.${FLAG_KEYS.checkoutExpress}.enabled 必须为布尔值`]);

    const notObjectEntry = sanitizeFlagsPayload({ flags: { [FLAG_KEYS.catalogSearchV2]: true } });
    expect(notObjectEntry.ok).toBe(false);
    expect(notObjectEntry.errors).toEqual([`flags.${FLAG_KEYS.catalogSearchV2}.enabled 必须为布尔值`]);
  });

  test('sanitizeFlagsPayload 复用白名单清洗：顶层安全敏感字段整体拒绝、未知字段忽略', () => {
    for (const key of ['apiBaseUrl', 'oidcClientId', 'authorizeUrl', 'env', 'deepLinkHost']) {
      const result = sanitizeFlagsPayload({
        flags: { [FLAG_KEYS.checkoutExpress]: { enabled: true } },
        [key]: 'https://evil.example',
      });
      expect(result.ok).toBe(false);
      expect(result.config).toEqual({});
      expect(result.rejectedKeys).toEqual([key]);
      expect(result.errors.join('')).toContain('远程配置包含不允许覆盖的安全敏感字段');
    }
    const secret = sanitizeFlagsPayload({
      flags: { [FLAG_KEYS.checkoutExpress]: { enabled: true } },
      clientSecret: 'leaked-value',
    });
    expect(secret.ok).toBe(false);
    expect(secret.rejectedKeys).toEqual(['clientSecret']);
    expect(secret.errors.join('')).not.toContain('leaked-value');

    const unknown = sanitizeFlagsPayload({
      flags: { [FLAG_KEYS.checkoutExpress]: { enabled: true } },
      extraField: 1,
    });
    expect(unknown.ok).toBe(true);
    expect(unknown.config).toEqual({ flags: { [FLAG_KEYS.checkoutExpress]: true } });
    expect(unknown.ignoredKeys).toEqual(['extraField']);

    // 顶层白名单展示字段（如未来远程配置源同发 maintenance/announcement）仍由 sanitizeRemoteConfig 校验后保留
    const withNotice = sanitizeFlagsPayload({
      flags: { [FLAG_KEYS.storefrontNewNav]: { enabled: true } },
      maintenance: true,
      maintenanceMessage: '今晚 23:00 系统维护',
      announcement: '双十一活动进行中',
    });
    expect(withNotice.ok).toBe(true);
    expect(withNotice.config).toMatchObject({
      maintenance: true,
      maintenanceMessage: '今晚 23:00 系统维护',
      announcement: '双十一活动进行中',
      flags: { [FLAG_KEYS.storefrontNewNav]: true },
    });
    expect(withNotice.config.supportUrl).toBeUndefined();
    // 既有 sanitizeRemoteConfig 行为保持不变
    expect(sanitizeRemoteConfig({ announcement: '正常公告' }).ok).toBe(true);
  });

  test('isRemoteFlagEnabled 与 resolveAppFeatureFlags 默认全部关闭且仅认布尔 true', () => {
    expect(DEFAULT_REMOTE_CONFIG).toEqual(createDefaultRemoteConfig());
    const defaults = createDefaultRemoteConfig();
    expect(defaults).toEqual({
      maintenance: false,
      maintenanceMessage: null,
      announcement: null,
      flags: {},
      supportUrl: null,
      privacyPolicyUrl: null,
      termsUrl: null,
      minSupportedVersion: null,
    });
    expect(isRemoteFlagEnabled(defaults, FLAG_KEYS.checkoutExpress)).toBe(false);
    expect(isRemoteFlagEnabled(null, FLAG_KEYS.storefrontNewNav)).toBe(false);
    expect(isRemoteFlagEnabled(undefined, FLAG_KEYS.catalogSearchV2)).toBe(false);
    expect(isRemoteFlagEnabled({ flags: { [FLAG_KEYS.checkoutExpress]: true } }, FLAG_KEYS.checkoutExpress)).toBe(true);
    expect(
      isRemoteFlagEnabled(
        { flags: { [FLAG_KEYS.checkoutExpress]: 'true' as unknown as boolean } },
        FLAG_KEYS.checkoutExpress,
      ),
    ).toBe(false);

    expect(resolveAppFeatureFlags(defaults)).toEqual({
      storefrontNewNav: false,
      catalogSearchV2: false,
      checkoutExpress: false,
    });
    expect(resolveAppFeatureFlags(undefined)).toEqual({
      storefrontNewNav: false,
      catalogSearchV2: false,
      checkoutExpress: false,
    });
    expect(
      resolveAppFeatureFlags({
        flags: {
          [FLAG_KEYS.storefrontNewNav]: true,
          [FLAG_KEYS.catalogSearchV2]: true,
          [FLAG_KEYS.checkoutExpress]: true,
          'niceshoply.unregistered.flag': true,
        },
      }),
    ).toEqual({ storefrontNewNav: true, catalogSearchV2: true, checkoutExpress: true });
  });

  test('resolveRemoteNotice 优先展示维护提示并回落公告或空', () => {
    expect(resolveRemoteNotice(null)).toBeNull();
    expect(resolveRemoteNotice(undefined)).toBeNull();
    expect(resolveRemoteNotice({ maintenance: false, maintenanceMessage: null, announcement: null })).toBeNull();
    expect(resolveRemoteNotice({ maintenance: false, maintenanceMessage: '忽略', announcement: '双十一活动' })).toEqual({
      tone: 'info',
      text: '双十一活动',
    });
    expect(
      resolveRemoteNotice({ maintenance: true, maintenanceMessage: ' 今晚维护 ', announcement: '双十一活动' }),
    ).toEqual({ tone: 'warning', text: '今晚维护' });
    expect(resolveRemoteNotice({ maintenance: true, maintenanceMessage: null, announcement: 'x' })).toEqual({
      tone: 'warning',
      text: '系统维护中，部分功能可能暂不可用',
    });
    expect(resolveRemoteNotice({ maintenance: true, maintenanceMessage: '   ', announcement: 'x' })).toEqual({
      tone: 'warning',
      text: '系统维护中，部分功能可能暂不可用',
    });
    expect(resolveRemoteNotice({ maintenance: false, maintenanceMessage: null, announcement: '   ' })).toBeNull();
  });

  test('resolveHomeQuickNav 在 storefront.new_nav 关闭时保持经典入口，开启时增加订单查询入口', () => {
    const classic = resolveHomeQuickNav(resolveAppFeatureFlags({ flags: {} }));
    expect(classic.map((entry) => entry.id)).toEqual(['cart', 'orders', 'account', 'settings']);
    expect(classic.map((entry) => entry.testID)).toEqual([
      'home-cart-button',
      'home-orders-button',
      'home-account-button',
      'home-settings-button',
    ]);
    expect(classic.map((entry) => entry.title)).toEqual(['购物车', '我的订单', '登录/我的', '设置']);

    const v2 = resolveHomeQuickNav(resolveAppFeatureFlags({ flags: { [FLAG_KEYS.storefrontNewNav]: true } }));
    expect(v2.map((entry) => entry.id)).toEqual(['cart', 'orders', 'order_lookup', 'account', 'settings']);
    expect(v2).toContainEqual({ id: 'order_lookup', title: '订单查询', testID: 'home-order-lookup-button' });
    // 未开启 storefront.new_nav 时不会出现订单查询入口
    expect(classic.map((entry) => entry.id)).not.toContain('order_lookup');
  });

  test('resolveSearchExperience 与 resolveCheckoutExperience 受 catalog.search_v2 与 checkout.express 控制', () => {
    const off = resolveAppFeatureFlags({ flags: {} });
    expect(resolveSearchExperience(off)).toEqual({ v2SortHint: null });
    expect(resolveCheckoutExperience(off)).toEqual({ autoSelectFirstShipping: false, expressHint: null });

    const searchOnly = resolveAppFeatureFlags({ flags: { [FLAG_KEYS.catalogSearchV2]: true } });
    expect(resolveSearchExperience(searchOnly).v2SortHint).toContain('新版搜索排序');
    expect(resolveCheckoutExperience(searchOnly).autoSelectFirstShipping).toBe(false);

    const expressOnly = resolveAppFeatureFlags({ flags: { [FLAG_KEYS.checkoutExpress]: true } });
    expect(resolveCheckoutExperience(expressOnly).autoSelectFirstShipping).toBe(true);
    expect(resolveCheckoutExperience(expressOnly).expressHint).toContain('快捷支付');
    expect(resolveSearchExperience(expressOnly).v2SortHint).toBeNull();
  });
});

describe('远程配置服务（UC-APP-007）', () => {
  test('createRemoteConfigService 拉取 /api/v1/meta/flags 并清洗为安全配置', async () => {
    const ctx = createTestAuth({
      routes: [
        {
          method: 'GET',
          path: '/api/v1/meta/flags',
          handler: () => ({
            status: 200,
            body: {
              flags: {
                [FLAG_KEYS.storefrontNewNav]: { enabled: true, variant: { layout: 'v2' } },
                [FLAG_KEYS.catalogSearchV2]: { enabled: false },
                [FLAG_KEYS.checkoutExpress]: { enabled: true },
                'niceshoply.unregistered.flag': { enabled: true },
              },
            },
          }),
        },
      ],
    });
    const service = createRemoteConfigService({ client: ctx.client, now: () => 1_234_567 });
    const states: RemoteConfigState[] = [];
    const unsubscribe = service.subscribe((state) => states.push(state));

    expect(service.getState()).toMatchObject({ status: 'idle', error: null, loadedAt: null });
    expect(service.isFlagEnabled(FLAG_KEYS.checkoutExpress)).toBe(false);

    const final = await service.refresh();
    expect(final.status).toBe('ready');
    expect(final.error).toBeNull();
    expect(final.loadedAt).toBe(1_234_567);
    expect(final.config).toEqual({
      ...createDefaultRemoteConfig(),
      flags: {
        [FLAG_KEYS.storefrontNewNav]: true,
        [FLAG_KEYS.catalogSearchV2]: false,
        [FLAG_KEYS.checkoutExpress]: true,
      },
    });
    expect(final.ignoredKeys).toEqual(['niceshoply.unregistered.flag']);
    expect(service.isFlagEnabled(FLAG_KEYS.storefrontNewNav)).toBe(true);
    expect(service.isFlagEnabled(FLAG_KEYS.checkoutExpress)).toBe(true);
    expect(service.isFlagEnabled(FLAG_KEYS.catalogSearchV2)).toBe(false);
    expect(states.map((state) => state.status)).toEqual(['loading', 'ready']);
    expect(service.getState()).toBe(final);

    const calls = ctx.server.requests('GET', '/api/v1/meta/flags');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://localhost:8080/api/v1/meta/flags');
    expect(calls[0]?.bodyText).toBeUndefined();

    unsubscribe();
    await service.refresh();
    expect(states.map((state) => state.status)).toEqual(['loading', 'ready']);
    expect(ctx.server.requests('GET', '/api/v1/meta/flags')).toHaveLength(2);
  });

  test('createRemoteConfigService 在请求失败或响应非法时静默回落默认配置且不抛异常', async () => {
    // 1) 接口 404（非可重试，立即回落）
    const notFound = createTestAuth();
    const service404 = createRemoteConfigService({ client: notFound.client });
    const result404 = await service404.refresh();
    expect(result404.status).toBe('fallback');
    expect(result404.error).toBe('远程配置暂不可用，已使用默认配置');
    expect(result404.config).toEqual(createDefaultRemoteConfig());
    expect(service404.isFlagEnabled(FLAG_KEYS.checkoutExpress)).toBe(false);
    expect(notFound.server.requests('GET', '/api/v1/meta/flags')).toHaveLength(1);

    // 2) 响应非法（enabled 非布尔）→ 整体拒绝并回落默认
    const invalid = createTestAuth({
      routes: [
        {
          method: 'GET',
          path: '/api/v1/meta/flags',
          handler: () => ({
            status: 200,
            body: { flags: { [FLAG_KEYS.checkoutExpress]: { enabled: 'yes' } } },
          }),
        },
      ],
    });
    const serviceInvalid = createRemoteConfigService({ client: invalid.client, now: () => 99 });
    const resultInvalid = await serviceInvalid.refresh();
    expect(resultInvalid.status).toBe('fallback');
    expect(resultInvalid.config.flags).toEqual({});
    expect(resultInvalid.loadedAt).toBeNull();
    expect(resultInvalid.error).toContain('enabled 必须为布尔值');

    // 3) 网络异常（抛错）→ refresh 永不 reject
    const rejecting = createRemoteConfigService({
      client: {
        getFlags: () => Promise.reject(new TypeError('Network request failed')),
      },
      logger: () => {
        throw new Error('logger 异常不影响远程配置');
      },
    });
    await expect(rejecting.refresh()).resolves.toMatchObject({
      status: 'fallback',
      error: '远程配置暂不可用，已使用默认配置',
    });
    expect(rejecting.isFlagEnabled(FLAG_KEYS.storefrontNewNav)).toBe(false);

    // 4) 失败后再次成功刷新可恢复为 ready
    const recover = createTestAuth({
      routes: [
        {
          method: 'GET',
          path: '/api/v1/meta/flags',
          handler: () => ({ status: 200, body: ALL_FLAGS_ON_PAYLOAD }),
        },
      ],
    });
    const serviceRecover = createRemoteConfigService({ client: recover.client });
    expect((await serviceRecover.refresh()).status).toBe('ready');
    expect(serviceRecover.isFlagEnabled(FLAG_KEYS.catalogSearchV2)).toBe(true);
  });

  test('createRemoteConfigService 并发 refresh 复用同一请求并通知每个订阅者', async () => {
    let release: ((value: ClientFlags) => void) | null = null;
    let callCount = 0;
    const service = createRemoteConfigService({
      client: {
        getFlags: () => {
          callCount += 1;
          return new Promise<ClientFlags>((resolve) => {
            release = resolve;
          });
        },
      },
      now: () => 42,
    });
    const seenA: string[] = [];
    const seenB: string[] = [];
    service.subscribe((state) => seenA.push(state.status));
    service.subscribe((state) => seenB.push(state.status));

    const first = service.refresh();
    const second = service.refresh();
    expect(callCount).toBe(1);
    expect(service.getState().status).toBe('loading');
    expect(seenA).toEqual(['loading']);
    expect(seenB).toEqual(['loading']);

    release!({ flags: { [FLAG_KEYS.checkoutExpress]: { enabled: true } } });
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(a.status).toBe('ready');
    expect(a.loadedAt).toBe(42);
    expect(service.isFlagEnabled(FLAG_KEYS.checkoutExpress)).toBe(true);
    expect(seenA).toEqual(['loading', 'ready']);
    expect(seenB).toEqual(['loading', 'ready']);
    expect(callCount).toBe(1);
  });

  test('AppClient.getFlags 以匿名 GET 请求 /api/v1/meta/flags 且 401 不触发会话刷新', async () => {
    const ctx = createTestAuth({
      routes: [
        {
          method: 'GET',
          path: '/api/v1/meta/flags',
          handler: () => ({ status: 200, body: ALL_FLAGS_ON_PAYLOAD }),
        },
      ],
    });
    await loginTestSession(ctx);
    const flags = await ctx.client.getFlags();
    expect(flags).toEqual(ALL_FLAGS_ON_PAYLOAD);
    const okCalls = ctx.server.requests('GET', '/api/v1/meta/flags');
    expect(okCalls).toHaveLength(1);
    // 即使已登录也不附带 Authorization，也不触发令牌刷新
    expect(okCalls[0]?.headers.authorization).toBeUndefined();
    expect(ctx.server.requests('POST', '/api/v1/auth/refresh')).toHaveLength(0);

    const ctx401 = createTestAuth({
      routes: [
        {
          method: 'GET',
          path: '/api/v1/meta/flags',
          handler: () => ({ status: 401, body: apiErrorBody(401, 'AUTH_UNAUTHENTICATED', '未登录') }),
        },
      ],
    });
    await loginTestSession(ctx401);
    await expect(ctx401.client.getFlags()).rejects.toMatchObject({ status: 401 });
    expect(ctx401.server.requests('POST', '/api/v1/auth/refresh')).toHaveLength(0);
    expect(ctx401.sessionManager.getSession()).not.toBeNull();
  });
});

describe('AppRuntime 远程配置接线（UC-APP-007）', () => {
  test('createAppRuntime 启动时不阻塞地拉取公开 flags 并让首页导航与结算快捷支付受 flag 控制', async () => {
    const server = createMockServer([
      {
        method: 'GET',
        path: '/api/v1/meta/flags',
        handler: () => ({ status: 200, body: ALL_FLAGS_ON_PAYLOAD }),
      },
    ]);
    const runtime = createAppRuntime({ config: TEST_CONFIG, platform: { fetch: server.fetch } });
    const stop = await runtime.start();
    // start() 已触发拉取；显式 refresh 复用同一在途请求（并发去重），不会重复请求
    const state = await runtime.remoteConfig.refresh();
    expect(state.status).toBe('ready');
    const flags = resolveAppFeatureFlags(state.config);
    expect(flags).toEqual({ storefrontNewNav: true, catalogSearchV2: true, checkoutExpress: true });
    expect(resolveHomeQuickNav(flags).map((entry) => entry.id)).toContain('order_lookup');
    expect(resolveSearchExperience(flags).v2SortHint).toContain('新版搜索排序');
    expect(resolveCheckoutExperience(flags).autoSelectFirstShipping).toBe(true);
    expect(server.requests('GET', '/api/v1/meta/flags')).toHaveLength(1);
    stop();
  });

  test('createAppRuntime 在 flags 请求未返回时启动不被阻塞，返回后公开 flags 才生效', async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchImpl: FetchLike = async (input) => {
      if (String(input).includes('/api/v1/meta/flags')) {
        await gate;
        return jsonResponse(200, {
          flags: {
            [FLAG_KEYS.storefrontNewNav]: { enabled: true },
            [FLAG_KEYS.checkoutExpress]: { enabled: true },
          },
        });
      }
      return jsonResponse(404, apiErrorBody(404, 'NOT_FOUND', '未匹配到 mock 路由'));
    };
    const runtime = createAppRuntime({ config: TEST_CONFIG, platform: { fetch: fetchImpl } });
    const stop = await runtime.start();
    // 启动已完成，但 flags 仍在途：状态保持 loading，默认关闭
    expect(runtime.remoteConfig.getState().status).toBe('loading');
    expect(runtime.remoteConfig.isFlagEnabled(FLAG_KEYS.storefrontNewNav)).toBe(false);
    expect(resolveHomeQuickNav(resolveAppFeatureFlags(runtime.remoteConfig.getState().config)).map((e) => e.id)).toEqual([
      'cart',
      'orders',
      'account',
      'settings',
    ]);

    release!();
    const state = await runtime.remoteConfig.refresh();
    expect(state.status).toBe('ready');
    expect(runtime.remoteConfig.isFlagEnabled(FLAG_KEYS.storefrontNewNav)).toBe(true);
    expect(runtime.remoteConfig.isFlagEnabled(FLAG_KEYS.checkoutExpress)).toBe(true);
    expect(runtime.remoteConfig.isFlagEnabled(FLAG_KEYS.catalogSearchV2)).toBe(false);
    stop();
  });

  test('createAppRuntime 在 flags 接口不可用时仍正常启动并保持默认关闭的 flag', async () => {
    const server = createMockServer([]); // 全部路由 404（非可重试，立即回落）
    const runtime = createAppRuntime({ config: TEST_CONFIG, platform: { fetch: server.fetch } });
    const stop = await runtime.start();
    const state = await runtime.remoteConfig.refresh();
    expect(state.status).toBe('fallback');
    expect(state.config).toEqual(createDefaultRemoteConfig());
    const flags = resolveAppFeatureFlags(state.config);
    expect(flags).toEqual({ storefrontNewNav: false, catalogSearchV2: false, checkoutExpress: false });
    expect(resolveHomeQuickNav(flags).map((entry) => entry.id)).toEqual(['cart', 'orders', 'account', 'settings']);
    expect(resolveCheckoutExperience(flags).autoSelectFirstShipping).toBe(false);
    expect(resolveRemoteNotice(state.config)).toBeNull();
    stop();
  });

  test('createAppRuntime 接受注入的远程配置服务并原样暴露给 runtime 与页面', async () => {
    const injected = createRemoteConfigService({
      client: {
        getFlags: async () => ({ flags: { [FLAG_KEYS.catalogSearchV2]: { enabled: true } } }),
      },
    });
    const runtime = createAppRuntime({
      config: TEST_CONFIG,
      platform: { fetch: createMockServer([]).fetch },
      remoteConfig: injected,
    });
    expect(runtime.remoteConfig).toBe(injected);
    const stop = await runtime.start();
    await injected.refresh();
    expect(runtime.remoteConfig.isFlagEnabled(FLAG_KEYS.catalogSearchV2)).toBe(true);
    expect(runtime.remoteConfig.isFlagEnabled(FLAG_KEYS.checkoutExpress)).toBe(false);
    stop();
  });
});
