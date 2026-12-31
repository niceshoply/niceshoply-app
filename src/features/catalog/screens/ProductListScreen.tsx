import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { usePagedList } from '../../../app/hooks';
import type { ProductSummary } from '../../../api/types';
import { formatPriceRange } from '../../../shared/money';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView } from '../../../shared/ui/Feedback';
import { Chip, Screen } from '../../../shared/ui/Screen';
import { colors, radius, spacing } from '../../../shared/ui/theme';
import { productPageFetcher } from '../catalogService';
import { CATALOG_SORTS, buildProductListQuery, type CatalogSort } from '../query';

const SORT_LABELS: Record<CatalogSort, string> = {
  newest: '最新',
  price_asc: '价格从低到高',
  price_desc: '价格从高到低',
  name_asc: '名称排序',
};

export function ProductListScreen({ collection, title }: { collection?: string; title?: string }) {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [sort, setSort] = useState<CatalogSort>('newest');
  const queryResult = buildProductListQuery({ collection, limit: 20, sort });

  const fetchPage = useCallback(
    (cursor: string | null) => {
      if (!queryResult.ok) return Promise.resolve({ items: [], nextCursor: null });
      return productPageFetcher(runtime.client, queryResult.query)(cursor);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runtime, collection, sort],
  );
  const { state, reload, loadMore, isEmpty } = usePagedList<ProductSummary>((item) => item.id, fetchPage, [runtime, collection, sort]);

  return (
    <Screen testID="product-list-screen">
      <Text style={styles.title}>{title ?? '全部商品'}</Text>
      <View style={styles.chips}>
        {CATALOG_SORTS.map((option) => (
          <Chip key={option} label={SORT_LABELS[option]} selected={sort === option} onPress={() => setSort(option)} testID={`product-list-sort-${option}`} />
        ))}
      </View>
      {!queryResult.ok ? <ErrorBanner message={queryResult.errors.join('；')} /> : null}
      {state.status === 'loading' ? <LoadingView text="正在加载商品…" /> : null}
      {state.error ? <ErrorBanner message={state.error} onRetry={reload} /> : null}
      {isEmpty ? <EmptyState title="没有找到商品" hint="换个排序或分类试试" /> : null}
      {state.items.map((item) => (
        <Pressable
          key={item.id}
          testID={`product-list-item-${item.id}`}
          style={styles.card}
          onPress={() => nav.navigate({ name: 'ProductDetail', productId: item.id })}
        >
          <Text style={styles.name}>{item.name}</Text>
          <Text style={styles.price}>{formatPriceRange(item.price_range, { locale: runtime.config.locale })}</Text>
        </Pressable>
      ))}
      {state.loadMoreError ? <ErrorBanner message={state.loadMoreError} onRetry={loadMore} /> : null}
      {state.hasMore ? (
        <Button title={state.loadingMore ? '加载中…' : '加载更多'} variant="secondary" onPress={loadMore} disabled={state.loadingMore} testID="product-list-load-more" />
      ) : null}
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
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  price: { color: colors.primary, fontWeight: '700', marginTop: spacing.xs },
});
