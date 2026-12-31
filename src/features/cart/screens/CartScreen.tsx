import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import { formatMoneyValue } from '../../../shared/money';
import { formatOptionSummary } from '../../../shared/format';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Card, Divider, Screen } from '../../../shared/ui/Screen';
import { colors, spacing } from '../../../shared/ui/theme';
import { cartCheckoutBlockReason, cartItemCount, cartPriceBreakdown, splitCartItems, type CartState } from '../cartState';

export function CartScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [state, setState] = useState<CartState>(runtime.cart.getState());
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => runtime.cart.subscribe(setState), [runtime]);
  useEffect(() => {
    void runtime.cart.load().catch(() => undefined);
  }, [runtime]);

  const run = async (action: () => Promise<unknown>) => {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(toUserMessage(error));
    }
  };

  const cart = state.cart;
  const { valid, unavailable } = splitCartItems(cart);
  const blockReason = cartCheckoutBlockReason(cart);
  const pending = state.pendingItemId;

  return (
    <Screen testID="cart-screen">
      <Text style={styles.title}>购物车（{cartItemCount(cart)} 件）</Text>
      {state.status === 'loading' && !cart ? <LoadingView text="正在加载购物车…" /> : null}
      {state.error ? <ErrorBanner message={state.error} onRetry={() => void runtime.cart.load().catch(() => undefined)} /> : null}
      {actionError ? <ErrorBanner message={actionError} /> : null}
      {state.status === 'ready' && cart && cart.items.length === 0 ? (
        <EmptyState title="购物车是空的" hint="去首页挑选喜欢的商品吧" />
      ) : null}

      {unavailable.length > 0 ? (
        <View>
          <Notice tone="warning" text="以下商品已失效（不可售或已下架），请移除后再结算" />
          {unavailable.map((item) => (
            <Card key={item.id} testID={`cart-item-${item.id}`}>
              <Text style={styles.name}>{item.product_name}</Text>
              <Text style={styles.muted}>{item.sku_code} · 已失效</Text>
              <Button
                title={pending === item.id ? '处理中…' : '移除'}
                variant="secondary"
                disabled={Boolean(pending)}
                testID={`cart-remove-${item.id}`}
                onPress={() => void run(() => runtime.cart.removeItem(item.id))}
              />
            </Card>
          ))}
        </View>
      ) : null}

      {valid.map((item) => (
        <Card key={item.id} testID={`cart-item-${item.id}`}>
          <Text style={styles.name}>{item.product_name}</Text>
          <Text style={styles.muted}>
            {item.sku_code}
            {item.options.length > 0 ? ` · ${formatOptionSummary(item.options)}` : ''}
          </Text>
          {item.price_changed ? <Text style={styles.warning}>价格已变化，请以最新金额为准</Text> : null}
          <Text style={styles.price}>
            {formatMoneyValue(item.unit_price, { locale: runtime.config.locale })} × {item.quantity} ={' '}
            {formatMoneyValue(item.line_total, { locale: runtime.config.locale })}
          </Text>
          <View style={styles.qtyRow}>
            <Button
              title="－"
              variant="secondary"
              disabled={Boolean(pending) || item.quantity <= 1}
              testID={`cart-qty-dec-${item.id}`}
              onPress={() => void run(() => runtime.cart.updateQuantity(item.id, item.quantity - 1))}
            />
            <Text style={styles.qty}>{item.quantity}</Text>
            <Button
              title="＋"
              variant="secondary"
              disabled={Boolean(pending) || item.quantity >= 999}
              testID={`cart-qty-inc-${item.id}`}
              onPress={() => void run(() => runtime.cart.updateQuantity(item.id, item.quantity + 1))}
            />
            <Button
              title={pending === item.id ? '处理中…' : '删除'}
              variant="secondary"
              disabled={Boolean(pending)}
              testID={`cart-remove-${item.id}`}
              onPress={() => void run(() => runtime.cart.removeItem(item.id))}
            />
          </View>
        </Card>
      ))}

      {cart ? (
        <Card testID="cart-totals">
          {cartPriceBreakdown(cart, { locale: runtime.config.locale }).map((row) => (
            <View key={row.key}>
              {row.key === 'grand_total' ? <Divider /> : null}
              <View style={styles.totalRow}>
                <Text style={row.emphasis ? styles.totalLabelStrong : styles.totalLabel}>{row.label}</Text>
                <Text style={row.emphasis ? styles.totalValueStrong : styles.totalValue} testID={row.key === 'grand_total' ? 'cart-total' : undefined}>
                  {row.amountText}
                </Text>
              </View>
            </View>
          ))}
        </Card>
      ) : null}

      {blockReason ? <Notice tone="warning" text={blockReason} /> : null}
      <Button
        title="去结算"
        disabled={Boolean(blockReason)}
        testID="cart-checkout-button"
        onPress={() => nav.navigate({ name: 'Checkout' })}
      />
      {!runtime.sessionManager.isAuthenticated() ? (
        <Button title="登录后合并游客购物车" variant="secondary" testID="cart-login-button" onPress={() => nav.navigate({ name: 'Login' })} />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  muted: { color: colors.muted, fontSize: 12, marginTop: spacing.xs },
  warning: { color: colors.warning, fontSize: 12, marginTop: spacing.xs },
  price: { color: colors.primary, fontWeight: '600', marginTop: spacing.sm },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.sm },
  qty: { fontSize: 15, fontWeight: '600', minWidth: 28, textAlign: 'center', color: colors.text },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  totalLabel: { color: colors.muted, fontSize: 14 },
  totalValue: { color: colors.text, fontSize: 14 },
  totalLabelStrong: { color: colors.text, fontSize: 16, fontWeight: '700' },
  totalValueStrong: { color: colors.primary, fontSize: 16, fontWeight: '700' },
});
