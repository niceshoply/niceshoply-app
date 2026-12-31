// 设置（REQ-APP-012）：语言/币种偏好校验。

export interface LanguageOption {
  code: string;
  label: string;
}

export const SUPPORTED_LANGUAGES: readonly LanguageOption[] = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'en', label: 'English' },
];

export const SUPPORTED_CURRENCIES: readonly string[] = ['USD', 'CNY', 'EUR', 'GBP', 'JPY'];

export interface UserPreferences {
  locale: string;
  currency: string;
}

export type PreferencesValidation =
  | { ok: true; value: UserPreferences }
  | { ok: false; errors: Record<string, string> };

export interface PreferencesOptions {
  allowedLocales?: ReadonlyArray<string>;
  allowedCurrencies?: ReadonlyArray<string>;
}

/** 校验语言/币种偏好：语言需在受支持列表内，币种为 3 位代码且在受支持列表内。 */
export function validateSettingsPreferences(
  input: { locale?: string; currency?: string },
  options: PreferencesOptions = {},
): PreferencesValidation {
  const errors: Record<string, string> = {};
  const locales = options.allowedLocales ?? SUPPORTED_LANGUAGES.map((item) => item.code);
  const currencies = options.allowedCurrencies ?? SUPPORTED_CURRENCIES;

  const locale = typeof input.locale === 'string' ? input.locale.trim() : '';
  if (locale.length === 0) errors.locale = '请选择语言';
  else if (!locales.includes(locale)) errors.locale = '暂不支持该语言';

  const currency = typeof input.currency === 'string' ? input.currency.trim().toUpperCase() : '';
  if (currency.length === 0) errors.currency = '请选择币种';
  else if (!/^[A-Z]{3}$/.test(currency)) errors.currency = '币种必须为 3 位 ISO 4217 代码';
  else if (!currencies.includes(currency)) errors.currency = '暂不支持该币种';

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { locale, currency } };
}

export function languageLabel(code: string): string {
  return SUPPORTED_LANGUAGES.find((item) => item.code === code)?.label ?? code;
}
