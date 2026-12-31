// 个人资料服务（REQ-APP-009）：GET/PATCH /api/v1/customers/me。

import type { AppClient } from '../../api/client';
import type { CustomerProfile, UpdateCustomerRequest } from '../../api/types';
import { firstError, validateProfileUpdate, type ProfileUpdateInput } from '../../shared/validation';

export interface AccountService {
  getProfile(): Promise<CustomerProfile>;
  updateProfile(input: ProfileUpdateInput): Promise<CustomerProfile>;
}

export function createAccountService(client: Pick<AppClient, 'getCustomerProfile' | 'updateCustomerProfile'>): AccountService {
  return {
    getProfile: () => client.getCustomerProfile(),
    updateProfile: async (input) => {
      const validation = validateProfileUpdate(input);
      if (!validation.ok) throw new Error(firstError(validation.errors) ?? '个人资料校验失败');
      const body: UpdateCustomerRequest = {};
      if (validation.value.name !== undefined) body.name = validation.value.name;
      if (validation.value.phone !== undefined) body.phone = validation.value.phone;
      if (validation.value.locale !== undefined) body.locale = validation.value.locale;
      if (validation.value.currency !== undefined) body.currency = validation.value.currency;
      return client.updateCustomerProfile(body);
    },
  };
}
