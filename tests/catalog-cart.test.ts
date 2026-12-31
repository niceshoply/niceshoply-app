// spec: UC-APP-002
import { describe, expect, test } from 'vitest';
import { ApiError } from '@niceshoply/sdk-ts';
import { toUserMessage } from '../src/api/errors';
import { createCatalogService } from '../src/features/catalog/catalogService';
import {
  createPagedListController,
  isEmptyPagedState,
  mergeUniquePage,
  type PageResult,
} from '../src/features/catalog/pagedList';
import { buildProductListQuery } from '../src/features/catalog/query';
import {
  findMatchingSku,
  getAvailableValueIds,
  hasAnyAvailableSku,
  initialSelectionForProduct,
  isValueSelectable,
  selectableSku,
  toAddCartItemRequest,
} from '../src/features/catalog/skuSelection';
import { buildSearchQuery } from '../src/features/search/searchQuery';
import { createCartService, GuestCartTokenStore } from '../src/features/cart/cartService';
import {
  cartCheckoutBlockReason,
  cartItemCount,
  cartPriceBreakdown,
  cartReducer,
  createInitialCartState,
  splitCartItems,
} from '../src/features/cart/cartState';
import { formatDiscountMoney, formatMoney, formatMoneyValue, formatPriceRange } from '../src/shared/money';
import {
  apiErrorBody,
  createTestAuth,
  loginTestSession,
  makeCart,
  makeCartItem,
  makeMoney,
  makeOptionsProduct,
  makeProduct,
  makeProductSummary,
} from './helpers/mockApi';

describe('商品列表、搜索与分页', () => {
  test('listProducts 请求 GET /api/v1/catalog/products 并传递分页与筛选参数', async () => {
    const ctx = createTestAuth();
    ctx.server.handle('GET', '/api/v1/catalog/products', () => ({
      status: 200,
      body: { items: [makeProductSummary()], next_cursor: 'cursor-2' },
    }));
    const response = await ctx.client.listProducts({
      collection: 'tees',
      limit: 10,
      cursor: 'c1',
      sort: 'price_asc',
      query: 'T 恤',
      min_price: 1000,
      max_price: 5000,
      attributes: ['material:cotton'],
    });
    expect(response.next_cursor).toBe('cursor-2');
    const req = ctx.server.requests('GET', '/api/v1/catalog/products')[0];
    expect(req?.query.get('collection')).toBe('tees');
    expect(req?.query.get('limit')).toBe('10');
    expect(req?.query.get('cursor')).toBe('c1');
    expect(req?.query.get('sort')).toBe('price_asc');
    expect(req?.query.get('query')).toBe('T 恤');
    expect(req?.query.get('min_price')).toBe('1000');
    expect(req?.query.get('max_price')).toBe('5000');
    expect(req?.query.get('attributes')).toBe('material:cotton');
    expect(req?.headers.authorization).toBeUndefined();
    expect(req?.headers['accept-language']).toBe('zh-CN');
  });

  test('buildProductListQuery 映射分类、排序、价格区间与属性筛选参数', () => {
    const result = buildProductListQuery({
      collection: ' tees ',
      query: '  跑鞋 ',
      sort: 'price_desc',
      minPriceMinor: 1000,
      maxPriceMinor: 9000,
      attributes: ['material:cotton', 'weight:..500'],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.query).toEqual({
        limit: 20,
        query: '跑鞋',
        collection: 'tees',
        min_price: 1000,
        max_price: 9000,
        attributes: ['material:cotton', 'weight:..500'],
        sort: 'price_desc',
      });
    }
    const defaults = buildProductListQuery();
    expect(defaults.ok).toBe(true);
    if (defaults.ok) expect(defaults.query).toEqual({ limit: 20, sort: 'newest' });
  });

  test('buildProductListQuery 拒绝最高价低于最低价与非整数价格', () => {
    const bad = buildProductListQuery({ minPriceMinor: 5000, maxPriceMinor: 1000, sort: 'random' });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.errors).toContain('最高价不得低于最低价');
      expect(bad.errors).toContain('不支持的排序方式');
    }
    const nonInteger = buildProductListQuery({ minPriceMinor: 12.5, limit: 101 });
    expect(nonInteger.ok).toBe(false);
    if (!nonInteger.ok) {
      const text = nonInteger.errors.join('；');
      expect(text).toContain('非负整数');
      expect(text).toContain('1~100');
    }
  });

  test('buildSearchQuery 映射关键词、价格区间、属性筛选与 relevance 排序', () => {
    const result = buildSearchQuery({
      q: '  跑  鞋  ',
      minPriceMinor: 1000,
      maxPriceMinor: 5000,
      attributes: ['material:cotton', 'weight:100..'],
      sort: 'relevance',
      cursor: ' c2 ',
      limit: 10,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.query).toEqual({
        q: '跑 鞋',
        limit: 10,
        cursor: 'c2',
        min_price: 1000,
        max_price: 5000,
        attributes: ['material:cotton', 'weight:100..'],
        sort: 'relevance',
      });
    }
    // 未传 sort 时不发送 sort 字段（沿用服务端默认）
    const noSort = buildSearchQuery({ q: '跑鞋' });
    expect(noSort.ok).toBe(true);
    if (noSort.ok) expect(noSort.query).toEqual({ q: '跑鞋', limit: 20 });
  });

  test('buildSearchQuery 拒绝空关键词与非法属性筛选语法', () => {
    const empty = buildSearchQuery({ q: '   ' });
    expect(empty.ok).toBe(false);
    if (!empty.ok) expect(empty.errors).toContain('搜索关键词不能为空');
    const badAttributes = buildSearchQuery({ q: '跑鞋', attributes: ['material', 'weight:500..100', 'color:red'] });
    expect(badAttributes.ok).toBe(false);
    if (!badAttributes.ok) expect(badAttributes.errors).toHaveLength(2);
    const longQuery = buildSearchQuery({ q: 'a'.repeat(201) });
    expect(longQuery.ok).toBe(false);
  });

  test('searchProducts 请求 GET /api/v1/catalog/search 并编码 attributes 重复参数', async () => {
    const ctx = createTestAuth();
    ctx.server.handle('GET', '/api/v1/catalog/search', () => ({
      status: 200,
      body: { items: [makeProductSummary()], next_cursor: null },
    }));
    const response = await ctx.client.searchProducts({
      q: '跑鞋',
      limit: 5,
      attributes: ['material:cotton', 'Color:Black'],
      sort: 'relevance',
    });
    expect(response.items).toHaveLength(1);
    const req = ctx.server.requests('GET', '/api/v1/catalog/search')[0];
    expect(req?.query.get('q')).toBe('跑鞋');
    expect(req?.query.get('limit')).toBe('5');
    expect(req?.query.getAll('attributes')).toEqual(['material:cotton', 'Color:Black']);
    expect(req?.query.get('sort')).toBe('relevance');
  });

  test('mergeUniquePage 按 id 去重追加并保持顺序', () => {
    const merged = mergeUniquePage(
      [{ id: 'a' }, { id: 'b' }],
      [{ id: 'b' }, { id: 'c' }, { id: 'c' }, { id: 'd' }],
      (item) => item.id,
    );
    expect(merged.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(mergeUniquePage([], [{ id: 'x' }], (item) => item.id)).toEqual([{ id: 'x' }]);
  });

  test('PagedListController 首次加载替换列表并记录 next_cursor', async () => {
    const controller = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    const states: string[] = [];
    controller.subscribe((state) => states.push(state.status));
    const first = await controller.loadFirst(async () => ({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'cur-2' }));
    expect(first.items.map((item) => item.id)).toEqual(['a', 'b']);
    expect(first.nextCursor).toBe('cur-2');
    expect(first.hasMore).toBe(true);
    expect(first.status).toBe('ready');
    expect(states).toEqual(['loading', 'ready']);
  });

  test('PagedListController 加载更多按 id 去重追加并保持顺序', async () => {
    const controller = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    await controller.loadFirst(async () => ({ items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'cur-2' }));
    let receivedCursor: string | null | undefined;
    const next = await controller.loadMore(async (cursor) => {
      receivedCursor = cursor;
      return { items: [{ id: 'b' }, { id: 'c' }, { id: 'c' }, { id: 'd' }], nextCursor: null };
    });
    expect(receivedCursor).toBe('cur-2');
    expect(next.items.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(next.nextCursor).toBeNull();
    expect(next.hasMore).toBe(false);
    expect(next.loadingMore).toBe(false);
  });

  test('PagedListController 在 next_cursor 为空或加载中时忽略重复加载更多', async () => {
    const noMore = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    await noMore.loadFirst(async () => ({ items: [{ id: 'a' }], nextCursor: null }));
    let calls = 0;
    const after = await noMore.loadMore(async () => {
      calls += 1;
      return { items: [], nextCursor: null };
    });
    expect(calls).toBe(0);
    expect(after.items).toHaveLength(1);

    const pendingController = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    await pendingController.loadFirst(async () => ({ items: [{ id: 'a' }], nextCursor: 'cur-2' }));
    let resolvePage!: (page: PageResult<{ id: string }>) => void;
    const firstMore = pendingController.loadMore(
      () =>
        new Promise<PageResult<{ id: string }>>((resolve) => {
          resolvePage = resolve;
        }),
    );
    const secondMore = await pendingController.loadMore(async () => ({ items: [{ id: 'x' }], nextCursor: null }));
    expect(secondMore.loadingMore).toBe(true);
    expect(secondMore.items.map((item) => item.id)).toEqual(['a']);
    resolvePage({ items: [{ id: 'b' }], nextCursor: null });
    const done = await firstMore;
    expect(done.items.map((item) => item.id)).toEqual(['a', 'b']);
  });

  test('PagedListController 空态返回 ready 且 items 为空', async () => {
    const controller = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    const empty = await controller.loadFirst(async () => ({ items: [], nextCursor: null }));
    expect(empty.status).toBe('ready');
    expect(empty.error).toBeNull();
    expect(empty.items).toEqual([]);
    expect(isEmptyPagedState(empty)).toBe(true);
  });

  test('PagedListController 首次加载失败进入 error 并保留中文错误消息', async () => {
    const controller = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    const failed = await controller.loadFirst(async () => {
      throw new TypeError('Network request failed');
    });
    expect(failed.status).toBe('error');
    expect(failed.error).toBe('网络连接失败，请检查网络后重试');
    expect(failed.items).toEqual([]);

    const apiFailed = await controller.loadFirst(async () => {
      throw new ApiError(500, 'INTERNAL_ERROR', 'boom');
    });
    expect(apiFailed.status).toBe('error');
    expect(apiFailed.error).toBe('服务暂时不可用，请稍后重试');
  });

  test('PagedListController 加载更多失败保留已有列表并记录 loadMoreError', async () => {
    const controller = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    await controller.loadFirst(async () => ({ items: [{ id: 'a' }], nextCursor: 'cur-2' }));
    const failedMore = await controller.loadMore(async () => {
      throw new TypeError('Network request failed');
    });
    expect(failedMore.items.map((item) => item.id)).toEqual(['a']);
    expect(failedMore.status).toBe('ready');
    expect(failedMore.loadingMore).toBe(false);
    expect(failedMore.loadMoreError).toBe('网络连接失败，请检查网络后重试');
    expect(failedMore.hasMore).toBe(true);
  });

  test('PagedListController 忽略过期的首次加载响应（竞态保护）', async () => {
    const controller = createPagedListController<{ id: string }>({ getId: (item) => item.id });
    let resolveSlow!: (page: PageResult<{ id: string }>) => void;
    const slow = controller.loadFirst(
      () =>
        new Promise<PageResult<{ id: string }>>((resolve) => {
          resolveSlow = resolve;
        }),
    );
    const fast = controller.loadFirst(async () => ({ items: [{ id: 'new' }], nextCursor: null }));
    const fastState = await fast;
    expect(fastState.items.map((item) => item.id)).toEqual(['new']);
    resolveSlow({ items: [{ id: 'stale' }], nextCursor: 'stale-cursor' });
    const afterSlow = await slow;
    expect(afterSlow.items.map((item) => item.id)).toEqual(['new']);
    expect(afterSlow.nextCursor).toBeNull();
  });

  test('getProduct 按编码后的 productId 请求详情并映射 404 为用户提示', async () => {
    const ctx = createTestAuth();
    ctx.server.handle('GET', /^\/api\/v1\/catalog\/products\/.+/, (req) => {
      if (req.pathname.endsWith('/missing')) {
        return { status: 404, body: apiErrorBody(404, 'NOT_FOUND', 'not found') };
      }
      return { status: 200, body: makeOptionsProduct() };
    });
    const product = await ctx.client.getProduct('prod/with space');
    expect(product.id).toBe('prod-tee');
    const req = ctx.server.requests('GET', /^\/api\/v1\/catalog\/products\//)[0];
    expect(req?.pathname).toBe('/api/v1/catalog/products/prod%2Fwith%20space');

    let caught: unknown;
    try {
      await ctx.client.getProduct('missing');
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(toUserMessage(caught)).toBe('请求的内容不存在或已下架');
  });
});

describe('SKU/选项选择与加购请求', () => {
  test('findMatchingSku 根据已选选项值匹配唯一 SKU', () => {
    const product = makeOptionsProduct();
    expect(findMatchingSku(product, { 'opt-color': 'val-black', 'opt-size': 'val-m' })?.id).toBe('sku-black-m');
    expect(findMatchingSku(product, { 'opt-color': 'val-white', 'opt-size': 'val-l' })?.id).toBe('sku-white-l');
    // 缺货 SKU 也能被匹配到，可用性由 selectableSku 单独判断
    expect(findMatchingSku(product, { 'opt-color': 'val-black', 'opt-size': 'val-l' })?.id).toBe('sku-black-l');
    expect(selectableSku(product, { 'opt-color': 'val-black', 'opt-size': 'val-l' })).toBeNull();
    expect(selectableSku(product, { 'opt-color': 'val-black', 'opt-size': 'val-m' })?.id).toBe('sku-black-m');
    // 选项不完整不命中
    expect(findMatchingSku(product, { 'opt-color': 'val-black' })).toBeNull();
    expect(selectableSku(product, {})).toBeNull();
  });

  test('getAvailableValueIds 仅根据 API 返回的 SKU 可用性判断组合是否可选', () => {
    const product = makeOptionsProduct();
    expect(getAvailableValueIds(product, {}, 'opt-color').sort()).toEqual(['val-black', 'val-white']);
    expect(getAvailableValueIds(product, { 'opt-color': 'val-black' }, 'opt-size')).toEqual(['val-m']);
    expect(getAvailableValueIds(product, { 'opt-color': 'val-white' }, 'opt-size').sort()).toEqual(['val-l', 'val-m']);
    expect(isValueSelectable(product, { 'opt-color': 'val-black' }, 'opt-size', 'val-l')).toBe(false);
    expect(isValueSelectable(product, { 'opt-color': 'val-black' }, 'opt-size', 'val-m')).toBe(true);
    expect(hasAnyAvailableSku(product)).toBe(true);
    const allOut = makeProduct({ skus: makeOptionsProduct().skus.map((sku) => ({ ...sku, available: false })) });
    expect(hasAnyAvailableSku(allOut)).toBe(false);
    expect(getAvailableValueIds(allOut, {}, 'opt-color')).toEqual([]);
  });

  test('initialSelectionForProduct 在只有一个 SKU 时自动选中其选项值', () => {
    const simple = makeProduct();
    expect(initialSelectionForProduct(simple)).toEqual({});

    const singleSelect = makeProduct({
      options: [{ id: 'opt-color', name: '颜色', type: 'select', values: [{ id: 'val-black', value: '黑色' }] }],
      skus: [
        {
          id: 'sku-1',
          sku_code: 'X-1',
          name: '单规格',
          price: makeMoney(100),
          available: true,
          option_values: [{ option_id: 'opt-color', option_name: '颜色', value_id: 'val-black', value: '黑色' }],
        },
      ],
    });
    expect(initialSelectionForProduct(singleSelect)).toEqual({ 'opt-color': 'val-black' });

    // 多 SKU 但只有一个可用时自动选中该可用 SKU
    const optionsProduct = makeOptionsProduct();
    const oneAvailable = makeProduct({
      options: optionsProduct.options,
      skus: optionsProduct.skus.map((sku) => ({ ...sku, available: sku.id === 'sku-white-l' })),
    });
    expect(initialSelectionForProduct(oneAvailable)).toEqual({ 'opt-color': 'val-white', 'opt-size': 'val-l' });

    // 仅有唯一可选值的选项自动选中
    const partial = makeProduct({
      options: [
        { id: 'opt-color', name: '颜色', type: 'select', values: [{ id: 'val-black', value: '黑色' }] },
        {
          id: 'opt-size',
          name: '尺码',
          type: 'select',
          values: [
            { id: 'val-m', value: 'M' },
            { id: 'val-l', value: 'L' },
          ],
        },
      ],
      skus: [
        {
          id: 'sku-a',
          sku_code: 'A',
          name: 'A',
          price: makeMoney(100),
          available: true,
          option_values: [
            { option_id: 'opt-color', option_name: '颜色', value_id: 'val-black', value: '黑色' },
            { option_id: 'opt-size', option_name: '尺码', value_id: 'val-m', value: 'M' },
          ],
        },
        {
          id: 'sku-b',
          sku_code: 'B',
          name: 'B',
          price: makeMoney(100),
          available: true,
          option_values: [
            { option_id: 'opt-color', option_name: '颜色', value_id: 'val-black', value: '黑色' },
            { option_id: 'opt-size', option_name: '尺码', value_id: 'val-l', value: 'L' },
          ],
        },
      ],
    });
    expect(initialSelectionForProduct(partial)).toEqual({ 'opt-color': 'val-black' });
  });

  test('toAddCartItemRequest 校验数量并只提交自由文本选项', () => {
    const product = makeOptionsProduct();
    const sku = product.skus[0]!;
    const built = toAddCartItemRequest(product, sku, 2, { 'opt-engrave': '  小明  ' });
    expect(built.ok).toBe(true);
    if (built.ok) {
      expect(built.request).toEqual({
        sku_id: 'sku-black-m',
        quantity: 2,
        options: [{ option_id: 'opt-engrave', value: '小明' }],
      });
    }
    const noText = toAddCartItemRequest(product, sku, 1);
    expect(noText.ok).toBe(true);
    if (noText.ok) expect(noText.request).toEqual({ sku_id: 'sku-black-m', quantity: 1 });

    const badQuantity = toAddCartItemRequest(product, sku, 0);
    expect(badQuantity.ok).toBe(false);
    if (!badQuantity.ok) expect(badQuantity.errors).toContain('数量必须为 1~999 的整数');

    const unavailableSku = product.skus[1]!;
    const badSku = toAddCartItemRequest(product, unavailableSku, 1);
    expect(badSku.ok).toBe(false);
    if (!badSku.ok) expect(badSku.errors.join('；')).toContain('暂时缺货');

    const tooLong = toAddCartItemRequest(product, sku, 1, { 'opt-engrave': 'x'.repeat(501) });
    expect(tooLong.ok).toBe(false);
    if (!tooLong.ok) expect(tooLong.errors.join('；')).toContain('500');
  });
});

describe('金额格式化与购物车', () => {
  test('formatMoney 按币种最小单位格式化金额且不重算价格', () => {
    expect(formatMoney(1299, 'USD', { locale: 'en-US' })).toBe('$12.99');
    expect(formatMoney(1299, 'USD', { locale: 'zh-CN', showCurrencyCode: true })).toContain('USD');
    expect(formatMoney(1000, 'JPY', { locale: 'en-US' })).toBe('¥1,000');
    expect(formatMoney(0, 'USD', { locale: 'en-US' })).toBe('$0.00');
    expect(formatMoney(-500, 'USD', { locale: 'en-US' })).toBe('-$5.00');
    expect(formatMoneyValue(makeMoney(1299), { locale: 'en-US' })).toBe('$12.99');
    expect(formatPriceRange({ min: makeMoney(1299), max: makeMoney(1299) }, { locale: 'en-US' })).toBe('$12.99');
    expect(formatPriceRange({ min: makeMoney(1299), max: makeMoney(1399) }, { locale: 'en-US' })).toBe('$12.99 – $13.99');
    expect(formatDiscountMoney(makeMoney(500), { locale: 'en-US' })).toBe('-$5.00');
    expect(formatDiscountMoney(makeMoney(0), { locale: 'en-US' })).toBe('$0.00');
  });

  test('formatMoney 拒绝非整数金额与非法币种', () => {
    expect(() => formatMoney(12.5, 'USD')).toThrow(RangeError);
    expect(() => formatMoney(Number.NaN, 'USD')).toThrow(RangeError);
    expect(() => formatMoney(100, 'usd')).toThrow(RangeError);
    expect(() => formatMoney(100, 'US')).toThrow(RangeError);
  });

  test('cartReducer 处理加载、加购成功与错误状态', () => {
    let state = createInitialCartState();
    state = cartReducer(state, { type: 'LOAD_START' });
    expect(state.status).toBe('loading');
    const cart = makeCart({ items: [makeCartItem()], subtotal: makeMoney(1299), grand_total: makeMoney(1299) });
    state = cartReducer(state, { type: 'LOAD_SUCCESS', cart });
    expect(state).toMatchObject({ status: 'ready', error: null, pendingItemId: null });
    expect(state.cart?.items).toHaveLength(1);
    state = cartReducer(state, { type: 'ITEM_PENDING', itemId: 'add' });
    expect(state.pendingItemId).toBe('add');
    state = cartReducer(state, { type: 'ITEM_ERROR', message: '库存不足' });
    expect(state).toMatchObject({ error: '库存不足', pendingItemId: null });
    expect(state.cart?.items).toHaveLength(1);
    state = cartReducer(state, { type: 'LOAD_ERROR', message: '网络异常' });
    expect(state.status).toBe('error');
    state = cartReducer(state, { type: 'CLEAR' });
    expect(state).toEqual(createInitialCartState());
  });

  test('splitCartItems 区分有效商品、失效商品与价格变化商品', () => {
    const valid = makeCartItem({ id: 'valid' });
    const gone = makeCartItem({ id: 'gone', available: false });
    const changed = makeCartItem({ id: 'changed', price_changed: true });
    const split = splitCartItems(makeCart({ items: [valid, gone, changed] }));
    expect(split.valid.map((item) => item.id)).toEqual(['valid', 'changed']);
    expect(split.unavailable.map((item) => item.id)).toEqual(['gone']);
    expect(split.priceChanged.map((item) => item.id)).toEqual(['changed']);
    expect(splitCartItems(null)).toEqual({ valid: [], unavailable: [], priceChanged: [] });
  });

  test('addCartItem 作为游客时发送 X-Cart-Token 并保存返回的 cart_token', async () => {
    let guestStore!: GuestCartTokenStore;
    const ctx = createTestAuth({ guestCartToken: () => guestStore.get() });
    guestStore = new GuestCartTokenStore(ctx.secureStorage);
    const guestCart = makeCart({
      cart_token: 'guest-token-abc',
      items: [makeCartItem()],
      subtotal: makeMoney(1299),
      grand_total: makeMoney(1299),
    });
    ctx.server.handle('POST', '/api/v1/cart/items', () => ({ status: 201, body: guestCart }));
    const cartService = createCartService({ client: ctx.client, guestCartTokenStore: guestStore });
    const cart = await cartService.addItem({ skuId: 'sku-black-m', quantity: 1 });
    expect(cart.cart_token).toBe('guest-token-abc');
    expect(await cartService.getGuestToken()).toBe('guest-token-abc');

    const firstReq = ctx.server.requests('POST', '/api/v1/cart/items')[0];
    expect(firstReq?.headers['x-cart-token']).toBeUndefined();
    expect(firstReq?.headers.authorization).toBeUndefined();
    expect(firstReq?.body).toEqual({ sku_id: 'sku-black-m', quantity: 1 });
    expect((firstReq?.headers['idempotency-key'] ?? '').length).toBeGreaterThanOrEqual(16);

    // 第二次加购携带已保存的游客令牌
    await cartService.addItem({ skuId: 'sku-black-m', quantity: 2 });
    const secondReq = ctx.server.requests('POST', '/api/v1/cart/items')[1];
    expect(secondReq?.headers['x-cart-token']).toBe('guest-token-abc');
  });

  test('addCartItem 登录后不发送 X-Cart-Token 且携带 Bearer 令牌', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx);
    ctx.server.handle('POST', '/api/v1/cart/items', () => ({ status: 201, body: makeCart({ items: [makeCartItem()] }) }));
    const guestStore = new GuestCartTokenStore(ctx.secureStorage);
    await guestStore.set('stale-guest-token');
    const cartService = createCartService({ client: ctx.client, guestCartTokenStore: guestStore });
    await cartService.addItem({ skuId: 'sku-black-m', quantity: 1 });
    const req = ctx.server.requests('POST', '/api/v1/cart/items')[0];
    expect(req?.headers.authorization).toBe('Bearer access-token-1');
    expect(req?.headers['x-cart-token']).toBeUndefined();
    expect(await guestStore.get()).toBeNull();
  });

  test('updateQuantity 提交 PATCH /api/v1/cart/items/{itemId} 且数量为 0 时改为删除', async () => {
    const ctx = createTestAuth();
    const cartService = createCartService({
      client: ctx.client,
      guestCartTokenStore: new GuestCartTokenStore(ctx.secureStorage),
    });
    const updated = makeCart({
      items: [makeCartItem({ quantity: 3, line_total: makeMoney(3897) })],
      subtotal: makeMoney(3897),
      grand_total: makeMoney(3897),
    });
    ctx.server.handle('PATCH', /^\/api\/v1\/cart\/items\/.+/, () => ({ status: 200, body: updated }));
    ctx.server.handle('DELETE', /^\/api\/v1\/cart\/items\/.+/, () => ({ status: 200, body: makeCart() }));

    const afterPatch = await cartService.updateQuantity('item-1', 3);
    expect(afterPatch.items[0]?.quantity).toBe(3);
    const patchReq = ctx.server.requests('PATCH', '/api/v1/cart/items/item-1')[0];
    expect(patchReq?.body).toEqual({ quantity: 3 });
    expect((patchReq?.headers['idempotency-key'] ?? '').length).toBeGreaterThanOrEqual(16);

    const afterDelete = await cartService.updateQuantity('item-1', 0);
    expect(afterDelete.items).toEqual([]);
    expect(ctx.server.requests('DELETE', '/api/v1/cart/items/item-1')).toHaveLength(1);
    expect(ctx.server.requests('PATCH', '/api/v1/cart/items/item-1')).toHaveLength(1);
  });

  test('updateQuantity 拒绝非整数或超出 1~999 的数量', async () => {
    const ctx = createTestAuth();
    const cartService = createCartService({
      client: ctx.client,
      guestCartTokenStore: new GuestCartTokenStore(ctx.secureStorage),
    });
    await expect(cartService.updateQuantity('item-1', 1.5)).rejects.toThrow('数量必须为 1~999 的整数');
    await expect(cartService.updateQuantity('item-1', 1000)).rejects.toThrow(RangeError);
    await expect(cartService.updateQuantity('item-1', -1)).rejects.toThrow(RangeError);
    expect(ctx.server.calls).toHaveLength(0);
  });

  test('removeItem 发送 DELETE /api/v1/cart/items/{itemId} 并返回重新计价的购物车', async () => {
    const ctx = createTestAuth();
    const cartService = createCartService({
      client: ctx.client,
      guestCartTokenStore: new GuestCartTokenStore(ctx.secureStorage),
    });
    ctx.server.handle('DELETE', '/api/v1/cart/items/item-9', () => ({
      status: 200,
      body: makeCart({ items: [], grand_total: makeMoney(0) }),
    }));
    const cart = await cartService.removeItem('item-9');
    expect(cart.items).toEqual([]);
    const req = ctx.server.requests('DELETE', '/api/v1/cart/items/item-9')[0];
    expect(req?.method).toBe('DELETE');
    expect((req?.headers['idempotency-key'] ?? '').length).toBeGreaterThanOrEqual(16);
  });

  test('登录后 afterLogin 使用游客令牌调用 /api/v1/cart/merge 并清除游客令牌', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx);
    const guestStore = new GuestCartTokenStore(ctx.secureStorage);
    await guestStore.set('guest-token-abc');
    const mergedCart = makeCart({
      cart_token: '',
      items: [makeCartItem({ quantity: 2 })],
      subtotal: makeMoney(2598),
      grand_total: makeMoney(2598),
    });
    ctx.server.handle('POST', '/api/v1/cart/merge', (req) => {
      expect(req.headers.authorization).toBe('Bearer access-token-1');
      expect(req.body).toEqual({ guest_cart_token: 'guest-token-abc' });
      return { status: 200, body: mergedCart };
    });
    const cartService = createCartService({ client: ctx.client, guestCartTokenStore: guestStore });
    const merged = await cartService.afterLogin();
    expect(merged?.items[0]?.quantity).toBe(2);
    expect(await guestStore.get()).toBeNull();
    expect(ctx.server.requests('POST', '/api/v1/cart/merge')).toHaveLength(1);
  });

  test('afterLogin 在没有游客令牌时不调用合并接口且重复调用不会重复合并', async () => {
    const ctx = createTestAuth();
    await loginTestSession(ctx);
    const guestStore = new GuestCartTokenStore(ctx.secureStorage);
    const cartService = createCartService({ client: ctx.client, guestCartTokenStore: guestStore });
    expect(await cartService.afterLogin()).toBeNull();
    expect(ctx.server.requests('POST', '/api/v1/cart/merge')).toHaveLength(0);

    await guestStore.set('guest-token-xyz');
    ctx.server.handle('POST', '/api/v1/cart/merge', () => ({ status: 200, body: makeCart({ items: [makeCartItem()] }) }));
    await cartService.afterLogin();
    await cartService.afterLogin();
    expect(ctx.server.requests('POST', '/api/v1/cart/merge')).toHaveLength(1);
  });

  test('cartCheckoutBlockReason 在购物车为空或含失效商品时给出阻止原因', () => {
    expect(cartCheckoutBlockReason(null)).toContain('购物车为空');
    expect(cartCheckoutBlockReason(makeCart({ items: [] }))).toContain('购物车为空');
    expect(cartCheckoutBlockReason(makeCart({ items: [makeCartItem({ available: false })] }))).toContain('失效商品');
    expect(cartCheckoutBlockReason(makeCart({ items: [makeCartItem()] }))).toBeNull();
    expect(cartItemCount(makeCart({ items: [makeCartItem({ quantity: 2 }), makeCartItem({ id: 'i2', quantity: 3 })] }))).toBe(5);
  });

  test('cartPriceBreakdown 直接展示 API 返回的小计、优惠、税费、运费与合计', () => {
    const cart = makeCart({
      subtotal: makeMoney(2598),
      discount_total: makeMoney(300),
      tax_total: makeMoney(200),
      shipping_total: makeMoney(500),
      grand_total: makeMoney(2998),
    });
    const rows = cartPriceBreakdown(cart, { locale: 'en-US' });
    expect(rows.map((row) => row.key)).toEqual(['subtotal', 'discount', 'tax', 'shipping', 'grand_total']);
    expect(rows[0]?.amountText).toBe('$25.98');
    expect(rows[1]?.amountText).toBe('-$3.00');
    expect(rows[2]?.amountText).toBe('$2.00');
    expect(rows[3]?.amountText).toBe('$5.00');
    expect(rows[4]?.amountText).toBe('$29.98');
    expect(rows[4]?.emphasis).toBe(true);
    // catalogService 工厂返回可用的分页控制器
    const catalogService = createCatalogService({} as never);
    expect(catalogService.createProductListController().getState().status).toBe('idle');
    expect(catalogService.createSearchController().getState().items).toEqual([]);
  });
});
