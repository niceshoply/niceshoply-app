// 错误归一与中文用户消息映射：把 SDK 的 ApiError、网络异常、超时、配置错误统一为 NormalizedError。

import { ApiError, SdkConfigError, isApiError } from '@niceshoply/sdk-ts';

export type ErrorCategory =
  | 'network'
  | 'timeout'
  | 'cancelled'
  | 'unauthorized'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'validation'
  | 'rate_limited'
  | 'server'
  | 'client'
  | 'config'
  | 'unknown';

export interface NormalizedError {
  category: ErrorCategory;
  status?: number;
  code?: string;
  /** 面向用户的中文可读消息（可直接展示） */
  message: string;
  /** 是否适合自动/手动重试（网络错误、超时、429、5xx） */
  retryable: boolean;
  requestId?: string;
}

/** 契约错误码 → 中文提示（CONVENTIONS.md §1.1）。 */
export const CODE_USER_MESSAGES: Readonly<Record<string, string>> = {
  AUTH_UNAUTHENTICATED: '登录已过期，请重新登录',
  AUTH_TOKEN_EXPIRED: '登录已过期，请重新登录',
  AUTH_FORBIDDEN: '没有权限执行此操作',
  AUTH_INSUFFICIENT_SCOPE: '当前登录授权不足，请重新登录后再试',
  VALIDATION_FAILED: '提交的信息校验未通过，请检查后重试',
  VALIDATION_REQUIRED_FIELD: '必填信息缺失，请补充后重试',
  VALIDATION_INVALID_FORMAT: '提交的信息格式不正确，请检查后重试',
  VALIDATION_OUT_OF_RANGE: '提交的数值或长度超出允许范围',
  VALIDATION_UNSUPPORTED_VALUE: '提交了暂不支持的选项值',
  CONFLICT_VERSION: '数据已被修改，请刷新后重试',
  CONFLICT_DUPLICATE: '提交的数据已存在',
  CONFLICT_IDEMPOTENCY: '请求重复或与之前的请求不一致，请刷新后重试',
  CONFLICT_STATE: '当前状态不支持该操作，请刷新后重试',
  STOCK_UNAVAILABLE: '部分商品库存不足，请调整数量后重试',
  PRICE_CHANGED: '价格已变化，请重新确认结算金额',
  NOT_FOUND: '请求的内容不存在或已下架',
  RATE_LIMITED: '操作过于频繁，请稍后再试',
  UPSTREAM_UNAVAILABLE: '支付或外部服务暂时不可用，请稍后重试',
  INTERNAL_ERROR: '服务暂时不可用，请稍后重试',
  UNKNOWN_ERROR: '服务返回了未知错误，请稍后重试',
};

const NETWORK_MESSAGE_RE =
  /(network request failed|failed to fetch|load failed|networkerror|econnrefused|econnreset|enotfound|etimedout|socket|network error|internet connection)/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function looksLikeNetworkError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === 'TypeError') return true;
  return NETWORK_MESSAGE_RE.test(error.message);
}

function mapStatusToCategory(status: number): ErrorCategory {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  if (status === 400 || status === 422) return 'validation';
  if (status >= 400 && status < 500) return 'client';
  return 'unknown';
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function detailsSummary(details: unknown): string | null {
  if (!Array.isArray(details) || details.length === 0) return null;
  const parts: string[] = [];
  for (const item of details) {
    if (!isRecord(item)) continue;
    const field = typeof item.field === 'string' && item.field.length > 0 ? item.field : null;
    const reason = typeof item.reason === 'string' ? item.reason : '';
    if (field && reason) parts.push(`${field}（${reason}）`);
    else if (field) parts.push(field);
    else if (reason) parts.push(reason);
  }
  return parts.length > 0 ? `字段问题：${parts.slice(0, 5).join('、')}` : null;
}

/** 把任意异常归一为 NormalizedError（不泄露 token、堆栈或请求体）。 */
export function normalizeError(error: unknown): NormalizedError {
  if (isApiError(error) || error instanceof ApiError) {
    const apiError = error as ApiError;
    const status = apiError.status;
    const code = apiError.code;
    const category = mapStatusToCategory(status);
    let message = CODE_USER_MESSAGES[code];
    if (!message) {
      if (category === 'unauthorized') message = '登录已过期，请重新登录';
      else if (category === 'forbidden') message = '没有权限执行此操作';
      else if (category === 'not_found') message = '请求的内容不存在或已下架';
      else if (category === 'conflict') message = '操作冲突，请刷新后重试';
      else if (category === 'rate_limited') message = '操作过于频繁，请稍后再试';
      else if (category === 'server') message = '服务暂时不可用，请稍后重试';
      else if (category === 'validation') message = '提交的信息校验未通过，请检查后重试';
      else if (category === 'client') message = '请求未能完成，请检查后重试';
      else message = '服务返回了未知错误，请稍后重试';
    }
    if ((category === 'validation' || code === 'VALIDATION_FAILED') && detailsSummary(apiError.details)) {
      message = `${message}（${detailsSummary(apiError.details)}）`;
    }
    return {
      category,
      status,
      code,
      message,
      retryable: isRetryableStatus(status),
      requestId: apiError.requestId,
    };
  }

  if (error instanceof SdkConfigError) {
    return { category: 'config', message: '应用配置有误，请稍后重试或联系客服', retryable: false };
  }

  if (error instanceof Error) {
    if (error.name === 'TimeoutError') {
      return { category: 'timeout', message: '请求超时，请检查网络后重试', retryable: true };
    }
    if (error.name === 'AbortError') {
      return { category: 'cancelled', message: '请求已取消', retryable: false };
    }
    if (looksLikeNetworkError(error)) {
      return { category: 'network', message: '网络连接失败，请检查网络后重试', retryable: true };
    }
    return { category: 'unknown', message: error.message.trim() || '发生未知错误，请稍后重试', retryable: false };
  }

  return { category: 'unknown', message: '发生未知错误，请稍后重试', retryable: false };
}

/** 取用户可读中文消息。 */
export function toUserMessage(error: unknown): string {
  return normalizeError(error).message;
}

/** 判断异常是否适合重试（网络错误、超时、429、5xx）。 */
export function isRetryableError(error: unknown): boolean {
  return normalizeError(error).retryable;
}

/** 判断异常是否为 401 未认证。 */
export function isUnauthorizedError(error: unknown): boolean {
  return (isApiError(error) || error instanceof ApiError) && (error as ApiError).status === 401;
}

/** 读取 ApiError 的 code（非 ApiError 返回 undefined）。 */
export function errorCode(error: unknown): string | undefined {
  if (isApiError(error) || error instanceof ApiError) return (error as ApiError).code;
  return undefined;
}
