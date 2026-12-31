// 地址簿服务（REQ-APP-009）：CRUD 与默认地址。

import type { AppClient } from '../../api/client';
import { toUserMessage } from '../../api/errors';
import { withIdempotencyKey } from '../../api/idempotency';
import type { Address } from '../../api/types';
import { firstError } from '../../shared/validation';
import {
  addressReducer,
  createInitialAddressState,
  pickDefaultAddress,
  type AddressState,
} from './addressState';
import { toAddressInput, validateAddressInput, type AddressFormInput } from './addressValidation';

export interface AddressService {
  getState(): AddressState;
  subscribe(listener: (state: AddressState) => void): () => void;
  load(): Promise<Address[]>;
  create(input: AddressFormInput): Promise<Address>;
  update(addressId: string, input: AddressFormInput): Promise<Address>;
  remove(addressId: string): Promise<void>;
  /** 设为默认地址：PATCH 该地址并提交 is_default=true 的完整 AddressInput */
  setDefault(address: Address): Promise<Address>;
  pickDefault(): Address | null;
}

export interface AddressServiceDeps {
  client: AppClient;
  generateIdempotencyKey?: () => string;
}

export function createAddressService(deps: AddressServiceDeps): AddressService {
  const { client } = deps;
  const generateKey = deps.generateIdempotencyKey ?? withIdempotencyKey;
  let state: AddressState = createInitialAddressState();
  const listeners = new Set<(state: AddressState) => void>();

  const dispatch = (action: Parameters<typeof addressReducer>[1]): AddressState => {
    state = addressReducer(state, action);
    for (const listener of Array.from(listeners)) listener(state);
    return state;
  };

  const buildInput = (input: AddressFormInput) => {
    const validation = validateAddressInput(input);
    if (!validation.ok) throw new Error(firstError(validation.errors) ?? '地址信息不完整');
    return validation.value;
  };

  const service: AddressService = {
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
        const response = await client.listAddresses();
        dispatch({ type: 'LOAD_SUCCESS', items: response.items });
        return response.items;
      } catch (error) {
        dispatch({ type: 'LOAD_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    create: async (input) => {
      const body = buildInput(input);
      dispatch({ type: 'SAVE_START' });
      try {
        const address = await client.createAddress(body, { idempotencyKey: generateKey() });
        dispatch({ type: 'ADDRESS_CREATED', address });
        return address;
      } catch (error) {
        dispatch({ type: 'SAVE_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    update: async (addressId, input) => {
      const body = buildInput(input);
      dispatch({ type: 'SAVE_START' });
      try {
        const address = await client.updateAddress(addressId, body, { idempotencyKey: generateKey() });
        dispatch({ type: 'ADDRESS_UPDATED', address });
        return address;
      } catch (error) {
        dispatch({ type: 'SAVE_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    remove: async (addressId) => {
      dispatch({ type: 'SAVE_START' });
      try {
        await client.deleteAddress(addressId, { idempotencyKey: generateKey() });
        dispatch({ type: 'ADDRESS_DELETED', id: addressId });
      } catch (error) {
        dispatch({ type: 'SAVE_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    setDefault: async (address) => {
      const body = { ...toAddressInput(address), is_default: true };
      dispatch({ type: 'SAVE_START' });
      try {
        const updated = await client.updateAddress(address.id, body, { idempotencyKey: generateKey() });
        dispatch({ type: 'ADDRESS_UPDATED', address: { ...updated, is_default: true } });
        return updated;
      } catch (error) {
        dispatch({ type: 'SAVE_ERROR', message: toUserMessage(error) });
        throw error;
      }
    },

    pickDefault: () => pickDefaultAddress(state.items),
  };

  return service;
}
