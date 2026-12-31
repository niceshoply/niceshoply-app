// 弱网重试与指数退避（SDK 传输层不做自动重试，由 App 业务/平台层统一负责）。
// 只对网络错误、超时、429 与 5xx 重试；4xx 不重试。写请求必须携带显式幂等键才允许重试。

import { isRetryableError } from './errors';

export interface RetryPolicy {
  /** 最多尝试次数（含首次），>= 1 */
  maxAttempts: number;
  /** 首次退避基数（毫秒） */
  baseDelayMs: number;
  /** 单次退避上限（毫秒） */
  maxDelayMs: number;
  /** 抖动比例 0~1（默认 0.2） */
  jitterRatio?: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 300,
  maxDelayMs: 5_000,
  jitterRatio: 0.2,
};

export interface RetryInfo {
  attempt: number;
  delayMs: number;
  error: unknown;
}

export interface WithRetryOptions {
  policy?: RetryPolicy;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onRetry?: (info: RetryInfo) => void;
  /** 自定义可重试判定（默认 isRetryableError） */
  retryable?: (error: unknown) => boolean;
  /** 外部取消信号：已取消时不再继续重试 */
  signal?: AbortSignal;
}

/**
 * 计算第 attempt 次重试（从 1 开始）的退避延迟：
 * baseDelayMs * 2^(attempt-1)，上限 maxDelayMs，并叠加 [0, jitterRatio] 比例的随机抖动。
 */
export function computeBackoffDelay(attempt: number, policy: RetryPolicy = DEFAULT_RETRY_POLICY, random: () => number = Math.random): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const base = Math.max(0, policy.baseDelayMs);
  const max = Math.max(base, policy.maxDelayMs);
  const exponential = Math.min(max, base * 2 ** (safeAttempt - 1));
  const jitterRatio = Math.min(1, Math.max(0, policy.jitterRatio ?? 0));
  const jitter = exponential * jitterRatio * Math.min(1, Math.max(0, random()));
  return Math.min(max, Math.round(exponential + jitter));
}

/** 带退避重试执行异步操作；重试耗尽后抛出最后一次错误。 */
export async function withRetry<T>(operation: () => Promise<T>, options: WithRetryOptions = {}): Promise<T> {
  const policy = options.policy ?? DEFAULT_RETRY_POLICY;
  const maxAttempts = Math.max(1, Math.floor(policy.maxAttempts));
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const random = options.random ?? Math.random;
  const retryable = options.retryable ?? isRetryableError;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      const isLast = attempt >= maxAttempts;
      if (isLast || !retryable(error) || options.signal?.aborted) {
        throw error;
      }
      const delayMs = computeBackoffDelay(attempt, policy, random);
      options.onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }
  throw lastError;
}
