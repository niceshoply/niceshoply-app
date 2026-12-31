// 应用启动配置与环境校验（REQ-APP-001）。
// 配置通过构建注入/环境变量传入；生产环境强制 https；禁止把任何密钥写入客户端配置或日志。

export type AppEnv = 'development' | 'staging' | 'production';

export const APP_ENVS: readonly AppEnv[] = ['development', 'staging', 'production'];

export interface AppConfigInput {
  env?: string;
  apiBaseUrl?: string;
  oidcClientId?: string;
  oidcRedirectUri?: string;
  oidcScope?: string;
  oidcAuthorizePath?: string;
  oidcTokenPath?: string;
  oidcRevokePath?: string;
  deepLinkHost?: string;
  requestTimeoutMs?: number | string;
  locale?: string;
  currency?: string;
  supportUrl?: string;
  privacyPolicyUrl?: string;
  termsUrl?: string;
  [key: string]: unknown;
}

export interface AppConfig {
  env: AppEnv;
  apiBaseUrl: string;
  oidcClientId: string;
  oidcRedirectUri: string;
  oidcScope: string;
  authorizeUrl: string;
  tokenUrl: string;
  revokeUrl: string;
  deepLinkHost: string;
  requestTimeoutMs: number;
  locale: string;
  currency: string;
  supportUrl: string;
  privacyPolicyUrl: string;
  termsUrl: string;
}

export type ConfigValidationResult = { ok: true; config: AppConfig } | { ok: false; errors: string[] };

export class AppConfigError extends Error {
  readonly errors: string[];

  constructor(errors: string[]) {
    super(`应用配置校验失败（${errors.length} 项）：${errors.join('；')}`);
    this.name = 'AppConfigError';
    this.errors = errors;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

const DEFAULT_SCOPE = 'openid profile email offline_access';
const DEFAULT_AUTHORIZE_PATH = '/oauth2/authorize';
const DEFAULT_TOKEN_PATH = '/oauth2/token';
const DEFAULT_REVOKE_PATH = '/oauth2/revoke';
const DEFAULT_TIMEOUT_MS = 15_000;
const FORBIDDEN_KEY_RE = /(secret|password|private[-_]?key|api[-_]?key)/i;
const CLIENT_ID_RE = /^[A-Za-z0-9._-]{1,128}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '10.0.2.2']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return LOOPBACK_HOSTS.has(host) || host.endsWith('.localhost');
}

function parseHttpUrl(value: string): URL | null {
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed;
  } catch {
    return null;
  }
}

function normalizeUrl(url: URL): string {
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

function validateBaseUrl(value: unknown, env: AppEnv, errors: string[]): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length === 0) {
    errors.push('apiBaseUrl 不能为空');
    return null;
  }
  const parsed = parseHttpUrl(raw);
  if (!parsed) {
    errors.push('apiBaseUrl 必须是 http/https 绝对地址');
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    errors.push('apiBaseUrl 不得包含用户凭据');
    return null;
  }
  if (parsed.search.length > 0 || parsed.hash.length > 0) {
    errors.push('apiBaseUrl 不得包含查询串或片段');
    return null;
  }
  if (env === 'production' || env === 'staging') {
    if (parsed.protocol !== 'https:') {
      errors.push(`${env} 环境的 apiBaseUrl 必须使用 https`);
      return null;
    }
  } else if (parsed.protocol === 'http:' && !isLoopbackHost(parsed.hostname)) {
    errors.push('开发环境的 apiBaseUrl 仅允许回环地址使用 http');
    return null;
  }
  return normalizeUrl(parsed);
}

function validateRedirectUri(value: unknown, env: AppEnv, errors: string[]): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length === 0) {
    errors.push('oidcRedirectUri 不能为空');
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    errors.push('oidcRedirectUri 必须是绝对地址（自定义 scheme 或 https）');
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    errors.push('oidcRedirectUri 不得包含用户凭据');
    return null;
  }
  const scheme = parsed.protocol.slice(0, -1).toLowerCase();
  if (scheme === 'http') {
    if (env !== 'development' || !isLoopbackHost(parsed.hostname)) {
      errors.push('oidcRedirectUri 不允许使用 http（生产/预发要求 https 或自定义 scheme）');
      return null;
    }
  } else if (scheme === 'https') {
    // 允许
  } else if (['javascript', 'data', 'file', 'blob', 'about'].includes(scheme)) {
    errors.push('oidcRedirectUri 使用了不安全的协议');
    return null;
  } else if (!/^[a-z][a-z0-9+.-]*$/.test(scheme)) {
    errors.push('oidcRedirectUri 协议格式非法');
    return null;
  }
  return raw;
}

function validatePath(value: unknown, fallback: string, name: string, errors: string[]): string {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value !== 'string') {
    errors.push(`${name} 必须是相对路径`);
    return fallback;
  }
  const path = value.trim();
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('?') || path.includes('#') || path.includes('://')) {
    errors.push(`${name} 必须是以 / 开头的相对路径`);
    return fallback;
  }
  return path.replace(/\/+$/, '') || fallback;
}

function validateOptionalHttpsUrl(value: unknown, name: string, errors: string[]): string | null {
  if (value === undefined || value === null || value === '') return null;
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    errors.push(`${name} 必须是 https 绝对地址`);
    return null;
  }
  if (parsed.protocol !== 'https:') {
    errors.push(`${name} 必须使用 https`);
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    errors.push(`${name} 不得包含用户凭据`);
    return null;
  }
  if (raw.length > 500) {
    errors.push(`${name} 过长（最多 500 个字符）`);
    return null;
  }
  return parsed.toString();
}

/** 收集输入对象里疑似密钥的字段名（只返回字段名，绝不返回字段值）。 */
export function findSecretLikeKeys(input: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEY_RE.test(key)) {
      const value = input[key];
      if (value !== undefined && value !== null && String(value).trim().length > 0) {
        keys.push(key);
      }
    }
  }
  return keys;
}

/**
 * 校验应用配置并归一化为运行期 AppConfig。纯函数，可在启动时单测。
 * 错误消息只包含字段名与规则，不回显任何敏感值。
 */
export function validateAppConfig(input: AppConfigInput): ConfigValidationResult {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ['应用配置必须是对象'] };
  }

  for (const key of findSecretLikeKeys(input)) {
    errors.push(`禁止在客户端配置中提供密钥类字段：${key}`);
  }

  const envRaw = typeof input.env === 'string' ? input.env.trim() : '';
  let env: AppEnv | null = null;
  if (envRaw.length === 0) {
    errors.push('APP_ENV 未设置（应为 development/staging/production）');
  } else if ((APP_ENVS as readonly string[]).includes(envRaw)) {
    env = envRaw as AppEnv;
  } else {
    errors.push(`APP_ENV 非法：${envRaw}（应为 development/staging/production）`);
  }
  const effectiveEnv: AppEnv = env ?? 'production';

  const apiBaseUrl = validateBaseUrl(input.apiBaseUrl, effectiveEnv, errors);

  const clientId = typeof input.oidcClientId === 'string' ? input.oidcClientId.trim() : '';
  if (clientId.length === 0) errors.push('oidcClientId 不能为空');
  else if (!CLIENT_ID_RE.test(clientId)) errors.push('oidcClientId 格式非法（仅允许字母数字 . _ -，最多 128 位）');

  const redirectUri = validateRedirectUri(input.oidcRedirectUri, effectiveEnv, errors);

  const scope = typeof input.oidcScope === 'string' && input.oidcScope.trim().length > 0 ? input.oidcScope.trim() : DEFAULT_SCOPE;
  if (!scope.split(/\s+/).includes('openid')) errors.push('oidcScope 必须包含 openid');

  const authorizePath = validatePath(input.oidcAuthorizePath, DEFAULT_AUTHORIZE_PATH, 'oidcAuthorizePath', errors);
  const tokenPath = validatePath(input.oidcTokenPath, DEFAULT_TOKEN_PATH, 'oidcTokenPath', errors);
  const revokePath = validatePath(input.oidcRevokePath, DEFAULT_REVOKE_PATH, 'oidcRevokePath', errors);

  let deepLinkHost = '';
  const hostRaw = typeof input.deepLinkHost === 'string' ? input.deepLinkHost.trim() : '';
  if (hostRaw.length > 0) {
    if (hostRaw.includes('://') || hostRaw.includes('/') || /\s/.test(hostRaw)) {
      errors.push('deepLinkHost 只填写主机名（不含协议与路径）');
    } else {
      deepLinkHost = hostRaw.toLowerCase();
    }
  } else if (apiBaseUrl) {
    deepLinkHost = new URL(apiBaseUrl).hostname.toLowerCase();
  }
  if (effectiveEnv === 'production' && deepLinkHost.length === 0) {
    errors.push('生产环境必须配置 deepLinkHost');
  }

  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (input.requestTimeoutMs !== undefined && input.requestTimeoutMs !== '') {
    const parsed = typeof input.requestTimeoutMs === 'number' ? input.requestTimeoutMs : Number(input.requestTimeoutMs);
    if (!Number.isInteger(parsed) || parsed < 1000 || parsed > 120_000) {
      errors.push('requestTimeoutMs 必须是 1000~120000 之间的整数');
    } else {
      timeoutMs = parsed;
    }
  }

  const localeRaw = typeof input.locale === 'string' && input.locale.trim().length > 0 ? input.locale.trim() : 'zh-CN';
  if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(localeRaw)) errors.push('locale 格式非法（示例：zh-CN）');

  const currencyRaw = typeof input.currency === 'string' && input.currency.trim().length > 0 ? input.currency.trim().toUpperCase() : 'USD';
  if (!/^[A-Z]{3}$/.test(currencyRaw)) errors.push('currency 必须为 3 位 ISO 4217 代码');

  const supportUrl = validateOptionalHttpsUrl(input.supportUrl, 'supportUrl', errors);
  const privacyPolicyUrl = validateOptionalHttpsUrl(input.privacyPolicyUrl, 'privacyPolicyUrl', errors);
  const termsUrl = validateOptionalHttpsUrl(input.termsUrl, 'termsUrl', errors);

  if (errors.length > 0 || !env || !apiBaseUrl || !redirectUri) {
    return { ok: false, errors: errors.length > 0 ? errors : ['应用配置校验失败'] };
  }

  const baseHost = deepLinkHost || new URL(apiBaseUrl).hostname.toLowerCase();
  const authorizeUrl = `${apiBaseUrl}${authorizePath}`;
  const tokenUrl = `${apiBaseUrl}${tokenPath}`;
  const revokeUrl = `${apiBaseUrl}${revokePath}`;

  const config: AppConfig = {
    env,
    apiBaseUrl,
    oidcClientId: clientId,
    oidcRedirectUri: redirectUri,
    oidcScope: scope,
    authorizeUrl,
    tokenUrl,
    revokeUrl,
    deepLinkHost: baseHost,
    requestTimeoutMs: timeoutMs,
    locale: localeRaw,
    currency: currencyRaw,
    supportUrl: supportUrl ?? `https://${baseHost}/support`,
    privacyPolicyUrl: privacyPolicyUrl ?? `https://${baseHost}/privacy-policy`,
    termsUrl: termsUrl ?? `https://${baseHost}/terms`,
  };
  return { ok: true, config };
}

/** 校验失败时抛出 AppConfigError（错误清单不含敏感值）。 */
export function createAppConfig(input: AppConfigInput): AppConfig {
  const result = validateAppConfig(input);
  if (!result.ok) throw new AppConfigError(result.errors);
  return result.config;
}

/** 从环境变量（如 process.env / 构建注入对象）读取原始配置输入。 */
export function readConfigFromEnv(env: Record<string, string | undefined>): AppConfigInput {
  const pick = (key: string): string | undefined => {
    const value = env[key];
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
  };
  return {
    env: pick('APP_ENV'),
    apiBaseUrl: pick('API_BASE_URL'),
    oidcClientId: pick('OIDC_CLIENT_ID'),
    oidcRedirectUri: pick('OIDC_REDIRECT_URI'),
    oidcScope: pick('OIDC_SCOPE'),
    oidcAuthorizePath: pick('OIDC_AUTHORIZE_PATH'),
    oidcTokenPath: pick('OIDC_TOKEN_PATH'),
    oidcRevokePath: pick('OIDC_REVOKE_PATH'),
    deepLinkHost: pick('DEEP_LINK_HOST'),
    requestTimeoutMs: pick('REQUEST_TIMEOUT_MS'),
    locale: pick('DEFAULT_LOCALE'),
    currency: pick('DEFAULT_CURRENCY'),
    supportUrl: pick('SUPPORT_URL'),
    privacyPolicyUrl: pick('PRIVACY_POLICY_URL'),
    termsUrl: pick('TERMS_URL'),
  };
}
