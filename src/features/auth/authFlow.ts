// 登录/注册/登出流程状态机：idle → authorizing → exchanging → authenticated / error。

import type { AuthFailureReason, AuthResult, SessionManager } from '../../api/session';

export type AuthFlowState =
  | { status: 'idle' }
  | { status: 'authorizing'; authorizeUrl: string }
  | { status: 'exchanging'; callbackUrl: string }
  | { status: 'authenticated'; customerName?: string; email?: string; customerId?: string }
  | { status: 'error'; reason: AuthFailureReason; message: string };

export type AuthFlowEvent =
  | { type: 'START_AUTHORIZE'; authorizeUrl: string }
  | { type: 'CALLBACK_RECEIVED'; callbackUrl: string }
  | { type: 'AUTHENTICATED'; customerName?: string; email?: string; customerId?: string }
  | { type: 'FAILED'; reason: AuthFailureReason; message: string }
  | { type: 'CANCELLED' }
  | { type: 'LOGOUT' }
  | { type: 'RESET' };

export function createInitialAuthFlowState(): AuthFlowState {
  return { status: 'idle' };
}

export function authFlowReducer(state: AuthFlowState, event: AuthFlowEvent): AuthFlowState {
  switch (event.type) {
    case 'START_AUTHORIZE':
      // 已在授权/换取令牌过程中时忽略重复发起（防双击/重复登录）。
      if (state.status === 'authorizing' || state.status === 'exchanging') return state;
      return { status: 'authorizing', authorizeUrl: event.authorizeUrl };
    case 'CALLBACK_RECEIVED':
      if (state.status !== 'authorizing') return state;
      return { status: 'exchanging', callbackUrl: event.callbackUrl };
    case 'AUTHENTICATED':
      if (state.status === 'authorizing' || state.status === 'exchanging' || state.status === 'authenticated' || state.status === 'idle' || state.status === 'error') {
        return {
          status: 'authenticated',
          ...(event.customerName ? { customerName: event.customerName } : {}),
          ...(event.email ? { email: event.email } : {}),
          ...(event.customerId ? { customerId: event.customerId } : {}),
        };
      }
      return state;
    case 'FAILED':
      if (state.status === 'authenticated') return state;
      return { status: 'error', reason: event.reason, message: event.message };
    case 'CANCELLED':
      if (state.status !== 'authorizing' && state.status !== 'exchanging') return state;
      return { status: 'idle' };
    case 'LOGOUT':
    case 'RESET':
      return { status: 'idle' };
    default:
      return state;
  }
}

export interface AuthControllerDeps {
  sessionManager: SessionManager;
  onStateChange?: (state: AuthFlowState) => void;
}

export interface AuthController {
  getState(): AuthFlowState;
  subscribe(listener: (state: AuthFlowState) => void): () => void;
  loginWithOidc(options?: { prompt?: string; loginHint?: string }): Promise<AuthResult>;
  completeOidcCallback(callbackUrl: string): Promise<AuthResult>;
  loginWithPassword(email: string, password: string): Promise<AuthResult>;
  register(input: { email: string; password: string; name: string }): Promise<AuthResult>;
  logout(): Promise<void>;
  reset(): void;
}

const clientBlockedReasons = new Set<AuthFailureReason>(['state_mismatch', 'invalid_url', 'redirect_mismatch', 'invalid_callback']);

/** 把 SessionManager 的结果映射到流程状态机事件。 */
export function applyAuthResult(
  state: AuthFlowState,
  result: AuthResult,
  context: { callbackUrl?: string } = {},
): AuthFlowState {
  if (result.ok) {
    return authFlowReducer(state, {
      type: 'AUTHENTICATED',
      customerName: result.session.customer?.name,
      email: result.session.customer?.email,
      customerId: result.session.customer?.id,
    });
  }
  if (result.reason === 'cancelled') return authFlowReducer(state, { type: 'CANCELLED' });
  if (result.reason === 'no_pending' && context.callbackUrl) {
    return authFlowReducer(state, { type: 'FAILED', reason: result.reason, message: result.message });
  }
  return authFlowReducer(state, { type: 'FAILED', reason: result.reason, message: result.message });
}

export function createAuthController(deps: AuthControllerDeps): AuthController {
  let state: AuthFlowState = createInitialAuthFlowState();
  const listeners = new Set<(state: AuthFlowState) => void>();

  const setState = (next: AuthFlowState): void => {
    if (next === state) return;
    state = next;
    try {
      deps.onStateChange?.(state);
    } catch {
      // 回调异常不影响状态机
    }
    for (const listener of Array.from(listeners)) listener(state);
  };
  const dispatch = (event: AuthFlowEvent): AuthFlowState => {
    setState(authFlowReducer(state, event));
    return state;
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    loginWithOidc: async (options) => {
      // 仅在未处于流程中时启动，避免并发重复授权。
      if (state.status === 'authorizing' || state.status === 'exchanging') {
        return { ok: false, reason: 'cancelled', message: '正在登录中，请稍候' };
      }
      let startedAuthorize = false;
      const result = await deps.sessionManager.loginWithOidc({
        ...options,
        onAuthorizeUrl: (authorizeUrl) => {
          startedAuthorize = true;
          dispatch({ type: 'START_AUTHORIZE', authorizeUrl });
        },
      });
      if (!startedAuthorize) {
        // 未进入授权阶段（未配置 linking 或生成授权地址失败）→ 直接进入错误态。
        setState({
          status: 'error',
          reason: result.ok ? 'server' : result.reason,
          message: result.ok ? '登录状态异常，请重试' : result.message,
        });
        return result;
      }
      setState(applyAuthResult(state, result));
      return result;
    },
    completeOidcCallback: async (callbackUrl) => {
      dispatch({ type: 'CALLBACK_RECEIVED', callbackUrl });
      const result = await deps.sessionManager.completeOidcAuthorization(callbackUrl);
      setState(applyAuthResult({ status: 'exchanging', callbackUrl }, result, { callbackUrl }));
      return result;
    },
    loginWithPassword: async (email, password) => {
      const result = await deps.sessionManager.loginWithPassword(email, password);
      setState(applyAuthResult({ status: 'idle' }, result));
      return result;
    },
    register: async (input) => {
      const result = await deps.sessionManager.register(input);
      setState(applyAuthResult({ status: 'idle' }, result));
      return result;
    },
    logout: async () => {
      await deps.sessionManager.logout();
      dispatch({ type: 'LOGOUT' });
    },
    reset: () => {
      dispatch({ type: 'RESET' });
    },
  };
}
