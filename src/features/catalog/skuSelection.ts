// SKU/选项选择逻辑（REQ-APP-003）：组合可用性判断只基于 API 返回的 SKU/option_values 与 sku.available，
// 不在客户端推算价格或库存规则（价格直接取所选 SKU 的 price）。

import { validateQuantity } from '../../shared/validation';
import type { AddCartItemRequest, OptionInput, Product, ProductOption, ProductOptionValue, Sku } from '../../api/types';

/** optionId → valueId */
export type SkuSelection = Record<string, string>;

/** 需要用户选择的“选择型”选项（带可选值）。 */
export function selectableOptions(product: Product): ProductOption[] {
  return (product.options ?? []).filter((option) => option.type === 'select' && Array.isArray(option.values) && option.values.length > 0);
}

/** 自由文本选项（input / textarea），加购时通过 options 字段提交。 */
export function textOptions(product: Product): ProductOption[] {
  return (product.options ?? []).filter((option) => option.type === 'input' || option.type === 'textarea');
}

export function optionValuesFor(product: Product, optionId: string): ProductOptionValue[] {
  const option = (product.options ?? []).find((item) => item.id === optionId);
  return option && Array.isArray(option.values) ? option.values : [];
}

/** 当前选择是否已覆盖所有选择型选项且取值合法。 */
export function isSelectionComplete(product: Product, selection: SkuSelection): boolean {
  for (const option of selectableOptions(product)) {
    const valueId = selection[option.id];
    if (!valueId) return false;
    if (!(option.values ?? []).some((value) => value.id === valueId)) return false;
  }
  return true;
}

function selectionMatchesSkuValue(skuValue: { option_id: string; value_id?: string; value: string }, option: ProductOption, value: ProductOptionValue): boolean {
  if (skuValue.option_id !== option.id) return false;
  if (typeof skuValue.value_id === 'string' && skuValue.value_id.length > 0) {
    return skuValue.value_id === value.id;
  }
  return skuValue.value === value.value;
}

/** 部分匹配：selection 中的每个选项取值都与 SKU 的 option_values 一致（不要求 SKU 上的其他选择型选项已选）。 */
function skuMatchesPartialSelection(product: Product, sku: Sku, selection: SkuSelection): boolean {
  const options = product.options ?? [];
  for (const [optionId, valueId] of Object.entries(selection)) {
    const option = options.find((item) => item.id === optionId);
    const value = option?.values?.find((item) => item.id === valueId);
    if (!option || !value) return false;
    const skuValue = (sku.option_values ?? []).find((item) => item.option_id === optionId);
    if (!skuValue) return false;
    if (!selectionMatchesSkuValue(skuValue, option, value)) return false;
  }
  return true;
}

/** 判断某个 SKU 是否与已选选项组合匹配（不要求 SKU 可用，可用性由调用方结合 sku.available 判断）。 */
export function skuMatchesSelection(product: Product, sku: Sku, selection: SkuSelection): boolean {
  if (!skuMatchesPartialSelection(product, sku, selection)) return false;
  const options = product.options ?? [];
  // SKU 上属于选择型选项的取值必须都已被选中，避免部分选择误命中。
  for (const skuValue of sku.option_values ?? []) {
    const option = options.find((item) => item.id === skuValue.option_id);
    if (option && option.type === 'select' && (option.values?.length ?? 0) > 0 && !(skuValue.option_id in selection)) {
      return false;
    }
  }
  return true;
}

/** 根据当前选择找到匹配的 SKU（不检查可用性）。 */
export function findMatchingSku(product: Product, selection: SkuSelection): Sku | null {
  return (product.skus ?? []).find((sku) => skuMatchesSelection(product, sku, selection)) ?? null;
}

/** 在保持其他已选选项不变的前提下，optionId 的哪些值能命中“可用”的 SKU。 */
export function getAvailableValueIds(product: Product, selection: SkuSelection, optionId: string): string[] {
  const values = optionValuesFor(product, optionId);
  const result: string[] = [];
  for (const value of values) {
    const candidate: SkuSelection = { ...selection, [optionId]: value.id };
    const matched = (product.skus ?? []).some((sku) => sku.available && skuMatchesPartialSelection(product, sku, candidate));
    if (matched) result.push(value.id);
  }
  return result;
}

export function isValueSelectable(product: Product, selection: SkuSelection, optionId: string, valueId: string): boolean {
  return getAvailableValueIds(product, selection, optionId).includes(valueId);
}

/** 由 SKU 的 option_values 反推选择（仅包含选择型选项）。 */
export function selectionFromSku(product: Product, sku: Sku): SkuSelection {
  const selection: SkuSelection = {};
  for (const skuValue of sku.option_values ?? []) {
    const option = (product.options ?? []).find((item) => item.id === skuValue.option_id);
    if (!option || option.type !== 'select') continue;
    const values = option.values ?? [];
    const match = values.find((value) => (skuValue.value_id ? value.id === skuValue.value_id : value.value === skuValue.value));
    if (match) selection[option.id] = match.id;
  }
  return selection;
}

/** 初始选择：单 SKU / 唯一可用 SKU 时自动选中；否则自动选中只有一个可选值的选项。 */
export function initialSelectionForProduct(product: Product): SkuSelection {
  const skus = product.skus ?? [];
  if (skus.length === 1) return selectionFromSku(product, skus[0] as Sku);
  const available = skus.filter((sku) => sku.available);
  if (available.length === 1) return selectionFromSku(product, available[0] as Sku);
  const auto: SkuSelection = {};
  for (const option of selectableOptions(product)) {
    const values = option.values ?? [];
    if (values.length === 1) auto[option.id] = (values[0] as ProductOptionValue).id;
  }
  return auto;
}

/** 当前选择对应的可购买 SKU：必须完整匹配且 sku.available === true。 */
export function selectableSku(product: Product, selection: SkuSelection): Sku | null {
  if (!isSelectionComplete(product, selection)) return null;
  const sku = findMatchingSku(product, selection);
  if (!sku || !sku.available) return null;
  return sku;
}

/** 所选 SKU 的展示价格（直接取 API 返回的 SKU.price，不做任何计算）。 */
export function selectedSkuPrice(product: Product, selection: SkuSelection): Sku['price'] | null {
  const sku = findMatchingSku(product, selection);
  return sku ? sku.price : null;
}

export function hasAnyAvailableSku(product: Product): boolean {
  return (product.skus ?? []).some((sku) => sku.available);
}

export type AddToCartBuildResult = { ok: true; request: AddCartItemRequest } | { ok: false; errors: string[] };

/**
 * 构造加购请求：数量 1~999；选择型选项由 sku_id 决定不提交；
 * 自由文本选项（input/textarea）以 { option_id, value } 提交，空值省略。
 */
export function toAddCartItemRequest(
  product: Product,
  sku: Sku,
  quantity: number,
  textInputs: Record<string, string> = {},
): AddToCartBuildResult {
  const errors: string[] = [];
  if (!sku.available) errors.push('该规格暂时缺货，请选择其他规格');
  const quantityError = validateQuantity(quantity);
  if (quantityError) errors.push(quantityError);
  const options: OptionInput[] = [];
  for (const option of textOptions(product)) {
    const raw = textInputs[option.id];
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (value.length === 0) continue;
    if (value.length > 500) {
      errors.push(`「${option.name}」不能超过 500 个字符`);
      continue;
    }
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(value)) {
      errors.push(`「${option.name}」包含非法字符`);
      continue;
    }
    options.push({ option_id: option.id, value });
  }
  if (errors.length > 0) return { ok: false, errors };
  const request: AddCartItemRequest = { sku_id: sku.id, quantity, ...(options.length > 0 ? { options } : {}) };
  return { ok: true, request };
}
