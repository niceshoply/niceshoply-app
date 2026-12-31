// 幂等键工具（契约：Idempotency-Key 16~255 字符；推荐 UUID v4）。
// 结算下单与支付创建必须在“同一逻辑提交”的重试之间复用同一个键，成功/更换报价后轮换新键。

import { createIdempotencyKey } from '@niceshoply/sdk-ts';

const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuidV4(value: string): boolean {
  return typeof value === 'string' && UUID_V4_RE.test(value);
}

export function isValidIdempotencyKey(value: string): boolean {
  return typeof value === 'string' && value.length >= 16 && value.length <= 255 && !/[\u0000-\u001f\u007f\s]/.test(value);
}

/** 生成一个 UUID v4 幂等键（委托 SDK 的 createIdempotencyKey，兼容无 WebCrypto 的 RN 环境）。 */
export function withIdempotencyKey(): string {
  const key = createIdempotencyKey();
  if (!isValidIdempotencyKey(key)) {
    throw new Error('生成的幂等键不满足契约长度要求');
  }
  return key;
}

export interface IdempotencyScope {
  /** 当前已持有的键（没有则为 null） */
  current(): string | null;
  /** 取当前键；没有则生成并记住 */
  acquire(): string;
  /** 丢弃当前键（下一次 acquire 生成新键） */
  clear(): void;
  /** 丢弃并立即生成新键 */
  rotate(): string;
}

/**
 * 幂等键作用域：一次逻辑提交（如一次结算下单/一次支付创建）内 acquire() 始终返回同一个键，
 * 重试复用；成功后 clear()，下一次逻辑提交获得新键。
 */
export function createIdempotencyScope(generate: () => string = withIdempotencyKey): IdempotencyScope {
  let key: string | null = null;
  return {
    current: () => key,
    acquire: () => {
      if (key === null) {
        const next = generate();
        if (!isValidIdempotencyKey(next)) throw new Error('幂等键不满足契约长度要求（16~255 字符）');
        key = next;
      }
      return key;
    },
    clear: () => {
      key = null;
    },
    rotate: () => {
      key = null;
      return (key = generate());
    },
  };
}
