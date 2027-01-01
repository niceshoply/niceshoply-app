// React Context：向屏幕组件注入 AppRuntime 与导航 API（不引入额外状态管理库）。

import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { RemoteConfigState } from '../features/remoteConfig/remoteConfigService';
import type { Route } from './navigation';
import type { AppRuntime } from './runtime';

const RuntimeContext = createContext<AppRuntime | null>(null);

export function RuntimeProvider({ runtime, children }: { runtime: AppRuntime; children: ReactNode }) {
  return <RuntimeContext.Provider value={runtime}>{children}</RuntimeContext.Provider>;
}

export function useRuntime(): AppRuntime {
  const runtime = useContext(RuntimeContext);
  if (!runtime) throw new Error('useRuntime 必须在 RuntimeProvider 内使用');
  return runtime;
}

/**
 * 订阅远程配置/公开 flags 状态（数据源为 RuntimeProvider 注入的 runtime.remoteConfig）：
 * 首帧返回当前状态（默认全部 flag 关闭），flags 拉取完成或回落时触发重渲染。
 */
export function useRemoteConfig(): RemoteConfigState {
  const runtime = useRuntime();
  const service = runtime.remoteConfig;
  const [state, setState] = useState<RemoteConfigState>(() => service.getState());
  useEffect(() => {
    setState(service.getState());
    return service.subscribe(setState);
  }, [service]);
  return state;
}

export interface NavigationApi {
  navigate(route: Route): void;
  replace(route: Route): void;
  back(): void;
  reset(route: Route): void;
}

const NavigationContext = createContext<NavigationApi | null>(null);

export function NavigationProvider({ value, children }: { value: NavigationApi; children: ReactNode }) {
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigation(): NavigationApi {
  const nav = useContext(NavigationContext);
  if (!nav) throw new Error('useNavigation 必须在 NavigationProvider 内使用');
  return nav;
}
