// 订单服务（REQ-APP-008）：列表/详情/取消/确认收货/游客查询（订单号 + 邮箱）。

import type { ListOrdersQuery } from '@niceshoply/sdk-ts';
import type { AppClient } from '../../api/client';
import type { Order, OrderList, OrderPublicStatus, OrderStatus } from '../../api/types';
import { firstError, validateOrderLookup } from '../../shared/validation';
import { createPagedListController, toPageResult, type PageResult, type PagedListController } from '../catalog/pagedList';

export interface OrderLookupInput {
  orderNumber: string;
  email: string;
}

export interface OrdersService {
  list(query?: ListOrdersQuery): Promise<OrderList>;
  get(orderId: string): Promise<Order>;
  /** 取消订单；reason 可选（最多 500 字符） */
  cancel(orderId: string, reason?: string): Promise<Order>;
  /** 确认收货 */
  confirm(orderId: string): Promise<Order>;
  /** 游客订单查询（不附带 Authorization） */
  lookup(input: OrderLookupInput): Promise<OrderPublicStatus>;
  /** 订单列表分页控制器（按订单 id 去重追加） */
  createOrdersController(): PagedListController<Order>;
}

export function createOrdersService(client: AppClient): OrdersService {
  return {
    list: (query) => client.listOrders(query),
    get: (orderId) => client.getOrder(orderId),
    cancel: (orderId, reason) => {
      const trimmed = typeof reason === 'string' ? reason.trim() : '';
      if (trimmed.length > 500) throw new Error('取消原因不能超过 500 个字符');
      return client.cancelOrder(orderId, trimmed.length > 0 ? { reason: trimmed } : undefined);
    },
    confirm: (orderId) => client.confirmOrder(orderId),
    lookup: async (input) => {
      const validation = validateOrderLookup(input);
      if (!validation.ok) {
        throw new Error(firstError(validation.errors) ?? '订单查询信息不完整');
      }
      return client.lookupOrders({ order_number: validation.value.orderNumber, email: validation.value.email });
    },
    createOrdersController: () => createPagedListController<Order>({ getId: (order) => order.id }),
  };
}

/** 绑定状态筛选的订单分页 fetch（next_cursor 追加，去重由控制器完成）。 */
export function ordersPageFetcher(
  client: Pick<AppClient, 'listOrders'>,
  filter: { status?: OrderStatus; limit?: number } = {},
): (cursor: string | null) => Promise<PageResult<Order>> {
  return async (cursor) => {
    const query: ListOrdersQuery = {
      ...(filter.status ? { status: filter.status } : {}),
      ...(filter.limit ? { limit: filter.limit } : {}),
      ...(cursor ? { cursor } : {}),
    };
    const response = await client.listOrders(query);
    return toPageResult(response);
  };
}
