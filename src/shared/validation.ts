// 通用表单校验纯函数（与契约字段约束对齐：RegisterRequest / LoginRequest / AddressInput 等）。

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: Record<string, string> };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const PHONE_RE = /^[0-9+\-\s()]+$/;

export function hasControlChars(value: string): boolean {
  return CONTROL_CHAR_RE.test(value);
}

export function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** 校验邮箱；返回 null 表示通过，否则返回中文错误消息。 */
export function validateEmail(email: string): string | null {
  const value = typeof email === 'string' ? email.trim() : '';
  if (value.length === 0) return '请输入邮箱地址';
  if (value.length > 254) return '邮箱地址过长（最多 254 个字符）';
  if (hasControlChars(value) || !EMAIL_RE.test(value)) return '邮箱格式不正确';
  return null;
}

/** 校验密码：注册要求至少 10 位（契约 minLength=10），登录只要求非空。 */
export function validatePassword(password: string, options: { minLength?: number } = {}): string | null {
  const minLength = options.minLength ?? 1;
  if (typeof password !== 'string' || password.length === 0) return '请输入密码';
  if (password.length < minLength) return `密码至少需要 ${minLength} 位`;
  if (password.length > 128) return '密码不能超过 128 位';
  return null;
}

export interface RegistrationInput {
  email: string;
  password: string;
  name: string;
}

export function validateRegistration(input: RegistrationInput): ValidationResult<RegistrationInput> {
  const errors: Record<string, string> = {};
  const emailError = validateEmail(input.email);
  if (emailError) errors.email = emailError;
  const passwordError = validatePassword(input.password, { minLength: 10 });
  if (passwordError) errors.password = passwordError;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name.length === 0) errors.name = '请输入姓名';
  else if (name.length > 100) errors.name = '姓名不能超过 100 个字符';
  else if (hasControlChars(name)) errors.name = '姓名包含非法字符';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { email: input.email.trim(), password: input.password, name } };
}

export interface LoginInput {
  email: string;
  password: string;
}

export function validateLogin(input: LoginInput): ValidationResult<LoginInput> {
  const errors: Record<string, string> = {};
  const emailError = validateEmail(input.email);
  if (emailError) errors.email = emailError;
  const passwordError = validatePassword(input.password);
  if (passwordError) errors.password = passwordError;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { email: input.email.trim(), password: input.password } };
}

/** 校验数量（购物车 1~999 整数；数量 0 在更新语义里表示删除，由调用方单独处理）。 */
export function validateQuantity(quantity: number, options: { min?: number; max?: number } = {}): string | null {
  const min = options.min ?? 1;
  const max = options.max ?? 999;
  if (typeof quantity !== 'number' || !Number.isInteger(quantity)) {
    return `数量必须为 ${min}~${max} 的整数`;
  }
  if (quantity < min || quantity > max) {
    return `数量必须为 ${min}~${max} 的整数`;
  }
  return null;
}

export interface OrderLookupInput {
  orderNumber: string;
  email: string;
}

export function validateOrderLookup(input: OrderLookupInput): ValidationResult<OrderLookupInput> {
  const errors: Record<string, string> = {};
  const orderNumber = typeof input.orderNumber === 'string' ? input.orderNumber.trim() : '';
  if (orderNumber.length === 0) errors.orderNumber = '请输入订单号';
  else if (orderNumber.length > 64) errors.orderNumber = '订单号不能超过 64 个字符';
  else if (hasControlChars(orderNumber)) errors.orderNumber = '订单号包含非法字符';
  const emailError = validateEmail(input.email);
  if (emailError) errors.email = emailError;
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { orderNumber, email: input.email.trim() } };
}

export function validatePhone(phone: string): string | null {
  const value = (phone ?? '').trim();
  if (value.length === 0) return null;
  if (value.length > 32) return '手机号不能超过 32 个字符';
  if (hasControlChars(value) || !PHONE_RE.test(value)) return '手机号格式不正确';
  return null;
}

export interface ProfileUpdateInput {
  name?: string;
  phone?: string;
  locale?: string;
  currency?: string;
}

export function validateProfileUpdate(input: ProfileUpdateInput): ValidationResult<ProfileUpdateInput> {
  const errors: Record<string, string> = {};
  const value: ProfileUpdateInput = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (name.length === 0) errors.name = '姓名不能为空';
    else if (name.length > 100) errors.name = '姓名不能超过 100 个字符';
    else if (hasControlChars(name)) errors.name = '姓名包含非法字符';
    else value.name = name;
  }
  if (input.phone !== undefined) {
    const phone = input.phone.trim();
    const phoneError = validatePhone(phone);
    if (phoneError) errors.phone = phoneError;
    else if (phone.length > 0) value.phone = phone;
  }
  if (input.locale !== undefined) {
    const locale = input.locale.trim();
    if (locale.length === 0) errors.locale = '语言不能为空';
    else if (locale.length > 16) errors.locale = '语言代码不能超过 16 个字符';
    else value.locale = locale;
  }
  if (input.currency !== undefined) {
    const currency = input.currency.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) errors.currency = '币种必须为 3 位 ISO 4217 代码';
    else value.currency = currency;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  if (Object.keys(value).length === 0) return { ok: false, errors: { form: '没有需要更新的字段' } };
  return { ok: true, value };
}

/** 取第一条错误消息（用于 Toast/错误条展示）。 */
export function firstError(errors: Record<string, string>): string | null {
  for (const key of Object.keys(errors)) {
    if (errors[key]) return errors[key] as string;
  }
  return null;
}

/** 解析非负整数输入（如最小货币单位价格）；非法输入返回 null。 */
export function parseNonNegativeInteger(raw: string): number | null {
  const text = String(raw ?? '').trim();
  if (!/^\d+$/.test(text)) return null;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : null;
}
