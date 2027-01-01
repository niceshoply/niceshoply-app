// NiceShoply App 根组件：启动配置校验 → 装配 AppRuntime → Provider + 轻量栈式导航渲染各功能屏幕。

import { useEffect, useMemo, useReducer, useState } from 'react';
import { Pressable, SafeAreaView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { AddressFormScreen } from '../features/addresses/screens/AddressFormScreen';
import { AddressListScreen } from '../features/addresses/screens/AddressListScreen';
import { LoginScreen } from '../features/auth/screens/LoginScreen';
import { RegisterScreen } from '../features/auth/screens/RegisterScreen';
import { CartScreen } from '../features/cart/screens/CartScreen';
import { HomeScreen } from '../features/catalog/screens/HomeScreen';
import { ProductDetailScreen } from '../features/catalog/screens/ProductDetailScreen';
import { ProductListScreen } from '../features/catalog/screens/ProductListScreen';
import { CheckoutScreen } from '../features/checkout/screens/CheckoutScreen';
import { OrderDetailScreen } from '../features/orders/screens/OrderDetailScreen';
import { OrderLookupScreen } from '../features/orders/screens/OrderLookupScreen';
import { OrdersScreen } from '../features/orders/screens/OrdersScreen';
import { PaymentScreen } from '../features/payments/screens/PaymentScreen';
import { resolveRemoteNotice } from '../features/remoteConfig/featureFlags';
import { SearchScreen } from '../features/search/screens/SearchScreen';
import { ProfileScreen } from '../features/account/screens/ProfileScreen';
import { SettingsScreen } from '../features/settings/screens/SettingsScreen';
import { LoadingView, Notice } from '../shared/ui/Feedback';
import { colors, spacing } from '../shared/ui/theme';
import { deepLinkToNavigation } from '../platform/deepLink';
import { readConfigFromEnv, validateAppConfig, type AppConfigInput } from '../platform/config';
import { currentRoute, createInitialNavState, navigationReducer, routeFromDeepLink, routeKey, type Route } from './navigation';
import { NavigationProvider, RuntimeProvider, useRemoteConfig, useRuntime, type NavigationApi } from './providers';
import { createAppRuntime, type AppRuntime } from './runtime';

export interface AppProps {
  /** 测试/嵌入场景可注入已装配的运行时；默认由启动配置校验后创建。 */
  runtime?: AppRuntime;
}

export default function App({ runtime: injectedRuntime }: AppProps = {}) {
  const [runtime, setRuntime] = useState<AppRuntime | null>(injectedRuntime ?? null);
  const [configErrors, setConfigErrors] = useState<string[]>([]);

  useEffect(() => {
    if (injectedRuntime) {
      setRuntime(injectedRuntime);
      return;
    }
    const injectedConfig = (globalThis as { __NICESHOPLY_CONFIG__?: AppConfigInput }).__NICESHOPLY_CONFIG__;
    const envSource: Record<string, string | undefined> =
      typeof process !== 'undefined' && process.env ? (process.env as Record<string, string | undefined>) : {};
    const result = validateAppConfig(injectedConfig ?? readConfigFromEnv(envSource));
    if (!result.ok) {
      setConfigErrors(result.errors);
      return;
    }
    setRuntime(createAppRuntime({ config: result.config }));
  }, [injectedRuntime]);

  useEffect(() => {
    if (!runtime) return;
    let cleanup: (() => void) | null = null;
    let cancelled = false;
    void runtime.start().then((stop) => {
      if (cancelled) stop();
      else cleanup = stop;
    });
    return () => {
      cancelled = true;
      if (cleanup) cleanup();
    };
  }, [runtime]);

  if (configErrors.length > 0) {
    return (
      <SafeAreaView style={styles.root}>
        <View style={styles.configError} testID="config-error-view">
          <Text style={styles.configTitle}>应用配置校验失败</Text>
          {configErrors.map((error) => (
            <Text key={error} style={styles.configItem}>
              · {error}
            </Text>
          ))}
        </View>
      </SafeAreaView>
    );
  }

  if (!runtime) {
    return (
      <SafeAreaView style={styles.root}>
        <LoadingView text="正在启动…" />
      </SafeAreaView>
    );
  }

  return (
    <RuntimeProvider runtime={runtime}>
      <AppShell />
    </RuntimeProvider>
  );
}

function routeTitle(route: Route): string {
  switch (route.name) {
    case 'Home':
      return 'NiceShoply';
    case 'Search':
      return '搜索';
    case 'ProductList':
      return route.title ?? '商品列表';
    case 'ProductDetail':
      return '商品详情';
    case 'Cart':
      return '购物车';
    case 'Checkout':
      return '确认订单';
    case 'Payment':
      return '订单支付';
    case 'Orders':
      return '我的订单';
    case 'OrderDetail':
      return '订单详情';
    case 'OrderLookup':
      return '游客订单查询';
    case 'Login':
      return '登录';
    case 'Register':
      return '注册';
    case 'Addresses':
      return '收货地址';
    case 'AddressForm':
      return route.addressId ? '编辑地址' : '新增地址';
    case 'Profile':
      return '我的';
    case 'Settings':
      return '设置与隐私';
    default:
      return 'NiceShoply';
  }
}

function renderRoute(route: Route) {
  switch (route.name) {
    case 'Home':
      return <HomeScreen />;
    case 'Search':
      return <SearchScreen key={routeKey(route)} initialQuery={route.query} />;
    case 'ProductList':
      return <ProductListScreen key={routeKey(route)} collection={route.collection} title={route.title} />;
    case 'ProductDetail':
      return <ProductDetailScreen key={routeKey(route)} productId={route.productId} />;
    case 'Cart':
      return <CartScreen />;
    case 'Checkout':
      return <CheckoutScreen />;
    case 'Payment':
      return <PaymentScreen key={routeKey(route)} orderId={route.orderId} />;
    case 'Orders':
      return <OrdersScreen />;
    case 'OrderDetail':
      return <OrderDetailScreen key={routeKey(route)} orderId={route.orderId} />;
    case 'OrderLookup':
      return <OrderLookupScreen />;
    case 'Login':
      return <LoginScreen />;
    case 'Register':
      return <RegisterScreen />;
    case 'Addresses':
      return <AddressListScreen />;
    case 'AddressForm':
      return <AddressFormScreen key={routeKey(route)} addressId={route.addressId} />;
    case 'Profile':
      return <ProfileScreen />;
    case 'Settings':
      return <SettingsScreen />;
    default:
      return <HomeScreen />;
  }
}

function AppShell() {
  const runtime = useRuntime();
  const [navState, dispatch] = useReducer(navigationReducer, createInitialNavState());
  const route = currentRoute(navState);
  // 远程配置全局提示（maintenance / announcement；/api/v1/meta/flags 仅下发 flags，默认无提示）。
  const remoteConfigState = useRemoteConfig();
  const remoteNotice = resolveRemoteNotice(remoteConfigState.config);

  const navigation = useMemo<NavigationApi>(
    () => ({
      navigate: (next) => dispatch({ type: 'navigate', route: next }),
      replace: (next) => dispatch({ type: 'replace', route: next }),
      back: () => dispatch({ type: 'back' }),
      reset: (next) => dispatch({ type: 'reset', route: next }),
    }),
    [],
  );

  useEffect(
    () =>
      runtime.subscribeRoute((deepLinkRoute) => {
        const target = routeFromDeepLink(deepLinkToNavigation(deepLinkRoute));
        dispatch({ type: 'navigate', route: target });
      }),
    [runtime],
  );

  return (
    <NavigationProvider value={navigation}>
      <SafeAreaView style={styles.root}>
        <StatusBar barStyle="dark-content" />
        <View style={styles.header}>
          {navState.stack.length > 1 ? (
            <Pressable
              onPress={() => dispatch({ type: 'back' })}
              accessibilityRole="button"
              accessibilityLabel="返回"
              testID="nav-back-button"
              style={styles.backButton}
            >
              <Text style={styles.backText}>‹ 返回</Text>
            </Pressable>
          ) : (
            <View style={styles.backPlaceholder} />
          )}
          <Text style={styles.headerTitle} numberOfLines={1}>
            {routeTitle(route)}
          </Text>
          <View style={styles.backPlaceholder} />
        </View>
        <View style={styles.content}>
          {remoteNotice ? <Notice tone={remoteNotice.tone} text={remoteNotice.text} /> : null}
          {renderRoute(route)}
        </View>
      </SafeAreaView>
    </NavigationProvider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  backButton: { minWidth: 72, paddingVertical: spacing.xs },
  backText: { color: colors.primary, fontSize: 15, fontWeight: '600' },
  backPlaceholder: { minWidth: 72 },
  headerTitle: { flex: 1, textAlign: 'center', fontSize: 16, fontWeight: '700', color: colors.text },
  content: { flex: 1 },
  configError: { padding: spacing.xl },
  configTitle: { fontSize: 18, fontWeight: '700', color: colors.danger, marginBottom: spacing.md },
  configItem: { color: colors.text, fontSize: 14, marginBottom: spacing.sm, lineHeight: 20 },
});
