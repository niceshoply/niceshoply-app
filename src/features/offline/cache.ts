// 离线缓存（REQ-APP-011）：只缓存“可展示数据”（商品列表/详情、分类、订单只读快照），
// 带 TTL 与来源标记 source='cache'；结算报价、下单、支付、购物车等交易数据绝不入离线缓存。

import type { KeyValueStorage } from '../../platform/storage';

export const CACHEABLE_KINDS = ['product-list', 'product-detail', 'collections', 'orders', 'order-detail'] as const;
export type CacheKind = (typeof CACHEABLE_KINDS)[number];

/** 明确禁止缓存的交易/敏感数据类型（仅用于文档与测试断言）。 */
export const DENIED_CACHE_KINDS = ['checkout-quote', 'order-create', 'payment-create', 'payment', 'cart', 'session'] as const;

export const CACHE_KEY_PREFIX = 'niceshoply.cache.v1:';
export const CACHE_INDEX_KEY = `${CACHE_KEY_PREFIX}_index`;
export const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

const SENSITIVE_KEY_RE = /(access[_-]?token|refresh[_-]?token|id[_-]?token|password|secret|authorization|cvv|card[_-]?number|client[_-]?secret)/i;

export class OfflineCachePolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OfflineCachePolicyError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export interface CacheEntry<T> {
  kind: CacheKind;
  key: string;
  data: T;
  storedAt: number;
  expiresAt: number;
  /** 来源标记：读到缓存时 UI 应提示“离线缓存/非实时数据” */
  source: 'cache';
}

export interface OfflineCacheOptions {
  defaultTtlMs?: number;
}

export function isCacheableKind(kind: string): kind is CacheKind {
  return (CACHEABLE_KINDS as readonly string[]).includes(kind);
}

/** 递归检查对象/数组中是否包含令牌、密码等敏感字段名。 */
export function containsSensitiveFields(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.some((item) => containsSensitiveFields(item, depth + 1));
  if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(key)) return true;
      if (containsSensitiveFields(item, depth + 1)) return true;
    }
  }
  return false;
}

/**
 * 基于 KeyValueStorage 的离线缓存：
 * - write 只接受 CACHEABLE_KINDS 白名单中的类型，交易类类型抛 OfflineCachePolicyError；
 * - read 对过期条目返回 null 并顺手清理；来源一律标记为 'cache'；
 * - 每条记录带 storedAt/expiresAt（TTL）。
 */
export class OfflineCache {
  private readonly storage: KeyValueStorage;
  private readonly defaultTtlMs: number;

  constructor(storage: KeyValueStorage, options: OfflineCacheOptions = {}) {
    this.storage = storage;
    this.defaultTtlMs = options.defaultTtlMs ?? DEFAULT_CACHE_TTL_MS;
  }

  private entryKey(kind: CacheKind, key: string): string {
    return `${CACHE_KEY_PREFIX}${kind}:${key}`;
  }

  private async loadIndex(): Promise<string[]> {
    const raw = await this.storage.getItem(CACHE_INDEX_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  private async saveIndex(keys: string[]): Promise<void> {
    if (keys.length === 0) await this.storage.removeItem(CACHE_INDEX_KEY);
    else await this.storage.setItem(CACHE_INDEX_KEY, JSON.stringify(keys));
  }

  async write<T>(
    kind: CacheKind | (typeof DENIED_CACHE_KINDS)[number] | string,
    key: string,
    data: T,
    options: { ttlMs?: number; now?: number } = {},
  ): Promise<CacheEntry<T>> {
    if (!isCacheableKind(kind)) {
      throw new OfflineCachePolicyError(
        `离线缓存策略拒绝缓存「${String(kind)}」数据：只允许缓存可展示数据，结算/支付/下单提交绝不入离线缓存`,
      );
    }
    if (typeof key !== 'string' || key.length === 0) throw new OfflineCachePolicyError('离线缓存 key 不能为空');
    if (containsSensitiveFields(data)) {
      throw new OfflineCachePolicyError('离线缓存拒绝缓存包含令牌、密码等敏感字段的数据');
    }
    const now = options.now ?? Date.now();
    const ttlMs = options.ttlMs ?? this.defaultTtlMs;
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new RangeError('缓存 TTL 必须大于 0');
    const entry: CacheEntry<T> = {
      kind,
      key,
      data,
      storedAt: now,
      expiresAt: now + ttlMs,
      source: 'cache',
    };
    const storageKey = this.entryKey(kind, key);
    await this.storage.setItem(storageKey, JSON.stringify(entry));
    const index = await this.loadIndex();
    if (!index.includes(storageKey)) {
      index.push(storageKey);
      await this.saveIndex(index);
    }
    return entry;
  }

  async read<T>(kind: CacheKind | string, key: string, now: number = Date.now()): Promise<CacheEntry<T> | null> {
    if (!isCacheableKind(kind)) return null;
    const storageKey = this.entryKey(kind, key);
    const raw = await this.storage.getItem(storageKey);
    if (!raw) return null;
    let entry: CacheEntry<T>;
    try {
      entry = JSON.parse(raw) as CacheEntry<T>;
    } catch {
      await this.removeKey(storageKey);
      return null;
    }
    if (!entry || entry.kind !== kind || entry.key !== key || typeof entry.expiresAt !== 'number' || !Number.isFinite(entry.expiresAt)) {
      await this.removeKey(storageKey);
      return null;
    }
    if (now >= entry.expiresAt) {
      await this.removeKey(storageKey);
      return null;
    }
    return { ...entry, source: 'cache' };
  }

  async remove(kind: CacheKind, key: string): Promise<void> {
    if (!isCacheableKind(kind)) return;
    await this.removeKey(this.entryKey(kind, key));
  }

  async clear(): Promise<void> {
    const index = await this.loadIndex();
    for (const storageKey of index) await this.storage.removeItem(storageKey);
    await this.saveIndex([]);
  }

  private async removeKey(storageKey: string): Promise<void> {
    await this.storage.removeItem(storageKey);
    const index = await this.loadIndex();
    const next = index.filter((item) => item !== storageKey);
    if (next.length !== index.length) await this.saveIndex(next);
  }
}

/** 生成缓存 key 的稳定拼装（列表类：筛选条件 → 稳定字符串）。 */
export function cacheKeyFor(parts: Record<string, string | number | boolean | null | undefined>): string {
  return Object.keys(parts)
    .filter((key) => parts[key] !== undefined && parts[key] !== null && parts[key] !== '')
    .sort()
    .map((key) => `${key}=${String(parts[key])}`)
    .join('&');
}
