import { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import type { SearchProductsQuery } from '@niceshoply/sdk-ts';
import { useNavigation, useRemoteConfig, useRuntime } from '../../../app/providers';
import { usePagedList } from '../../../app/hooks';
import type { ProductSummary } from '../../../api/types';
import { formatPriceRange } from '../../../shared/money';
import { parseNonNegativeInteger } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { Chip, Screen } from '../../../shared/ui/Screen';
import { colors, radius, spacing } from '../../../shared/ui/theme';
import { searchPageFetcher } from '../../catalog/catalogService';
import { resolveAppFeatureFlags, resolveSearchExperience } from '../../remoteConfig/featureFlags';
import { SEARCH_SORTS, buildSearchQuery, type SearchSort } from '../searchQuery';

const SORT_LABELS: Record<SearchSort, string> = {
  relevance: '相关度',
  newest: '最新',
  price_asc: '价格从低到高',
  price_desc: '价格从高到低',
  name_asc: '名称排序',
};

function initialQuery(query: string | undefined): SearchProductsQuery | null {
  if (typeof query !== 'string' || query.trim().length === 0) return null;
  const result = buildSearchQuery({ q: query });
  return result.ok ? result.query : null;
}

export function SearchScreen({ initialQuery: initial }: { initialQuery?: string }) {
  const runtime = useRuntime();
  const nav = useNavigation();
  // 公开 flags：niceshoply.catalog.search_v2 开启时展示新版排序提示（未显式 sort 时服务端按最新优先单页返回）。
  const remoteConfigState = useRemoteConfig();
  const searchExperience = resolveSearchExperience(resolveAppFeatureFlags(remoteConfigState.config));
  const [q, setQ] = useState(initial ?? '');
  const [minPriceText, setMinPriceText] = useState('');
  const [maxPriceText, setMaxPriceText] = useState('');
  const [attributesText, setAttributesText] = useState('');
  const [sort, setSort] = useState<SearchSort | ''>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [activeQuery, setActiveQuery] = useState<SearchProductsQuery | null>(() => initialQuery(initial));

  const fetchPage = useCallback(
    (cursor: string | null) => {
      if (!activeQuery) return Promise.resolve({ items: [], nextCursor: null });
      return searchPageFetcher(runtime.client, activeQuery)(cursor);
    },
    [runtime, activeQuery],
  );
  const { state, reload, loadMore, isEmpty } = usePagedList<ProductSummary>((item) => item.id, fetchPage, [runtime, activeQuery]);

  const applySearch = () => {
    const errors: string[] = [];
    let minPriceMinor: number | null = null;
    let maxPriceMinor: number | null = null;
    if (minPriceText.trim().length > 0) {
      minPriceMinor = parseNonNegativeInteger(minPriceText);
      if (minPriceMinor === null) errors.push('最低价必须是非负整数（最小货币单位）');
    }
    if (maxPriceText.trim().length > 0) {
      maxPriceMinor = parseNonNegativeInteger(maxPriceText);
      if (maxPriceMinor === null) errors.push('最高价必须是非负整数（最小货币单位）');
    }
    const attributes = attributesText
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
    const result = buildSearchQuery({
      q,
      minPriceMinor,
      maxPriceMinor,
      attributes,
      ...(sort ? { sort } : {}),
    });
    if (!result.ok) errors.push(...result.errors);
    if (errors.length > 0) {
      setFormError(errors.join('；'));
      return;
    }
    setFormError(null);
    if (result.ok) setActiveQuery(result.query);
  };

  return (
    <Screen testID="search-screen">
      <Text style={styles.title}>搜索商品</Text>
      {searchExperience.v2SortHint ? <Notice text={searchExperience.v2SortHint} /> : null}
      <TextInput
        testID="search-q-input"
        style={styles.input}
        value={q}
        onChangeText={setQ}
        placeholder="输入关键词，例如：跑鞋"
        placeholderTextColor={colors.muted}
        returnKeyType="search"
        onSubmitEditing={applySearch}
      />
      <View style={styles.row}>
        <TextInput
          testID="search-min-price-input"
          style={[styles.input, styles.half]}
          value={minPriceText}
          onChangeText={setMinPriceText}
          keyboardType="numeric"
          placeholder="最低价（分）"
          placeholderTextColor={colors.muted}
        />
        <TextInput
          testID="search-max-price-input"
          style={[styles.input, styles.half]}
          value={maxPriceText}
          onChangeText={setMaxPriceText}
          keyboardType="numeric"
          placeholder="最高价（分）"
          placeholderTextColor={colors.muted}
        />
      </View>
      <TextInput
        testID="search-attributes-input"
        style={styles.input}
        value={attributesText}
        onChangeText={setAttributesText}
        placeholder="属性筛选，逗号分隔，例如 material:cotton,weight:..500"
        placeholderTextColor={colors.muted}
      />
      <View style={styles.chips}>
        {SEARCH_SORTS.map((option) => (
          <Chip
            key={option}
            label={SORT_LABELS[option]}
            selected={sort === option}
            testID={`search-sort-${option}`}
            onPress={() => setSort((prev) => (prev === option ? '' : option))}
          />
        ))}
      </View>
      {formError ? <ErrorBanner message={formError} /> : null}
      <Button title="搜索" onPress={applySearch} testID="search-submit-button" />

      {activeQuery && state.status === 'loading' ? <LoadingView text="正在搜索…" /> : null}
      {activeQuery && state.error ? <ErrorBanner message={state.error} onRetry={reload} /> : null}
      {activeQuery && isEmpty ? <EmptyState title="没有找到相关商品" hint="换个关键词或减少筛选条件试试" /> : null}
      {activeQuery
        ? state.items.map((item) => (
            <Pressable
              key={item.id}
              testID={`search-product-${item.id}`}
              style={styles.card}
              onPress={() => nav.navigate({ name: 'ProductDetail', productId: item.id })}
            >
              <Text style={styles.name}>{item.name}</Text>
              <Text style={styles.price}>{formatPriceRange(item.price_range, { locale: runtime.config.locale })}</Text>
            </Pressable>
          ))
        : null}
      {activeQuery && state.loadMoreError ? <ErrorBanner message={state.loadMoreError} onRetry={loadMore} /> : null}
      {activeQuery && state.hasMore ? (
        <Button title={state.loadingMore ? '加载中…' : '加载更多'} variant="secondary" onPress={loadMore} disabled={state.loadingMore} testID="search-load-more" />
      ) : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.sm },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    color: colors.text,
    marginBottom: spacing.sm,
  },
  row: { flexDirection: 'row', gap: spacing.sm },
  half: { flex: 1 },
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
