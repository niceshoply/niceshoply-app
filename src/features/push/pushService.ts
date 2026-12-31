// 推送服务（REQ-APP-010，P1）：token 尽力注册 + 通知点击深链路由。
// 任何推送失败都不影响主流程（登录、浏览、下单、支付）。

import {
  extractDeepLinkFromNotificationData,
  parseDeepLink,
  type DeepLinkOptions,
  type DeepLinkRoute,
} from '../../platform/deepLink';
import {
  registerPushTokenBestEffort,
  type PushAdapter,
  type PushNotificationData,
  type PushRegistrationResult,
  type PushTokenRegistrar,
} from '../../platform/push';

/** 从推送通知数据解析路由：优先深链字段，其次 orderId（构造 niceshoply://orders/{id} 再统一校验）。 */
export function notificationDataToRoute(
  data: PushNotificationData | null | undefined,
  options: DeepLinkOptions = {},
): DeepLinkRoute | null {
  if (!data || typeof data !== 'object') return null;
  const url = extractDeepLinkFromNotificationData(data as Record<string, unknown>);
  if (url) {
    const parsed = parseDeepLink(url, options);
    return parsed.ok ? parsed.route : null;
  }
  const orderId = data.orderId;
  if (typeof orderId === 'string' && orderId.trim().length > 0) {
    const parsed = parseDeepLink(`niceshoply://orders/${encodeURIComponent(orderId.trim())}`, options);
    return parsed.ok ? parsed.route : null;
  }
  return null;
}

export interface PushServiceDeps {
  adapter: PushAdapter;
  registrar: PushTokenRegistrar;
  platform: string;
  universalHost?: string;
  logger?: (message: string, detail?: unknown) => void;
  onNotificationRoute?: (route: DeepLinkRoute) => void;
}

export interface PushService {
  /** 尽力注册推送 token；任何失败都返回失败结果，不抛异常。 */
  register(): Promise<PushRegistrationResult>;
  /** 订阅通知点击并路由到深链；返回取消订阅函数。 */
  bindNotificationRouting(): () => void;
}

export function createPushService(deps: PushServiceDeps): PushService {
  const log = deps.logger ?? (() => {});
  return {
    register: () =>
      registerPushTokenBestEffort({
        adapter: deps.adapter,
        registrar: deps.registrar,
        platform: deps.platform,
        logger: log,
      }),
    bindNotificationRouting: () =>
      deps.adapter.onNotificationOpened((data) => {
        try {
          const route = notificationDataToRoute(data, { universalHost: deps.universalHost });
          if (!route) {
            log('推送通知未包含有效深链，已忽略', { type: typeof data?.type === 'string' ? data.type : undefined });
            return;
          }
          deps.onNotificationRoute?.(route);
        } catch (error) {
          log('处理推送通知失败（已忽略）', error);
        }
      }),
  };
}
