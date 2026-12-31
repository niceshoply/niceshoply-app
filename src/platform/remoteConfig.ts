// 远程配置基础安全校验（REQ-APP-001）：
// 远程配置只能覆盖非安全敏感的白名单展示字段，绝不允许改写 API/OIDC 地址或注入密钥。

export interface RemoteConfig {
  maintenance: boolean;
  maintenanceMessage: string | null;
  announcement: string | null;
  flags: Record<string, boolean>;
  supportUrl: string | null;
  privacyPolicyUrl: string | null;
  termsUrl: string | null;
  minSupportedVersion: string | null;
}

export interface RemoteConfigSanitizeResult {
  ok: boolean;
  config: Partial<RemoteConfig>;
  errors: string[];
  rejectedKeys: string[];
  ignoredKeys: string[];
}

export const REMOTE_CONFIG_ALLOWED_KEYS = [
  'maintenance',
  'maintenanceMessage',
  'announcement',
  'flags',
  'supportUrl',
  'privacyPolicyUrl',
  'termsUrl',
  'minSupportedVersion',
] as const;

export const REMOTE_CONFIG_FORBIDDEN_KEYS = [
  'apiBaseUrl',
  'oidcClientId',
  'oidcRedirectUri',
  'oidcScope',
  'authorizeUrl',
  'tokenUrl',
  'revokeUrl',
  'env',
  'deepLinkHost',
] as const;

const MAX_FLAGS = 50;
const MAX_TEXT = 500;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const SENSITIVE_KEY_RE = /(secret|password|private[-_]?key|token|apikey|api[-_]?key)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isHttpsUrl(value: string): boolean {
  if (value.length > MAX_TEXT) return false;
  try {
    const parsed = new URL(value);
    return (
      parsed.protocol === 'https:' &&
      parsed.username.length === 0 &&
      parsed.password.length === 0 &&
      parsed.hash.length === 0
    );
  } catch {
    return false;
  }
}

/**
 * 清洗远程配置：只接受白名单字段并做类型/安全校验。
 * - 出现安全敏感字段（API/OIDC 地址、env、任何密钥类字段）→ 整体拒绝（ok=false）；
 * - 未知字段忽略并记录在 ignoredKeys；
 * - 白名单字段类型/取值非法 → 整体拒绝并列明错误。
 */
export function sanitizeRemoteConfig(raw: unknown): RemoteConfigSanitizeResult {
  const base: RemoteConfigSanitizeResult = { ok: true, config: {}, errors: [], rejectedKeys: [], ignoredKeys: [] };
  if (!isRecord(raw)) {
    return { ...base, ok: false, errors: ['远程配置必须是 JSON 对象'] };
  }
  const allowed = new Set<string>(REMOTE_CONFIG_ALLOWED_KEYS);
  const forbidden = new Set<string>(REMOTE_CONFIG_FORBIDDEN_KEYS);
  const config: Partial<RemoteConfig> = {};
  const errors: string[] = [];
  const rejectedKeys: string[] = [];
  const ignoredKeys: string[] = [];

  for (const key of Object.keys(raw)) {
    if (forbidden.has(key) || SENSITIVE_KEY_RE.test(key)) {
      rejectedKeys.push(key);
    } else if (!allowed.has(key)) {
      ignoredKeys.push(key);
    }
  }
  if (rejectedKeys.length > 0) {
    return {
      ok: false,
      config: {},
      errors: [`远程配置包含不允许覆盖的安全敏感字段：${rejectedKeys.join(', ')}`],
      rejectedKeys,
      ignoredKeys,
    };
  }

  if (raw.maintenance !== undefined) {
    if (typeof raw.maintenance !== 'boolean') errors.push('maintenance 必须为布尔值');
    else config.maintenance = raw.maintenance;
  }
  for (const field of ['maintenanceMessage', 'announcement'] as const) {
    const value = raw[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== 'string') errors.push(`${field} 必须为字符串`);
    else if (value.length > MAX_TEXT) errors.push(`${field} 过长（最多 ${MAX_TEXT} 个字符）`);
    else config[field] = value;
  }
  if (raw.flags !== undefined) {
    if (!isRecord(raw.flags)) {
      errors.push('flags 必须为对象');
    } else {
      const entries = Object.entries(raw.flags);
      if (entries.length > MAX_FLAGS) errors.push(`flags 最多 ${MAX_FLAGS} 个开关`);
      const flags: Record<string, boolean> = {};
      for (const [flagKey, flagValue] of entries) {
        if (!/^[a-z][a-z0-9_.-]{0,63}$/i.test(flagKey)) {
          errors.push(`flags 键名非法：${flagKey}`);
        } else if (typeof flagValue !== 'boolean') {
          errors.push(`flags.${flagKey} 必须为布尔值`);
        } else {
          flags[flagKey] = flagValue;
        }
      }
      if (errors.length === 0) config.flags = flags;
    }
  }
  for (const field of ['supportUrl', 'privacyPolicyUrl', 'termsUrl'] as const) {
    const value = raw[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string' || !isHttpsUrl(value)) errors.push(`${field} 必须是 https 绝对地址（不含凭据）`);
    else config[field] = value;
  }
  if (raw.minSupportedVersion !== undefined && raw.minSupportedVersion !== null && raw.minSupportedVersion !== '') {
    if (typeof raw.minSupportedVersion !== 'string' || !SEMVER_RE.test(raw.minSupportedVersion)) {
      errors.push('minSupportedVersion 必须为 x.y.z 语义化版本号');
    } else {
      config.minSupportedVersion = raw.minSupportedVersion;
    }
  }

  if (errors.length > 0) {
    return { ok: false, config: {}, errors, rejectedKeys: [], ignoredKeys };
  }
  return { ok: true, config, errors: [], rejectedKeys: [], ignoredKeys };
}
