// 属性/选项过滤参数校验（契约：attributes=<key>:<value> 或 <key>:<min>..<max>）。
// 客户端只做基本语法校验，语义匹配由服务端完成。

const MAX_ATTRIBUTES = 50;
const MAX_TOKEN_LENGTH = 200;
const NUM_RE = /^\d+(\.\d+)?$/;

export type AttributeValidationResult =
  | { ok: true; attributes: string[] }
  | { ok: false; errors: string[] };

/** 校验单条属性筛选 token 的语法（key:value 或 key:min..max）。 */
export function isValidAttributeToken(token: string): boolean {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (trimmed.length < 3 || trimmed.length > MAX_TOKEN_LENGTH) return false;
  if (trimmed !== token && token.trim() !== token) {
    // 允许首尾空白但要求调用方先 trim；这里按 trim 后校验
  }
  const colon = trimmed.indexOf(':');
  if (colon <= 0) return false;
  const key = trimmed.slice(0, colon);
  const value = trimmed.slice(colon + 1);
  if (value.length === 0) return false;
  if (/\s/.test(key) || key.includes(':') || key.includes('..')) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return false;
  if (value.includes('..')) {
    const parts = value.split('..');
    if (parts.length !== 2) return false;
    const [min, max] = parts as [string, string];
    if (min === '' && max === '') return false;
    if (min !== '' && !NUM_RE.test(min)) return false;
    if (max !== '' && !NUM_RE.test(max)) return false;
    if (min !== '' && max !== '' && Number(min) > Number(max)) return false;
  }
  return true;
}

/** 校验并规范化属性筛选 token 列表（去空白、去重、保持顺序）。 */
export function validateAttributeTokens(tokens: ReadonlyArray<string>): AttributeValidationResult {
  const errors: string[] = [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of tokens) {
    const token = typeof raw === 'string' ? raw.trim() : '';
    if (token.length === 0) continue;
    if (!isValidAttributeToken(token)) {
      errors.push(`属性筛选「${token}」格式不正确，应为 key:value 或 key:min..max`);
      continue;
    }
    if (!seen.has(token)) {
      seen.add(token);
      result.push(token);
    }
  }
  if (result.length > MAX_ATTRIBUTES) {
    errors.push(`属性筛选最多 ${MAX_ATTRIBUTES} 项`);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, attributes: result };
}

/** 把 { key: value | values[] } 结构转换为契约的 key:value token 列表。 */
export function attributeRecordToTokens(record: Record<string, string | ReadonlyArray<string>>): string[] {
  const tokens: string[] = [];
  for (const key of Object.keys(record)) {
    const value = record[key];
    const list = Array.isArray(value) ? value : [value as string];
    for (const item of list) {
      if (typeof item === 'string' && item.trim().length > 0 && key.trim().length > 0) {
        tokens.push(`${key.trim()}:${item.trim()}`);
      }
    }
  }
  return tokens;
}
