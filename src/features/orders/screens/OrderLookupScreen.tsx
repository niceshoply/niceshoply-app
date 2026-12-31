import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import type { OrderPublicStatus } from '../../../api/types';
import { formatDate } from '../../../shared/format';
import { formatMoneyValue } from '../../../shared/money';
import { validateOrderLookup } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, Notice } from '../../../shared/ui/Feedback';
import { Card, Divider, Screen, SectionTitle } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, spacing } from '../../../shared/ui/theme';
import { fulfillmentStatusLabel, orderStatusLabel, paymentStatusLabel } from '../orderStatus';

export function OrderLookupScreen() {
  const runtime = useRuntime();
  const [orderNumber, setOrderNumber] = useState('');
  const [email, setEmail] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [result, setResult] = useState<OrderPublicStatus | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const validation = validateOrderLookup({ orderNumber, email });
    if (!validation.ok) {
      setErrors(validation.errors);
      return;
    }
    setErrors({});
    setSubmitError(null);
    setBusy(true);
    try {
      const status = await runtime.orders.lookup(validation.value);
      setResult(status);
    } catch (error) {
      setSubmitError(toUserMessage(error));
      setResult(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen testID="order-lookup-screen">
      <Text style={styles.title}>游客订单查询</Text>
      <Text style={styles.hint}>使用下单时的订单号与邮箱查询订单状态（脱敏展示）。</Text>
      <TextField label="订单号" value={orderNumber} onChangeText={setOrderNumber} error={errors.orderNumber} testID="order-lookup-number-input" />
      <TextField label="下单邮箱" value={email} onChangeText={setEmail} keyboardType="email-address" error={errors.email} testID="order-lookup-email-input" />
      {submitError ? <ErrorBanner message={submitError} /> : null}
      <Button title="查询订单" loading={busy} onPress={() => void submit()} testID="order-lookup-submit-button" />

      {result ? (
        <Card testID="order-lookup-result">
          <SectionTitle>订单 {result.order_number}</SectionTitle>
          <Text style={styles.status}>
            {orderStatusLabel(result.status)} · 支付：{paymentStatusLabel(result.payment_status)} · 履约：
            {fulfillmentStatusLabel(result.fulfillment_status)}
          </Text>
          <Text style={styles.muted}>下单时间：{formatDate(result.created_at, { locale: runtime.config.locale })}</Text>
          <Divider />
          {result.items.map((item, index) => (
            <View key={`${item.sku_code}-${index}`} style={styles.row}>
              <Text style={styles.itemName}>
                {item.product_name} × {item.quantity}
              </Text>
              <Text style={styles.itemAmount}>{formatMoneyValue(item.line_total, { locale: runtime.config.locale })}</Text>
            </View>
          ))}
          <Divider />
          <View style={styles.row}>
            <Text style={styles.totalLabel}>订单金额</Text>
            <Text style={styles.totalAmount}>{formatMoneyValue(result.grand_total, { locale: runtime.config.locale })}</Text>
          </View>
          {result.shipments && result.shipments.length > 0 ? (
            <Notice text={`物流：${result.shipments.map((item) => `${item.carrier} ${item.tracking_number}`).join('；')}`} />
          ) : null}
        </Card>
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  hint: { color: colors.muted, fontSize: 13, marginBottom: spacing.md },
  status: { fontSize: 15, fontWeight: '600', color: colors.text },
  muted: { color: colors.muted, fontSize: 12, marginTop: spacing.xs },
  row: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  itemName: { color: colors.text, fontSize: 13, flex: 1 },
  itemAmount: { color: colors.text, fontSize: 13 },
  totalLabel: { color: colors.text, fontWeight: '700' },
  totalAmount: { color: colors.primary, fontWeight: '700', fontSize: 16 },
});
