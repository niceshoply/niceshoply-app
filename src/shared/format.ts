// 展示格式化纯函数（日期、脱敏、截断等）。

const DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export function isValidIsoDate(value: string): boolean {
  return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value));
}

export interface FormatDateOptions {
  locale?: string;
  timeZone?: string;
  withTime?: boolean;
}

/**
 * 格式化 ISO 时间。默认按设备本地时区展示；测试或需要确定性输出时可传 timeZone: 'UTC'。
 * 非法时间返回空字符串，由 UI 决定是否隐藏。
 */
export function formatDate(iso: string, options: FormatDateOptions = {}): string {
  if (!isValidIsoDate(iso)) return '';
  const date = new Date(iso);
  const withTime = options.withTime ?? true;
  const formatter = new Intl.DateTimeFormat(options.locale ?? 'zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(withTime ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}),
    timeZone: options.timeZone,
  });
  return formatter.format(date);
}

/** 邮箱脱敏：alice@example.com → a***@example.com */
export function maskEmail(email: string): string {
  const value = (email ?? '').trim();
  const at = value.indexOf('@');
  if (at <= 0) return value.length > 0 ? '***' : '';
  const local = value.slice(0, at);
  const domain = value.slice(at + 1);
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}

/** 手机号脱敏：13812345678 → 138****5678；过短则整体打码。 */
export function maskPhone(phone: string): string {
  const value = (phone ?? '').trim();
  if (value.length === 0) return '';
  if (value.length < 7) return '*'.repeat(value.length);
  return `${value.slice(0, 3)}****${value.slice(-4)}`;
}

/** 截断过长文本并追加省略号。 */
export function truncate(text: string, maxLength: number): string {
  if (maxLength <= 0) return '';
  if (text.length <= maxLength) return text;
  return `${text.slice(0, Math.max(0, maxLength - 1))}…`;
}

/** 拼接商品选项展示文本：颜色: 黑色 / 尺码: M */
export function formatOptionSummary(options: ReadonlyArray<{ option_name: string; value: string }> | undefined): string {
  if (!options || options.length === 0) return '';
  return options.map((item) => `${item.option_name}: ${item.value}`).join(' / ');
}
