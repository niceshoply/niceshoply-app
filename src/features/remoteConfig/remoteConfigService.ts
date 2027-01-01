// 远程配置 / 公开 feature flags 状态容器（D-APP-007，REQ-APP-001）：
// - 通过 AppClient 拉取 GET /api/v1/meta/flags（匿名公开端点）；
// - 响应经 sanitizeFlagsPayload → sanitizeRemoteConfig 清洗为安全子集后存入可订阅状态；
// - 离线、HTTP 失败或响应非法时静默回退默认配置（全部 flag 关闭）：绝不 reject、不阻塞启动；
// - 状态可注入（createAppRuntime 的 remoteConfig 选项 / runtime.remoteConfig），页面通过 useRemoteConfig 订阅。

import type { AppClient } from '../../api/client';
import {
  createDefaultRemoteConfig,
  isRemoteFlagEnabled,
  sanitizeFlagsPayload,
  type ClientVisibleFlagKey,
  type RemoteConfig,
} from '../../platform/remoteConfig';

export type RemoteConfigStatus = 'idle' | 'loading' | 'ready' | 'fallback';

export interface RemoteConfigState {
  status: RemoteConfigStatus;
  /** 始终是完整的安全配置：默认值 + 清洗后的远程字段；失败/离线/未加载时即默认值（全部 flag 关闭） */
  config: RemoteConfig;
  /** 最近一次刷新失败/被拒绝的原因（仅诊断与测试用，不含敏感值；成功时为 null） */
  error: string | null;
  /** 最近一次成功加载的时间戳（毫秒）；从未成功为 null */
  loadedAt: number | null;
  /** 被忽略的未登记 flag key / 未知顶层字段（仅键名，不含值） */
  ignoredKeys: string[];
}

export interface RemoteConfigService {
  getState(): RemoteConfigState;
  subscribe(listener: (state: RemoteConfigState) => void): () => void;
  /** 重新拉取公开 flags 并清洗；并发调用复用同一请求；任何失败都静默回落默认配置（Promise 不 reject）。 */
  refresh(): Promise<RemoteConfigState>;
  /** 当前生效的客户端可见 flag：未加载、未登记、未开启或加载失败一律 false。 */
  isFlagEnabled(key: ClientVisibleFlagKey): boolean;
}

export interface RemoteConfigServiceDeps {
  /** 只需要 AppClient 的 getFlags（测试可注入最小实现） */
  client: Pick<AppClient, 'getFlags'>;
  now?: () => number;
  logger?: (message: string, detail?: unknown) => void;
}

const FALLBACK_ERROR_MESSAGE = '远程配置暂不可用，已使用默认配置';

export function createRemoteConfigService(deps: RemoteConfigServiceDeps): RemoteConfigService {
  const now = deps.now ?? (() => Date.now());
  const log = (message: string, detail?: unknown): void => {
    try {
      deps.logger?.(message, detail);
    } catch {
      // 日志异常不影响远程配置流程
    }
  };

  let state: RemoteConfigState = {
    status: 'idle',
    config: createDefaultRemoteConfig(),
    error: null,
    loadedAt: null,
    ignoredKeys: [],
  };
  const listeners = new Set<(state: RemoteConfigState) => void>();
  let inFlight: Promise<RemoteConfigState> | null = null;

  const setState = (next: RemoteConfigState): RemoteConfigState => {
    state = next;
    for (const listener of Array.from(listeners)) {
      try {
        listener(state);
      } catch {
        // 单个监听器异常不影响其他订阅者
      }
    }
    return state;
  };

  const refresh = (): Promise<RemoteConfigState> => {
    if (inFlight) return inFlight;
    setState({ ...state, status: 'loading', error: null });
    inFlight = (async () => {
      try {
        const payload = await deps.client.getFlags();
        const result = sanitizeFlagsPayload(payload);
        if (!result.ok) {
          log('远程配置响应非法，已使用默认配置', { errors: result.errors });
          return setState({
            status: 'fallback',
            config: createDefaultRemoteConfig(),
            error: result.errors.join('；'),
            loadedAt: state.loadedAt,
            ignoredKeys: result.ignoredKeys,
          });
        }
        const config: RemoteConfig = {
          ...createDefaultRemoteConfig(),
          ...result.config,
          flags: result.config.flags ?? {},
        };
        log('远程配置已更新', { flagCount: Object.keys(config.flags).length });
        return setState({
          status: 'ready',
          config,
          error: null,
          loadedAt: now(),
          ignoredKeys: result.ignoredKeys,
        });
      } catch (error) {
        log('远程配置拉取失败，已使用默认配置', {
          reason: error instanceof Error ? error.name : 'unknown',
        });
        return setState({
          status: 'fallback',
          config: createDefaultRemoteConfig(),
          error: FALLBACK_ERROR_MESSAGE,
          loadedAt: state.loadedAt,
          ignoredKeys: [],
        });
      } finally {
        inFlight = null;
      }
    })();
    return inFlight;
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refresh,
    isFlagEnabled: (key) => isRemoteFlagEnabled(state.config, key),
  };
}
