// 地址表单校验与展示（REQ-APP-009）：与契约 AddressInput 字段约束一致。

import type { Address, AddressInput } from '../../api/types';
import { maskPhone } from '../../shared/format';
import { hasControlChars, validatePhone } from '../../shared/validation';

export interface AddressFormInput {
  recipientName: string;
  phone?: string;
  line1: string;
  line2?: string;
  city: string;
  province?: string;
  postalCode?: string;
  countryCode: string;
  isDefault?: boolean;
}

export type AddressValidationResult =
  | { ok: true; value: AddressInput }
  | { ok: false; errors: Record<string, string> };

function clean(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function checkText(
  value: string,
  field: string,
  label: string,
  maxLength: number,
  required: boolean,
  errors: Record<string, string>,
): void {
  if (value.length === 0) {
    if (required) errors[field] = `请输入${label}`;
    return;
  }
  if (value.length > maxLength) errors[field] = `${label}不能超过 ${maxLength} 个字符`;
  else if (hasControlChars(value)) errors[field] = `${label}包含非法字符`;
}

/** 校验地址表单并转换为 AddressInput（只包含契约允许的字段）。 */
export function validateAddressInput(input: AddressFormInput): AddressValidationResult {
  const errors: Record<string, string> = {};
  const recipientName = clean(input.recipientName);
  const line1 = clean(input.line1);
  const line2 = clean(input.line2);
  const city = clean(input.city);
  const province = clean(input.province);
  const postalCode = clean(input.postalCode);
  const phone = clean(input.phone);
  const countryCode = clean(input.countryCode).toUpperCase();

  checkText(recipientName, 'recipientName', '收货人姓名', 100, true, errors);
  checkText(line1, 'line1', '详细地址', 200, true, errors);
  checkText(line2, 'line2', '地址补充', 200, false, errors);
  checkText(city, 'city', '城市', 100, true, errors);
  checkText(province, 'province', '省份/州', 100, false, errors);
  checkText(postalCode, 'postalCode', '邮政编码', 32, false, errors);

  const phoneError = validatePhone(phone);
  if (phoneError) errors.phone = phoneError;

  if (countryCode.length === 0) errors.countryCode = '请输入国家/地区代码';
  else if (!/^[A-Z]{2}$/.test(countryCode)) errors.countryCode = '国家/地区代码必须为 2 位字母（ISO 3166-1 alpha-2）';

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const value: AddressInput = {
    recipient_name: recipientName,
    line1,
    city,
    country_code: countryCode,
    ...(phone.length > 0 ? { phone } : {}),
    ...(line2.length > 0 ? { line2 } : {}),
    ...(province.length > 0 ? { province } : {}),
    ...(postalCode.length > 0 ? { postal_code: postalCode } : {}),
    ...(input.isDefault !== undefined ? { is_default: Boolean(input.isDefault) } : {}),
  };
  return { ok: true, value };
}

/** 把已保存的 Address 转回 AddressInput（用于结算/更新/设为默认），剔除 id/created_at 等只读字段。 */
export function toAddressInput(address: Address): AddressInput {
  return {
    recipient_name: address.recipient_name,
    line1: address.line1,
    city: address.city,
    country_code: address.country_code,
    ...(address.phone ? { phone: address.phone } : {}),
    ...(address.line2 ? { line2: address.line2 } : {}),
    ...(address.province ? { province: address.province } : {}),
    ...(address.postal_code ? { postal_code: address.postal_code } : {}),
    ...(address.is_default !== undefined ? { is_default: address.is_default } : {}),
  };
}

/** 把 Address 转回表单输入（编辑地址时回填）。 */
export function toAddressFormInput(address: Address): AddressFormInput {
  return {
    recipientName: address.recipient_name,
    phone: address.phone ?? '',
    line1: address.line1,
    line2: address.line2 ?? '',
    city: address.city,
    province: address.province ?? '',
    postalCode: address.postal_code ?? '',
    countryCode: address.country_code,
    isDefault: address.is_default,
  };
}

/** 地址单行展示：姓名 脱敏手机号 · 省 市 详细地址 补充（默认） */
export function formatAddressLine(
  address: Pick<Address, 'recipient_name' | 'phone' | 'city' | 'province' | 'line1' | 'line2' | 'is_default'>,
): string {
  const name = address.recipient_name.trim();
  const phone = address.phone ? maskPhone(address.phone) : '';
  const region = [address.province, address.city, address.line1, address.line2]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter((part) => part.length > 0)
    .join(' ');
  const head = phone ? `${name} ${phone}` : name;
  return `${head} · ${region}${address.is_default ? '（默认）' : ''}`;
}
