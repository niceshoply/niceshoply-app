// 安全存储抽象（系统 Keychain / Android Keystore 一类能力）：只用于会话令牌、PKCE verifier 等敏感数据。
// 通过 `isSecureStorage` 品牌标记防止把普通 KeyValueStorage 误传给会话层。

import type { KeyValueStorage } from './storage';

export interface SecureStorage extends KeyValueStorage {
  readonly isSecureStorage: true;
}

export function isSecureStorage(value: unknown): value is SecureStorage {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { isSecureStorage?: unknown }).isSecureStorage === true
  );
}

export function assertSecureStorage(value: KeyValueStorage): SecureStorage {
  if (!isSecureStorage(value)) {
    throw new TypeError('会话与 PKCE 敏感数据只能存储在 secureStorage（Keychain/Keystore 适配）中');
  }
  return value;
}

/** 内存安全存储（单测/开发默认；不落盘）。 */
export class MemorySecureStorage implements SecureStorage {
  readonly isSecureStorage = true as const;
  private readonly data = new Map<string, string>();

  async getItem(key: string): Promise<string | null> {
    const value = this.data.get(key);
    return value === undefined ? null : value;
  }

  async setItem(key: string, value: string): Promise<void> {
    this.data.set(key, String(value));
  }

  async removeItem(key: string): Promise<void> {
    this.data.delete(key);
  }

  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of this.data.entries()) out[key] = value;
    return out;
  }
}

/** 原生 Keychain/Keystore 桥接接口（如 react-native-keychain 封装）。 */
export interface NativeSecureStorageBridge {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** 把原生安全存储模块适配为 SecureStorage（保持品牌标记）。 */
export function createNativeSecureStorage(bridge: NativeSecureStorageBridge): SecureStorage {
  const storage: SecureStorage = {
    isSecureStorage: true,
    getItem: (key) => bridge.getItem(key),
    setItem: (key, value) => bridge.setItem(key, value),
    removeItem: (key) => bridge.removeItem(key),
  };
  return storage;
}

export const SESSION_STORAGE_KEY = 'niceshoply.app.session.v1';
export const PENDING_AUTH_STORAGE_KEY = 'niceshoply.app.pending_auth.v1';
export const GUEST_CART_TOKEN_KEY = 'niceshoply.app.guest_cart_token.v1';
