// 购物车服务（REQ-APP-005）：获取、加购、改数量、删除、登录后合并游客车。
// 所有价格/合计以 API 返回的 Cart 为准；游客令牌保存在 secureStorage 并通过 X-Cart-Token 发送。

import type { AppClient } from '../../api/client';
import { toUserMessage } from '../../api/errors';
import { createIdempotencyScope, withIdempotencyKey, type IdempotencyScope } from '../../api/idempotency';
import type { Cart, CartItem, OptionInput } from '../../api/types';
import { GUEST_CART_TOKEN_KEY, type SecureStorage } from '../../platform/secureStorage';
import { cartReducer, createInitialCartState, type CartState } from './cartState';

/** 游客购物车令牌存储（安全存储；会员车为空字符串）。 */
export class GuestCartTokenStore {
  constructor(private readonly storage: SecureStorage) {}

  async get(): Promise<string | null> {
    const value = await this.storage.getItem(GUEST_CART_TOKEN_KEY);
    return value && value.length > 0 ? value : null;
  }

  async set(token: string | null): Promise<void> {
    if (typeof token === 'string' && token.length > 0) {
      await this.storage.setItem(GUEST_CART_TOKEN_KEY, token);
    } else {
      await this.storage.removeItem(GUEST_CART_TOKEN_KEY);
    }
  }
}

export interface AddCartItemInput {
  skuId: string;
  quantity: number;
  options?: OptionInput[];
}

export interface CartServiceDeps {
  client: AppClient;
  guestCartTokenStore: GuestCartTokenStore;
  generateIdempotencyKey?: () => string;
  onCartChanged?: (cart: Cart | null) => void;
}

export interface CartService {
  getState(): CartState;
  subscribe(listener: (state: CartState) => void): () => void;
  /** 获取当前购物车（游客首次获取会得到 cart_token 并保存）。 */
  load(): Promise<Cart>;
  addItem(input: AddCartItemInput): Promise<Cart>;
  /** 修改数量；quantity === 0 表示删除该行。 */
  updateQuantity(itemId: string, quantity: number): Promise<Cart>;
  removeItem(itemId: string): Promise<Cart>;
  /** 登录成功后：如存在游客令牌则调用 /api/v1/cart/merge 合并并清除游客令牌。 */
  afterLogin(): Promise<Cart | null>;
  /** 下单成功后：清理本地购物车状态并重新拉取（服务端已清空购物车）。 */
  resetAfterOrder(): Promise<void>;
  clearLocal(): void;
  getGuestToken(): Promise<string | null>;
}

export function createCartService(deps: CartServiceDeps): CartService {
  const { client, guestCartTokenStore } = deps;
  const generateKey = deps.generateIdempotencyKey ?? withIdempotencyKey;
  let state: CartState = createInitialCartState();
  const listeners = new Set<(state: CartState) => void>();
  let pendingAdd: { signature: string; scope: IdempotencyScope } | null = null;
  let merging: Promise<Cart | null> | null = null;

  const dispatch = (action: Parameters<typeof cartReducer>[1]): CartState => {
    state = cartReducer(state, action);
    for (const listener of Array.from(listeners)) listener(state);
    return state;
  };

  const rememberCart = async (cart: Cart): Promise<Cart> => {
    const token = typeof cart.cart_token === 'string' ? cart.cart_token : '';
    await guestCartTokenStore.set(token.length > 0 ? token : null);
    dispatch({ type: 'CART_UPDATED', cart });
    try {
      deps.onCartChanged?.(cart);
    } catch {
      // 回调异常不影响购物车
    }
    return cart;
  };

  const service: CartService = {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    load: async () => {
      dispatch({ type: 'LOAD_START' });
      try {
        const cart = await client.getCart();
        const token = typeof cart.cart_token === 'string' ? cart.cart_token : '';
        await guestCartTokenStore.set(token.length > 0 ? token : null);
        dispatch({ type: 'LOAD_SUCCESS', cart });
        try {
          deps.onCartChanged?.(cart);
        } catch {
          // ignore
        }
        return cart;
      } catch (error) {
        dispatch({ type: 'LOAD_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    addItem: async (input) => {
      const options = input.options ?? [];
      const signature = JSON.stringify([input.skuId, input.quantity, options]);
      if (!pendingAdd || pendingAdd.signature !== signature) {
        pendingAdd = { signature, scope: createIdempotencyScope(generateKey) };
      }
      const idempotencyKey = pendingAdd.scope.acquire();
      dispatch({ type: 'ITEM_PENDING', itemId: 'add' });
      try {
        const cart = await client.addCartItem(
          { sku_id: input.skuId, quantity: input.quantity, ...(options.length > 0 ? { options } : {}) },
          { idempotencyKey },
        );
        pendingAdd = null;
        return await rememberCart(cart);
      } catch (error) {
        dispatch({ type: 'ITEM_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    updateQuantity: async (itemId, quantity) => {
      if (quantity === 0) return service.removeItem(itemId);
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
        const message = '数量必须为 1~999 的整数';
        dispatch({ type: 'ITEM_ERROR', message });
        throw new RangeError(message);
      }
      dispatch({ type: 'ITEM_PENDING', itemId });
      try {
        const cart = await client.updateCartItem(itemId, { quantity }, { idempotencyKey: generateKey() });
        return await rememberCart(cart);
      } catch (error) {
        dispatch({ type: 'ITEM_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    removeItem: async (itemId) => {
      dispatch({ type: 'ITEM_PENDING', itemId });
      try {
        const cart = await client.removeCartItem(itemId, { idempotencyKey: generateKey() });
        return await rememberCart(cart);
      } catch (error) {
        dispatch({ type: 'ITEM_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    afterLogin: async () => {
      if (merging) return merging;
      merging = (async () => {
        const guestToken = await guestCartTokenStore.get();
        if (!guestToken) return state.cart;
        try {
          const cart = await client.mergeCart({ guest_cart_token: guestToken }, { idempotencyKey: generateKey() });
          await guestCartTokenStore.set(null);
          return await rememberCart(cart);
        } catch (error) {
          // 游客车不存在（404）时清理令牌并拉取会员车；其他错误保留令牌以便稍后重试。
          const status = (error as { status?: number }).status;
          if (status === 404) {
            await guestCartTokenStore.set(null);
            try {
              return await service.load();
            } catch {
              return null;
            }
          }
          dispatch({ type: 'ITEM_ERROR', message: toUserMessage(error) });
          return null;
        }
      })().finally(() => {
        merging = null;
      });
      return merging;
    },

    resetAfterOrder: async () => {
      dispatch({ type: 'CLEAR' });
      try {
        deps.onCartChanged?.(null);
      } catch {
        // ignore
      }
      try {
        await service.load();
      } catch {
        // 拉取失败时保持空购物车状态，用户下次进入购物车会再次加载。
      }
    },

    clearLocal: () => {
      dispatch({ type: 'CLEAR' });
      try {
        deps.onCartChanged?.(null);
      } catch {
        // ignore
      }
    },

    getGuestToken: () => guestCartTokenStore.get(),
  };

  return service;
}

/** 供 UI 展示：某个购物车行的单价/行小计（直接取 API 的 Money 字段）。 */
export function cartItemMoneyText(item: CartItem, formatter: (money: CartItem['unit_price']) => string): { unit: string; lineTotal: string } {
  return { unit: formatter(item.unit_price), lineTotal: formatter(item.line_total) };
}
