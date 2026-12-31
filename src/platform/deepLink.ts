// 深链解析纯函数（REQ-APP-010）：把 niceshoply:// 自定义 scheme 或受信任域名的 https 通用链接
// 解析为路由意图；未知/非法/不可信 URL 一律安全拒绝（不抛异常、不跳转）。

export type DeepLinkRoute =
  | { name: 'home' }
  | { name: 'product'; productId: string }
  | { name: 'order'; orderId: string }
  | { name: 'orders' }
  | { name: 'search'; query: string }
  | { name: 'cart' };

export type DeepLinkFailureReason =
  | 'invalid_url'
  | 'unsupported_scheme'
  | 'untrusted_host'
  | 'unknown_route'
  | 'invalid_param'
  | 'insecure_url';

export type DeepLinkParseResult =
  | { ok: true; route: DeepLinkRoute; source: 'scheme' | 'universal' }
  | { ok: false; reason: DeepLinkFailureReason };

export interface DeepLinkOptions {
  /** 自定义 scheme，默认 niceshoply */
  scheme?: string;
  /** 通用链接（https）受信任的域名；未配置时不接受任何 https 深链 */
  universalHost?: string;
}

const DEFAULT_SCHEME = 'niceshoply';
const MAX_URL_LENGTH = 2048;
const MAX_ID_LENGTH = 128;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const MAX_QUERY_LENGTH = 200;
// eslint-disable-next-line no-control-regex
const CONTROL_OR_SPACE_RE = /[\u0000-\u001f\u007f\s]/;
// eslint-disable-next-line no-control-regex
const CONTROL_ONLY_RE = /[\u0000-\u001f\u007f]/;

function fail(reason: DeepLinkFailureReason): DeepLinkParseResult {
  return { ok: false, reason };
}

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function isValidId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_ID_LENGTH && ID_RE.test(value);
}

function routeFromSegmentTail(segments: string[], searchParams: URLSearchParams): DeepLinkParseResult {
  const [head, ...rest] = segments;
  if (!head) return fail('unknown_route');
  switch (head) {
    case 'home':
      return rest.length === 0 ? { ok: true, route: { name: 'home' }, source: 'scheme' } : fail('unknown_route');
    case 'products': {
      if (rest.length === 0) return fail('invalid_param');
      if (rest.length > 1) return fail('unknown_route');
      const id = rest[0] as string;
      if (!isValidId(id)) return fail('invalid_param');
      return { ok: true, route: { name: 'product', productId: id }, source: 'scheme' };
    }
    case 'orders': {
      if (rest.length === 0) return { ok: true, route: { name: 'orders' }, source: 'scheme' };
      if (rest.length > 1) return fail('unknown_route');
      const id = rest[0] as string;
      if (!isValidId(id)) return fail('invalid_param');
      return { ok: true, route: { name: 'order', orderId: id }, source: 'scheme' };
    }
    case 'cart':
      return rest.length === 0 ? { ok: true, route: { name: 'cart' }, source: 'scheme' } : fail('unknown_route');
    case 'search': {
      if (rest.length > 0) return fail('unknown_route');
      const query = (searchParams.get('q') ?? searchParams.get('query') ?? '').trim();
      if (query.length === 0 || query.length > MAX_QUERY_LENGTH || CONTROL_ONLY_RE.test(query)) return fail('invalid_param');
      return { ok: true, route: { name: 'search', query }, source: 'scheme' };
    }
    default:
      return fail('unknown_route');
  }
}

/**
 * 解析深链 URL：
 * - `niceshoply://products/{id}`、`niceshoply://orders/{id}`、`niceshoply://orders`、`niceshoply://cart`、`niceshoply://search?q=...`
 * - `https://<universalHost>/products/{id}`、`https://<universalHost>/orders/{id}` 等
 */
export function parseDeepLink(rawUrl: string, options: DeepLinkOptions = {}): DeepLinkParseResult {
  if (typeof rawUrl !== 'string') return fail('invalid_url');
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_URL_LENGTH || CONTROL_ONLY_RE.test(trimmed)) return fail('invalid_url');

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return fail('invalid_url');
  }
  if (url.username.length > 0 || url.password.length > 0) return fail('invalid_url');

  const scheme = (options.scheme ?? DEFAULT_SCHEME).toLowerCase();
  const protocol = url.protocol.toLowerCase();

  if (protocol === `${scheme}:`) {
    const rawSegments = [url.host, ...url.pathname.split('/')].filter((part) => part.length > 0);
    const segments: string[] = [];
    for (const part of rawSegments) {
      const decoded = decodeSegment(part);
      if (decoded === null || decoded.length === 0) return fail('invalid_param');
      if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || CONTROL_OR_SPACE_RE.test(decoded)) {
        return fail('invalid_param');
      }
      segments.push(decoded);
    }
    const result = routeFromSegmentTail(segments, url.searchParams);
    return result.ok ? { ...result, source: 'scheme' } : result;
  }

  if (protocol === 'https:') {
    const host = (options.universalHost ?? '').trim().toLowerCase();
    if (host.length === 0) return fail('untrusted_host');
    if (url.hostname.toLowerCase() !== host) return fail('untrusted_host');
    if (url.port.length > 0) return fail('untrusted_host');
    const segments: string[] = [];
    for (const part of url.pathname.split('/').filter((p) => p.length > 0)) {
      const decoded = decodeSegment(part);
      if (decoded === null || decoded.length === 0) return fail('invalid_param');
      if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || CONTROL_OR_SPACE_RE.test(decoded)) {
        return fail('invalid_param');
      }
      segments.push(decoded);
    }
    if (segments.length === 0) return { ok: true, route: { name: 'home' }, source: 'universal' };
    const result = routeFromSegmentTail(segments, url.searchParams);
    return result.ok ? { ...result, source: 'universal' } : result;
  }

  if (protocol === 'http:') return fail('insecure_url');
  return fail('unsupported_scheme');
}

/** 深链解析结果到导航意图（与 src/app/navigation.ts 的 Route 一一对应）。 */
export type DeepLinkNavigation =
  | { screen: 'Home'; params: Record<string, never> }
  | { screen: 'ProductDetail'; params: { productId: string } }
  | { screen: 'OrderDetail'; params: { orderId: string } }
  | { screen: 'Orders'; params: Record<string, never> }
  | { screen: 'Search'; params: { query: string } }
  | { screen: 'Cart'; params: Record<string, never> };

export function deepLinkToNavigation(route: DeepLinkRoute): DeepLinkNavigation {
  switch (route.name) {
    case 'product':
      return { screen: 'ProductDetail', params: { productId: route.productId } };
    case 'order':
      return { screen: 'OrderDetail', params: { orderId: route.orderId } };
    case 'orders':
      return { screen: 'Orders', params: {} };
    case 'search':
      return { screen: 'Search', params: { query: route.query } };
    case 'cart':
      return { screen: 'Cart', params: {} };
    case 'home':
    default:
      return { screen: 'Home', params: {} };
  }
}

/** 从推送通知数据中提取深链 URL（支持 deepLink / deep_link / url 字段或嵌套 data）。 */
export function extractDeepLinkFromNotificationData(data: Record<string, unknown> | null | undefined): string | null {
  if (!data || typeof data !== 'object') return null;
  const candidates = [data.deepLink, data.deep_link, data.url, data.link];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) return candidate.trim();
  }
  const nested = data.data;
  if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
    return extractDeepLinkFromNotificationData(nested as Record<string, unknown>);
  }
  return null;
}
