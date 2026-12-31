// 搜索筛选参数映射（UI 搜索/筛选 → SDK SearchProductsQuery）。

import type { SearchProductsQuery } from '@niceshoply/sdk-ts';
import { validateAttributeTokens } from '../../shared/attributeFilter';
import { validateLimit, validatePriceRange, type QueryResult } from '../catalog/query';

export type SearchSort = 'relevance' | 'newest' | 'price_asc' | 'price_desc' | 'name_asc';
export const SEARCH_SORTS: readonly SearchSort[] = ['relevance', 'newest', 'price_asc', 'price_desc', 'name_asc'];
export const MAX_SEARCH_QUERY_LENGTH = 200;

export interface SearchFilterInput {
  q: string;
  limit?: number;
  cursor?: string;
  minPriceMinor?: number | null;
  maxPriceMinor?: number | null;
  attributes?: ReadonlyArray<string>;
  sort?: SearchSort | string;
}

/** 规范化搜索关键词：去首尾空白并把连续空白折叠为单个空格。 */
export function normalizeSearchQuery(raw: string): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 把 UI 搜索条件映射为 GET /api/v1/catalog/search 的 query；未传 sort 时不发送（沿用服务端默认）。 */
export function buildSearchQuery(input: SearchFilterInput): QueryResult<SearchProductsQuery> {
  const errors: string[] = [];
  const q = normalizeSearchQuery(input.q);
  if (q.length === 0) errors.push('搜索关键词不能为空');
  else if (q.length > MAX_SEARCH_QUERY_LENGTH) errors.push(`搜索关键词不能超过 ${MAX_SEARCH_QUERY_LENGTH} 个字符`);

  const limit = input.limit ?? 20;
  const limitError = validateLimit(limit);
  if (limitError) errors.push(limitError);

  errors.push(...validatePriceRange(input.minPriceMinor, input.maxPriceMinor));

  let attributes: string[] | undefined;
  if (input.attributes && input.attributes.length > 0) {
    const attributeResult = validateAttributeTokens(input.attributes);
    if (!attributeResult.ok) errors.push(...attributeResult.errors);
    else if (attributeResult.attributes.length > 0) attributes = attributeResult.attributes;
  }

  let sort: SearchSort | undefined;
  if (input.sort !== undefined && input.sort !== '') {
    if (typeof input.sort !== 'string' || !(SEARCH_SORTS as readonly string[]).includes(input.sort)) {
      errors.push('不支持的排序方式');
    } else {
      sort = input.sort as SearchSort;
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  const query: SearchProductsQuery = { q, limit };
  if (typeof input.cursor === 'string' && input.cursor.trim().length > 0) query.cursor = input.cursor.trim();
  if (typeof input.minPriceMinor === 'number' && Number.isInteger(input.minPriceMinor) && input.minPriceMinor >= 0) {
    query.min_price = input.minPriceMinor;
  }
  if (typeof input.maxPriceMinor === 'number' && Number.isInteger(input.maxPriceMinor) && input.maxPriceMinor >= 0) {
    query.max_price = input.maxPriceMinor;
  }
  if (attributes) query.attributes = attributes;
  if (sort) query.sort = sort;
  return { ok: true, query };
}
