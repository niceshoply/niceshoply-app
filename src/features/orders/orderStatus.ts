// 订单状态展示与可执行操作判断（状态机规则来自契约/核心数据流：取消、确认收货）。

import type { FulfillmentStatus, Order, OrderStatus, PaymentStatus, RefundStatus } from '../../api/types';

export const ORDER_STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  pending_payment: '待支付',
  paid: '已支付',
  processing: '处理中',
  fulfilled: '已发货',
  completed: '已完成',
  cancelled: '已取消',
};

export const PAYMENT_STATUS_LABELS: Readonly<Record<PaymentStatus, string>> = {
  unpaid: '未支付',
  pending: '支付中',
  succeeded: '已支付',
  failed: '支付失败',
  expired: '支付已过期',
  partially_refunded: '部分退款',
  refunded: '已退款',
};

export const FULFILLMENT_STATUS_LABELS: Readonly<Record<FulfillmentStatus, string>> = {
  unfulfilled: '未发货',
  partially_fulfilled: '部分发货',
  fulfilled: '已发货',
};

export const REFUND_STATUS_LABELS: Readonly<Record<RefundStatus, string>> = {
  none: '无退款',
  requested: '退款申请中',
  processing: '退款处理中',
  partially_refunded: '部分退款',
  refunded: '已退款',
  failed: '退款失败',
};

export function orderStatusLabel(status: OrderStatus | string): string {
  return (ORDER_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

export function paymentStatusLabel(status: PaymentStatus | string): string {
  return (PAYMENT_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

export function fulfillmentStatusLabel(status: FulfillmentStatus | string): string {
  return (FULFILLMENT_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

export function refundStatusLabel(status: RefundStatus | string): string {
  return (REFUND_STATUS_LABELS as Record<string, string>)[status] ?? status;
}

/** 可取消：未支付/已支付/处理中（已发货、已完成、已取消服务端会返回 409 CONFLICT_STATE）。 */
export function canCancelOrder(order: Pick<Order, 'status'>): boolean {
  return order.status === 'pending_payment' || order.status === 'paid' || order.status === 'processing';
}

/** 可确认收货：已履约（fulfilled）且尚未完成/取消。 */
export function canConfirmReceipt(order: Pick<Order, 'status' | 'fulfillment_status'>): boolean {
  return order.fulfillment_status === 'fulfilled' && order.status !== 'completed' && order.status !== 'cancelled';
}

/** 可支付：待支付订单。 */
export function canPayOrder(order: Pick<Order, 'status'>): boolean {
  return order.status === 'pending_payment';
}

/** 是否存在退款活动（用于展示退款状态）。 */
export function hasRefundActivity(order: Pick<Order, 'refund_status'>): boolean {
  return order.refund_status !== 'none';
}

export function refundSummaryText(order: Pick<Order, 'refund_status'>): string | null {
  if (!hasRefundActivity(order)) return null;
  return `退款状态：${refundStatusLabel(order.refund_status)}`;
}

/** 订单商品总件数（仅展示用）。 */
export function orderTotalQuantity(order: Pick<Order, 'items'>): number {
  return (order.items ?? []).reduce((sum, item) => sum + (Number.isFinite(item.quantity) ? item.quantity : 0), 0);
}

/** 订单列表/详情上的下一步提示。 */
export function orderActionHint(order: Pick<Order, 'status' | 'fulfillment_status' | 'payment_status'>): string {
  switch (order.status) {
    case 'pending_payment':
      return '请尽快完成支付';
    case 'paid':
    case 'processing':
      return order.fulfillment_status === 'fulfilled' || order.fulfillment_status === 'partially_fulfilled'
        ? '包裹运输中，收货后请确认收货'
        : '等待商家发货';
    case 'fulfilled':
      return '已发货，收货后请确认收货';
    case 'completed':
      return '订单已完成';
    case 'cancelled':
      return '订单已取消';
    default:
      return '';
  }
}
