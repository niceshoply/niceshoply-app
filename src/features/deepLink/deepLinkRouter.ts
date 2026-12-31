// 深链路由（REQ-APP-010）：冷启动初始 URL + 运行期深链事件 → 路由意图；非法 URL 安全拒绝。

import { parseDeepLink, type DeepLinkOptions, type DeepLinkRoute } from '../../platform/deepLink';
import type { LinkingAdapter } from '../../platform/linking';

export interface DeepLinkRouterDeps {
  linking: Pick<LinkingAdapter, 'getInitialUrl' | 'onUrl'>;
  options?: DeepLinkOptions;
  onRoute: (route: DeepLinkRoute) => void;
  onReject?: (url: string, reason: string) => void;
  logger?: (message: string, detail?: unknown) => void;
}

export interface DeepLinkRouter {
  /** 解析并路由单个 URL；合法返回 true 并回调 onRoute，非法返回 false 并安全忽略。 */
  handleUrl(url: string): boolean;
  /** 处理冷启动初始 URL 并订阅运行期深链；返回取消订阅函数。 */
  start(): Promise<() => void>;
}

export function createDeepLinkRouter(deps: DeepLinkRouterDeps): DeepLinkRouter {
  const log = deps.logger ?? (() => {});
  const handleUrl = (url: string): boolean => {
    const parsed = parseDeepLink(url, deps.options);
    if (!parsed.ok) {
      log('深链被安全拒绝', { reason: parsed.reason });
      try {
        deps.onReject?.(url, parsed.reason);
      } catch {
        // ignore
      }
      return false;
    }
    try {
      deps.onRoute(parsed.route);
    } catch (error) {
      log('深链路由回调异常（已忽略）', error);
    }
    return true;
  };

  return {
    handleUrl,
    start: async () => {
      try {
        const initial = await deps.linking.getInitialUrl();
        if (typeof initial === 'string' && initial.length > 0) handleUrl(initial);
      } catch (error) {
        log('读取初始深链失败（已忽略）', error);
      }
      return deps.linking.onUrl((url) => {
        if (typeof url === 'string' && url.length > 0) handleUrl(url);
      });
    },
  };
}
