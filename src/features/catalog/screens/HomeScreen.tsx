import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useNavigation, useRemoteConfig, useRuntime } from '../../../app/providers';
import { usePagedList } from '../../../app/hooks';
import { formatPriceRange } from '../../../shared/money';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView } from '../../../shared/ui/Feedback';
import { Screen } from '../../../shared/ui/Screen';
import { colors, radius, spacing } from '../../../shared/ui/theme';
import type { Collection, ProductSummary } from '../../../api/types';
import {
  resolveAppFeatureFlags,
  resolveHomeQuickNav,
  type HomeQuickNavId,
} from '../../remoteConfig/featureFlags';
import { productPageFetcher } from '../catalogService';

export function HomeScreen() {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [collections, setCollections] = useState<Collection[]>([]);
  const [searchText, setSearchText] = useState('');
  // 公开 flags（GET /api/v1/meta/flags）：niceshoply.storefront.new_nav 开启时首页快捷导航新增“订单查询”入口。
  const remoteConfigState = useRemoteConfig();
  const quickNav = resolveHomeQuickNav(resolveAppFeatureFlags(remoteConfigState.config));

  const openQuickNav = (id: HomeQuickNavId) => {
    switch (id) {
      case 'cart':
        nav.navigate({ name: 'Cart' });
        break;
      case 'orders':
        nav.navigate({ name: 'Orders' });
        break;
      case 'order_lookup':
        nav.navigate({ name: 'OrderLookup' });
        break;
      case 'account':
        nav.navigate({ name: runtime.sessionManager.isAuthenticated() ? 'Profile' : 'Login' });
        break;
      case 'settings':
        nav.navigate({ name: 'Settings' });
        break;
    }
  };

  const fetchPage = useCallback(
    (cursor: string | null) => productPageFetcher(runtime.client, { limit: 10, sort: 'newest' })(cursor),
    [runtime],
  );
  const { state, reload, loadMore, isEmpty } = usePagedList<ProductSummary>((item) => item.id, fetchPage, [runtime]);

  useEffect(() => {
    let cancelled = false;
    runtime.catalog
      .listCollections()
      .then((response) => {
        if (!cancelled) setCollections(response.items);
      })
      .catch(() => {
        if (!cancelled) setCollections([]);
      });
    return () => {
      cancelled = true;
    };
  }, [runtime]);

  return (
    <Screen testID="home-screen">
      <View style={styles.searchRow}>
        <TextInput
          testID="home-search-input"
          style={styles.searchInput}
          value={searchText}
          onChangeText={setSearchText}
          placeholder="搜索商品"
          placeholderTextColor={colors.muted}
          returnKeyType="search"
          onSubmitEditing={() => nav.navigate({ name: 'Search', query: searchText.trim() })}
        />
        <Button title="搜索" onPress={() => nav.navigate({ name: 'Search', query: searchText.trim() })} testID="home-search-button" />
      </View>

      <View style={styles.quickRow}>
        {quickNav.map((entry) => (
          <Button
            key={entry.id}
            title={entry.title}
            variant="secondary"
            onPress={() => openQuickNav(entry.id)}
            testID={entry.testID}
          />
        ))}
      </View>

      {collections.length > 0 ? (
        <View>
          <Text style={styles.sectionTitle}>分类</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            {collections.map((collection) => (
              <Pressable
                key={collection.id}
                testID={`home-collection-${collection.handle}`}
                style={styles.collectionChip}
                onPress={() => nav.navigate({ name: 'ProductList', collection: collection.handle, title: collection.name })}
              >
                <Text style={styles.collectionText}>{collection.name}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      <Text style={styles.sectionTitle}>最新商品</Text>
      {state.status === 'loading' ? <LoadingView text="正在加载商品…" /> : null}
      {state.error ? <ErrorBanner message={state.error} onRetry={reload} /> : null}
      {isEmpty ? <EmptyState title="暂无商品" hint="稍后再来看看吧" /> : null}
      {state.items.map((item) => (
        <Pressable
          key={item.id}
          testID={`home-product-${item.id}`}
          style={styles.productCard}
          onPress={() => nav.navigate({ name: 'ProductDetail', productId: item.id })}
        >
          <Text style={styles.productName}>{item.name}</Text>
          {item.summary ? <Text style={styles.muted}>{item.summary}</Text> : null}
          <Text style={styles.price}>{formatPriceRange(item.price_range, { locale: runtime.config.locale })}</Text>
          {!item.available ? <Text style={styles.unavailable}>暂时缺货</Text> : null}
        </Pressable>
      ))}
      {state.loadMoreError ? <ErrorBanner message={state.loadMoreError} onRetry={loadMore} /> : null}
      {state.hasMore ? (
        <Button
          title={state.loadingMore ? '加载中…' : '加载更多'}
          variant="secondary"
          onPress={loadMore}
          disabled={state.loadingMore}
          testID="home-load-more"
        />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  searchInput: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    color: colors.text,
  },
  quickRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm },
  sectionTitle: { fontSize: 16, fontWeight: '700', color: colors.text, marginTop: spacing.lg, marginBottom: spacing.sm },
  collectionChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs + 2,
    borderRadius: radius.lg,
    backgroundColor: colors.chipBg,
    marginRight: spacing.sm,
    marginBottom: spacing.sm,
  },
  collectionText: { color: colors.text, fontSize: 13 },
  productCard: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    padding: spacing.md,
    marginVertical: spacing.xs,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  productName: { fontSize: 15, fontWeight: '600', color: colors.text },
  muted: { color: colors.muted, fontSize: 13, marginTop: spacing.xs },
  price: { color: colors.primary, fontWeight: '700', marginTop: spacing.xs },
  unavailable: { color: colors.danger, fontSize: 12, marginTop: spacing.xs },
});
