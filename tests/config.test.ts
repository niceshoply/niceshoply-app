// spec: UC-APP-006
import { describe, expect, test } from 'vitest';
import {
  AppConfigError,
  createAppConfig,
  findSecretLikeKeys,
  readConfigFromEnv,
  validateAppConfig,
  type AppConfigInput,
} from '../src/platform/config';
import { sanitizeRemoteConfig } from '../src/platform/remoteConfig';
import { MemoryStorage } from '../src/platform/storage';
import {
  PENDING_AUTH_STORAGE_KEY,
  SESSION_STORAGE_KEY,
  MemorySecureStorage,
  assertSecureStorage,
  createNativeSecureStorage,
  isSecureStorage,
} from '../src/platform/secureStorage';
import { createSessionManager } from '../src/api/session';
import {
  firstError,
  parseNonNegativeInteger,
  validateEmail,
  validateLogin,
  validatePassword,
  validatePhone,
  validateQuantity,
  validateRegistration,
} from '../src/shared/validation';
import {
  formatDate,
  formatOptionSummary,
  isValidIsoDate,
  maskEmail,
  maskPhone,
  truncate,
} from '../src/shared/format';
import {
  TEST_CONFIG,
  createTestAuth,
  loginTestSession,
} from './helpers/mockApi';

const PROD_INPUT: AppConfigInput = {
  env: 'production',
  apiBaseUrl: 'https://api.niceshoply.example',
  oidcClientId: 'niceshoply-app',
  oidcRedirectUri: 'niceshoplyapp://oauth/callback',
  deepLinkHost: 'shop.niceshoply.example',
};

const DEV_INPUT: AppConfigInput = {
  env: 'development',
  apiBaseUrl: 'http://localhost:8080',
  oidcClientId: 'niceshoply-app',
  oidcRedirectUri: 'niceshoplyapp://oauth/callback',
};

describe('应用启动配置校验（REQ-APP-001）', () => {
  test('validateAppConfig 接受生产环境 https 配置并推导 OIDC 与法律页面地址', () => {
    const result = validateAppConfig({ ...PROD_INPUT, apiBaseUrl: 'https://api.niceshoply.example/' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const config = result.config;
    expect(config.env).toBe('production');
    expect(config.apiBaseUrl).toBe('https://api.niceshoply.example');
    expect(config.authorizeUrl).toBe('https://api.niceshoply.example/oauth2/authorize');
    expect(config.tokenUrl).toBe('https://api.niceshoply.example/oauth2/token');
    expect(config.revokeUrl).toBe('https://api.niceshoply.example/oauth2/revoke');
    expect(config.oidcScope).toBe('openid profile email offline_access');
    expect(config.requestTimeoutMs).toBe(15000);
    expect(config.locale).toBe('zh-CN');
    expect(config.currency).toBe('USD');
    expect(config.supportUrl).toBe('https://shop.niceshoply.example/support');
    expect(config.privacyPolicyUrl).toBe('https://shop.niceshoply.example/privacy-policy');
    expect(config.termsUrl).toBe('https://shop.niceshoply.example/terms');
    expect(config.deepLinkHost).toBe('shop.niceshoply.example');
  });

  test('validateAppConfig 合并自定义路径、超时、语言与币种的覆盖配置', () => {
    const result = validateAppConfig({
      env: 'staging',
      apiBaseUrl: 'https://api.staging.example',
      oidcClientId: 'app-1',
      oidcRedirectUri: 'https://auth.example/callback',
      oidcScope: 'openid profile',
      oidcAuthorizePath: '/auth/authorize/',
      oidcTokenPath: '/auth/token',
      oidcRevokePath: '/auth/revoke',
      requestTimeoutMs: '20000',
      locale: 'en',
      currency: 'eur',
      supportUrl: 'https://help.example/support',
      privacyPolicyUrl: 'https://help.example/privacy',
      termsUrl: 'https://help.example/terms',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.authorizeUrl).toBe('https://api.staging.example/auth/authorize');
    expect(result.config.tokenUrl).toBe('https://api.staging.example/auth/token');
    expect(result.config.revokeUrl).toBe('https://api.staging.example/auth/revoke');
    expect(result.config.oidcScope).toBe('openid profile');
    expect(result.config.requestTimeoutMs).toBe(20000);
    expect(result.config.locale).toBe('en');
    expect(result.config.currency).toBe('EUR');
    expect(result.config.supportUrl).toBe('https://help.example/support');
    expect(result.config.privacyPolicyUrl).toBe('https://help.example/privacy');
    expect(result.config.termsUrl).toBe('https://help.example/terms');
    // 未配置 deepLinkHost 时回退到 API 主机名
    expect(result.config.deepLinkHost).toBe('api.staging.example');
  });

  test('validateAppConfig 缺少必填字段时列出错误清单', () => {
    const empty = validateAppConfig({});
    expect(empty.ok).toBe(false);
    if (!empty.ok) {
      expect(empty.errors).toContain('APP_ENV 未设置（应为 development/staging/production）');
      expect(empty.errors).toContain('apiBaseUrl 不能为空');
      expect(empty.errors).toContain('oidcClientId 不能为空');
      expect(empty.errors).toContain('oidcRedirectUri 不能为空');
      expect(empty.errors).toContain('生产环境必须配置 deepLinkHost');
    }
    expect(validateAppConfig(null as never)).toEqual({ ok: false, errors: ['应用配置必须是对象'] });
    expect(validateAppConfig([] as never)).toEqual({ ok: false, errors: ['应用配置必须是对象'] });
  });

  test('validateAppConfig 生产与预发强制 https 且开发环境 http 仅允许回环地址', () => {
    const prodHttp = validateAppConfig({ ...PROD_INPUT, apiBaseUrl: 'http://api.niceshoply.example' });
    expect(prodHttp.ok).toBe(false);
    if (!prodHttp.ok) expect(prodHttp.errors).toContain('production 环境的 apiBaseUrl 必须使用 https');

    const stagingHttp = validateAppConfig({ ...PROD_INPUT, env: 'staging', apiBaseUrl: 'http://api.niceshoply.example' });
    expect(stagingHttp.ok).toBe(false);
    if (!stagingHttp.ok) expect(stagingHttp.errors).toContain('staging 环境的 apiBaseUrl 必须使用 https');

    const devLan = validateAppConfig({ ...DEV_INPUT, apiBaseUrl: 'http://192.168.1.10:8080' });
    expect(devLan.ok).toBe(false);
    if (!devLan.ok) expect(devLan.errors).toContain('开发环境的 apiBaseUrl 仅允许回环地址使用 http');

    expect(validateAppConfig({ ...DEV_INPUT, apiBaseUrl: 'http://localhost:8080' }).ok).toBe(true);
    expect(validateAppConfig({ ...DEV_INPUT, apiBaseUrl: 'http://127.0.0.1:8080' }).ok).toBe(true);
    expect(validateAppConfig({ ...DEV_INPUT, apiBaseUrl: 'http://10.0.2.2:8080' }).ok).toBe(true);
    expect(validateAppConfig({ ...DEV_INPUT, apiBaseUrl: 'https://api.dev.example' }).ok).toBe(true);
  });

  test('validateAppConfig 拒绝非法 APP_ENV 与非法 apiBaseUrl 形式', () => {
    const badEnv = validateAppConfig({ ...PROD_INPUT, env: 'prod' });
    expect(badEnv.ok).toBe(false);
    if (!badEnv.ok) {
      expect(badEnv.errors).toContain('APP_ENV 非法：prod（应为 development/staging/production）');
    }
    const cases: Array<[string, string]> = [
      ['ftp://api.niceshoply.example', 'apiBaseUrl 必须是 http/https 绝对地址'],
      ['/api', 'apiBaseUrl 必须是 http/https 绝对地址'],
      ['https://user:pass@api.niceshoply.example', 'apiBaseUrl 不得包含用户凭据'],
      ['https://api.niceshoply.example?x=1', 'apiBaseUrl 不得包含查询串或片段'],
      ['https://api.niceshoply.example#frag', 'apiBaseUrl 不得包含查询串或片段'],
    ];
    for (const [apiBaseUrl, message] of cases) {
      const result = validateAppConfig({ ...PROD_INPUT, apiBaseUrl });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors).toContain(message);
    }
  });

  test('validateAppConfig 拒绝客户端配置中的密钥类字段且不回显字段值', () => {
    const result = validateAppConfig({
      ...PROD_INPUT,
      clientSecret: 'super-secret-value-123',
      apiKey: 'sk-live-999',
      password: 'p@ssw0rd',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = result.errors.join('\n');
      expect(text).toContain('禁止在客户端配置中提供密钥类字段：clientSecret');
      expect(text).toContain('禁止在客户端配置中提供密钥类字段：apiKey');
      expect(text).toContain('禁止在客户端配置中提供密钥类字段：password');
      expect(text).not.toContain('super-secret-value-123');
      expect(text).not.toContain('sk-live-999');
      expect(text).not.toContain('p@ssw0rd');
    }
    expect(findSecretLikeKeys({ clientSecret: '  ', password: 'p', name: 'ok', privateKey: 'k' })).toEqual([
      'password',
      'privateKey',
    ]);
    expect(findSecretLikeKeys({ name: 'ok' })).toEqual([]);
  });

  test('validateAppConfig 校验 OIDC scope 必须包含 openid 且 redirectUri 协议安全', () => {
    const noOpenid = validateAppConfig({ ...PROD_INPUT, oidcScope: 'profile email' });
    expect(noOpenid.ok).toBe(false);
    if (!noOpenid.ok) expect(noOpenid.errors).toContain('oidcScope 必须包含 openid');

    const jsRedirect = validateAppConfig({ ...PROD_INPUT, oidcRedirectUri: 'javascript:alert(1)' });
    expect(jsRedirect.ok).toBe(false);
    if (!jsRedirect.ok) expect(jsRedirect.errors).toContain('oidcRedirectUri 使用了不安全的协议');

    const dataRedirect = validateAppConfig({ ...PROD_INPUT, oidcRedirectUri: 'data:text/html,<h1>x</h1>' });
    expect(dataRedirect.ok).toBe(false);
    if (!dataRedirect.ok) expect(dataRedirect.errors).toContain('oidcRedirectUri 使用了不安全的协议');

    const httpProd = validateAppConfig({ ...PROD_INPUT, oidcRedirectUri: 'http://localhost:9999/cb' });
    expect(httpProd.ok).toBe(false);
    if (!httpProd.ok) {
      expect(httpProd.errors).toContain('oidcRedirectUri 不允许使用 http（生产/预发要求 https 或自定义 scheme）');
    }
    expect(validateAppConfig({ ...DEV_INPUT, oidcRedirectUri: 'http://localhost:9999/cb' }).ok).toBe(true);
    expect(validateAppConfig({ ...DEV_INPUT, oidcRedirectUri: 'http://192.168.1.5:9999/cb' }).ok).toBe(false);
    expect(validateAppConfig({ ...PROD_INPUT, oidcRedirectUri: 'https://auth.example/cb' }).ok).toBe(true);

    const badClientId = validateAppConfig({ ...PROD_INPUT, oidcClientId: 'bad client id!' });
    expect(badClientId.ok).toBe(false);
    if (!badClientId.ok) expect(badClientId.errors.join('；')).toContain('oidcClientId 格式非法');
  });

  test('validateAppConfig 校验超时、语言、币种、深链主机与路径配置', () => {
    const result = validateAppConfig({
      ...PROD_INPUT,
      requestTimeoutMs: '500',
      locale: 'zh_CN',
      currency: 'US',
      deepLinkHost: 'https://shop.niceshoply.example',
      oidcAuthorizePath: 'oauth/authorize',
      privacyPolicyUrl: 'http://shop.niceshoply.example/privacy',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const text = result.errors.join('；');
      expect(text).toContain('requestTimeoutMs 必须是 1000~120000 之间的整数');
      expect(text).toContain('locale 格式非法（示例：zh-CN）');
      expect(text).toContain('currency 必须为 3 位 ISO 4217 代码');
      expect(text).toContain('deepLinkHost 只填写主机名（不含协议与路径）');
      expect(text).toContain('oidcAuthorizePath 必须是以 / 开头的相对路径');
      expect(text).toContain('privacyPolicyUrl 必须使用 https');
    }
    const badPaths = validateAppConfig({
      ...PROD_INPUT,
      oidcTokenPath: '//evil.example/token',
      oidcRevokePath: '/oauth/revoke?next=1',
      requestTimeoutMs: 200_000,
      supportUrl: 'https://user:pass@shop.niceshoply.example/support',
    });
    expect(badPaths.ok).toBe(false);
    if (!badPaths.ok) {
      expect(badPaths.errors).toContain('oidcTokenPath 必须是以 / 开头的相对路径');
      expect(badPaths.errors).toContain('oidcRevokePath 必须是以 / 开头的相对路径');
      expect(badPaths.errors).toContain('requestTimeoutMs 必须是 1000~120000 之间的整数');
      expect(badPaths.errors).toContain('supportUrl 不得包含用户凭据');
    }
  });

  test('readConfigFromEnv 读取环境变量映射为配置输入', () => {
    const input = readConfigFromEnv({
      APP_ENV: 'production',
      API_BASE_URL: ' https://api.niceshoply.example ',
      OIDC_CLIENT_ID: 'niceshoply-app',
      OIDC_REDIRECT_URI: 'niceshoplyapp://oauth/callback',
      DEEP_LINK_HOST: 'shop.niceshoply.example',
      REQUEST_TIMEOUT_MS: '20000',
      DEFAULT_LOCALE: 'en',
      DEFAULT_CURRENCY: 'EUR',
      PRIVACY_POLICY_URL: 'https://shop.niceshoply.example/privacy',
      OIDC_SCOPE: '   ',
    });
    expect(input).toMatchObject({
      env: 'production',
      apiBaseUrl: 'https://api.niceshoply.example',
      oidcClientId: 'niceshoply-app',
      oidcRedirectUri: 'niceshoplyapp://oauth/callback',
      deepLinkHost: 'shop.niceshoply.example',
      requestTimeoutMs: '20000',
      locale: 'en',
      currency: 'EUR',
      privacyPolicyUrl: 'https://shop.niceshoply.example/privacy',
      oidcScope: undefined,
    });
    const config = createAppConfig(input);
    expect(config.env).toBe('production');
    expect(config.requestTimeoutMs).toBe(20000);
    expect(config.currency).toBe('EUR');
    expect(readConfigFromEnv({}).apiBaseUrl).toBeUndefined();
    expect(readConfigFromEnv({}).env).toBeUndefined();
    // 只读取白名单环境变量：任意密钥类环境变量不会被带入配置输入
    const withSecretEnv = readConfigFromEnv({
      APP_ENV: 'production',
      API_BASE_URL: 'https://api.niceshoply.example',
      OIDC_CLIENT_ID: 'app',
      OIDC_REDIRECT_URI: 'niceshoplyapp://cb',
      DEEP_LINK_HOST: 'shop.example.com',
      CLIENT_SECRET: 'shh',
    });
    expect(findSecretLikeKeys(withSecretEnv)).toEqual([]);
    expect(JSON.stringify(withSecretEnv)).not.toContain('shh');
    expect(validateAppConfig(withSecretEnv).ok).toBe(true);
  });

  test('createAppConfig 校验失败时抛出 AppConfigError 且错误列表不含敏感值', () => {
    let caught: unknown;
    try {
      createAppConfig({
        ...PROD_INPUT,
        apiBaseUrl: 'http://api.niceshoply.example',
        clientSecret: 'top-secret-xyz',
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(AppConfigError);
    const configError = caught as AppConfigError;
    expect(configError.errors.length).toBeGreaterThanOrEqual(2);
    expect(configError.message).toContain('应用配置校验失败');
    expect(configError.message).toContain('production 环境的 apiBaseUrl 必须使用 https');
    expect(configError.message).not.toContain('top-secret-xyz');
    expect(createAppConfig(PROD_INPUT).env).toBe('production');
  });
});

describe('远程配置清洗与安全存储（REQ-APP-001 / REQ-APP-012）', () => {
  test('sanitizeRemoteConfig 仅接受白名单字段并忽略未知字段', () => {
    const result = sanitizeRemoteConfig({
      maintenance: false,
      maintenanceMessage: '系统维护中',
      announcement: '双十一活动',
      flags: { newCheckout: true, 'promo.banner-1': false },
      supportUrl: 'https://shop.example.com/support',
      minSupportedVersion: '1.2.3',
      unknownField: 'ignored',
      anotherOne: 123,
    });
    expect(result.ok).toBe(true);
    expect(result.ignoredKeys).toEqual(['unknownField', 'anotherOne']);
    expect(result.rejectedKeys).toEqual([]);
    expect(result.config).toEqual({
      maintenance: false,
      maintenanceMessage: '系统维护中',
      announcement: '双十一活动',
      flags: { newCheckout: true, 'promo.banner-1': false },
      supportUrl: 'https://shop.example.com/support',
      minSupportedVersion: '1.2.3',
    });
    expect(sanitizeRemoteConfig('not object')).toEqual({
      ok: false,
      config: {},
      errors: ['远程配置必须是 JSON 对象'],
      rejectedKeys: [],
      ignoredKeys: [],
    });
    expect(sanitizeRemoteConfig({})).toMatchObject({ ok: true, config: {} });
  });

  test('sanitizeRemoteConfig 整体拒绝安全敏感字段且不覆盖 API/OIDC 配置', () => {
    for (const key of ['apiBaseUrl', 'oidcClientId', 'authorizeUrl', 'env', 'deepLinkHost']) {
      const result = sanitizeRemoteConfig({ maintenance: true, [key]: 'https://evil.example' });
      expect(result.ok).toBe(false);
      expect(result.config).toEqual({});
      expect(result.rejectedKeys).toEqual([key]);
      expect(result.errors[0]).toContain(key);
      expect(result.errors[0]).toContain('远程配置包含不允许覆盖的安全敏感字段');
    }
    const secret = sanitizeRemoteConfig({ flags: { a: true }, clientSecret: 'leaked-value' });
    expect(secret.ok).toBe(false);
    expect(secret.rejectedKeys).toEqual(['clientSecret']);
    expect(secret.errors.join('')).not.toContain('leaked-value');
    const tokenKey = sanitizeRemoteConfig({ pushToken: 'tok' });
    expect(tokenKey.ok).toBe(false);
    expect(tokenKey.rejectedKeys).toEqual(['pushToken']);
  });

  test('sanitizeRemoteConfig 拒绝类型或取值非法的白名单字段', () => {
    const bad = sanitizeRemoteConfig({
      maintenance: 'yes',
      announcement: 123,
      flags: { ok: 'yes', 'bad key!': true },
      supportUrl: 'http://shop.example.com',
      minSupportedVersion: 'v1',
      maintenanceMessage: 'x'.repeat(501),
    });
    expect(bad.ok).toBe(false);
    expect(bad.config).toEqual({});
    const text = bad.errors.join('；');
    expect(text).toContain('maintenance 必须为布尔值');
    expect(text).toContain('announcement 必须为字符串');
    expect(text).toContain('flags.ok 必须为布尔值');
    expect(text).toContain('flags 键名非法：bad key!');
    expect(text).toContain('supportUrl 必须是 https 绝对地址（不含凭据）');
    expect(text).toContain('minSupportedVersion 必须为 x.y.z 语义化版本号');
    expect(text).toContain('maintenanceMessage 过长（最多 500 个字符）');
    expect(sanitizeRemoteConfig({ flags: [] }).errors).toContain('flags 必须为对象');
    expect(sanitizeRemoteConfig({ termsUrl: 'https://user:pass@shop.example.com/terms' }).ok).toBe(false);
    expect(sanitizeRemoteConfig({ privacyPolicyUrl: 'https://shop.example.com/privacy#top' }).ok).toBe(false);
    expect(sanitizeRemoteConfig({ announcement: '正常公告' }).ok).toBe(true);
  });

  test('secureStorage 仅接受带品牌标记的安全存储用于会话与 PKCE', () => {
    const plain = new MemoryStorage();
    expect(isSecureStorage(plain)).toBe(false);
    expect(isSecureStorage(new MemorySecureStorage())).toBe(true);
    expect(isSecureStorage(null)).toBe(false);
    expect(() => assertSecureStorage(plain)).toThrow(TypeError);
    expect(() => assertSecureStorage(plain)).toThrow('会话与 PKCE 敏感数据只能存储在 secureStorage（Keychain/Keystore 适配）中');
    const secure = new MemorySecureStorage();
    expect(assertSecureStorage(secure)).toBe(secure);
    const native = createNativeSecureStorage({
      getItem: async () => null,
      setItem: async () => undefined,
      removeItem: async () => undefined,
    });
    expect(isSecureStorage(native)).toBe(true);
    expect(() =>
      createSessionManager({
        config: TEST_CONFIG,
        secureStorage: plain as never,
        fetch: async () => {
          throw new Error('不应发起请求');
        },
      }),
    ).toThrow('secureStorage');
  });

  test('SessionManager 将令牌与 PKCE 待完成状态只写入 secureStorage 并在登出后清理', async () => {
    const ctx = createTestAuth({ retry: false });
    const started = await ctx.sessionManager.startOidcAuthorization();
    expect(started.ok).toBe(true);
    const pendingRaw = ctx.secureStorage.snapshot()[PENDING_AUTH_STORAGE_KEY];
    expect(typeof pendingRaw).toBe('string');
    expect(pendingRaw).toContain('codeVerifier');
    expect(pendingRaw).toContain('state');
    expect(pendingRaw).not.toContain('access-token-1');

    await loginTestSession(ctx);
    const sessionRaw = ctx.secureStorage.snapshot()[SESSION_STORAGE_KEY] ?? '';
    expect(sessionRaw).toContain('access-token-1');
    expect(sessionRaw).toContain('refresh-token-1');

    ctx.server.handle('POST', '/api/v1/auth/logout', () => ({ status: 204 }));
    ctx.server.handle('POST', '/oauth2/revoke', () => ({ status: 200 }));
    await ctx.sessionManager.logout();
    const snapshot = ctx.secureStorage.snapshot();
    expect(snapshot[SESSION_STORAGE_KEY]).toBeUndefined();
    expect(snapshot[PENDING_AUTH_STORAGE_KEY]).toBeUndefined();
    expect(ctx.sessionManager.getSession()).toBeNull();
    expect(ctx.server.requests('POST', '/api/v1/auth/logout')).toHaveLength(1);
    expect(ctx.server.requests('POST', '/oauth2/revoke')).toHaveLength(1);
  });
});

describe('表单校验与展示工具', () => {
  test('validateRegistration 与 validatePassword 与 validateEmail 校验注册与登录表单', () => {
    expect(validateEmail('')).toBe('请输入邮箱地址');
    expect(validateEmail('not-an-email')).toBe('邮箱格式不正确');
    expect(validateEmail('a\nb@example.com')).toBe('邮箱格式不正确');
    expect(validateEmail(`${'a'.repeat(250)}@example.com`)).toBe('邮箱地址过长（最多 254 个字符）');
    expect(validateEmail(' user@example.com ')).toBeNull();

    expect(validatePassword('')).toBe('请输入密码');
    expect(validatePassword('123', { minLength: 10 })).toBe('密码至少需要 10 位');
    expect(validatePassword('x'.repeat(129), { minLength: 10 })).toBe('密码不能超过 128 位');
    expect(validatePassword('short')).toBeNull();
    expect(validatePassword('1234567890', { minLength: 10 })).toBeNull();

    const badRegistration = validateRegistration({ email: ' bad ', password: '123', name: '  ' });
    expect(badRegistration.ok).toBe(false);
    if (!badRegistration.ok) {
      expect(badRegistration.errors.email).toBe('邮箱格式不正确');
      expect(badRegistration.errors.password).toBe('密码至少需要 10 位');
      expect(badRegistration.errors.name).toBe('请输入姓名');
    }
    expect(validateRegistration({ email: ' user@example.com ', password: '1234567890', name: ' 张三 ' })).toEqual({
      ok: true,
      value: { email: 'user@example.com', password: '1234567890', name: '张三' },
    });
    expect(validateRegistration({ email: 'user@example.com', password: '1234567890', name: 'x'.repeat(101) }).ok).toBe(false);

    expect(validateLogin({ email: '', password: '' })).toEqual({
      ok: false,
      errors: { email: '请输入邮箱地址', password: '请输入密码' },
    });
    expect(validateLogin({ email: ' user@example.com ', password: 'p' })).toEqual({
      ok: true,
      value: { email: 'user@example.com', password: 'p' },
    });
  });

  test('validateQuantity 与 validatePhone 与辅助校验函数返回预期结果', () => {
    expect(validateQuantity(1)).toBeNull();
    expect(validateQuantity(999)).toBeNull();
    expect(validateQuantity(0)).toBe('数量必须为 1~999 的整数');
    expect(validateQuantity(1000)).toBe('数量必须为 1~999 的整数');
    expect(validateQuantity(1.5)).toBe('数量必须为 1~999 的整数');
    expect(validateQuantity(Number.NaN)).toBe('数量必须为 1~999 的整数');

    expect(validatePhone('')).toBeNull();
    expect(validatePhone('13812345678')).toBeNull();
    expect(validatePhone('+86 138-1234-5678')).toBeNull();
    expect(validatePhone('abc')).toBe('手机号格式不正确');
    expect(validatePhone('1'.repeat(33))).toBe('手机号不能超过 32 个字符');

    expect(firstError({})).toBeNull();
    expect(firstError({ a: '', b: '第二条' })).toBe('第二条');
    expect(parseNonNegativeInteger(' 1299 ')).toBe(1299);
    expect(parseNonNegativeInteger('0')).toBe(0);
    expect(parseNonNegativeInteger('-1')).toBeNull();
    expect(parseNonNegativeInteger('1.5')).toBeNull();
    expect(parseNonNegativeInteger('abc')).toBeNull();
    expect(parseNonNegativeInteger('')).toBeNull();
  });

  test('format 工具脱敏邮箱手机号并格式化日期与选项摘要', () => {
    expect(maskEmail('alice@example.com')).toBe('a***@example.com');
    expect(maskEmail('')).toBe('');
    expect(maskEmail('not-an-email')).toBe('***');
    expect(maskPhone('13812345678')).toBe('138****5678');
    expect(maskPhone('123')).toBe('***');
    expect(maskPhone('')).toBe('');
    expect(truncate('abcdef', 4)).toBe('abc…');
    expect(truncate('abc', 10)).toBe('abc');
    expect(truncate('abc', 0)).toBe('');
    expect(formatOptionSummary([
      { option_name: '颜色', value: '黑色' },
      { option_name: '尺码', value: 'M' },
    ])).toBe('颜色: 黑色 / 尺码: M');
    expect(formatOptionSummary([])).toBe('');
    expect(formatOptionSummary(undefined)).toBe('');

    expect(isValidIsoDate('2027-01-01T00:00:00Z')).toBe(true);
    expect(isValidIsoDate('2027-01-01')).toBe(false);
    expect(formatDate('not-a-date')).toBe('');
    expect(formatDate('2027-01-01T00:00:00Z', { timeZone: 'UTC', locale: 'en-US', withTime: false })).toBe('01/01/2027');
    expect(formatDate('2027-01-01T13:05:00Z', { timeZone: 'UTC', locale: 'en-US', withTime: true })).toBe('01/01/2027, 13:05');
  });
});
