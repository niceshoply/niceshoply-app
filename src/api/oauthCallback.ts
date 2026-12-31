// OIDC 授权码回调解析纯函数（防 CSRF / 重放 / 参数污染）。

import { matchesRedirectUri } from '../platform/linking';

/** 登录发起时保存在安全存储中的待完成授权（state + PKCE verifier）。 */
export interface PendingAuthorization {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  createdAt: number;
  authorizeUrl?: string;
}

export type RedeemFailureReason =
  | 'no_pending'
  | 'invalid_url'
  | 'redirect_mismatch'
  | 'invalid_callback'
  | 'state_mismatch'
  | 'expired'
  | 'provider_error'
  | 'missing_code';

export type RedeemResult =
  | { ok: true; code: string; state: string }
  | { ok: false; reason: RedeemFailureReason; error?: string; errorDescription?: string };

export const PENDING_AUTH_MAX_AGE_MS = 10 * 60 * 1000;

function fail(reason: RedeemFailureReason, extra?: { error?: string; errorDescription?: string }): RedeemResult {
  return { ok: false, reason, ...extra };
}

function cleanText(value: string | null): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  // eslint-disable-next-line no-control-regex
  return trimmed.replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 200);
}

/**
 * 校验并解析 OIDC 回调 URL：
 * 1. 必须存在 pending 授权（否则视为重复/重放回调）；
 * 2. URL 合法且与 pending.redirectUri 一致；
 * 3. 不允许 code/state/error 参数重复（参数污染）；
 * 4. state 必须与 pending.state 完全一致（防 CSRF）；
 * 5. pending 不得过期；
 * 6. 授权服务器返回 error 时拒绝并透传描述；
 * 7. 缺少 code 时拒绝。
 */
export function redeemAuthorizationCode(
  callbackUrl: string,
  pending: PendingAuthorization | null | undefined,
  options: { now?: number; maxAgeMs?: number } = {},
): RedeemResult {
  if (!pending || typeof pending.state !== 'string' || pending.state.length === 0 || typeof pending.codeVerifier !== 'string' || pending.codeVerifier.length === 0) {
    return fail('no_pending');
  }
  if (typeof callbackUrl !== 'string' || callbackUrl.trim().length === 0) return fail('invalid_url');
  let url: URL;
  try {
    url = new URL(callbackUrl.trim());
  } catch {
    return fail('invalid_url');
  }
  if (url.username.length > 0 || url.password.length > 0) return fail('invalid_url');
  if (!matchesRedirectUri(callbackUrl.trim(), pending.redirectUri)) return fail('redirect_mismatch');

  const params = url.searchParams;
  const codes = params.getAll('code');
  const states = params.getAll('state');
  const errors = params.getAll('error');
  if (codes.length > 1 || states.length > 1 || errors.length > 1) return fail('invalid_callback');

  const state = states[0] ?? '';
  if (state.length === 0 || state !== pending.state) return fail('state_mismatch');

  const now = options.now ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? PENDING_AUTH_MAX_AGE_MS;
  if (!Number.isFinite(pending.createdAt) || now - pending.createdAt > maxAgeMs) return fail('expired');

  if (errors.length === 1) {
    const error = cleanText(errors[0] ?? null);
    const errorDescription = cleanText(params.get('error_description'));
    return fail('provider_error', { error, errorDescription });
  }

  const code = cleanText(codes[0] ?? null);
  if (!code) return fail('missing_code');
  return { ok: true, code, state };
}
