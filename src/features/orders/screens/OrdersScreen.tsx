import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { usePagedList } from '../../../app/hooks';
import type { Order, OrderStatus } from '../../../api/types';
import { formatDate } from '../../../shared/format';
import { formatMoneyValue } from '../../../shared/money';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Chip, Screen } from '../../../shared/ui/Screen';
import { colors, radius, spacing } from '../../../shared/ui/theme';
import { ORDER_STATUS_LABELS, orderStatusLabel, orderTotalQuantity, paymentStatusLabel } from '../orderStatus';
import { ordersPageFetcher } from '../ordersService';

type Filter = OrderStatus | 'all';

const FILTERS: readonly Filter[] = ['all', 'pending_payment', 'paid', 'processing', 'fulfilled', 'completed', 'cancelled'];

export function OrdersScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [filter, setFilter] = useState<Filter>('all');
  const authenticated = runtime.sessionManager.isAuthenticated();

  const fetchPage = useCallback(
    (cursor: string | null) => {
      if (!authenticated) return Promise.resolve({ items: [], nextCursor: null });
      return ordersPageFetcher(runtime.client, filter === 'all' ? {} : { status: filter })(cursor);
    },
    [runtime, filter, authenticated],
  );
  const { state, reload, loadMore, isEmpty } = usePagedList<Order>((item) => item.id, fetchPage, [runtime, filter, authenticated]);

  return (
    <Screen testID="orders-screen">
      <Text style={styles.title}>我的订单</Text>
      {!authenticated ? (
        <View>
          <Notice text="登录后查看我的订单；也可以使用订单号与下单邮箱查询游客订单。" />
          <Button title="去登录" testID="orders-login-button" onPress={() => nav.navigate({ name: 'Login' })} />
          <Button title="游客订单查询" variant="secondary" testID="orders-lookup-button" onPress={() => nav.navigate({ name: 'OrderLookup' })} />
        </View>
      ) : (
        <View>
          <View style={styles.chips}>
            {FILTERS.map((item) => (
              <Chip
                key={item}
                label={item === 'all' ? '全部' : ORDER_STATUS_LABELS[item]}
                selected={filter === item}
                onPress={() => setFilter(item)}
                testID={`orders-filter-${item}`}
              />
            ))}
          </View>
          {state.status === 'loading' ? <LoadingView text="正在加载订单…" /> : null}
          {state.error ? <ErrorBanner message={state.error} onRetry={reload} /> : null}
          {isEmpty ? <EmptyState title="暂无订单" hint="下单后可以在这里查看订单状态" /> : null}
          {state.items.map((order) => (
            <Pressable
              key={order.id}
              testID={`order-card-${order.id}`}
              style={styles.card}
              onPress={() => nav.navigate({ name: 'OrderDetail', orderId: order.id })}
            >
              <View style={styles.row}>
                <Text style={styles.orderNumber}>{order.order_number}</Text>
                <Text style={styles.status}>{orderStatusLabel(order.status)}</Text>
              </View>
              <Text style={styles.muted}>
                {formatDate(order.created_at, { locale: runtime.config.locale })} · {orderTotalQuantity(order)} 件商品 · 支付：
                {paymentStatusLabel(order.payment_status)}
              </Text>
              <Text style={styles.amount}>{formatMoneyValue(order.grand_total, { locale: runtime.config.locale })}</Text>
            </Pressable>
          ))}
          {state.loadMoreError ? <ErrorBanner message={state.loadMoreError} onRetry={loadMore} /> : null}
          {state.hasMore ? (
            <Button title={state.loadingMore ? '加载中…' : '加载更多'} variant="secondary" onPress={loadMore} disabled={state.loadingMore} testID="orders-load-more" />
          ) : null}
          <Button title="刷新订单" variant="secondary" onPress={reload} testID="orders-refresh-button" />
          <Button title="游客订单查询" variant="secondary" testID="orders-lookup-button" onPress={() => nav.navigate({ name: 'OrderLookup' })} />
        </View>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.sm },
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: spacing.md,
    marginVertical: spacing.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  orderNumber: { fontSize: 14, fontWeight: '600', color: colors.text },
  status: { fontSize: 13, color: colors.primary, fontWeight: '600' },
  muted: { color: colors.muted, fontSize: 12, marginTop: spacing.xs },
  amount: { color: colors.text, fontWeight: '700', marginTop: spacing.xs },
});
