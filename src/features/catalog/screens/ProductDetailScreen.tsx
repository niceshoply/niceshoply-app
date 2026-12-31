import { useCallback, useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, View } from 'react-native';
import { useNavigation, useRuntime } from '../../../app/providers';
import { toUserMessage } from '../../../api/errors';
import type { Product, Sku } from '../../../api/types';
import { formatMoneyValue } from '../../../shared/money';
import { formatOptionSummary } from '../../../shared/format';
import { parseNonNegativeInteger } from '../../../shared/validation';
import { Button } from '../../../shared/ui/Button';
import { EmptyState, ErrorBanner, LoadingView, Notice } from '../../../shared/ui/Feedback';
import { BodyText, Card, Chip, Screen, SectionTitle } from '../../../shared/ui/Screen';
import { colors, radius, spacing } from '../../../shared/ui/theme';
import {
  findMatchingSku,
  getAvailableValueIds,
  hasAnyAvailableSku,
  initialSelectionForProduct,
  selectableOptions,
  selectableSku,
  textOptions,
  toAddCartItemRequest,
  type SkuSelection,
} from '../skuSelection';

export function ProductDetailScreen({ productId }: { productId: string }) {
  const runtime = useRuntime();
  const nav = useNavigation();
  const [product, setProduct] = useState<Product | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selection, setSelection] = useState<SkuSelection>({});
  const [textInputs, setTextInputs] = useState<Record<string, string>>({});
  const [quantityText, setQuantityText] = useState('1');
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const detail = await runtime.catalog.getProduct(productId);
      setProduct(detail);
      setSelection(initialSelectionForProduct(detail));
    } catch (error) {
      setLoadError(toUserMessage(error));
    } finally {
      setLoading(false);
    }
  }, [runtime, productId]);

  useEffect(() => {
    void load();
  }, [load]);

  const addToCart = async () => {
    if (!product) return;
    const sku = selectableSku(product, selection);
    if (!sku) {
      setMessage('请选择完整且有货的规格组合');
      return;
    }
    const quantity = parseNonNegativeInteger(quantityText) ?? Number.NaN;
    const built = toAddCartItemRequest(product, sku, quantity, textInputs);
    if (!built.ok) {
      setMessage(built.errors.join('；'));
      return;
    }
    setAdding(true);
    setMessage(null);
    try {
      await runtime.cart.addItem({ skuId: built.request.sku_id, quantity: built.request.quantity, options: built.request.options });
      setMessage('已加入购物车');
    } catch (error) {
      setMessage(toUserMessage(error));
    } finally {
      setAdding(false);
    }
  };

  if (loading) return <Screen testID="product-detail-screen"><LoadingView text="正在加载商品详情…" /></Screen>;
  if (loadError) {
    return (
      <Screen testID="product-detail-screen">
        <ErrorBanner message={loadError} onRetry={() => void load()} />
      </Screen>
    );
  }
  if (!product) {
    return (
      <Screen testID="product-detail-screen">
        <EmptyState title="商品不存在或已下架" />
      </Screen>
    );
  }

  const matchedSku: Sku | null = findMatchingSku(product, selection);
  const purchasable = selectableSku(product, selection);
  const selectOptions = selectableOptions(product);
  const freeTextOptions = textOptions(product);

  return (
    <Screen testID="product-detail-screen">
      <Text style={styles.title} testID="product-detail-name">{product.name}</Text>
      {product.brand ? <BodyText muted>{product.brand}</BodyText> : null}
      <Text style={styles.price} testID="product-detail-price">
        {matchedSku ? formatMoneyValue(matchedSku.price, { locale: runtime.config.locale }) : '请选择规格查看价格'}
      </Text>
      {!hasAnyAvailableSku(product) ? <Notice tone="warning" text="该商品所有规格暂时缺货" /> : null}

      {selectOptions.map((option) => {
        const available = getAvailableValueIds(product, selection, option.id);
        return (
          <View key={option.id}>
            <SectionTitle>{option.name}</SectionTitle>
            <View style={styles.chips}>
              {(option.values ?? []).map((value) => {
                const disabled = !available.includes(value.id);
                return (
                  <Chip
                    key={value.id}
                    label={value.value}
                    selected={selection[option.id] === value.id}
                    disabled={disabled}
                    testID={`product-option-${option.id}-${value.id}`}
                    onPress={() => setSelection((prev) => ({ ...prev, [option.id]: value.id }))}
                  />
                );
              })}
            </View>
          </View>
        );
      })}

      {freeTextOptions.map((option) => (
        <View key={option.id} style={styles.textOption}>
          <Text style={styles.optionLabel}>{option.name}</Text>
          <TextInput
            testID={`product-text-option-${option.id}`}
            style={styles.input}
            value={textInputs[option.id] ?? ''}
            onChangeText={(text) => setTextInputs((prev) => ({ ...prev, [option.id]: text }))}
            placeholder={option.name}
            placeholderTextColor={colors.muted}
            multiline={option.type === 'textarea'}
          />
        </View>
      ))}

      <SectionTitle>数量</SectionTitle>
      <View style={styles.qtyRow}>
        <Button
          title="－"
          variant="secondary"
          testID="product-qty-dec"
          onPress={() => setQuantityText(String(Math.max(1, (parseNonNegativeInteger(quantityText) ?? 1) - 1)))}
        />
        <TextInput
          testID="product-qty-input"
          style={styles.qtyInput}
          value={quantityText}
          onChangeText={setQuantityText}
          keyboardType="numeric"
        />
        <Button
          title="＋"
          variant="secondary"
          testID="product-qty-inc"
          onPress={() => setQuantityText(String(Math.min(999, (parseNonNegativeInteger(quantityText) ?? 0) + 1)))}
        />
      </View>

      {matchedSku ? (
        <Card testID="product-detail-sku">
          <BodyText>SKU：{matchedSku.sku_code}</BodyText>
          {matchedSku.option_values.length > 0 ? <BodyText muted>{formatOptionSummary(matchedSku.option_values)}</BodyText> : null}
          {!matchedSku.available ? <Text style={styles.unavailable}>该规格暂时缺货</Text> : null}
        </Card>
      ) : null}

      {message ? <Notice tone={message === '已加入购物车' ? 'success' : 'warning'} text={message} /> : null}

      <Button
        title={purchasable ? '加入购物车' : '请选择规格'}
        onPress={() => void addToCart()}
        disabled={!purchasable}
        loading={adding}
        testID="product-add-to-cart-button"
      />
      <Button title="去购物车" variant="secondary" onPress={() => nav.navigate({ name: 'Cart' })} testID="product-go-cart-button" />

      <SectionTitle>商品描述</SectionTitle>
      <BodyText>{product.description}</BodyText>
    </Screen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 22, fontWeight: '700', color: colors.text },
  price: { fontSize: 20, fontWeight: '700', color: colors.primary, marginVertical: spacing.sm },
  chips: { flexDirection: 'row', flexWrap: 'wrap' },
  textOption: { marginBottom: spacing.sm },
  optionLabel: { fontSize: 13, color: colors.muted, marginBottom: spacing.xs },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    color: colors.text,
  },
  qtyRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  qtyInput: {
    minWidth: 64,
    textAlign: 'center',
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingVertical: spacing.sm,
    backgroundColor: colors.card,
    color: colors.text,
  },
  unavailable: { color: colors.danger, fontSize: 12, marginTop: spacing.xs },
});
