// 深链/系统浏览器/授权会话适配（OIDC 授权页在系统浏览器或 ASWebAuthenticationSession 中打开）。

export interface LinkingAdapter {
  /** 用系统浏览器/应用内浏览器打开外部地址（OIDC 授权页、支付跳转页、隐私政策等）。 */
  openUrl(url: string): Promise<void>;
  /**
   * 打开 OIDC 授权会话并等待重定向回应用：返回回调 URL；用户取消时返回 null。
   * 原生实现通常借助 ASWebAuthenticationSession / Custom Tabs + deep link 监听。
   */
  openAuthSession(authorizeUrl: string, redirectUri: string): Promise<string | null>;
  /** 冷启动时应用被深链唤起的初始 URL。 */
  getInitialUrl(): Promise<string | null>;
  /** 订阅运行期深链事件，返回取消订阅函数。 */
  onUrl(listener: (url: string) => void): () => void;
}

/** 判断回调 URL 是否属于配置的 redirectUri（比较协议、主机与路径，忽略查询串）。 */
export function matchesRedirectUri(callbackUrl: string, redirectUri: string): boolean {
  try {
    const callback = new URL(callbackUrl);
    const expected = new URL(redirectUri);
    return (
      callback.protocol.toLowerCase() === expected.protocol.toLowerCase() &&
      callback.host.toLowerCase() === expected.host.toLowerCase() &&
      callback.pathname.replace(/\/+$/, '') === expected.pathname.replace(/\/+$/, '')
    );
  } catch {
    return false;
  }
}

/** 内存适配器（单测/开发默认）：可编排授权回调、记录 openUrl 调用、模拟深链事件。 */
export class MemoryLinkingAdapter implements LinkingAdapter {
  readonly openedUrls: string[] = [];
  private initialUrl: string | null = null;
  private readonly listeners = new Set<(url: string) => void>();
  private authHandler: (authorizeUrl: string, redirectUri: string) => Promise<string | null> | string | null;

  constructor(options: { initialUrl?: string | null; authHandler?: (authorizeUrl: string, redirectUri: string) => Promise<string | null> | string | null } = {}) {
    this.initialUrl = options.initialUrl ?? null;
    this.authHandler = options.authHandler ?? (() => null);
  }

  setAuthHandler(handler: (authorizeUrl: string, redirectUri: string) => Promise<string | null> | string | null): void {
    this.authHandler = handler;
  }

  async openUrl(url: string): Promise<void> {
    this.openedUrls.push(url);
  }

  async openAuthSession(authorizeUrl: string, redirectUri: string): Promise<string | null> {
    this.openedUrls.push(authorizeUrl);
    return this.authHandler(authorizeUrl, redirectUri);
  }

  async getInitialUrl(): Promise<string | null> {
    return this.initialUrl;
  }

  onUrl(listener: (url: string) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 模拟系统把深链事件交给应用。 */
  emitUrl(url: string): void {
    for (const listener of Array.from(this.listeners)) listener(url);
  }
}

/** 原生 Linking 桥接接口（react-native 的 Linking 模块满足此形状）。 */
export interface NativeLinkingBridge {
  openURL(url: string): Promise<void>;
  getInitialURL(): Promise<string | null>;
  addEventListener(type: 'url', handler: (event: { url: string }) => void): { remove(): void };
}

/** 基于原生 Linking 桥接的适配器：openAuthSession 通过监听 redirectUri 回调实现。 */
export function createNativeLinkingAdapter(bridge: NativeLinkingBridge): LinkingAdapter {
  return {
    openUrl: (url) => bridge.openURL(url),
    getInitialUrl: () => bridge.getInitialURL(),
    onUrl: (listener) => {
      const sub = bridge.addEventListener('url', (event) => listener(event.url));
      return () => sub.remove();
    },
    openAuthSession: (authorizeUrl, redirectUri) =>
      new Promise<string | null>((resolve, reject) => {
        let settled = false;
        const finish = (url: string | null) => {
          if (settled) return;
          settled = true;
          sub.remove();
          resolve(url);
        };
        const sub = bridge.addEventListener('url', (event) => {
          if (matchesRedirectUri(event.url, redirectUri)) finish(event.url);
        });
        bridge.openURL(authorizeUrl).catch((error: unknown) => {
          if (settled) return;
          settled = true;
          sub.remove();
          reject(error);
        });
      }),
  };
}
