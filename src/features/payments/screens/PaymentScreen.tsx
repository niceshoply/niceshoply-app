import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import type { Order } from '../../../api/types';
import { formatDate } from '../../../shared/format';
import { formatMoneyValue } from '../../../shared/money';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Card, Divider, Screen, SectionTitle } from '../../../shared/ui/Screen';
import { colors, spacing } from '../../../shared/ui/theme';
import { canPayOrder, orderStatusLabel, paymentStatusLabel } from '../../orders/orderStatus';
import { createPaymentController, type PaymentController, type PaymentFlowState, type PaymentFlowStatus } from '../paymentFlow';

const PAYMENT_FLOW_TEXT: Readonly<Record<PaymentFlowStatus, string>> = {
  idle: '待支付',
  creating: '正在创建支付单…',
  invoking: '正在调起支付…',
  polling: '正在确认支付结果…',
  succeeded: '支付成功',
  failed: '支付失败',
  expired: '支付已过期',
  cancelled: '已取消支付',
  timeout: '支付结果确认超时',
  error: '支付出错',
};

export function PaymentScreen({ orderId }: { orderId: string }) {
  const runtime = useRuntime();
  const nav = useNavigation();
  const controllerRef = useRef<PaymentController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createPaymentController({
      client: runtime.client,
      adapters: runtime.paymentRegistry,
      linking: runtime.platform.linking,
      network: runtime.platform.network,
    });
  }
  const controller = controllerRef.current;
  const [flow, setFlow] = useState<PaymentFlowState>(controller.getState());
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => controller.subscribe(setFlow), [controller]);

  const loadOrder = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const loaded = await runtime.orders.get(orderId);
      setOrder(loaded);
    } catch (error) {
      setLoadError(toUserMessage(error));
    } finally {
      setLoading(false);
    }
  }, [runtime, orderId]);

  useEffect(() => {
    void loadOrder();
  }, [loadOrder]);

  useEffect(() => {
    if (flow.status === 'succeeded') void loadOrder();
  }, [flow.status, loadOrder]);

  const busyWithPayment = flow.status === 'creating' || flow.status === 'invoking' || flow.status === 'polling';

  if (loading && !order) {
    return (
      <Screen testID="payment-screen">
        <LoadingView text="正在加载订单…" />
      </Screen>
    );
  }

  return (
    <Screen testID="payment-screen">
      <Text style={styles.title}>订单支付</Text>
      {loadError ? <ErrorBanner message={loadError} onRetry={() => void loadOrder()} /> : null}
      {order ? (
        <Card>
          <Text style={styles.orderNumber} testID="payment-order-number">
            订单号：{order.order_number}
          </Text>
          <Text style={styles.muted}>
            订单状态：{orderStatusLabel(order.status)} · 支付状态：{paymentStatusLabel(order.payment_status)}
          </Text>
          <Divider />
          {order.items.map((item) => (
            <View key={item.id} style={styles.row}>
              <Text style={styles.itemName}>
                {item.product_name} × {item.quantity}
              </Text>
              <Text style={styles.itemAmount}>{formatMoneyValue(item.line_total, { locale: runtime.config.locale })}</Text>
            </View>
          ))}
          <Divider />
          <View style={styles.row}>
            <Text style={styles.totalLabel}>应付金额</Text>
            <Text style={styles.totalAmount} testID="payment-amount">
              {formatMoneyValue(order.grand_total, { locale: runtime.config.locale })}
            </Text>
          </View>
          <Text style={styles.muted}>下单时间：{formatDate(order.created_at, { locale: runtime.config.locale })}</Text>
        </Card>
      ) : null}

      <Card>
        <Text style={styles.statusText} testID="payment-status-text">
          {PAYMENT_FLOW_TEXT[flow.status]}
        </Text>
        {flow.payment ? <Text style={styles.muted}>支付单号：{flow.payment.id}</Text> : null}
        {flow.error ? <ErrorBanner message={flow.error} /> : null}
        {flow.status === 'succeeded' ? <Notice tone="success" text="支付结果已由 NiceShoply 确认，订单已支付" /> : null}
        {flow.status === 'timeout' ? <Notice tone="warning" text="尚未确认到最终结果，请稍后在订单详情中刷新支付状态" /> : null}
      </Card>

      {order && canPayOrder(order) ? (
        <Button
          title={busyWithPayment ? '支付处理中…' : '立即支付（沙箱）'}
          loading={busyWithPayment}
          disabled={busyWithPayment}
          testID="payment-pay-button"
          onPress={() => void controller.pay(order)}
        />
      ) : order ? (
        <Notice text="订单当前状态无需支付" />
      ) : null}

      {flow.payment && !busyWithPayment && flow.status !== 'succeeded' ? (
        <Button
          title="刷新支付结果"
          variant="secondary"
          testID="payment-refresh-button"
          onPress={() => void controller.refreshPayment(flow.payment?.id ?? '', orderId)}
        />
      ) : null}

      {flow.status === 'succeeded' ? (
        <Button title="查看订单详情" testID="payment-view-order-button" onPress={() => nav.replace({ name: 'OrderDetail', orderId })} />
      ) : null}
      <Button title="返回订单列表" variant="secondary" testID="payment-orders-button" onPress={() => nav.navigate({ name: 'Orders' })} />
      <SectionTitle>支付说明</SectionTitle>
      <Text style={styles.muted}>支付结果以 NiceShoply 回调与支付单查询为准，客户端展示的支付完成仅用于提示。</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  orderNumber: { fontSize: 15, fontWeight: '600', color: colors.text },
  muted: { color: colors.muted, fontSize: 12, marginTop: spacing.xs },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  itemName: { color: colors.text, fontSize: 13, flex: 1 },
  itemAmount: { color: colors.text, fontSize: 13 },
  totalLabel: { color: colors.text, fontWeight: '700' },
  totalAmount: { color: colors.primary, fontWeight: '700', fontSize: 16 },
  statusText: { fontSize: 16, fontWeight: '700', color: colors.text },
});
