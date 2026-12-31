// 商品列表查询参数映射（UI 筛选 → SDK ListProductsQuery，字段名与契约一致）。

import type { ListProductsQuery } from '@niceshoply/sdk-ts';
import { isValidAttributeToken, validateAttributeTokens } from '../../shared/attributeFilter';

export type CatalogSort = 'newest' | 'price_asc' | 'price_desc' | 'name_asc';
export const CATALOG_SORTS: readonly CatalogSort[] = ['newest', 'price_asc', 'price_desc', 'name_asc'];
export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 100;

export type QueryResult<T> = { ok: true; query: T } | { ok: false; errors: string[] };

export interface ProductListFilterInput {
  collection?: string;
  query?: string;
  limit?: number;
  cursor?: string;
  minPriceMinor?: number | null;
  maxPriceMinor?: number | null;
  attributes?: ReadonlyArray<string>;
  sort?: CatalogSort | string;
}

/** 校验价格区间与分页参数；返回错误列表（无错误则为空数组）。 */
export function validatePriceRange(minPriceMinor?: number | null, maxPriceMinor?: number | null): string[] {
  const errors: string[] = [];
  for (const [label, value] of [
    ['最低价', minPriceMinor],
    ['最高价', maxPriceMinor],
  ] as const) {
    if (value === undefined || value === null) continue;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
      errors.push(`${label}必须是非负整数（最小货币单位）`);
    }
  }
  if (
    typeof minPriceMinor === 'number' &&
    typeof maxPriceMinor === 'number' &&
    Number.isInteger(minPriceMinor) &&
    Number.isInteger(maxPriceMinor) &&
    maxPriceMinor < minPriceMinor
  ) {
    errors.push('最高价不得低于最低价');
  }
  return errors;
}

export function validateLimit(limit: number | undefined): string | null {
  if (limit === undefined) return null;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
    return `每页数量必须为 1~${MAX_PAGE_LIMIT} 的整数`;
  }
  return null;
}

/** 把 UI 商品列表筛选映射为 GET /api/v1/catalog/products 的 query。 */
export function buildProductListQuery(input: ProductListFilterInput = {}): QueryResult<ListProductsQuery> {
  const errors: string[] = [];
  const query: ListProductsQuery = {};

  const limit = input.limit ?? DEFAULT_PAGE_LIMIT;
  const limitError = validateLimit(limit);
  if (limitError) errors.push(limitError);
  else query.limit = limit;

  if (typeof input.query === 'string') {
    const keyword = input.query.trim();
    if (keyword.length > 200) errors.push('关键词不能超过 200 个字符');
    else if (keyword.length > 0) query.query = keyword;
  }

  if (typeof input.collection === 'string' && input.collection.trim().length > 0) {
    query.collection = input.collection.trim();
  }
  if (typeof input.cursor === 'string' && input.cursor.trim().length > 0) {
    query.cursor = input.cursor.trim();
  }

  errors.push(...validatePriceRange(input.minPriceMinor, input.maxPriceMinor));
  if (typeof input.minPriceMinor === 'number' && Number.isInteger(input.minPriceMinor) && input.minPriceMinor >= 0) {
    query.min_price = input.minPriceMinor;
  }
  if (typeof input.maxPriceMinor === 'number' && Number.isInteger(input.maxPriceMinor) && input.maxPriceMinor >= 0) {
    query.max_price = input.maxPriceMinor;
  }

  if (input.attributes && input.attributes.length > 0) {
    const attributeResult = validateAttributeTokens(input.attributes);
    if (!attributeResult.ok) errors.push(...attributeResult.errors);
    else if (attributeResult.attributes.length > 0) query.attributes = attributeResult.attributes;
  }

  const sort = input.sort ?? 'newest';
  if (typeof sort !== 'string' || !(CATALOG_SORTS as readonly string[]).includes(sort)) {
    errors.push('不支持的排序方式');
  } else {
    query.sort = sort as CatalogSort;
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, query };
}

/** 校验属性筛选 token 的便捷导出（供 UI 即时校验）。 */
export { isValidAttributeToken };
