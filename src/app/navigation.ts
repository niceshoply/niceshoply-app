// 轻量自研导航（不引入 @react-navigation 重依赖）：栈式路由 reducer。

import type { DeepLinkNavigation } from '../platform/deepLink';

export type Route =
  | { name: 'Home' }
  | { name: 'Search'; query?: string }
  | { name: 'ProductList'; collection?: string; title?: string }
  | { name: 'ProductDetail'; productId: string }
  | { name: 'Cart' }
  | { name: 'Checkout' }
  | { name: 'Payment'; orderId: string }
  | { name: 'Orders' }
  | { name: 'OrderDetail'; orderId: string }
  | { name: 'OrderLookup' }
  | { name: 'Login' }
  | { name: 'Register' }
  | { name: 'Addresses' }
  | { name: 'AddressForm'; addressId?: string }
  | { name: 'Profile' }
  | { name: 'Settings' };

export interface NavState {
  stack: Route[];
}

export type NavAction =
  | { type: 'navigate'; route: Route }
  | { type: 'replace'; route: Route }
  | { type: 'back' }
  | { type: 'reset'; route: Route };

const MAX_STACK_DEPTH = 50;

export function routeKey(route: Route): string {
  switch (route.name) {
    case 'ProductDetail':
      return `ProductDetail:${route.productId}`;
    case 'OrderDetail':
      return `OrderDetail:${route.orderId}`;
    case 'Payment':
      return `Payment:${route.orderId}`;
    case 'AddressForm':
      return `AddressForm:${route.addressId ?? 'new'}`;
    case 'ProductList':
      return `ProductList:${route.collection ?? ''}:${route.title ?? ''}`;
    case 'Search':
      return `Search:${route.query ?? ''}`;
    default:
      return route.name;
  }
}

export function createInitialNavState(initial: Route = { name: 'Home' }): NavState {
  return { stack: [initial] };
}

export function currentRoute(state: NavState): Route {
  return state.stack[state.stack.length - 1] as Route;
}

export function navigationReducer(state: NavState, action: NavAction): NavState {
  switch (action.type) {
    case 'navigate': {
      const top = currentRoute(state);
      if (routeKey(top) === routeKey(action.route)) return state; // 防止重复进入同一页面
      const next = [...state.stack, action.route];
      return { stack: next.length > MAX_STACK_DEPTH ? next.slice(next.length - MAX_STACK_DEPTH) : next };
    }
    case 'replace': {
      if (state.stack.length === 0) return { stack: [action.route] };
      return { stack: [...state.stack.slice(0, -1), action.route] };
    }
    case 'back': {
      if (state.stack.length <= 1) return state;
      return { stack: state.stack.slice(0, -1) };
    }
    case 'reset':
      return { stack: [action.route] };
    default:
      return state;
  }
}

/** 深链导航意图 → 应用路由。 */
export function routeFromDeepLink(nav: DeepLinkNavigation): Route {
  switch (nav.screen) {
    case 'ProductDetail':
      return { name: 'ProductDetail', productId: nav.params.productId };
    case 'OrderDetail':
      return { name: 'OrderDetail', orderId: nav.params.orderId };
    case 'Orders':
      return { name: 'Orders' };
    case 'Search':
      return { name: 'Search', query: nav.params.query };
    case 'Cart':
      return { name: 'Cart' };
    case 'Home':
    default:
      return { name: 'Home' };
  }
}
