// spec: UC-APP-001
import { describe, expect, test } from 'vitest';
import { buildAuthorizeUrl, computeCodeChallenge, generateCodeVerifier } from '@niceshoply/sdk-ts';
import { createAppClient } from '../src/api/client';
import { redeemAuthorizationCode, PENDING_AUTH_MAX_AGE_MS, type PendingAuthorization } from '../src/api/oauthCallback';
import { toLogSafeSession } from '../src/api/redact';
import { AUTH_FAILURE_MESSAGES, createSessionManager, parseStoredSession } from '../src/api/session';
import { authFlowReducer, createAuthController, createInitialAuthFlowState } from '../src/features/auth/authFlow';
import { MemoryLinkingAdapter } from '../src/platform/linking';
import { MemorySecureStorage, PENDING_AUTH_STORAGE_KEY, SESSION_STORAGE_KEY } from '../src/platform/secureStorage';
import {
  apiErrorBody,
  createFakeClock,
  createMockServer,
  createTestAuth,
  createTestConfig,
  handleTokenEndpoint,
  loginTestSession,
  makeCustomer,
  makeOrder,
  makeTokenSet,
  type MockServer,
} from './helpers/mockApi';

function readPendingFromStorage(secureStorage: MemorySecureStorage): PendingAuthorization {
  const raw = secureStorage.snapshot()[PENDING_AUTH_STORAGE_KEY];
  expect(raw).toBeTruthy();
  return JSON.parse(raw as string) as PendingAuthorization;
}

describe('OIDC PKCE 授权与回调校验', () => {
  test('generateCodeVerifier 生成 43 位以上合法的 PKCE verifier 且每次不同', async () => {
    const v1 = generateCodeVerifier();
    const v2 = generateCodeVerifier();
    expect(v1).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    expect(v1).not.toBe(v2);
    const challenge = await computeCodeChallenge(v1);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).not.toBe(v1);
  });

  test('buildAuthorizeUrl 包含 response_type=code、client_id、redirect_uri、scope、state 与 S256 code_challenge', () => {
    const config = createTestConfig();
    const raw = buildAuthorizeUrl({
      authorizeUrl: config.authorizeUrl,
      clientId: config.oidcClientId,
      redirectUri: config.oidcRedirectUri,
      scope: config.oidcScope,
      state: 'state-123',
      codeChallenge: 'challenge-abc',
    });
    const url = new URL(raw);
    expect(`${url.origin}${url.pathname}`).toBe('http://localhost:8080/oauth2/authorize');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('client_id')).toBe('niceshoply-app');
    expect(url.searchParams.get('redirect_uri')).toBe('niceshoplyapp://oauth/callback');
    expect(url.searchParams.get('scope')).toBe(config.oidcScope);
    expect(url.searchParams.get('state')).toBe('state-123');
    expect(url.searchParams.get('code_challenge')).toBe('challenge-abc');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  });

  test('loginWithOidc 保存 pending 到安全存储并通过系统授权页打开 authorize URL', async () => {
    const ctx = createTestAuth();
    let pendingSeen: PendingAuthorization | null = null;
    ctx.linking.setAuthHandler(async (authorizeUrl, redirectUri) => {
      pendingSeen = readPendingFromStorage(ctx.secureStorage);
      expect(pendingSeen.redirectUri).toBe(redirectUri);
      expect(pendingSeen.authorizeUrl).toBe(authorizeUrl);
      return null; // 用户取消
    });
    const result = await ctx.sessionManager.loginWithOidc();
    expect(result).toEqual({ ok: false, reason: 'cancelled', message: AUTH_FAILURE_MESSAGES.cancelled });
    expect(pendingSeen).not.toBeNull();
    const opened = new URL(ctx.linking.openedUrls[0] as string);
    expect(opened.searchParams.get('code_challenge_method')).toBe('S256');
    expect(opened.searchParams.get('state')).toBe((pendingSeen as unknown as PendingAuthorization).state);
    expect(opened.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect((pendingSeen as unknown as PendingAuthorization).codeVerifier).toMatch(/^[A-Za-z0-9\-._~]{43,128}$/);
    // 取消后 pending 清理，未发起任何网络请求
    expect(ctx.secureStorage.snapshot()[PENDING_AUTH_STORAGE_KEY]).toBeUndefined();
    expect(ctx.server.calls.length).toBe(0);
  });

  test('loginWithOidc 回调成功后用 code 与 code_verifier 换取令牌并保存会话', async () => {
    const ctx = createTestAuth();
    let pendingSeen: PendingAuthorization | null = null;
    ctx.linking.setAuthHandler((_authorizeUrl, redirectUri) => {
      pendingSeen = readPendingFromStorage(ctx.secureStorage);
      return `${redirectUri}?code=auth-code-1&state=${pendingSeen.state}`;
    });
    ctx.server.handle('POST', '/oauth2/token', (req) => {
      const form = new URLSearchParams(String(req.bodyText));
      expect(req.headers['content-type']).toContain('application/x-www-form-urlencoded');
      expect(form.get('grant_type')).toBe('authorization_code');
      expect(form.get('code')).toBe('auth-code-1');
      expect(form.get('code_verifier')).toBe((pendingSeen as unknown as PendingAuthorization).codeVerifier);
      expect(form.get('redirect_uri')).toBe('niceshoplyapp://oauth/callback');
      expect(form.get('client_id')).toBe('niceshoply-app');
      return { status: 200, body: makeTokenSet() };
    });
    ctx.server.handle('GET', '/api/v1/customers/me', () => ({ status: 200, body: makeCustomer() }));

    const result = await ctx.sessionManager.loginWithOidc();
    expect(result.ok).toBe(true);
    const session = ctx.sessionManager.getSession();
    expect(session?.accessToken).toBe('access-token-1');
    expect(session?.refreshToken).toBe('refresh-token-1');
    expect(session?.customer?.id).toBe('cust-1');
    expect(ctx.secureStorage.snapshot()[PENDING_AUTH_STORAGE_KEY]).toBeUndefined();
    expect(ctx.secureStorage.snapshot()[SESSION_STORAGE_KEY]).toContain('access-token-1');
    // 资料接口使用了新的 Bearer 令牌
    expect(ctx.server.requests('GET', '/api/v1/customers/me')[0]?.headers.authorization).toBe('Bearer access-token-1');
  });

  test('redeemAuthorizationCode 拒绝 state 不匹配的回调', () => {
    const pending: PendingAuthorization = {
      state: 'good-state',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'niceshoplyapp://oauth/callback',
      createdAt: 1000,
    };
    const result = redeemAuthorizationCode('niceshoplyapp://oauth/callback?code=abc&state=evil-state', pending, { now: 2000 });
    expect(result).toEqual({ ok: false, reason: 'state_mismatch' });
    expect(redeemAuthorizationCode('niceshoplyapp://oauth/callback?code=abc', pending, { now: 2000 })).toEqual({
      ok: false,
      reason: 'state_mismatch',
    });
  });

  test('redeemAuthorizationCode 拒绝缺少 code 的回调', () => {
    const pending: PendingAuthorization = {
      state: 'good-state',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'niceshoplyapp://oauth/callback',
      createdAt: 1000,
    };
    expect(redeemAuthorizationCode('niceshoplyapp://oauth/callback?state=good-state', pending, { now: 2000 })).toEqual({
      ok: false,
      reason: 'missing_code',
    });
    expect(redeemAuthorizationCode('niceshoplyapp://oauth/callback?code=&state=good-state', pending, { now: 2000 })).toEqual({
      ok: false,
      reason: 'missing_code',
    });
  });

  test('redeemAuthorizationCode 拒绝重复回调（pending 已被消费）', async () => {
    // 纯函数：pending 不存在时直接拒绝
    expect(
      redeemAuthorizationCode('niceshoplyapp://oauth/callback?code=abc&state=good-state', null, { now: 2000 }),
    ).toEqual({ ok: false, reason: 'no_pending' });

    // 会话层：同一回调 URL 重放时第二次被拒绝且不再请求令牌端点
    const ctx = createTestAuth();
    let lastCallback = '';
    ctx.linking.setAuthHandler((_authorizeUrl, redirectUri) => {
      const pending = readPendingFromStorage(ctx.secureStorage);
      lastCallback = `${redirectUri}?code=code-once&state=${pending.state}`;
      return lastCallback;
    });
    handleTokenEndpoint(ctx.server);
    ctx.server.handle('GET', '/api/v1/customers/me', () => ({ status: 200, body: makeCustomer() }));
    const first = await ctx.sessionManager.loginWithOidc();
    expect(first.ok).toBe(true);
    const exchanges = ctx.server.requests('POST', '/oauth2/token').length;
    const replay = await ctx.sessionManager.completeOidcAuthorization(lastCallback);
    expect(replay).toEqual({ ok: false, reason: 'no_pending', message: AUTH_FAILURE_MESSAGES.no_pending });
    expect(ctx.server.requests('POST', '/oauth2/token').length).toBe(exchanges);
  });

  test('redeemAuthorizationCode 拒绝过期的 pending 授权', () => {
    const pending: PendingAuthorization = {
      state: 'good-state',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'niceshoplyapp://oauth/callback',
      createdAt: 1000,
    };
    const url = 'niceshoplyapp://oauth/callback?code=abc&state=good-state';
    expect(redeemAuthorizationCode(url, pending, { now: 1000 + PENDING_AUTH_MAX_AGE_MS + 1 })).toEqual({
      ok: false,
      reason: 'expired',
    });
    const ok = redeemAuthorizationCode(url, pending, { now: 1000 + PENDING_AUTH_MAX_AGE_MS - 1 });
    expect(ok.ok).toBe(true);
  });

  test('redeemAuthorizationCode 拒绝授权服务器返回的 error 回调并透传 error 描述', () => {
    const pending: PendingAuthorization = {
      state: 'good-state',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'niceshoplyapp://oauth/callback',
      createdAt: 1000,
    };
    const result = redeemAuthorizationCode(
      'niceshoplyapp://oauth/callback?error=access_denied&error_description=User%20denied&state=good-state',
      pending,
      { now: 2000 },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('provider_error');
      expect(result.error).toBe('access_denied');
      expect(result.errorDescription).toBe('User denied');
    }
  });

  test('redeemAuthorizationCode 拒绝重复的 code 或 state 参数（参数污染）', () => {
    const pending: PendingAuthorization = {
      state: 'good-state',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'niceshoplyapp://oauth/callback',
      createdAt: 1000,
    };
    expect(
      redeemAuthorizationCode('niceshoplyapp://oauth/callback?code=a&code=b&state=good-state', pending, { now: 2000 }),
    ).toEqual({ ok: false, reason: 'invalid_callback' });
    expect(
      redeemAuthorizationCode('niceshoplyapp://oauth/callback?code=a&state=good-state&state=other', pending, { now: 2000 }),
    ).toEqual({ ok: false, reason: 'invalid_callback' });
  });

  test('redeemAuthorizationCode 拒绝 redirect_uri 不一致的回调', () => {
    const pending: PendingAuthorization = {
      state: 'good-state',
      codeVerifier: 'v'.repeat(43),
      redirectUri: 'niceshoplyapp://oauth/callback',
      createdAt: 1000,
    };
    expect(
      redeemAuthorizationCode('otherapp://oauth/callback?code=abc&state=good-state', pending, { now: 2000 }),
    ).toEqual({ ok: false, reason: 'redirect_mismatch' });
    expect(
      redeemAuthorizationCode('niceshoplyapp://oauth/other?code=abc&state=good-state', pending, { now: 2000 }),
    ).toEqual({ ok: false, reason: 'redirect_mismatch' });
  });

  test('completeOidcAuthorization 在 state 不匹配时保留 pending 以便用户重试真实回调', async () => {
    const ctx = createTestAuth();
    const started = await ctx.sessionManager.startOidcAuthorization();
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    const bad = await ctx.sessionManager.completeOidcAuthorization('niceshoplyapp://oauth/callback?code=x&state=wrong');
    expect(bad).toEqual({ ok: false, reason: 'state_mismatch', message: AUTH_FAILURE_MESSAGES.state_mismatch });
    // pending 未被消费，仍可用真实回调完成登录
    expect(ctx.secureStorage.snapshot()[PENDING_AUTH_STORAGE_KEY]).toBeTruthy();
    handleTokenEndpoint(ctx.server);
    ctx.server.handle('GET', '/api/v1/customers/me', () => ({ status: 200, body: makeCustomer() }));
    const good = await ctx.sessionManager.completeOidcAuthorization(
      `niceshoplyapp://oauth/callback?code=real-code&state=${started.state}`,
    );
    expect(good.ok).toBe(true);
  });

  test('loginWithOidc 换取令牌失败时返回错误且不保存会话', async () => {
    const ctx = createTestAuth();
    ctx.linking.setAuthHandler((_authorizeUrl, redirectUri) => {
      const pending = readPendingFromStorage(ctx.secureStorage);
      return `${redirectUri}?code=bad-code&state=${pending.state}`;
    });
    ctx.server.handle('POST', '/oauth2/token', () => ({
      status: 400,
      body: apiErrorBody(400, 'invalid_grant', 'code expired'),
    }));
    const result = await ctx.sessionManager.loginWithOidc();
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toBe('invalid_grant');
      expect(result.message).toBe(AUTH_FAILURE_MESSAGES.invalid_grant);
    }
    expect(ctx.sessionManager.getSession()).toBeNull();
    expect(ctx.secureStorage.snapshot()[SESSION_STORAGE_KEY]).toBeUndefined();
  });

  test('会话持久化只写入 secureStorage 并可 restore 恢复', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx);
    expect(ctx.secureStorage.snapshot()[SESSION_STORAGE_KEY]).toContain('access-token-1');
    const restoredManager = createSessionManager({
      config: ctx.config,
      secureStorage: ctx.secureStorage,
      fetch: ctx.server.fetch,
      now: () => ctx.clock.now(),
    });
    const restored = await restoredManager.restore();
    expect(restored?.accessToken).toBe('access-token-1');
    expect(restored?.refreshToken).toBe('refresh-token-1');
    expect(parseStoredSession('{broken')).toBeNull();
    expect(parseStoredSession(JSON.stringify({ accessToken: '' }))).toBeNull();
  });

  test('ensureFreshAccessToken 在令牌临近过期时使用 refresh_token 轮换并持久化新令牌', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx, { access_token: 'access-old', refresh_token: 'refresh-old', expires_in: 120 });
    // 120 秒有效期 - 60 秒提前刷新窗口 → 经过 70 秒后进入刷新窗口
    ctx.clock.advance(70_000);
    ctx.server.handle('POST', '/oauth2/token', (req) => {
      const form = new URLSearchParams(String(req.bodyText));
      expect(form.get('grant_type')).toBe('refresh_token');
      expect(form.get('refresh_token')).toBe('refresh-old');
      expect(form.get('client_id')).toBe('niceshoply-app');
      return {
        status: 200,
        body: makeTokenSet({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 900 }),
      };
    });
    const token = await ctx.sessionManager.ensureFreshAccessToken();
    expect(token).toBe('access-new');
    expect(ctx.sessionManager.getSession()?.refreshToken).toBe('refresh-new');
    expect(ctx.secureStorage.snapshot()[SESSION_STORAGE_KEY]).toContain('access-new');
    // 未到刷新窗口时直接返回当前令牌，不再请求
    const calls = ctx.server.calls.length;
    expect(await ctx.sessionManager.ensureFreshAccessToken()).toBe('access-new');
    expect(ctx.server.calls.length).toBe(calls);
  });

  test('refresh 失败时清除会话并通知 onSessionExpired', async () => {
    const expiredReasons: string[] = [];
    const secureStorage = new MemorySecureStorage();
    const server: MockServer = createMockServer();
    const config = createTestConfig();
    const manager = createSessionManager({
      config,
      secureStorage,
      fetch: server.fetch,
      onSessionExpired: (reason) => expiredReasons.push(reason),
    });
    await manager.adoptTokenSet(makeTokenSet({ expires_in: 100 }), { fetchCustomer: false });
    server.handle('POST', '/oauth2/token', () => ({
      status: 400,
      body: apiErrorBody(400, 'invalid_grant', 'refresh token revoked'),
    }));
    const ok = await manager.refresh();
    expect(ok).toBe(false);
    expect(manager.getSession()).toBeNull();
    expect(expiredReasons).toEqual(['refresh_failed']);
    expect(secureStorage.snapshot()[SESSION_STORAGE_KEY]).toBeUndefined();
  });

  test('并发 refresh 共享同一次令牌轮换请求', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx, { access_token: 'access-old', refresh_token: 'refresh-old', expires_in: 900 });
    let refreshCalls = 0;
    ctx.server.handle('POST', '/oauth2/token', async () => {
      refreshCalls += 1;
      await Promise.resolve();
      return { status: 200, body: makeTokenSet({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 900 }) };
    });
    const [a, b] = await Promise.all([ctx.sessionManager.refresh(), ctx.sessionManager.refresh()]);
    expect(a).toBe(true);
    expect(b).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(ctx.sessionManager.getSession()?.accessToken).toBe('access-2');
  });

  test('登出调用 /api/v1/auth/logout 与 /oauth2/revoke 并清除本地会话（服务端失败不影响清理）', async () => {
    const cleared: number[] = [];
    const ctx = createTestAuth();
    await loginTestSession(ctx);
    ctx.server.handle('POST', '/api/v1/auth/logout', () => ({
      status: 500,
      body: apiErrorBody(500, 'INTERNAL_ERROR', 'boom'),
    }));
    ctx.server.handle('POST', '/oauth2/revoke', () => ({
      status: 503,
      body: apiErrorBody(503, 'UPSTREAM_UNAVAILABLE', 'down'),
    }));
    const manager = createSessionManager({
      config: ctx.config,
      secureStorage: ctx.secureStorage,
      fetch: ctx.server.fetch,
      now: () => ctx.clock.now(),
      onSessionCleared: () => cleared.push(1),
    });
    await manager.restore();
    await manager.logout();
    expect(manager.getSession()).toBeNull();
    expect(cleared).toEqual([1]);
    expect(ctx.secureStorage.snapshot()[SESSION_STORAGE_KEY]).toBeUndefined();

    const logoutReq = ctx.server.requests('POST', '/api/v1/auth/logout')[0];
    expect(logoutReq?.headers.authorization).toBe('Bearer access-token-1');
    expect(logoutReq?.body).toEqual({ refresh_token: 'refresh-token-1' });

    const revokeReq = ctx.server.requests('POST', '/oauth2/revoke')[0];
    const form = new URLSearchParams(String(revokeReq?.bodyText));
    expect(form.get('token')).toBe('refresh-token-1');
    expect(form.get('client_id')).toBe('niceshoply-app');
  });

  test('loginWithPassword 调用 POST /api/v1/auth/login 并保存会话', async () => {
    const ctx = createTestAuth();
    ctx.server.handle('POST', '/api/v1/auth/login', (req) => {
      expect(req.body).toEqual({ email: 'buyer@example.com', password: 'password-123' });
      expect(req.headers.authorization).toBeUndefined();
      return { status: 200, body: makeTokenSet() };
    });
    ctx.server.handle('GET', '/api/v1/customers/me', () => ({ status: 200, body: makeCustomer() }));
    const result = await ctx.sessionManager.loginWithPassword('buyer@example.com', 'password-123');
    expect(result.ok).toBe(true);
    expect(ctx.sessionManager.isAuthenticated()).toBe(true);
    expect(ctx.sessionManager.getSession()?.customer?.name).toBe('测试用户');
  });

  test('register 调用 POST /api/v1/auth/register 并保存会话', async () => {
    const ctx = createTestAuth();
    ctx.server.handle('POST', '/api/v1/auth/register', (req) => {
      expect(req.body).toEqual({ email: 'new@example.com', password: 'longpassword1', name: '新用户' });
      expect(req.headers.authorization).toBeUndefined();
      expect((req.headers['idempotency-key'] ?? '').length).toBeGreaterThanOrEqual(16);
      return { status: 201, body: makeTokenSet({ access_token: 'access-new-user', refresh_token: 'refresh-new-user' }) };
    });
    const result = await ctx.sessionManager.register({ email: 'new@example.com', password: 'longpassword1', name: '新用户' });
    expect(result.ok).toBe(true);
    expect(ctx.sessionManager.getSession()?.accessToken).toBe('access-new-user');
  });
});

describe('401 自动刷新与流程状态机', () => {
  test('AppClient 在请求返回 401 时自动刷新令牌并重试原请求一次', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx, { access_token: 'access-old', refresh_token: 'refresh-old', expires_in: 900 });
    let orderCalls = 0;
    ctx.server.handle('GET', '/api/v1/orders/order-1', (req) => {
      orderCalls += 1;
      if (orderCalls === 1) {
        expect(req.headers.authorization).toBe('Bearer access-old');
        return { status: 401, body: apiErrorBody(401, 'AUTH_TOKEN_EXPIRED', 'expired') };
      }
      expect(req.headers.authorization).toBe('Bearer access-new');
      return { status: 200, body: makeOrder() };
    });
    handleTokenEndpoint(ctx.server, makeTokenSet({ access_token: 'access-new', refresh_token: 'refresh-new', expires_in: 900 }));

    const order = await ctx.client.getOrder('order-1');
    expect(order.id).toBe('order-1');
    expect(orderCalls).toBe(2);
    expect(ctx.server.requests('POST', '/oauth2/token').length).toBe(1);
    expect(ctx.sessionManager.getSession()?.accessToken).toBe('access-new');
  });

  test('AppClient 在 401 且刷新失败时清除会话并通知重新登录', async () => {
    const expiredReasons: string[] = [];
    const secureStorage = new MemorySecureStorage();
    const server = createMockServer();
    const config = createTestConfig();
    const sessionManager = createSessionManager({
      config,
      secureStorage,
      fetch: server.fetch,
      onSessionExpired: (reason) => expiredReasons.push(reason),
    });
    const client = createAppClient({ config, sessionManager, fetch: server.fetch, retry: false });
    await sessionManager.adoptTokenSet(makeTokenSet({ expires_in: 900 }), { fetchCustomer: false });
    server.handle('GET', '/api/v1/orders/order-1', () => ({
      status: 401,
      body: apiErrorBody(401, 'AUTH_TOKEN_EXPIRED', 'expired'),
    }));
    server.handle('POST', '/oauth2/token', () => ({
      status: 400,
      body: apiErrorBody(400, 'invalid_grant', 'refresh revoked'),
    }));
    await expect(client.getOrder('order-1')).rejects.toMatchObject({ status: 401 });
    expect(sessionManager.getSession()).toBeNull();
    expect(expiredReasons).toEqual(['refresh_failed']);
    expect(secureStorage.snapshot()[SESSION_STORAGE_KEY]).toBeUndefined();
  });

  test('AppClient 对无需鉴权的查询接口 401 不触发刷新也不清除会话', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx);
    ctx.server.handle('POST', '/api/v1/orders/lookup', (req) => {
      expect(req.headers.authorization).toBeUndefined();
      return { status: 401, body: apiErrorBody(401, 'AUTH_UNAUTHENTICATED', 'no auth') };
    });
    await expect(
      ctx.client.lookupOrders({ order_number: 'NS-1', email: 'buyer@example.com' }),
    ).rejects.toMatchObject({ status: 401 });
    expect(ctx.server.requests('POST', '/oauth2/token').length).toBe(0);
    expect(ctx.sessionManager.getSession()?.accessToken).toBe('access-token-1');
  });

  test('authFlowReducer 驱动 idle→authorizing→exchanging→authenticated 状态流转', () => {
    let state = createInitialAuthFlowState();
    expect(state).toEqual({ status: 'idle' });
    state = authFlowReducer(state, { type: 'START_AUTHORIZE', authorizeUrl: 'https://auth.example.com/oauth2/authorize' });
    expect(state).toEqual({ status: 'authorizing', authorizeUrl: 'https://auth.example.com/oauth2/authorize' });
    // 授权中重复发起被忽略（防双击）
    expect(authFlowReducer(state, { type: 'START_AUTHORIZE', authorizeUrl: 'https://other' })).toBe(state);
    state = authFlowReducer(state, { type: 'CALLBACK_RECEIVED', callbackUrl: 'niceshoplyapp://oauth/callback?code=1' });
    expect(state.status).toBe('exchanging');
    state = authFlowReducer(state, { type: 'AUTHENTICATED', email: 'buyer@example.com', customerName: '测试用户' });
    expect(state).toEqual({ status: 'authenticated', email: 'buyer@example.com', customerName: '测试用户' });
    expect(authFlowReducer(state, { type: 'LOGOUT' })).toEqual({ status: 'idle' });
  });

  test('authFlowReducer 在失败时进入 error 并保留失败原因，重置后回到 idle', () => {
    let state = authFlowReducer(
      { status: 'authorizing', authorizeUrl: 'https://auth' },
      { type: 'FAILED', reason: 'state_mismatch', message: '登录回调校验失败' },
    );
    expect(state).toEqual({ status: 'error', reason: 'state_mismatch', message: '登录回调校验失败' });
    expect(authFlowReducer(state, { type: 'RESET' })).toEqual({ status: 'idle' });
    // 已登录后忽略迟到的失败事件
    const authed = authFlowReducer(createInitialAuthFlowState(), { type: 'AUTHENTICATED', email: 'a@example.com' });
    expect(authFlowReducer(authed, { type: 'FAILED', reason: 'server', message: 'x' })).toBe(authed);
    // 取消只在授权/换取阶段生效
    const cancelled = authFlowReducer(
      { status: 'authorizing', authorizeUrl: 'https://auth' },
      { type: 'CANCELLED' },
    );
    expect(cancelled).toEqual({ status: 'idle' });
  });

  test('createAuthController 在 OIDC 登录成功后进入 authenticated 状态', async () => {
    const ctx = createTestAuth();
    ctx.linking.setAuthHandler((_authorizeUrl, redirectUri) => {
      const pending = readPendingFromStorage(ctx.secureStorage);
      return `${redirectUri}?code=controller-code&state=${pending.state}`;
    });
    handleTokenEndpoint(ctx.server);
    ctx.server.handle('GET', '/api/v1/customers/me', () => ({ status: 200, body: makeCustomer() }));
    const controller = createAuthController({ sessionManager: ctx.sessionManager });
    const statuses: string[] = [];
    controller.subscribe((state) => statuses.push(state.status));
    const result = await controller.loginWithOidc();
    expect(result.ok).toBe(true);
    expect(statuses).toEqual(['authorizing', 'authenticated']);
    expect(controller.getState()).toMatchObject({ status: 'authenticated', email: 'buyer@example.com' });
    await controller.logout();
    expect(controller.getState()).toEqual({ status: 'idle' });
  });

  test('toLogSafeSession 不包含 access_token 或 refresh_token', () => {
    const safe = toLogSafeSession({
      accessToken: 'secret-access-xyz',
      refreshToken: 'secret-refresh-abc',
      tokenType: 'Bearer',
      expiresAt: 123,
      obtainedAt: 1,
      customer: makeCustomer(),
    });
    const text = JSON.stringify(safe);
    expect(text).not.toContain('secret-access-xyz');
    expect(text).not.toContain('secret-refresh-abc');
    expect(safe).toMatchObject({ authenticated: true, customerId: 'cust-1', hasRefreshToken: true });
    expect(toLogSafeSession(null)).toEqual({ authenticated: false, hasRefreshToken: false });
  });
});
