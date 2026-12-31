// 游标分页列表控制器（商品列表/搜索结果/订单列表通用）：
// - 首次加载替换列表；加载更多按 id 去重追加并保持顺序；
// - 空态、错误态、加载更多错误态、竞态（过期响应丢弃）与重复加载守卫。

import { toUserMessage } from '../../api/errors';

export interface PageResult<T> {
  items: T[];
  nextCursor: string | null;
}

export interface PagedState<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  status: 'idle' | 'loading' | 'ready' | 'error';
  /** 首次加载/刷新错误（status === 'error' 时非空） */
  error: string | null;
  loadingMore: boolean;
  /** 加载更多失败时的错误（保留已有列表） */
  loadMoreError: string | null;
}

export function createInitialPagedState<T>(): PagedState<T> {
  return { items: [], nextCursor: null, hasMore: false, status: 'idle', error: null, loadingMore: false, loadMoreError: null };
}

/** 空态：已加载成功但没有任何条目。 */
export function isEmptyPagedState<T>(state: PagedState<T>): boolean {
  return state.status === 'ready' && state.items.length === 0;
}

/**
 * 合并分页数据：保留已有顺序，仅追加 incoming 中尚未出现过的 id（按 id 去重）。
 * 不修改入参数组。
 */
export function mergeUniquePage<T>(existing: ReadonlyArray<T>, incoming: ReadonlyArray<T>, getId: (item: T) => string): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of existing) {
    const id = getId(item);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  for (const item of incoming) {
    const id = getId(item);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(item);
  }
  return out;
}

export interface PagedListOptions<T> {
  getId: (item: T) => string;
  /** 错误 → 用户可读消息映射（默认 normalizeError/toUserMessage） */
  toMessage?: (error: unknown) => string;
}

export interface PagedListController<T> {
  getState(): PagedState<T>;
  subscribe(listener: (state: PagedState<T>) => void): () => void;
  /** 首次加载/刷新：替换列表（cursor 传 null）。 */
  loadFirst(fetchPage: (cursor: string | null) => Promise<PageResult<T>>): Promise<PagedState<T>>;
  /** 加载更多：使用当前 nextCursor 追加；加载中/无更多时直接返回当前状态不发起请求。 */
  loadMore(fetchPage: (cursor: string | null) => Promise<PageResult<T>>): Promise<PagedState<T>>;
  reset(): PagedState<T>;
}

export function createPagedListController<T>(options: PagedListOptions<T>): PagedListController<T> {
  const toMessage = options.toMessage ?? toUserMessage;
  let state: PagedState<T> = createInitialPagedState<T>();
  let seq = 0;
  const listeners = new Set<(state: PagedState<T>) => void>();

  const setState = (next: PagedState<T>): void => {
    state = next;
    for (const listener of Array.from(listeners)) listener(state);
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loadFirst: async (fetchPage) => {
      const mySeq = ++seq;
      setState({ ...state, status: 'loading', error: null, loadingMore: false, loadMoreError: null });
      try {
        const page = await fetchPage(null);
        if (mySeq !== seq) return state; // 过期响应（已被更新的请求取代）丢弃
        const items = mergeUniquePage<T>([], page.items, options.getId);
        const nextCursor = page.nextCursor ?? null;
        setState({
          items,
          nextCursor,
          hasMore: nextCursor !== null && nextCursor !== '',
          status: 'ready',
          error: null,
          loadingMore: false,
          loadMoreError: null,
        });
        return state;
      } catch (error) {
        if (mySeq !== seq) return state;
        setState({ ...state, status: 'error', error: toMessage(error), loadingMore: false });
        return state;
      }
    },
    loadMore: async (fetchPage) => {
      if (state.status === 'loading' || state.loadingMore || !state.hasMore || state.nextCursor === null) {
        return state;
      }
      const mySeq = seq;
      const cursor = state.nextCursor;
      setState({ ...state, loadingMore: true, loadMoreError: null });
      try {
        const page = await fetchPage(cursor);
        if (mySeq !== seq) return state;
        const items = mergeUniquePage(state.items, page.items, options.getId);
        const nextCursor = page.nextCursor ?? null;
        setState({
          ...state,
          items,
          nextCursor,
          hasMore: nextCursor !== null && nextCursor !== '',
          loadingMore: false,
          loadMoreError: null,
        });
        return state;
      } catch (error) {
        if (mySeq !== seq) return state;
        setState({ ...state, loadingMore: false, loadMoreError: toMessage(error) });
        return state;
      }
    },
    reset: () => {
      seq += 1;
      setState(createInitialPagedState<T>());
      return state;
    },
  };
}

/** 把 next_cursor 字段的 API 分页结果转成 PageResult。 */
export function toPageResult<T>(response: { items: T[]; next_cursor: string | null }): PageResult<T> {
  return { items: response.items, nextCursor: response.next_cursor ?? null };
}
