// 平台 fetch 适配：SDK 默认使用 globalThis.fetch；React Native 通过注入保证同一实现可替换/可测。

import type { FetchLike } from '@niceshoply/sdk-ts';

/** 解析可用的 fetch 实现：优先注入，其次 globalThis.fetch；都没有时抛出中文错误。 */
export function resolvePlatformFetch(injected?: FetchLike): FetchLike {
  if (typeof injected === 'function') return injected;
  const globalFetch = (globalThis as { fetch?: FetchLike }).fetch;
  if (typeof globalFetch === 'function') return globalFetch.bind(globalThis) as FetchLike;
  throw new Error('当前运行环境缺少 fetch，请通过平台适配注入 fetch 实现');
}

/** 组合多个 AbortSignal（外部取消 + 超时），优先使用 AbortSignal.any。 */
export function combineAbortSignals(signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const list = signals.filter((item): item is AbortSignal => Boolean(item));
  if (list.length === 0) return undefined;
  if (list.length === 1) return list[0];
  const anyFn = (AbortSignal as unknown as { any?: (items: AbortSignal[]) => AbortSignal }).any;
  if (typeof anyFn === 'function') return anyFn(list);
  const controller = new AbortController();
  for (const signal of list) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}
