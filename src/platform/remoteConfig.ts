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

// ---------------------------------------------------------------------------
// 公开 feature flags（GET /api/v1/meta/flags，契约 operationId: getClientFlags）
// ---------------------------------------------------------------------------

/**
 * 已登记且 `client_visible=true` 的 feature flag key（与 niceshoply `docs/spec/flags.md`
 * 及 `api/internal/platform/flags.Registry` 保持一致）。
 * 客户端只消费此列表内的 key；服务端下发的其它 key（未在本 App 登记的开关）一律忽略。
 */
export const CLIENT_VISIBLE_FLAG_KEYS = [
  'niceshoply.storefront.new_nav',
  'niceshoply.catalog.search_v2',
  'niceshoply.checkout.express',
] as const;

export type ClientVisibleFlagKey = (typeof CLIENT_VISIBLE_FLAG_KEYS)[number];

/** 本 App 消费的 flag key 常量（禁止在业务代码中散落硬编码 key 字符串）。 */
export const FLAG_KEYS = {
  storefrontNewNav: 'niceshoply.storefront.new_nav',
  catalogSearchV2: 'niceshoply.catalog.search_v2',
  checkoutExpress: 'niceshoply.checkout.express',
} as const satisfies Record<string, ClientVisibleFlagKey>;

/** 远程配置默认值（未加载、加载失败或离线时的安全回退：维护关闭、无公告、全部 flag 关闭）。 */
export function createDefaultRemoteConfig(): RemoteConfig {
  return {
    maintenance: false,
    maintenanceMessage: null,
    announcement: null,
    flags: {},
    supportUrl: null,
    privacyPolicyUrl: null,
    termsUrl: null,
    minSupportedVersion: null,
  };
}

export const DEFAULT_REMOTE_CONFIG: Readonly<RemoteConfig> = createDefaultRemoteConfig();

/** 当前远程配置中某个客户端可见 flag 是否开启：只有严格的布尔 true 才视为开启（默认关闭）。 */
export function isRemoteFlagEnabled(
  config: Pick<RemoteConfig, 'flags'> | null | undefined,
  key: ClientVisibleFlagKey,
): boolean {
  return config?.flags?.[key] === true;
}

/**
 * 清洗 `GET /api/v1/meta/flags` 响应（契约 `ClientFlags`）：
 * `{ "flags": { "<key>": { "enabled": boolean, "variant"?: object | null } } }`。
 * - 只提取 `enabled` 布尔值，`variant` 不进入客户端安全配置（不保留任意变体数据）；
 * - 不在 `CLIENT_VISIBLE_FLAG_KEYS` 内的 flag key 记入 `ignoredKeys`（未登记/内部开关不下发到状态）；
 * - 已登记 key 的 `enabled` 缺失或非布尔 → 整个响应视为非法（ok=false），调用方回落默认配置；
 * - 顶层其它字段（契约不允许）交给 `sanitizeRemoteConfig` 白名单处理：安全敏感键整体拒绝、
 *   白名单展示字段（如未来远程配置源同发 maintenance/announcement）保留、未知键忽略；
 * - 最终结果始终经过 `sanitizeRemoteConfig`，保证只包含白名单内的安全子集。
 */
export function sanitizeFlagsPayload(raw: unknown): RemoteConfigSanitizeResult {
  if (!isRecord(raw)) {
    return { ok: false, config: {}, errors: ['flags 响应必须是包含 flags 对象的 JSON 对象'], rejectedKeys: [], ignoredKeys: [] };
  }
  const topLevelKeys = Object.keys(raw).filter((key) => key !== 'flags');
  if (!isRecord(raw.flags)) {
    return {
      ok: false,
      config: {},
      errors: ['flags 响应必须是包含 flags 对象的 JSON 对象'],
      rejectedKeys: [],
      ignoredKeys: topLevelKeys,
    };
  }

  const allowed = new Set<string>(CLIENT_VISIBLE_FLAG_KEYS);
  const flags: Record<string, boolean> = {};
  const ignoredFlagKeys: string[] = [];
  const errors: string[] = [];
  for (const [key, value] of Object.entries(raw.flags)) {
    if (!allowed.has(key)) {
      ignoredFlagKeys.push(key);
      continue;
    }
    if (!isRecord(value) || typeof value.enabled !== 'boolean') {
      errors.push(`flags.${key}.enabled 必须为布尔值`);
      continue;
    }
    flags[key] = value.enabled; // 仅布尔值；variant 不进入客户端状态
  }
  if (errors.length > 0) {
    return { ok: false, config: {}, errors, rejectedKeys: [], ignoredKeys: ignoredFlagKeys };
  }

  // 顶层字段 + 归一化后的布尔 flags 一并交给白名单清洗（敏感键整体拒绝、未知键忽略）。
  const candidate: Record<string, unknown> = { flags };
  for (const key of topLevelKeys) candidate[key] = raw[key];
  const sanitized = sanitizeRemoteConfig(candidate);
  return {
    ok: sanitized.ok,
    config: sanitized.config,
    errors: sanitized.errors,
    rejectedKeys: sanitized.rejectedKeys,
    ignoredKeys: [...ignoredFlagKeys, ...sanitized.ignoredKeys],
  };
}
