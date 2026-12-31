// 弱网与离线策略（REQ-APP-011）：
// - 在线加载成功 → 写缓存；网络失败/离线 → 回退到未过期缓存（来源标记 cache）；
// - 结算/支付提交前 assertOnlineForTransaction，离线直接拦截，绝不入队列、绝不脱机提交；
// - 网络从离线恢复在线时触发刷新回调。

import { normalizeError } from '../../api/errors';
import type { NetworkMonitor, NetworkStatus } from '../../platform/network';
import type { CacheKind, OfflineCache } from './cache';

export class OfflineBlockedError extends Error {
  constructor(message = '当前网络不可用，暂不能提交订单或支付，请联网后重试') {
    super(message);
    this.name = 'OfflineBlockedError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/** 交易类操作（获取报价、提交订单、支付）的在线守卫：离线时抛 OfflineBlockedError。 */
export function assertOnlineForTransaction(
  monitor: Pick<NetworkMonitor, 'getStatus'>,
  action = '提交订单或支付',
): void {
  if (monitor.getStatus() !== 'online') {
    throw new OfflineBlockedError(`当前网络不可用，暂不能${action}（请联网后重试）`);
  }
}

export interface LoadWithCacheOptions<T> {
  cache: OfflineCache;
  kind: CacheKind;
  key: string;
  fetcher: () => Promise<T>;
  network?: Pick<NetworkMonitor, 'getStatus'>;
  ttlMs?: number;
  now?: () => number;
}

export interface LoadWithCacheResult<T> {
  data: T;
  source: 'network' | 'cache';
  /** 是否来自缓存（可能不是最新数据） */
  stale: boolean;
}

/**
 * 可展示数据的在线优先加载 + 离线缓存回退：
 * - 离线：只读缓存（命中返回 source='cache'；未命中抛 OfflineBlockedError，不发起网络请求）；
 * - 在线：调用 fetcher；成功则写缓存并返回 source='network'；
 *   失败且属于可重试网络/超时/5xx 错误时回退到未过期缓存，否则抛出原错误。
 */
export async function loadWithCache<T>(options: LoadWithCacheOptions<T>): Promise<LoadWithCacheResult<T>> {
  const now = options.now ?? Date.now;
  const offline = options.network ? options.network.getStatus() !== 'online' : false;
  if (offline) {
    const cached = await options.cache.read<T>(options.kind, options.key, now());
    if (cached) return { data: cached.data, source: 'cache', stale: true };
    throw new OfflineBlockedError('当前处于离线状态，且没有可用的缓存数据');
  }
  try {
    const data = await options.fetcher();
    try {
      await options.cache.write(options.kind, options.key, data, { ttlMs: options.ttlMs, now: now() });
    } catch {
      // 缓存写入失败（如策略拒绝/存储异常）不影响本次在线数据返回
    }
    return { data, source: 'network', stale: false };
  } catch (error) {
    const normalized = normalizeError(error);
    if (normalized.retryable) {
      const cached = await options.cache.read<T>(options.kind, options.key, now());
      if (cached) return { data: cached.data, source: 'cache', stale: true };
    }
    throw error;
  }
}

/**
 * 网络从 offline 恢复为 online 时触发 refresh（每次恢复只触发一次）。
 * 返回取消订阅函数。
 */
export function bindRefreshOnReconnect(
  monitor: NetworkMonitor,
  refresh: () => void | Promise<void>,
): () => void {
  let previous: NetworkStatus = monitor.getStatus();
  return monitor.subscribe((status) => {
    const wasOffline = previous === 'offline';
    previous = status;
    if (status === 'online' && wasOffline) {
      try {
        void Promise.resolve(refresh()).catch(() => undefined);
      } catch {
        // 刷新回调异常不影响网络监听
      }
    }
  });
}
