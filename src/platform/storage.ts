// 普通键值存储抽象（非敏感数据：离线缓存、偏好设置等）。
// React Native 运行时由 AsyncStorage 等原生模块通过 bridge 适配注入；单测使用 MemoryStorage。

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** 内存实现（单测/开发默认）。 */
export class MemoryStorage implements KeyValueStorage {
  private readonly data = new Map<string, string>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [key, value] of Object.entries(initial)) this.data.set(key, value);
    }
  }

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

  /** 返回浅拷贝快照，便于测试断言与调试。 */
  snapshot(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [key, value] of this.data.entries()) out[key] = value;
    return out;
  }

  keys(): string[] {
    return Array.from(this.data.keys());
  }
}

/** 原生 AsyncStorage 风格桥接接口（如 @react-native-async-storage/async-storage）。 */
export interface NativeStorageBridge {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** 把原生存储模块适配为 KeyValueStorage（命名空间前缀避免与其他模块冲突）。 */
export function createNativeStorageAdapter(
  bridge: NativeStorageBridge,
  options: { prefix?: string } = {},
): KeyValueStorage {
  const prefix = options.prefix ?? 'niceshoply.';
  return {
    getItem: (key) => bridge.getItem(prefix + key),
    setItem: (key, value) => bridge.setItem(prefix + key, value),
    removeItem: (key) => bridge.removeItem(prefix + key),
  };
}
