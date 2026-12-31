// 日志脱敏工具：token 只存 secureStorage，绝不进入日志、普通缓存或错误消息。

import type { Session } from './session';

const SENSITIVE_KEY_RE = /(authorization|access[_-]?token|refresh[_-]?token|id[_-]?token|password|secret|cookie|set-cookie|card[_-]?number|cvv)/i;

/** 日志安全的会话摘要（不含任何令牌原文）。 */
export function toLogSafeSession(session: Session | null | undefined): { authenticated: boolean; customerId?: string; expiresAt?: number; hasRefreshToken: boolean } {
  if (!session) return { authenticated: false, hasRefreshToken: false };
  return {
    authenticated: true,
    customerId: session.customer?.id,
    expiresAt: session.expiresAt,
    hasRefreshToken: Boolean(session.refreshToken),
  };
}

/** 对请求/响应头做脱敏（Authorization、Cookie 等替换为 ***）。 */
export function redactHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [key, value] of Object.entries(headers)) {
    out[key] = SENSITIVE_KEY_RE.test(key) ? '***' : value;
  }
  return out;
}

/** 深度脱敏任意对象中的敏感字段（用于调试日志上报；不修改入参）。 */
export function redactForLog(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((item) => redactForLog(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? '***' : redactForLog(item, depth + 1);
    }
    return out;
  }
  return value;
}
