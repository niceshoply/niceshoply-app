// 商品目录服务：封装 AppClient 的目录读取接口，提供分页控制器工厂。

import type { ListBrandsQuery, ListProductsQuery, SearchProductsQuery } from '@niceshoply/sdk-ts';
import type { AppClient } from '../../api/client';
import type { BrandList, Collection, CollectionList, Product, ProductList } from '../../api/types';
import { createPagedListController, toPageResult, type PagedListController } from './pagedList';

export interface CatalogService {
  listProducts(query?: ListProductsQuery): Promise<ProductList>;
  getProduct(productId: string): Promise<Product>;
  searchProducts(query: SearchProductsQuery): Promise<ProductList>;
  listCollections(): Promise<CollectionList>;
  getCollection(handle: string): Promise<Collection>;
  listBrands(query?: ListBrandsQuery): Promise<BrandList>;
  /** 商品列表分页控制器（下一 cursor 由 API 返回的 next_cursor 驱动） */
  createProductListController(): PagedListController<import('../../api/types').ProductSummary>;
  /** 搜索结果分页控制器 */
  createSearchController(): PagedListController<import('../../api/types').ProductSummary>;
}

export function createCatalogService(client: AppClient): CatalogService {
  return {
    listProducts: (query) => client.listProducts(query),
    getProduct: (productId) => client.getProduct(productId),
    searchProducts: (query) => client.searchProducts(query),
    listCollections: () => client.listCollections(),
    getCollection: (handle) => client.getCollection(handle),
    listBrands: (query) => client.listBrands(query),
    createProductListController: () =>
      createPagedListController({
        getId: (item) => item.id,
      }),
    createSearchController: () =>
      createPagedListController({
        getId: (item) => item.id,
      }),
  };
}

/** 把 listProducts/searchProducts 的响应包装为分页 fetch 函数（绑定 query 与 cursor）。 */
export function productPageFetcher(
  client: Pick<AppClient, 'listProducts'>,
  query: Omit<ListProductsQuery, 'cursor'>,
): (cursor: string | null) => Promise<ReturnType<typeof toPageResult<import('../../api/types').ProductSummary>>> {
  return async (cursor) => {
    const response = await client.listProducts({ ...query, ...(cursor ? { cursor } : {}) });
    return toPageResult(response);
  };
}

export function searchPageFetcher(
  client: Pick<AppClient, 'searchProducts'>,
  query: Omit<SearchProductsQuery, 'cursor'>,
): (cursor: string | null) => Promise<ReturnType<typeof toPageResult<import('../../api/types').ProductSummary>>> {
  return async (cursor) => {
    const response = await client.searchProducts({ ...query, ...(cursor ? { cursor } : {}) });
    return toPageResult(response);
  };
}
