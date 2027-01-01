// 应用运行时装配：把配置、平台适配、API 客户端与各业务服务组装为一个 AppRuntime。
// 页面组件只依赖 Runtime（通过 React Context 注入），不直接拼 API URL、不直接访问平台原生模块。

import type { FetchLike } from '@niceshoply/sdk-ts';
import { createAppClient, type AppClient } from '../api/client';
import { createSessionManager, type SessionManager } from '../api/session';
import { createAccountService, type AccountService } from '../features/account/accountService';
import { createAddressService, type AddressService } from '../features/addresses/addressService';
import { createAuthController, type AuthController } from '../features/auth/authFlow';
import { createCartService, GuestCartTokenStore, type CartService } from '../features/cart/cartService';
import { createCatalogService, type CatalogService } from '../features/catalog/catalogService';
import { createDeepLinkRouter, type DeepLinkRouter } from '../features/deepLink/deepLinkRouter';
import { OfflineCache } from '../features/offline/cache';
import { bindRefreshOnReconnect } from '../features/offline/offlineSync';
import { createOrdersService, type OrdersService } from '../features/orders/ordersService';
import { createPushService, type PushService } from '../features/push/pushService';
import { createRemoteConfigService, type RemoteConfigService } from '../features/remoteConfig/remoteConfigService';
import { createComplianceService, type ComplianceService } from '../features/settings/compliance';
import type { AppConfig } from '../platform/config';
import type { DeepLinkRoute } from '../platform/deepLink';
import { resolvePlatformFetch } from '../platform/http';
import { MemoryLinkingAdapter, type LinkingAdapter } from '../platform/linking';
import { AlwaysOnlineNetworkMonitor, type NetworkMonitor } from '../platform/network';
import {
  SandboxPaymentAdapter,
  createPaymentAdapterRegistry,
  type PaymentAdapterRegistry,
  type PlatformPaymentAdapter,
} from '../platform/payment';
import { NoopPushAdapter, UnavailablePushTokenRegistrar, type PushAdapter, type PushTokenRegistrar } from '../platform/push';
import { MemorySecureStorage, type SecureStorage } from '../platform/secureStorage';
import { MemoryStorage, type KeyValueStorage } from '../platform/storage';

/** 平台能力绑定：原生运行时通过桥接替换为真实实现；单测/开发使用内存实现。 */
export interface PlatformBindings {
  fetch: FetchLike;
  storage: KeyValueStorage;
  secureStorage: SecureStorage;
  linking: LinkingAdapter;
  network: NetworkMonitor;
  push: PushAdapter;
  pushRegistrar: PushTokenRegistrar;
  paymentAdapters: PlatformPaymentAdapter[];
}

export function createDefaultPlatformBindings(overrides: Partial<PlatformBindings> = {}): PlatformBindings {
  return {
    fetch: overrides.fetch ?? resolvePlatformFetch(),
    storage: overrides.storage ?? new MemoryStorage(),
    secureStorage: overrides.secureStorage ?? new MemorySecureStorage(),
    linking: overrides.linking ?? new MemoryLinkingAdapter(),
    network: overrides.network ?? new AlwaysOnlineNetworkMonitor(),
    push: overrides.push ?? new NoopPushAdapter(),
    pushRegistrar: overrides.pushRegistrar ?? new UnavailablePushTokenRegistrar(),
    paymentAdapters: overrides.paymentAdapters ?? [new SandboxPaymentAdapter()],
  };
}

export interface AppRuntimeOptions {
  config: AppConfig;
  platform?: Partial<PlatformBindings>;
  /** 可注入的远程配置/公开 flags 服务（测试或嵌入场景覆盖默认实现） */
  remoteConfig?: RemoteConfigService;
  now?: () => number;
  logger?: (message: string, detail?: unknown) => void;
}

export interface AppRuntime {
  config: AppConfig;
  platform: PlatformBindings;
  sessionManager: SessionManager;
  auth: AuthController;
  client: AppClient;
  guestCartTokenStore: GuestCartTokenStore;
  cart: CartService;
  catalog: CatalogService;
  orders: OrdersService;
  addresses: AddressService;
  account: AccountService;
  offlineCache: OfflineCache;
  push: PushService;
  deepLinkRouter: DeepLinkRouter;
  compliance: ComplianceService;
  paymentRegistry: PaymentAdapterRegistry;
  /** 远程配置 / 公开 feature flags 状态容器（启动时尽力拉取，失败静默回落默认值） */
  remoteConfig: RemoteConfigService;
  /** 订阅深链/推送路由意图（导航层监听并跳转） */
  subscribeRoute(listener: (route: DeepLinkRoute) => void): () => void;
  /** 启动：恢复会话、绑定网络恢复刷新、深链与推送路由；返回清理函数 */
  start(): Promise<() => void>;
}

export function createAppRuntime(options: AppRuntimeOptions): AppRuntime {
  const { config } = options;
  const platform = createDefaultPlatformBindings(options.platform);
  const log = (message: string, detail?: unknown): void => {
    try {
      options.logger?.(message, detail);
    } catch {
      // ignore
    }
  };

  const routeListeners = new Set<(route: DeepLinkRoute) => void>();
  const emitRoute = (route: DeepLinkRoute): void => {
    for (const listener of Array.from(routeListeners)) listener(route);
  };

  const guestCartTokenStore = new GuestCartTokenStore(platform.secureStorage);

  let cart: CartService | null = null;
  let pushService: PushService | null = null;

  const sessionManager = createSessionManager({
    config,
    secureStorage: platform.secureStorage,
    fetch: platform.fetch,
    linking: platform.linking,
    now: options.now,
    logger: log,
    onSessionExpired: () => {
      cart?.clearLocal();
    },
    onSessionCleared: () => {
      cart?.clearLocal();
      void guestCartTokenStore.set(null).catch(() => undefined);
    },
    onAuthEstablished: () => {
      // 登录后合并游客购物车；推送 token 注册纯尽力而为，不影响主流程。
      if (cart) void cart.afterLogin().catch(() => undefined);
      if (pushService) void pushService.register().catch(() => undefined);
    },
  });

  const client = createAppClient({
    config,
    sessionManager,
    fetch: platform.fetch,
    guestCartToken: () => guestCartTokenStore.get(),
    logger: log,
  });

  const auth = createAuthController({ sessionManager });
  cart = createCartService({ client, guestCartTokenStore });

  const catalog = createCatalogService(client);
  const orders = createOrdersService(client);
  const addresses = createAddressService({ client });
  const account = createAccountService(client);
  const offlineCache = new OfflineCache(platform.storage);
  const compliance = createComplianceService();
  const paymentRegistry = createPaymentAdapterRegistry(platform.paymentAdapters);
  const remoteConfig =
    options.remoteConfig ??
    createRemoteConfigService({
      client,
      now: options.now,
      logger: log,
    });

  const deepLinkRouter = createDeepLinkRouter({
    linking: platform.linking,
    options: { scheme: 'niceshoply', universalHost: config.deepLinkHost },
    onRoute: emitRoute,
    logger: log,
  });

  pushService = createPushService({
    adapter: platform.push,
    registrar: platform.pushRegistrar,
    platform: 'app',
    universalHost: config.deepLinkHost,
    logger: log,
    onNotificationRoute: emitRoute,
  });

  return {
    config,
    platform,
    sessionManager,
    auth,
    client,
    guestCartTokenStore,
    cart,
    catalog,
    orders,
    addresses,
    account,
    offlineCache,
    push: pushService,
    deepLinkRouter,
    compliance,
    paymentRegistry,
    remoteConfig,
    subscribeRoute: (listener) => {
      routeListeners.add(listener);
      return () => {
        routeListeners.delete(listener);
      };
    },
    start: async () => {
      await sessionManager.restore();
      // 远程配置/公开 flags 为尽力而为：不 await、不阻塞启动；离线或失败时服务内部静默回落默认配置。
      void remoteConfig.refresh().catch(() => undefined);
      const unbindReconnect = bindRefreshOnReconnect(platform.network, () => {
        void cart?.load().catch(() => undefined);
      });
      const unbindDeepLink = await deepLinkRouter.start();
      const unbindPush = pushService?.bindNotificationRouting() ?? (() => {});
      return () => {
        unbindReconnect();
        unbindDeepLink();
        unbindPush();
      };
    },
  };
}
