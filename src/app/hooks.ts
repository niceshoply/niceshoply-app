// 通用 React hooks（分页列表控制器绑定）。

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createPagedListController,
  isEmptyPagedState,
  type PageResult,
  type PagedListController,
  type PagedState,
} from '../features/catalog/pagedList';

export interface UsePagedListResult<T> {
  state: PagedState<T>;
  reload: () => void;
  loadMore: () => void;
  isEmpty: boolean;
}

/**
 * 把 PagedListController 绑定到组件生命周期：deps 变化时重新加载首页；
 * fetchPage 始终使用最新闭包（避免闭包陈旧）。
 */
export function usePagedList<T>(
  getId: (item: T) => string,
  fetchPage: (cursor: string | null) => Promise<PageResult<T>>,
  deps: ReadonlyArray<unknown>,
): UsePagedListResult<T> {
  const controllerRef = useRef<PagedListController<T> | null>(null);
  if (!controllerRef.current) controllerRef.current = createPagedListController<T>({ getId });
  const controller = controllerRef.current;
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const [state, setState] = useState<PagedState<T>>(controller.getState());

  useEffect(() => controller.subscribe(setState), [controller]);

  useEffect(() => {
    controller.reset();
    void controller.loadFirst((cursor) => fetchRef.current(cursor));
    return () => {
      controller.reset();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller, ...deps]);

  const reload = useCallback(() => {
    void controller.loadFirst((cursor) => fetchRef.current(cursor));
  }, [controller]);

  const loadMore = useCallback(() => {
    void controller.loadMore((cursor) => fetchRef.current(cursor));
  }, [controller]);

  return { state, reload, loadMore, isEmpty: isEmptyPagedState(state) };
}
