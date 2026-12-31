// 会话管理（REQ-APP-002）：OIDC 授权码 + PKCE 登录/回调、密码登录/注册、令牌刷新、登出。
// 会话令牌与 PKCE verifier 只通过 secureStorage 持久化，不进入普通 storage、日志或错误消息。

import {
  buildAuthorizeUrl,
  computeCodeChallenge,
  createPublicClient,
  exchangeCodeForToken,
  generateCodeVerifier,
  generateState,
  refreshTokenSet,
  revokeToken,
  type FetchLike,
  type LoginRequest,
  type PublicClient,
  type RegisterRequest,
  type TokenSet,
} from '@niceshoply/sdk-ts';
import type { AppConfig } from '../platform/config';
import type { LinkingAdapter } from '../platform/linking';
import {
  PENDING_AUTH_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  assertSecureStorage,
  type SecureStorage,
} from '../platform/secureStorage';
import { errorCode, normalizeError } from './errors';
import { redeemAuthorizationCode, type PendingAuthorization, type RedeemFailureReason } from './oauthCallback';
import type { CustomerProfile } from './types';

export interface Session {
  accessToken: string;
  refreshToken?: string;
  tokenType: string;
  /** 访问令牌过期时间（epoch 毫秒） */
  expiresAt: number;
  /** 获取会话的时间（epoch 毫秒） */
  obtainedAt: number;
  scope?: string;
  idToken?: string;
  customer?: CustomerProfile;
}

export type SessionExpiredReason = 'expired' | 'refresh_failed' | 'unauthorized' | 'invalid_session';

export type AuthFailureReason = RedeemFailureReason | 'cancelled' | 'invalid_grant' | 'invalid_tokens' | 'network' | 'server' | 'not_supported';

export type AuthResult =
  | { ok: true; session: Session }
  | { ok: false; reason: AuthFailureReason; message: string };

export const AUTH_FAILURE_MESSAGES: Readonly<Record<AuthFailureReason, string>> = {
  cancelled: '已取消登录',
  no_pending: '没有进行中的登录，请重新发起登录',
  invalid_url: '登录回调地址无效，请重新登录',
  redirect_mismatch: '登录回调地址不匹配，请重新登录',
  invalid_callback: '登录回调参数非法，请重新登录',
  state_mismatch: '登录回调校验失败（state 不匹配），请重新登录',
  expired: '登录授权已过期，请重新登录',
  provider_error: '授权服务拒绝了本次登录',
  missing_code: '登录回调缺少授权码，请重新登录',
  invalid_grant: '登录凭证无效或已过期，请重新发起登录',
  invalid_tokens: '登录服务返回了无效的令牌，请重新登录',
  network: '网络异常，登录失败，请检查网络后重试',
  server: '登录服务暂时不可用，请稍后重试',
  not_supported: '当前平台未配置系统授权会话，无法完成 OIDC 登录',
};

export function authFailure(reason: AuthFailureReason): { ok: false; reason: AuthFailureReason; message: string } {
  return { ok: false, reason, message: AUTH_FAILURE_MESSAGES[reason] };
}

export interface SessionManagerDeps {
  config: AppConfig;
  secureStorage: SecureStorage;
  /** 用于 OIDC token/revoke 与 password login/register/logout；不传则使用 globalThis.fetch */
  fetch?: FetchLike;
  linking?: LinkingAdapter;
  now?: () => number;
  /** 访问令牌到期前提前刷新的窗口，默认 60 秒 */
  refreshSkewMs?: number;
  pendingMaxAgeMs?: number;
  onSessionExpired?: (reason: SessionExpiredReason) => void;
  /** 用户主动登出后回调（用于清理购物车等本地状态） */
  onSessionCleared?: () => void;
  /** 登录/注册/OIDC 成功后回调（刷新令牌不触发） */
  onAuthEstablished?: (session: Session) => void | Promise<void>;
  onSessionChanged?: (session: Session | null) => void;
  logger?: (message: string, detail?: unknown) => void;
}

class TokenValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenValidationError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toSessionFromTokenSet(tokens: TokenSet, now: number, previous?: Session): Session {
  if (!tokens || typeof tokens !== 'object' || typeof tokens.access_token !== 'string' || tokens.access_token.trim().length === 0) {
    throw new TokenValidationError('令牌响应缺少 access_token');
  }
  const expiresIn = typeof tokens.expires_in === 'number' && Number.isFinite(tokens.expires_in) && tokens.expires_in > 0 ? tokens.expires_in : null;
  if (expiresIn === null) throw new TokenValidationError('令牌响应缺少有效的 expires_in');
  const refreshToken =
    typeof tokens.refresh_token === 'string' && tokens.refresh_token.length > 0 ? tokens.refresh_token : previous?.refreshToken;
  return {
    accessToken: tokens.access_token,
    ...(refreshToken ? { refreshToken } : {}),
    tokenType: typeof tokens.token_type === 'string' && tokens.token_type.length > 0 ? tokens.token_type : 'Bearer',
    expiresAt: now + expiresIn * 1000,
    obtainedAt: now,
    ...(typeof tokens.scope === 'string' && tokens.scope.length > 0 ? { scope: tokens.scope } : previous?.scope ? { scope: previous.scope } : {}),
    ...(typeof tokens.id_token === 'string' && tokens.id_token.length > 0 ? { idToken: tokens.id_token } : previous?.idToken ? { idToken: previous.idToken } : {}),
    ...(previous?.customer ? { customer: previous.customer } : {}),
  };
}

/** 解析并校验安全存储中的会话 JSON；非法结构返回 null。 */
export function parseStoredSession(raw: string | null): Session | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (typeof parsed.accessToken !== 'string' || parsed.accessToken.length === 0) return null;
  if (typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt)) return null;
  if (typeof parsed.obtainedAt !== 'number' || !Number.isFinite(parsed.obtainedAt)) return null;
  const session: Session = {
    accessToken: parsed.accessToken,
    tokenType: typeof parsed.tokenType === 'string' && parsed.tokenType.length > 0 ? parsed.tokenType : 'Bearer',
    expiresAt: parsed.expiresAt,
    obtainedAt: parsed.obtainedAt,
  };
  if (typeof parsed.refreshToken === 'string' && parsed.refreshToken.length > 0) session.refreshToken = parsed.refreshToken;
  if (typeof parsed.scope === 'string') session.scope = parsed.scope;
  if (typeof parsed.idToken === 'string') session.idToken = parsed.idToken;
  if (isRecord(parsed.customer) && typeof parsed.customer.id === 'string') {
    session.customer = parsed.customer as unknown as CustomerProfile;
  }
  return session;
}

function parseStoredPending(raw: string | null): PendingAuthorization | null {
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (typeof parsed.state !== 'string' || parsed.state.length === 0) return null;
  if (typeof parsed.codeVerifier !== 'string' || parsed.codeVerifier.length === 0) return null;
  if (typeof parsed.redirectUri !== 'string' || parsed.redirectUri.length === 0) return null;
  if (typeof parsed.createdAt !== 'number' || !Number.isFinite(parsed.createdAt)) return null;
  const pending: PendingAuthorization = {
    state: parsed.state,
    codeVerifier: parsed.codeVerifier,
    redirectUri: parsed.redirectUri,
    createdAt: parsed.createdAt,
  };
  if (typeof parsed.authorizeUrl === 'string') pending.authorizeUrl = parsed.authorizeUrl;
  return pending;
}

/**
 * 会话管理器：负责 OIDC PKCE 登录、直接账号登录/注册、令牌持久化、过期前/401 刷新与登出清理。
 */
export class SessionManager {
  private readonly deps: SessionManagerDeps;
  private readonly config: AppConfig;
  private readonly secureStorage: SecureStorage;
  private readonly now: () => number;
  private readonly refreshSkewMs: number;
  private readonly pendingMaxAgeMs: number;
  private readonly authClient: PublicClient;
  private session: Session | null = null;
  private pending: PendingAuthorization | null = null;
  private refreshPromise: Promise<boolean> | null = null;
  private restored = false;

  constructor(deps: SessionManagerDeps) {
    this.deps = deps;
    this.config = deps.config;
    this.secureStorage = assertSecureStorage(deps.secureStorage);
    this.now = deps.now ?? Date.now;
    this.refreshSkewMs = deps.refreshSkewMs ?? 60_000;
    this.pendingMaxAgeMs = deps.pendingMaxAgeMs ?? 10 * 60 * 1000;
    this.authClient = createPublicClient({
      baseUrl: this.config.apiBaseUrl,
      fetch: deps.fetch,
      timeoutMs: this.config.requestTimeoutMs,
      getAccessToken: () => this.session?.accessToken ?? null,
    });
  }

  // ---------------------------------------------------------------------------
  // 会话读取与持久化
  // ---------------------------------------------------------------------------

  /** 从安全存储恢复会话（应用启动时调用）；损坏的数据会被清除。 */
  async restore(): Promise<Session | null> {
    if (this.restored) return this.session;
    this.restored = true;
    let raw: string | null = null;
    try {
      raw = await this.secureStorage.getItem(SESSION_STORAGE_KEY);
    } catch (error) {
      this.log('读取安全存储失败', error);
      return null;
    }
    if (!raw) return null;
    const parsed = parseStoredSession(raw);
    if (!parsed) {
      await this.safeRemove(SESSION_STORAGE_KEY);
      return null;
    }
    this.session = parsed;
    return parsed;
  }

  getSession(): Session | null {
    return this.session;
  }

  /** 当前是否存在可用会话（未过期或持有 refresh token）。 */
  isAuthenticated(): boolean {
    if (!this.session) return false;
    return this.now() < this.session.expiresAt || Boolean(this.session.refreshToken);
  }

  /** 同步读取当前访问令牌（不触发刷新；用于测试与日志安全摘要）。 */
  getAccessToken(): string | null {
    return this.session?.accessToken ?? null;
  }

  canRefresh(): boolean {
    return Boolean(this.session?.refreshToken);
  }

  /** 把令牌集合保存为会话（OIDC 换取、登录/注册成功后的统一入口）。 */
  async adoptTokenSet(tokens: TokenSet, options: { fetchCustomer?: boolean } = {}): Promise<Session> {
    const previous = this.session ?? undefined;
    const base = toSessionFromTokenSet(tokens, this.now(), previous);
    const session: Session = { ...base };
    this.session = session;
    this.restored = true;
    await this.persistSession(session);
    if (options.fetchCustomer !== false) {
      await this.fetchCustomerProfileBestEffort(session);
    }
    return this.session as Session;
  }

  /** 更新会话中的会员资料并持久化。 */
  async updateCustomer(customer: CustomerProfile): Promise<void> {
    if (!this.session) return;
    this.session = { ...this.session, customer };
    await this.persistSession(this.session);
    this.notifyChanged();
  }

  // ---------------------------------------------------------------------------
  // OIDC PKCE 登录
  // ---------------------------------------------------------------------------

  /** 步骤 1：生成 PKCE verifier/challenge/state 并构造授权地址（pending 写入安全存储）。 */
  async startOidcAuthorization(options: { prompt?: string; loginHint?: string } = {}): Promise<
    { ok: true; authorizeUrl: string; state: string } | { ok: false; reason: AuthFailureReason; message: string }
  > {
    try {
      const codeVerifier = generateCodeVerifier();
      const codeChallenge = await computeCodeChallenge(codeVerifier);
      const state = generateState();
      const authorizeUrl = buildAuthorizeUrl({
        authorizeUrl: this.config.authorizeUrl,
        clientId: this.config.oidcClientId,
        redirectUri: this.config.oidcRedirectUri,
        scope: this.config.oidcScope,
        state,
        codeChallenge,
        extraParams: { prompt: options.prompt, login_hint: options.loginHint },
      });
      const pending: PendingAuthorization = {
        state,
        codeVerifier,
        redirectUri: this.config.oidcRedirectUri,
        createdAt: this.now(),
        authorizeUrl,
      };
      this.pending = pending;
      await this.secureStorage.setItem(PENDING_AUTH_STORAGE_KEY, JSON.stringify(pending));
      return { ok: true, authorizeUrl, state };
    } catch (error) {
      this.log('发起 OIDC 授权失败', error);
      return authFailure('server');
    }
  }

  /**
   * 步骤 2：通过系统授权会话打开授权页，等待回调并换令牌。
   * 用户取消（无回调）时清理 pending 并返回 cancelled。
   */
  async loginWithOidc(options: { prompt?: string; loginHint?: string; onAuthorizeUrl?: (authorizeUrl: string) => void } = {}): Promise<AuthResult> {
    if (!this.deps.linking) return authFailure('not_supported');
    const started = await this.startOidcAuthorization({ prompt: options.prompt, loginHint: options.loginHint });
    if (!started.ok) return started;
    try {
      options.onAuthorizeUrl?.(started.authorizeUrl);
    } catch {
      // 回调异常不影响登录
    }
    let callbackUrl: string | null;
    try {
      callbackUrl = await this.deps.linking.openAuthSession(started.authorizeUrl, this.config.oidcRedirectUri);
    } catch (error) {
      await this.clearPending();
      const norm = normalizeError(error);
      if (norm.category === 'network' || norm.category === 'timeout') return authFailure('network');
      return authFailure('server');
    }
    if (!callbackUrl) {
      await this.clearPending();
      return authFailure('cancelled');
    }
    return this.completeOidcAuthorization(callbackUrl);
  }

  /**
   * 步骤 3：校验回调（state/过期/重复参数/redirectUri）并兑换令牌。
   * 成功或终态失败会消费 pending；state 不匹配等可疑回调不消费 pending，允许用户重试真实回调。
   */
  async completeOidcAuthorization(callbackUrl: string): Promise<AuthResult> {
    const pending = await this.loadPending();
    if (!pending) return authFailure('no_pending');
    const redeemed = redeemAuthorizationCode(callbackUrl, pending, { now: this.now(), maxAgeMs: this.pendingMaxAgeMs });
    if (!redeemed.ok) {
      const keepPending = redeemed.reason === 'state_mismatch' || redeemed.reason === 'invalid_url' || redeemed.reason === 'redirect_mismatch' || redeemed.reason === 'invalid_callback';
      if (!keepPending) await this.clearPending();
      return authFailure(redeemed.reason);
    }
    // 先消费 pending，防止同一回调被并发/重复兑换（重放保护）。
    await this.clearPending();
    try {
      const tokens = await exchangeCodeForToken({
        tokenUrl: this.config.tokenUrl,
        clientId: this.config.oidcClientId,
        code: redeemed.code,
        redirectUri: pending.redirectUri,
        codeVerifier: pending.codeVerifier,
        fetch: this.deps.fetch,
      });
      const session = await this.adoptTokenSet(tokens, { fetchCustomer: true });
      await this.onEstablished(session);
      return { ok: true, session: this.session ?? session };
    } catch (error) {
      if (error instanceof TokenValidationError) return authFailure('invalid_tokens');
      return this.mapAuthError(error);
    }
  }

  // ---------------------------------------------------------------------------
  // 直接账号接口（/api/v1/auth/register|login）
  // ---------------------------------------------------------------------------

  async loginWithPassword(email: string, password: string): Promise<AuthResult> {
    const body: LoginRequest = { email, password };
    return this.passwordAuth(() => this.authClient.login(body));
  }

  async register(input: RegisterRequest): Promise<AuthResult> {
    return this.passwordAuth(() => this.authClient.register(input));
  }

  private async passwordAuth(call: () => Promise<TokenSet>): Promise<AuthResult> {
    try {
      const tokens = await call();
      const session = await this.adoptTokenSet(tokens, { fetchCustomer: true });
      await this.onEstablished(session);
      return { ok: true, session: this.session ?? session };
    } catch (error) {
      if (error instanceof TokenValidationError) return authFailure('invalid_tokens');
      return this.mapAuthError(error);
    }
  }

  // ---------------------------------------------------------------------------
  // 刷新与失效
  // ---------------------------------------------------------------------------

  /** 在访问令牌临近过期时刷新（供 AppClient 的 getAccessToken 调用）。 */
  async ensureFreshAccessToken(): Promise<string | null> {
    const session = this.session;
    if (!session) return null;
    if (this.now() < session.expiresAt - this.refreshSkewMs) return session.accessToken;
    if (!session.refreshToken) {
      await this.expireSession('expired');
      return null;
    }
    const ok = await this.refresh();
    return ok && this.session ? this.session.accessToken : null;
  }

  /** 用 refresh_token 轮换令牌；并发调用共享同一次刷新；失败清除会话并通知 UI 重新登录。 */
  refresh(): Promise<boolean> {
    if (this.refreshPromise) return this.refreshPromise;
    this.refreshPromise = this.doRefresh().finally(() => {
      this.refreshPromise = null;
    });
    return this.refreshPromise;
  }

  private async doRefresh(): Promise<boolean> {
    const session = this.session;
    if (!session || !session.refreshToken) {
      await this.expireSession('refresh_failed');
      return false;
    }
    try {
      const tokens = await refreshTokenSet({
        tokenUrl: this.config.tokenUrl,
        clientId: this.config.oidcClientId,
        refreshToken: session.refreshToken,
        fetch: this.deps.fetch,
      });
      const next = toSessionFromTokenSet(tokens, this.now(), session);
      // 刷新期间会话若已被登出/替换，则放弃写回，避免登出后令牌复活。
      if (this.session !== session) return false;
      this.session = next;
      await this.persistSession(next);
      this.notifyChanged();
      return true;
    } catch (error) {
      this.log('刷新会话失败', { code: errorCode(error) });
      await this.expireSession('refresh_failed');
      return false;
    }
  }

  /** 清除会话并通知 UI（过期、刷新失败或 401 无法恢复时调用）。 */
  async expireSession(reason: SessionExpiredReason = 'unauthorized'): Promise<void> {
    const had = this.session !== null;
    this.session = null;
    this.restored = true;
    await this.safeRemove(SESSION_STORAGE_KEY);
    if (had) {
      try {
        this.deps.onSessionExpired?.(reason);
      } catch (error) {
        this.log('onSessionExpired 回调异常', error);
      }
      this.notifyChanged();
    }
  }

  // ---------------------------------------------------------------------------
  // 登出
  // ---------------------------------------------------------------------------

  /** 登出：尽力调用 /api/v1/auth/logout 与 /oauth2/revoke，无论服务端是否成功都清理本地会话与 pending。 */
  async logout(): Promise<void> {
    const session = this.session;
    const refreshToken = session?.refreshToken;
    await this.clearPending();
    if (session) {
      try {
        await this.authClient.logout(refreshToken ? { refresh_token: refreshToken } : undefined);
      } catch (error) {
        this.log('调用登出接口失败（忽略）', { code: errorCode(error) });
      }
      try {
        await revokeToken({
          revokeUrl: this.config.revokeUrl,
          clientId: this.config.oidcClientId,
          token: refreshToken ?? session.accessToken,
          fetch: this.deps.fetch,
        });
      } catch (error) {
        this.log('调用令牌撤销接口失败（忽略）', { code: errorCode(error) });
      }
    }
    const had = this.session !== null;
    this.session = null;
    this.restored = true;
    await this.safeRemove(SESSION_STORAGE_KEY);
    if (had) {
      try {
        this.deps.onSessionCleared?.();
      } catch (error) {
        this.log('onSessionCleared 回调异常', error);
      }
      this.notifyChanged();
    }
  }

  // ---------------------------------------------------------------------------
  // 内部工具
  // ---------------------------------------------------------------------------

  private async loadPending(): Promise<PendingAuthorization | null> {
    if (this.pending) return this.pending;
    try {
      const raw = await this.secureStorage.getItem(PENDING_AUTH_STORAGE_KEY);
      const parsed = parseStoredPending(raw);
      this.pending = parsed;
      return parsed;
    } catch (error) {
      this.log('读取 pending 授权失败', error);
      return null;
    }
  }

  private async clearPending(): Promise<void> {
    this.pending = null;
    await this.safeRemove(PENDING_AUTH_STORAGE_KEY);
  }

  private async persistSession(session: Session): Promise<void> {
    await this.secureStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session));
  }

  private async fetchCustomerProfileBestEffort(session: Session): Promise<void> {
    try {
      const profile = await this.authClient.getCustomerProfile();
      if (this.session && this.session.accessToken === session.accessToken && profile && typeof profile.id === 'string') {
        this.session = { ...this.session, customer: profile };
        await this.persistSession(this.session);
      }
    } catch (error) {
      // 资料加载失败不影响登录本身（后续进入“我的”页面会再次拉取）。
      this.log('登录后加载会员资料失败（忽略）', { code: errorCode(error) });
    }
  }

  private async onEstablished(session: Session): Promise<void> {
    try {
      await this.deps.onAuthEstablished?.(session);
    } catch (error) {
      this.log('onAuthEstablished 回调异常', error);
    }
    this.notifyChanged();
  }

  private notifyChanged(): void {
    try {
      this.deps.onSessionChanged?.(this.session);
    } catch (error) {
      this.log('onSessionChanged 回调异常', error);
    }
  }

  private mapAuthError(error: unknown): { ok: false; reason: AuthFailureReason; message: string } {
    const norm = normalizeError(error);
    if (norm.category === 'network' || norm.category === 'timeout') return authFailure('network');
    if (norm.category === 'server' || norm.category === 'rate_limited') return authFailure('server');
    if (norm.category === 'unauthorized' || norm.category === 'validation' || norm.category === 'client') return authFailure('invalid_grant');
    if (norm.category === 'config') return { ok: false, reason: 'server', message: '应用配置有误，无法完成登录' };
    return { ok: false, reason: 'server', message: norm.message };
  }

  private async safeRemove(key: string): Promise<void> {
    try {
      await this.secureStorage.removeItem(key);
    } catch (error) {
      this.log('清理安全存储失败', error);
    }
  }

  private log(message: string, detail?: unknown): void {
    try {
      this.deps.logger?.(message, detail);
    } catch {
      // 日志失败不影响主流程
    }
  }
}

export function createSessionManager(deps: SessionManagerDeps): SessionManager {
  return new SessionManager(deps);
}
