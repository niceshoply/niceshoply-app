// 从 @niceshoply/sdk-ts 的生成契约类型中提取业务层使用的别名（不复制任何业务规则）。

import type { PublicApiComponents } from '@niceshoply/sdk-ts';

type Schemas = PublicApiComponents['schemas'];

export type Money = Schemas['Money'];
export type ProductSummary = Schemas['ProductSummary'];
export type Product = Schemas['Product'];
export type Sku = Schemas['Sku'];
export type ProductOption = Schemas['ProductOption'];
export type ProductOptionValue = Schemas['ProductOptionValue'];
export type OptionSelection = Schemas['OptionSelection'];
export type OptionInput = Schemas['OptionInput'];
export type ProductList = Schemas['ProductList'];
export type Collection = Schemas['Collection'];
export type CollectionList = Schemas['CollectionList'];
export type Brand = Schemas['Brand'];
export type BrandList = Schemas['BrandList'];
export type Cart = Schemas['Cart'];
export type CartItem = Schemas['CartItem'];
export type AddCartItemRequest = Schemas['AddCartItemRequest'];
export type UpdateCartItemRequest = Schemas['UpdateCartItemRequest'];
export type MergeCartRequest = Schemas['MergeCartRequest'];
export type CheckoutQuote = Schemas['CheckoutQuote'];
export type CheckoutQuoteRequest = Schemas['CheckoutQuoteRequest'];
export type ShippingOption = Schemas['ShippingOption'];
export type QuoteLine = Schemas['QuoteLine'];
export type CreateOrderRequest = Schemas['CreateOrderRequest'];
export type Order = Schemas['Order'];
export type OrderItem = Schemas['OrderItem'];
export type OrderList = Schemas['OrderList'];
export type OrderStatus = Schemas['OrderStatus'];
export type OrderPublicStatus = Schemas['OrderPublicStatus'];
export type OrderLookupRequest = Schemas['OrderLookupRequest'];
export type CancelOrderRequest = Schemas['CancelOrderRequest'];
export type Payment = Schemas['Payment'];
export type PaymentIntentStatus = Schemas['PaymentIntentStatus'];
export type CreatePaymentRequest = Schemas['CreatePaymentRequest'];
export type Address = Schemas['Address'];
export type AddressInput = Schemas['AddressInput'];
export type CustomerProfile = Schemas['CustomerProfile'];
export type UpdateCustomerRequest = Schemas['UpdateCustomerRequest'];
export type TokenResponse = Schemas['TokenResponse'];
export type RefundStatus = Schemas['RefundStatus'];
export type FulfillmentStatus = Schemas['FulfillmentStatus'];
export type PaymentStatus = Schemas['PaymentStatus'];
export type AddressList = Schemas['AddressList'];
/** 客户端可见特性开关（GET /api/v1/meta/flags，契约 operationId: getClientFlags）。 */
export type ClientFlags = Schemas['ClientFlags'];
