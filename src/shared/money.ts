// 金额展示工具：只格式化 API 返回的最小单位整数金额（amount_minor）与币种，
// 绝不在客户端重算价格、优惠或税费（计价规则归 NiceShoply 服务端）。

export interface MoneyLike {
  amount_minor: number;
  currency: string;
}

export interface FormatMoneyOptions {
  /** BCP 47 语言标签，默认 zh-CN */
  locale?: string;
  /** 是否在金额后附加 ISO 币种代码（如 ¥12.99 CNY），默认 false */
  showCurrencyCode?: boolean;
}

const CURRENCY_RE = /^[A-Z]{3}$/;

/** 取币种的小数位数（USD=2、JPY=0、KWD=3 等，来自 Intl 的 ISO 4217 数据）。 */
export function currencyFractionDigits(currency: string): number {
  try {
    const resolved = new Intl.NumberFormat('en-US', { style: 'currency', currency }).resolvedOptions();
    return typeof resolved.maximumFractionDigits === 'number' ? resolved.maximumFractionDigits : 2;
  } catch {
    return 2;
  }
}

/**
 * 把最小单位整数金额格式化为本地化货币文本。
 * 例：formatMoney(1299, 'USD', { locale: 'en-US' }) === '$12.99'。
 */
export function formatMoney(amountMinor: number, currency: string, options: FormatMoneyOptions = {}): string {
  if (typeof amountMinor !== 'number' || !Number.isInteger(amountMinor)) {
    throw new RangeError('金额必须是最小单位整数（amount_minor）');
  }
  if (!Number.isSafeInteger(amountMinor)) {
    throw new RangeError('金额超出安全整数范围');
  }
  if (typeof currency !== 'string' || !CURRENCY_RE.test(currency)) {
    throw new RangeError('币种必须为 3 位 ISO 4217 大写代码');
  }
  const digits = currencyFractionDigits(currency);
  const value = amountMinor / 10 ** digits;
  const locale = options.locale ?? 'zh-CN';
  const formatter = new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const text = formatter.format(value);
  return options.showCurrencyCode ? `${text} ${currency}` : text;
}

/** 格式化 SDK 返回的 Money 对象。 */
export function formatMoneyValue(money: MoneyLike, options: FormatMoneyOptions = {}): string {
  return formatMoney(money.amount_minor, money.currency, options);
}

/** 格式化商品价格区间（min/max 均为 API 返回值，不参与计算）。 */
export function formatPriceRange(range: { min: MoneyLike; max: MoneyLike }, options: FormatMoneyOptions = {}): string {
  if (range.min.currency === range.max.currency && range.min.amount_minor === range.max.amount_minor) {
    return formatMoneyValue(range.min, options);
  }
  return `${formatMoneyValue(range.min, options)} – ${formatMoneyValue(range.max, options)}`;
}

/** 展示优惠金额（API 返回的 discount_total 为正数时加负号前缀，仅做展示符号）。 */
export function formatDiscountMoney(money: MoneyLike, options: FormatMoneyOptions = {}): string {
  if (money.amount_minor <= 0) return formatMoney(0, money.currency, options);
  return `-${formatMoney(money.amount_minor, money.currency, options)}`;
}
