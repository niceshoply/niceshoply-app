// 购物车状态 reducer 与展示纯函数（金额一律直接展示 API 返回的 Money，不在客户端重算）。

import type { Cart, CartItem } from '../../api/types';
import { formatDiscountMoney, formatMoneyValue, type FormatMoneyOptions } from '../../shared/money';

export interface CartState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  cart: Cart | null;
  error: string | null;
  /** 正在更新/删除的购物车行 id（'add' 表示加购中） */
  pendingItemId: string | null;
}

export type CartAction =
  | { type: 'LOAD_START' }
  | { type: 'LOAD_SUCCESS'; cart: Cart }
  | { type: 'LOAD_ERROR'; message: string }
  | { type: 'ITEM_PENDING'; itemId: string }
  | { type: 'CART_UPDATED'; cart: Cart }
  | { type: 'ITEM_ERROR'; message: string }
  | { type: 'CLEAR' };

export function createInitialCartState(): CartState {
  return { status: 'idle', cart: null, error: null, pendingItemId: null };
}

export function cartReducer(state: CartState, action: CartAction): CartState {
  switch (action.type) {
    case 'LOAD_START':
      return { ...state, status: 'loading', error: null };
    case 'LOAD_SUCCESS':
      return { ...state, status: 'ready', cart: action.cart, error: null, pendingItemId: null };
    case 'LOAD_ERROR':
      return { ...state, status: 'error', error: action.message };
    case 'ITEM_PENDING':
      return { ...state, pendingItemId: action.itemId, error: null };
    case 'CART_UPDATED':
      return { ...state, status: 'ready', cart: action.cart, error: null, pendingItemId: null };
    case 'ITEM_ERROR':
      return { ...state, error: action.message, pendingItemId: null };
    case 'CLEAR':
      return createInitialCartState();
    default:
      return state;
  }
}

/** 失效商品：以 API 返回的 available=false（不可售/下架）为准，不在客户端推断库存。 */
export function isItemUnavailable(item: CartItem): boolean {
  return item.available === false;
}

export interface SplitCartItems {
  valid: CartItem[];
  unavailable: CartItem[];
  priceChanged: CartItem[];
}

export function splitCartItems(cart: Cart | null): SplitCartItems {
  const items = cart?.items ?? [];
  return {
    valid: items.filter((item) => !isItemUnavailable(item)),
    unavailable: items.filter((item) => isItemUnavailable(item)),
    priceChanged: items.filter((item) => item.price_changed === true),
  };
}

/** 购物车角标数量（所有行数量之和，仅用于展示）。 */
export function cartItemCount(cart: Cart | null): number {
  return (cart?.items ?? []).reduce((sum, item) => sum + (Number.isFinite(item.quantity) ? item.quantity : 0), 0);
}

/** 进入结算前的本地拦截原因；返回 null 表示可以进入结算。 */
export function cartCheckoutBlockReason(cart: Cart | null): string | null {
  if (!cart || cart.items.length === 0) return '购物车为空，先去挑选商品吧';
  const { valid, unavailable } = splitCartItems(cart);
  if (unavailable.length > 0) return '购物车中有失效商品，请先移除后再结算';
  if (valid.length === 0) return '购物车中没有可结算的商品';
  return null;
}

export interface PriceBreakdownRow {
  key: 'subtotal' | 'discount' | 'tax' | 'shipping' | 'grand_total';
  label: string;
  amountText: string;
  emphasis: boolean;
}

/** 价格明细：直接展示 API 返回的 subtotal / discount_total / tax_total / shipping_total / grand_total。 */
export function cartPriceBreakdown(cart: Cart, options: FormatMoneyOptions = {}): PriceBreakdownRow[] {
  return [
    { key: 'subtotal', label: '商品小计', amountText: formatMoneyValue(cart.subtotal, options), emphasis: false },
    { key: 'discount', label: '优惠', amountText: formatDiscountMoney(cart.discount_total, options), emphasis: false },
    { key: 'tax', label: '税费', amountText: formatMoneyValue(cart.tax_total, options), emphasis: false },
    { key: 'shipping', label: '运费', amountText: formatMoneyValue(cart.shipping_total, options), emphasis: false },
    { key: 'grand_total', label: '应付合计', amountText: formatMoneyValue(cart.grand_total, options), emphasis: true },
  ];
}
