// 在线状态适配（REQ-APP-011）：结算/支付提交前必须检查，离线时直接拦截。
// React Native 运行时由 NetInfo 等原生模块通过 bridge 注入；单测使用 MemoryNetworkMonitor。

export type NetworkStatus = 'online' | 'offline';

export interface NetworkMonitor {
  getStatus(): NetworkStatus;
  subscribe(listener: (status: NetworkStatus) => void): () => void;
}

/** 始终在线（无网络适配时的保守默认？不——默认在线以便调用方显式注入）。 */
export class AlwaysOnlineNetworkMonitor implements NetworkMonitor {
  getStatus(): NetworkStatus {
    return 'online';
  }

  subscribe(): () => void {
    return () => {};
  }
}

/** 内存网络监控（单测/开发默认）。 */
export class MemoryNetworkMonitor implements NetworkMonitor {
  private status: NetworkStatus;
  private readonly listeners = new Set<(status: NetworkStatus) => void>();

  constructor(initial: NetworkStatus = 'online') {
    this.status = initial;
  }

  getStatus(): NetworkStatus {
    return this.status;
  }

  subscribe(listener: (status: NetworkStatus) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  setStatus(status: NetworkStatus): void {
    if (this.status === status) return;
    this.status = status;
    for (const listener of Array.from(this.listeners)) listener(status);
  }
}

/** 原生网络状态桥接接口（如 @react-native-community/netinfo）。 */
export interface NativeNetworkBridge {
  getCurrentStatus(): Promise<NetworkStatus>;
  addListener(listener: (status: NetworkStatus) => void): () => void;
}

/** 把原生网络模块适配为 NetworkMonitor（缓存最近一次已知状态）。 */
export function createNativeNetworkMonitor(bridge: NativeNetworkBridge, initial: NetworkStatus = 'online'): NetworkMonitor {
  let status: NetworkStatus = initial;
  let started = false;
  const listeners = new Set<(status: NetworkStatus) => void>();
  const ensureStarted = () => {
    if (started) return;
    started = true;
    void bridge
      .getCurrentStatus()
      .then((current) => {
        if (current !== status) {
          status = current;
          for (const listener of Array.from(listeners)) listener(status);
        }
      })
      .catch(() => undefined);
    bridge.addListener((next) => {
      if (next === status) return;
      status = next;
      for (const listener of Array.from(listeners)) listener(status);
    });
  };
  return {
    getStatus: () => status,
    subscribe: (listener) => {
      listeners.add(listener);
      ensureStarted();
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
