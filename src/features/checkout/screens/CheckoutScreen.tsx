import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRemoteConfig, useRuntime } from '../../../app/providers';
import type { Address, ShippingOption } from '../../../api/types';
import { formatMoneyValue } from '../../../shared/money';
import { Button } from '../../../shared/ui/Button';
import { ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Card, Divider, Screen, SectionTitle } from '../../../shared/ui/Screen';
import { TextField } from '../../../shared/ui/TextField';
import { colors, radius, spacing } from '../../../shared/ui/theme';
import { formatAddressLine, toAddressInput } from '../../addresses/addressValidation';
import { resolveAppFeatureFlags, resolveCheckoutExperience } from '../../remoteConfig/featureFlags';
import { createCheckoutController, quoteAmountRows, quotePriceChangedNotice, type CheckoutState } from '../checkoutFlow';

export function CheckoutScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  // 公开 flags：niceshoply.checkout.express 开启时启用结算页快捷支付入口（自动选择推荐配送方式）。
  const remoteConfigState = useRemoteConfig();
  const checkoutExperience = resolveCheckoutExperience(resolveAppFeatureFlags(remoteConfigState.config));
  const expressAutoSelectedRef = useRef(false);
  const controllerRef = useRef<ReturnType<typeof createCheckoutController> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createCheckoutController({
      client: runtime.client,
      network: runtime.platform.network,
      onOrderCreated: async (order) => {
        try {
          await runtime.cart.resetAfterOrder();
        } catch {
          // 清理购物车失败不影响进入支付页
        }
        nav.replace({ name: 'Payment', orderId: order.id });
      },
    });
  }
  const controller = controllerRef.current;
  const [state, setState] = useState<CheckoutState>(controller.getState());
  const [addresses, setAddresses] = useState<Address[]>(() => runtime.addresses.getState().items);
  const [addressId, setAddressId] = useState<string | null>(null);
  const [shippingOptions, setShippingOptions] = useState<ShippingOption[]>([]);

  useEffect(() => controller.subscribe(setState), [controller]);

  useEffect(() => {
    const unsubscribe = runtime.addresses.subscribe((next) => setAddresses(next.items));
    void runtime.addresses.load().catch(() => undefined);
    const session = runtime.sessionManager.getSession();
    if (session?.customer?.email) controller.setEmail(session.customer.email);
    return unsubscribe;
  }, [runtime, controller]);

  useEffect(() => {
    if (addressId !== null || addresses.length === 0) return;
    const def = addresses.find((item) => item.is_default) ?? addresses[0];
    if (def) {
      setAddressId(def.id);
      controller.setAddress(toAddressInput(def));
    }
  }, [addresses, addressId, controller]);

  useEffect(() => {
    const options = state.quote?.shipping_options;
    if (options && options.length > 0) setShippingOptions(options);
    // 快捷支付入口（niceshoply.checkout.express）：报价返回后自动选择推荐（第一个）配送方式并重新报价一次；
    // 只自动执行一次，之后仍可由用户手动切换其它配送方式（flag 默认关闭时不触发）。
    if (!checkoutExperience.autoSelectFirstShipping || expressAutoSelectedRef.current) return;
    if (state.status !== 'quoted' || !state.quote || state.shippingMethodId) return;
    const recommended = state.quote.shipping_options[0];
    if (!recommended) return;
    expressAutoSelectedRef.current = true;
    controller.selectShippingMethod(recommended.id);
    void controller.quote();
  }, [state.quote, state.status, state.shippingMethodId, checkoutExperience.autoSelectFirstShipping, controller]);

  const selectAddress = (address: Address) => {
    setAddressId(address.id);
    controller.setAddress(toAddressInput(address));
  };

  const selectShipping = (option: ShippingOption) => {
    controller.selectShippingMethod(option.id);
    void controller.quote();
  };

  const busy = state.status === 'quoting' || state.status === 'submitting';
  const priceChanged = quotePriceChangedNotice(state.quote);

  return (
    <Screen testID="checkout-screen">
      <Text style={styles.title}>确认订单</Text>
      {checkoutExperience.expressHint ? <Notice text={checkoutExperience.expressHint} /> : null}

      <SectionTitle>收货地址</SectionTitle>
      {addresses.length === 0 ? (
        <Notice text="还没有收货地址，请先到地址簿新增地址" />
      ) : (
        addresses.map((address) => (
          <Pressable
            key={address.id}
            testID={`checkout-address-${address.id}`}
            onPress={() => selectAddress(address)}
            style={[styles.addressCard, addressId === address.id ? styles.addressSelected : null]}
          >
            <Text style={styles.addressText}>{formatAddressLine(address)}</Text>
          </Pressable>
        ))
      )}
      <Button title="管理收货地址" variant="secondary" testID="checkout-manage-addresses-button" onPress={() => nav.navigate({ name: 'Addresses' })} />

      <SectionTitle>联系邮箱</SectionTitle>
      <TextField
        label="用于接收订单通知"
        value={state.email}
        onChangeText={(text) => controller.setEmail(text)}
        keyboardType="email-address"
        placeholder="you@example.com"
        testID="checkout-email-input"
      />

      <Button
        title={state.status === 'quoting' ? '正在计算…' : state.quote ? '更新结算报价' : '获取结算报价'}
        variant="secondary"
        loading={state.status === 'quoting'}
        disabled={busy}
        testID="checkout-quote-button"
        onPress={() => void controller.quote()}
      />

      {state.status === 'quoting' && !state.quote ? <LoadingView text="正在按最新价格计算…" /> : null}

      <SectionTitle>配送方式</SectionTitle>
      {shippingOptions.length === 0 ? (
        <Text style={styles.muted}>请先获取结算报价以查看可用配送方式</Text>
      ) : (
        shippingOptions.map((option) => (
          <Pressable
            key={option.id}
            testID={`checkout-shipping-${option.id}`}
            onPress={() => selectShipping(option)}
            style={[styles.shippingCard, state.shippingMethodId === option.id ? styles.addressSelected : null]}
          >
            <Text style={styles.addressText}>{option.label}</Text>
            <Text style={styles.shippingAmount}>{formatMoneyValue(option.amount, { locale: runtime.config.locale })}</Text>
          </Pressable>
        ))
      )}

      {state.quote ? (
        <Card testID="checkout-quote-card">
          <Text style={styles.sectionTitle}>报价明细</Text>
          {priceChanged ? <Notice tone="warning" text={priceChanged} /> : null}
          {state.quote.lines.map((line) => (
            <View key={line.sku_id} style={styles.lineRow}>
              <Text style={styles.lineName}>
                {line.product_name} × {line.quantity}
              </Text>
              <Text style={styles.lineAmount}>{formatMoneyValue(line.line_total, { locale: runtime.config.locale })}</Text>
            </View>
          ))}
          <Divider />
          {quoteAmountRows(state.quote, { locale: runtime.config.locale }).map((row) => (
            <View key={row.key} style={styles.lineRow}>
              <Text style={row.emphasis ? styles.totalStrong : styles.muted}>{row.label}</Text>
              <Text style={row.emphasis ? styles.totalStrong : styles.lineAmount}>{row.amountText}</Text>
            </View>
          ))}
        </Card>
      ) : null}

      {state.offlineBlocked ? <Notice tone="warning" text="当前处于离线状态：结算与下单不支持脱机提交，请联网后重试" /> : null}
      {state.error ? <ErrorBanner message={state.error} /> : null}
      {state.status === 'submitting' ? <Notice text="正在提交订单，请勿重复点击…" /> : null}

      <Button
        title={state.status === 'submitting' ? '正在提交订单…' : '提交订单'}
        loading={state.status === 'submitting'}
        disabled={busy || !state.quote || !state.shippingMethodId}
        testID="checkout-submit-button"
        onPress={() => void controller.submit()}
      />
      <Text style={styles.hint}>提交订单会按报价金额预占库存；同一次提交重试不会重复下单。</Text>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: colors.text, marginBottom: spacing.xs },
  muted: { color: colors.muted, fontSize: 13 },
  addressCard: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: spacing.md,
    marginVertical: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
  },
  addressSelected: { borderColor: colors.primary, borderWidth: 2 },
  addressText: { color: colors.text, fontSize: 14 },
  shippingCard: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: spacing.md,
    marginVertical: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  shippingAmount: { color: colors.primary, fontWeight: '600' },
  lineRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  lineName: { color: colors.text, fontSize: 13, flex: 1 },
  lineAmount: { color: colors.text, fontSize: 13 },
  totalStrong: { color: colors.primary, fontWeight: '700', fontSize: 15 },
  hint: { color: colors.muted, fontSize: 12, marginTop: spacing.sm },
});
