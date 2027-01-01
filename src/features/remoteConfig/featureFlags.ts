// 客户端功能开关解析（ADR-016 / niceshoply docs/spec/flags.md）：
// 只消费已登记的 client_visible flag；远程配置未加载、加载失败或未开启时一律按默认关闭（安全值）处理。
// 本文件为纯函数，供屏幕组件与单测直接使用。

import { FLAG_KEYS, type RemoteConfig } from '../../platform/remoteConfig';

export interface AppFeatureFlags {
  /** niceshoply.storefront.new_nav：首页新版导航（快捷入口增加“订单查询”） */
  storefrontNewNav: boolean;
  /** niceshoply.catalog.search_v2：搜索页显示新版排序提示（未显式 sort 时服务端按最新优先单页返回） */
  catalogSearchV2: boolean;
  /** niceshoply.checkout.express：结算页快捷支付入口（报价返回后自动选择推荐配送方式） */
  checkoutExpress: boolean;
}

/** 把远程配置中的 flags 映射为 App 功能开关；未知/缺失/非 true 一律关闭。 */
export function resolveAppFeatureFlags(config: Pick<RemoteConfig, 'flags'> | null | undefined): AppFeatureFlags {
  const flags = config?.flags ?? {};
  return {
    storefrontNewNav: flags[FLAG_KEYS.storefrontNewNav] === true,
    catalogSearchV2: flags[FLAG_KEYS.catalogSearchV2] === true,
    checkoutExpress: flags[FLAG_KEYS.checkoutExpress] === true,
  };
}

export type HomeQuickNavId = 'cart' | 'orders' | 'order_lookup' | 'account' | 'settings';

export interface HomeQuickNavEntry {
  id: HomeQuickNavId;
  title: string;
  testID: string;
}

/**
 * 首页快捷导航入口：
 * - 经典（默认）：购物车 / 我的订单 / 登录-我的 / 设置；
 * - niceshoply.storefront.new_nav 开启：在“我的订单”后新增“订单查询”（OrderLookup 游客订单查询）入口。
 */
export function resolveHomeQuickNav(flags: AppFeatureFlags): HomeQuickNavEntry[] {
  const entries: HomeQuickNavEntry[] = [
    { id: 'cart', title: '购物车', testID: 'home-cart-button' },
    { id: 'orders', title: '我的订单', testID: 'home-orders-button' },
  ];
  if (flags.storefrontNewNav) {
    entries.push({ id: 'order_lookup', title: '订单查询', testID: 'home-order-lookup-button' });
  }
  entries.push(
    { id: 'account', title: '登录/我的', testID: 'home-account-button' },
    { id: 'settings', title: '设置', testID: 'home-settings-button' },
  );
  return entries;
}

export interface SearchExperience {
  /** 新版搜索排序提示（niceshoply.catalog.search_v2 开启时显示；未开启为 null） */
  v2SortHint: string | null;
}

export function resolveSearchExperience(flags: AppFeatureFlags): SearchExperience {
  return {
    v2SortHint: flags.catalogSearchV2 ? '新版搜索排序已启用：未选择排序时按最新优先展示（单页结果）' : null,
  };
}

export interface CheckoutExperience {
  /** 报价返回后自动选择推荐（第一个）配送方式，减少一步操作（niceshoply.checkout.express） */
  autoSelectFirstShipping: boolean;
  /** 结算页快捷支付提示文案（未开启为 null） */
  expressHint: string | null;
}

export function resolveCheckoutExperience(flags: AppFeatureFlags): CheckoutExperience {
  return flags.checkoutExpress
    ? {
        autoSelectFirstShipping: true,
        expressHint: '快捷支付已开启：获取报价后自动选择推荐配送方式，核对金额后可直接提交订单',
      }
    : { autoSelectFirstShipping: false, expressHint: null };
}

export interface RemoteNotice {
  tone: 'info' | 'warning';
  text: string;
}

/**
 * 全局远程提示：maintenance 优先（maintenanceMessage 为空时用默认维护文案），否则展示 announcement。
 * 远程配置未提供（/api/v1/meta/flags 仅下发 flags）或字段为空时返回 null。
 */
export function resolveRemoteNotice(
  config: Pick<RemoteConfig, 'maintenance' | 'maintenanceMessage' | 'announcement'> | null | undefined,
): RemoteNotice | null {
  if (!config) return null;
  if (config.maintenance) {
    const text = typeof config.maintenanceMessage === 'string' ? config.maintenanceMessage.trim() : '';
    return { tone: 'warning', text: text.length > 0 ? text : '系统维护中，部分功能可能暂不可用' };
  }
  const announcement = typeof config.announcement === 'string' ? config.announcement.trim() : '';
  if (announcement.length > 0) return { tone: 'info', text: announcement };
  return null;
}
