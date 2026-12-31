// 推送适配（REQ-APP-010，P1）：推送权限/token 获取与 token 注册为可插拔适配器；
// 推送注册任何一步失败都不得阻塞登录、浏览、下单、支付等主流程。

export type PushPermissionStatus = 'granted' | 'denied' | 'undetermined';

export interface PushNotificationData {
  [key: string]: unknown;
  deepLink?: string;
  deep_link?: string;
  url?: string;
  type?: string;
  orderId?: string;
}

export interface PushAdapter {
  getPermissionStatus(): Promise<PushPermissionStatus>;
  requestPermission(): Promise<PushPermissionStatus>;
  getToken(): Promise<string | null>;
  onNotificationOpened(listener: (data: PushNotificationData) => void): () => void;
}

/** 无推送能力时的占位适配器（不申请权限、不抛异常）。 */
export class NoopPushAdapter implements PushAdapter {
  async getPermissionStatus(): Promise<PushPermissionStatus> {
    return 'denied';
  }

  async requestPermission(): Promise<PushPermissionStatus> {
    return 'denied';
  }

  async getToken(): Promise<string | null> {
    return null;
  }

  onNotificationOpened(): () => void {
    return () => {};
  }
}

/** 内存推送适配器（单测/开发默认）。 */
export class MemoryPushAdapter implements PushAdapter {
  permission: PushPermissionStatus;
  token: string | null;
  throwOnPermission = false;
  throwOnToken = false;
  private readonly listeners = new Set<(data: PushNotificationData) => void>();

  constructor(options: { permission?: PushPermissionStatus; token?: string | null } = {}) {
    this.permission = options.permission ?? 'undetermined';
    this.token = options.token ?? null;
  }

  async getPermissionStatus(): Promise<PushPermissionStatus> {
    if (this.throwOnPermission) throw new Error('推送权限接口不可用');
    return this.permission;
  }

  async requestPermission(): Promise<PushPermissionStatus> {
    if (this.throwOnPermission) throw new Error('推送权限接口不可用');
    if (this.permission === 'undetermined') this.permission = 'granted';
    return this.permission;
  }

  async getToken(): Promise<string | null> {
    if (this.throwOnToken) throw new Error('推送 token 接口不可用');
    return this.token;
  }

  onNotificationOpened(listener: (data: PushNotificationData) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  emitNotificationOpened(data: PushNotificationData): void {
    for (const listener of Array.from(this.listeners)) listener(data);
  }
}

export interface PushTokenRegistration {
  token: string;
  platform: string;
}

/** 推送 token 注册端口（后端注册端点尚未在契约中提供，先以占位接口隔离）。 */
export interface PushTokenRegistrar {
  registerPushToken(input: PushTokenRegistration): Promise<void>;
}

/** 占位实现：契约未提供推送 token 注册端点，调用必定失败并被 best-effort 流程吞掉。 */
export class UnavailablePushTokenRegistrar implements PushTokenRegistrar {
  async registerPushToken(): Promise<void> {
    throw new Error('推送 token 注册端点尚未在契约中提供');
  }
}

export type PushRegistrationFailureReason = 'permission_denied' | 'token_unavailable' | 'register_failed' | 'unsupported';

export type PushRegistrationResult =
  | { registered: true; token: string }
  | { registered: false; reason: PushRegistrationFailureReason; message: string };

export interface RegisterPushTokenDeps {
  adapter: PushAdapter;
  registrar: PushTokenRegistrar;
  platform: string;
  logger?: (message: string, detail?: unknown) => void;
}

/**
 * 尽力而为注册推送 token：任何失败（权限拒绝、token 不可用、适配器异常、注册接口失败）
 * 都返回失败结果而非抛异常，保证不影响主流程。
 */
export async function registerPushTokenBestEffort(deps: RegisterPushTokenDeps): Promise<PushRegistrationResult> {
  const log = deps.logger ?? (() => {});
  let permission: PushPermissionStatus;
  try {
    permission = await deps.adapter.getPermissionStatus();
    if (permission !== 'granted') permission = await deps.adapter.requestPermission();
  } catch (error) {
    log('推送权限获取失败，跳过推送注册', error);
    return { registered: false, reason: 'unsupported', message: '当前设备不支持推送或推送适配不可用（不影响使用）' };
  }
  if (permission !== 'granted') {
    return { registered: false, reason: 'permission_denied', message: '未获得通知权限，已跳过推送注册' };
  }
  let token: string | null;
  try {
    token = await deps.adapter.getToken();
  } catch (error) {
    log('推送 token 获取失败，跳过推送注册', error);
    return { registered: false, reason: 'unsupported', message: '推送 token 获取失败（不影响使用）' };
  }
  if (typeof token !== 'string' || token.trim().length === 0) {
    return { registered: false, reason: 'token_unavailable', message: '推送 token 不可用，已跳过推送注册' };
  }
  try {
    await deps.registrar.registerPushToken({ token, platform: deps.platform });
  } catch (error) {
    log('推送 token 注册失败（不影响主流程）', error);
    return { registered: false, reason: 'register_failed', message: '推送 token 注册失败（不影响主流程）' };
  }
  return { registered: true, token };
}
