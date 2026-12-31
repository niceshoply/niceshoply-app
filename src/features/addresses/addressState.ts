// 地址簿状态 reducer 与默认地址选择。

import type { Address } from '../../api/types';

export interface AddressState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  items: Address[];
  error: string | null;
  saving: boolean;
}

export type AddressAction =
  | { type: 'LOAD_START' }
  | { type: 'LOAD_SUCCESS'; items: Address[] }
  | { type: 'LOAD_ERROR'; message: string }
  | { type: 'SAVE_START' }
  | { type: 'ADDRESS_CREATED'; address: Address }
  | { type: 'ADDRESS_UPDATED'; address: Address }
  | { type: 'ADDRESS_DELETED'; id: string }
  | { type: 'SAVE_ERROR'; message: string };

export function createInitialAddressState(): AddressState {
  return { status: 'idle', items: [], error: null, saving: false };
}

function unsetOthersDefault(items: Address[], keepId: string): Address[] {
  return items.map((item) => (item.id === keepId ? item : item.is_default ? { ...item, is_default: false } : item));
}

export function addressReducer(state: AddressState, action: AddressAction): AddressState {
  switch (action.type) {
    case 'LOAD_START':
      return { ...state, status: 'loading', error: null };
    case 'LOAD_SUCCESS':
      return { ...state, status: 'ready', items: action.items, error: null, saving: false };
    case 'LOAD_ERROR':
      return { ...state, status: 'error', error: action.message, saving: false };
    case 'SAVE_START':
      return { ...state, saving: true, error: null };
    case 'ADDRESS_CREATED': {
      const exists = state.items.some((item) => item.id === action.address.id);
      let items = exists ? state.items.map((item) => (item.id === action.address.id ? action.address : item)) : [...state.items, action.address];
      if (action.address.is_default) items = unsetOthersDefault(items, action.address.id);
      return { ...state, status: state.status === 'idle' ? 'ready' : state.status, items, saving: false, error: null };
    }
    case 'ADDRESS_UPDATED': {
      let items = state.items.some((item) => item.id === action.address.id)
        ? state.items.map((item) => (item.id === action.address.id ? action.address : item))
        : [...state.items, action.address];
      if (action.address.is_default) items = unsetOthersDefault(items, action.address.id);
      return { ...state, items, saving: false, error: null };
    }
    case 'ADDRESS_DELETED':
      return { ...state, items: state.items.filter((item) => item.id !== action.id), saving: false, error: null };
    case 'SAVE_ERROR':
      return { ...state, saving: false, error: action.message };
    default:
      return state;
  }
}

/** 选默认地址：优先 is_default=true 的第一条，否则第一条；空列表返回 null。 */
export function pickDefaultAddress(addresses: ReadonlyArray<Address> | null | undefined): Address | null {
  if (!addresses || addresses.length === 0) return null;
  return addresses.find((address) => address.is_default) ?? addresses[0] ?? null;
}

/** 默认地址排前（保持其余相对顺序，不修改入参）。 */
export function sortAddressesDefaultFirst(addresses: ReadonlyArray<Address>): Address[] {
  return [...addresses.filter((address) => address.is_default), ...addresses.filter((address) => !address.is_default)];
}
