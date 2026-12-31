import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import type { Order } from '../../../api/types';
import { formatDate, formatOptionSummary, maskEmail } from '../../../shared/format';
import { formatMoneyValue } from '../../../shared/money';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Card, Divider, Screen, SectionTitle } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, spacing } from '../../../shared/ui/theme';
import { formatAddressLine } from '../../addresses/addressValidation';
import {
  canCancelOrder,
  canConfirmReceipt,
  canPayOrder,
  fulfillmentStatusLabel,
  orderActionHint,
  orderStatusLabel,
  paymentStatusLabel,
  refundSummaryText,
} from '../orderStatus';

export function OrderDetailScreen({ orderId }: { orderId: string }) {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [order, setOrder] = useState<Order | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [actionError, setActionError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      setOrder(await runtime.orders.get(orderId));
    } catch (error) {
      setLoadError(toUserMessage(error));
    } finally {
      setLoading(false);
    }
  }, [runtime, orderId]);

  useEffect(() => {
    void load();
  }, [load]);

  const runAction = async (action: () => Promise<Order>, successMessage: string) => {
    setBusy(true);
    setActionError(null);
    setMessage(null);
    try {
      const updated = await action();
      setOrder(updated);
      setMessage(successMessage);
    } catch (error) {
      setActionError(toUserMessage(error));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !order) {
    return (
      <Screen testID="order-detail-screen">
        <LoadingView text="正在加载订单详情…" />
      </Screen>
    );
  }
  if (loadError && !order) {
    return (
      <Screen testID="order-detail-screen">
        <ErrorBanner message={loadError} onRetry={() => void load()} />
      </Screen>
    );
  }
  if (!order) {
    return (
      <Screen testID="order-detail-screen">
        <Notice text="订单不存在或无权查看" />
      </Screen>
    );
  }

  const refundText = refundSummaryText(order);

  return (
    <Screen testID="order-detail-screen">
      <Text style={styles.title} testID="order-detail-number">
        订单 {order.order_number}
      </Text>
      <Card>
        <Text style={styles.status}>
          {orderStatusLabel(order.status)} · 支付：{paymentStatusLabel(order.payment_status)} · 履约：
          {fulfillmentStatusLabel(order.fulfillment_status)}
        </Text>
        {refundText ? <Text style={styles.refund}>{refundText}</Text> : null}
        <Text style={styles.muted}>{orderActionHint(order)}</Text>
        <Text style={styles.muted}>下单时间：{formatDate(order.created_at, { locale: runtime.config.locale })}</Text>
        {order.paid_at ? <Text style={styles.muted}>支付时间：{formatDate(order.paid_at, { locale: runtime.config.locale })}</Text> : null}
      </Card>

      <SectionTitle>商品清单</SectionTitle>
      {order.items.map((item) => (
        <Card key={item.id}>
          <Text style={styles.itemName}>{item.product_name}</Text>
          <Text style={styles.muted}>
            {item.sku_code}
            {item.options.length > 0 ? ` · ${formatOptionSummary(item.options)}` : ''}
          </Text>
          <View style={styles.row}>
            <Text style={styles.muted}>
              {formatMoneyValue(item.unit_price, { locale: runtime.config.locale })} × {item.quantity}
            </Text>
            <Text style={styles.amount}>{formatMoneyValue(item.line_total, { locale: runtime.config.locale })}</Text>
          </View>
        </Card>
      ))}

      <Card>
        {[
          ['商品小计', order.subtotal],
          ['优惠', order.discount_total],
          ['税费', order.tax_total],
          ['运费', order.shipping_total],
        ].map(([label, money]) => (
          <View key={String(label)} style={styles.row}>
            <Text style={styles.muted}>{String(label)}</Text>
            <Text style={styles.muted}>{formatMoneyValue(money as Order['subtotal'], { locale: runtime.config.locale })}</Text>
          </View>
        ))}
        <Divider />
        <View style={styles.row}>
          <Text style={styles.totalLabel}>实付金额</Text>
          <Text style={styles.totalAmount}>{formatMoneyValue(order.grand_total, { locale: runtime.config.locale })}</Text>
        </View>
      </Card>

      <SectionTitle>收货信息</SectionTitle>
      <Card>
        <Text style={styles.address}>{formatAddressLine(order.shipping_address)}</Text>
        <Text style={styles.muted}>联系邮箱：{maskEmail(order.email)}</Text>
        <Text style={styles.muted}>配送方式：{order.shipping_method_id}</Text>
      </Card>

      {order.shipments && order.shipments.length > 0 ? (
        <Card>
          <Text style={styles.sectionTitle}>物流信息</Text>
          {order.shipments.map((shipment) => (
            <Text key={shipment.id} style={styles.muted}>
              {shipment.carrier} · {shipment.tracking_number} · {formatDate(shipment.shipped_at, { locale: runtime.config.locale })}
            </Text>
          ))}
        </Card>
      ) : null}

      {message ? <Notice tone="success" text={message} /> : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}
      {loadError ? <ErrorBanner message={loadError} onRetry={() => void load()} /> : null}

      {canPayOrder(order) ? (
        <Button title="去支付" testID="order-pay-button" onPress={() => nav.navigate({ name: 'Payment', orderId: order.id })} />
      ) : null}
      {canCancelOrder(order) ? (
        <View>
          <TextField label="取消原因（可选）" value={reason} onChangeText={setReason} placeholder="例如：下错规格了" testID="order-cancel-reason-input" />
          <Button
            title={busy ? '处理中…' : '取消订单'}
            variant="danger"
            disabled={busy}
            testID="order-cancel-button"
            onPress={() => void runAction(() => runtime.orders.cancel(order.id, reason), '订单已取消')}
          />
        </View>
      ) : (
        <Text style={styles.muted}>当前订单状态不可取消</Text>
      )}
      {canConfirmReceipt(order) ? (
        <Button
          title={busy ? '处理中…' : '确认收货'}
          disabled={busy}
          testID="order-confirm-button"
          onPress={() => void runAction(() => runtime.orders.confirm(order.id), '已确认收货')}
        />
      ) : null}
      <Button title="刷新订单" variant="secondary" disabled={busy} testID="order-refresh-button" onPress={() => void load()} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  status: { fontSize: 15, fontWeight: '600', color: colors.text },
  refund: { color: colors.warning, fontSize: 13, marginTop: spacing.xs },
  muted: { color: colors.muted, fontSize: 12, marginTop: spacing.xs },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: spacing.xs },
  itemName: { fontSize: 15, fontWeight: '600', color: colors.text },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 2 },
  amount: { color: colors.text, fontWeight: '600' },
  totalLabel: { color: colors.text, fontWeight: '700' },
  totalAmount: { color: colors.primary, fontWeight: '700', fontSize: 16 },
  address: { color: colors.text, fontSize: 14 },
});
