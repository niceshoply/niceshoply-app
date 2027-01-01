# niceshoply-app

NiceShoply 独立客户端 App（React Native + TypeScript）。NiceShoply 7 个独立产品仓库之一（ADR-019）。

独立客户端只通过主商城 OIDC（授权码 + PKCE）+ Public API（`niceshoply-public-v1`）+ 生成 SDK（`@niceshoply/sdk-ts` 0.1.0）接入，不拥有任何业务主数据。

- 规划里程碑：M3（TASK-M3-01，W32）
- 可见性/许可：开源（Apache-2.0，见 `LICENSE`）
- 共享资产：契约、SDK、工具与规划文档位于同工作区共享仓库 `../niceshoply-shared`（`contracts/`、`packages/`、`docs/`）
- 当前状态：**MVP 实现完成 + 单元测试全绿（162 例）**；未包含原生 Android/iOS 壳工程，未在真机/模拟器运行，Maestro E2E 流程未执行（见 `docs/ai/debt.md`）

## 快速开始

环境：Node.js 24（含 npm）、pnpm 12。依赖已在 `niceshoply-app/node_modules` 安装（`react` 19.3.1、`react-native` 0.89.1、`typescript` 5.9.3、`vitest` 4.1.12、`@types/react`、`@types/node`、`@niceshoply/sdk-ts` 0.1.0 `file:` 依赖）。

```powershell
cd niceshoply-app

# 如 node_modules 缺失，复用共享 pnpm store 安装（不要用默认 store，不要 pnpm add）
pnpm install --store-dir "E:/projects/niceshoply/niceshoply.com/niceshoply/.agents/pnpm-store"

# 类型检查（tsc --noEmit -p tsconfig.json）
pnpm run typecheck

# 单元测试（vitest，Node 环境，mock fetch，不访问真实网络）
pnpm run test
```

> 说明：项目 `.npmrc` 设置 `verify-deps-before-run=false`，让 `pnpm run typecheck` / `pnpm run test` 直接使用已安装的 `node_modules`；否则 pnpm 12 会在每次执行脚本前自动运行一次 install 校验（默认 store 与共享 store 不一致时可能很慢或失败）。

### 脚本

| 脚本 | 命令 | 说明 |
|---|---|---|
| `typecheck` | `tsc --noEmit -p tsconfig.json` | 严格 TypeScript 检查（`src/` + `tests/`） |
| `test` | `vitest run` | 运行 `tests/**/*.test.ts`（7 个文件、162 个用例） |
| `test:watch` | `vitest` | 监听模式（本地开发） |
| `start` / `android` / `ios` | `react-native start` / `run-android` / `run-ios` | 预留的原生开发脚本；本仓库尚无 `android/`、`ios/` 壳工程，未验证 |

## 目录结构

```text
niceshoply-app/
  package.json  tsconfig.json  vitest.config.mts  babel.config.js  metro.config.js  app.json  index.js  .npmrc
  src/
    app/            App.tsx（启动配置校验/Provider/导航壳）、runtime.ts（组合根装配）、navigation.ts、providers.tsx、hooks.ts
    features/
      auth/         OIDC PKCE / 密码登录 / 注册 / 登出流程（authFlow.ts + screens/LoginScreen、RegisterScreen）
      catalog/      分页控制器、查询参数映射、SKU/选项选择（pagedList.ts、query.ts、skuSelection.ts、catalogService.ts + screens/Home、ProductList、ProductDetail）
      search/       搜索筛选参数映射与 SearchScreen
      cart/         购物车服务/状态（cartService.ts、cartState.ts + CartScreen；游客令牌与登录合并）
      checkout/     结算报价与幂等下单控制器（checkoutFlow.ts + CheckoutScreen）
      payments/     支付状态机（paymentFlow.ts + PaymentScreen）
      orders/       订单服务/状态（ordersService.ts、orderStatus.ts + OrdersScreen、OrderDetailScreen、OrderLookupScreen）
      addresses/    地址簿校验/状态/服务（addressValidation.ts、addressState.ts、addressService.ts + AddressListScreen、AddressFormScreen）
      account/      个人资料（accountService.ts + ProfileScreen）
      settings/     语言/币种偏好、隐私合规链接与占位入口（settings.ts、compliance.ts + SettingsScreen）
      offline/      离线缓存与弱网策略（cache.ts、offlineSync.ts）
      push/         推送通知路由（pushService.ts）
      deepLink/     深链路由（deepLinkRouter.ts）
    shared/         金额格式化、校验、格式化、属性筛选、异步工具、基础 UI 组件与主题（无业务规则）
    platform/       适配层：config（环境配置校验）、remoteConfig（远程配置清洗）、storage、secureStorage、network、linking、deepLink、push、payment、http
    api/            SDK 封装：client.ts（AppClient）、session.ts（SessionManager）、oauthCallback.ts、errors.ts、retry.ts、idempotency.ts、redact.ts、types.ts
  tests/            vitest 单元测试（7 个 `*.test.ts`，`// spec: UC-APP-NNN` 文件头）+ helpers/mockApi.ts
  e2e/flows/        Maestro 流程 YAML（4 条；需 Maestro + 模拟器/真机环境运行，本机未执行）
  docs/
    spec/features/app-mvp.md、docs/spec/domain/app-architecture.md、docs/spec/uc/UC-APP-001..006.yaml、docs/spec/traceability.yaml
    ai/INDEX.md、docs/ai/do-not.md、docs/ai/debt.md
```

## 功能范围（REQ-APP-001..012）

| 需求 | 能力 | 主要模块 |
|---|---|---|
| REQ-APP-001 | 启动与环境配置（`APP_ENV` 分离、生产 https 强制、密钥字段拒绝、远程配置白名单清洗） | `platform/config.ts`、`platform/remoteConfig.ts`、`app/App.tsx` |
| REQ-APP-002 | OIDC 授权码 + PKCE 登录、注册、密码登录、登出、令牌刷新/失效清理、401 自动刷新重放 | `api/session.ts`、`api/oauthCallback.ts`、`api/client.ts`、`features/auth/` |
| REQ-APP-003 | 首页、分类、商品列表/详情（游标分页、SKU/选项选择） | `features/catalog/` |
| REQ-APP-004 | 搜索与筛选（关键词/价格区间/属性 token/排序、空态/错误态） | `features/search/`、`features/catalog/query.ts` |
| REQ-APP-005 | 购物车（加购/改数量/删除/价格明细/失效商品/游客令牌/登录合并） | `features/cart/` |
| REQ-APP-006 | 结算（报价、地址、配送方式、幂等提交、防重复、离线拦截、清理购物车） | `features/checkout/` |
| REQ-APP-007 | 支付（沙箱 + 可插拔适配器、创建支付幂等、服务端轮询确认终态、超时/取消/失败） | `features/payments/`、`platform/payment.ts` |
| REQ-APP-008 | 订单中心（列表/详情/取消/确认收货/游客查询/退款状态展示） | `features/orders/` |
| REQ-APP-009 | 地址簿 CRUD/默认地址与个人资料 | `features/addresses/`、`features/account/` |
| REQ-APP-010 | 推送与深链（P1：推送 token 尽力注册、通知点击路由、深链安全解析；失败不影响主流程） | `platform/push.ts`、`platform/deepLink.ts`、`features/push/`、`features/deepLink/` |
| REQ-APP-011 | 离线缓存与弱网（可展示数据白名单 + TTL、离线拦截交易、网络恢复刷新、指数退避重试） | `features/offline/`、`api/retry.ts`、`platform/network.ts` |
| REQ-APP-012 | 设置与隐私合规（语言/币种偏好、隐私政策/条款/客服 https 链接、注销/数据导出占位入口、日志脱敏） | `features/settings/`、`api/redact.ts` |
| REQ-APP-013 | 评价/收藏/客服（P2 后续，不在本期） | — |

## 配置项（启动注入）

通过 `readConfigFromEnv(env)`（环境变量）或 `globalThis.__NICESHOPLY_CONFIG__` 注入，启动时 `validateAppConfig` 校验：

| 环境变量 | 配置字段 | 必填 | 说明 |
|---|---|---|---|
| `APP_ENV` | `env` | 是 | `development` / `staging` / `production` |
| `API_BASE_URL` | `apiBaseUrl` | 是 | 生产/预发强制 https；开发环境 http 仅允许回环地址 |
| `OIDC_CLIENT_ID` | `oidcClientId` | 是 | 公开客户端 ID（非密钥） |
| `OIDC_REDIRECT_URI` | `oidcRedirectUri` | 是 | 自定义 scheme 或 https；拒绝 `javascript:`/`data:`/`file:` 等 |
| `OIDC_SCOPE` | `oidcScope` | 否 | 默认 `openid profile email offline_access`，必须含 `openid` |
| `OIDC_AUTHORIZE_PATH` / `OIDC_TOKEN_PATH` / `OIDC_REVOKE_PATH` | 同名字段 | 否 | 默认 `/oauth2/authorize`、`/oauth2/token`、`/oauth2/revoke` |
| `DEEP_LINK_HOST` | `deepLinkHost` | 生产必填 | 仅主机名；未填时回退到 `apiBaseUrl` 主机名 |
| `REQUEST_TIMEOUT_MS` | `requestTimeoutMs` | 否 | 1000~120000，默认 15000 |
| `DEFAULT_LOCALE` / `DEFAULT_CURRENCY` | `locale` / `currency` | 否 | 默认 `zh-CN` / `USD` |
| `SUPPORT_URL` / `PRIVACY_POLICY_URL` / `TERMS_URL` | 法律链接 | 否 | 必须 https；默认由 `deepLinkHost` 派生 `https://<host>/support`、`https://<host>/privacy-policy`、`https://<host>/terms` |

禁止在客户端配置中出现任何密钥类字段（`secret`/`password`/`privateKey`/`apiKey` 等）：校验只报告字段名，不回显字段值。远程配置只接受白名单展示字段（`maintenance`、`maintenanceMessage`、`announcement`、`flags`、`supportUrl`、`privacyPolicyUrl`、`termsUrl`、`minSupportedVersion`）。

## 设计取舍

- **轻量自研导航**：不引入 `@react-navigation`，使用 `navigationReducer`（栈式 navigate/replace/back/reset，去重与最大深度 50）+ `RuntimeProvider`/`NavigationProvider`，避免重依赖；原生转场/手势与深链系统集成留待原生壳阶段。
- **纯 TS 业务层 + 薄屏幕**：所有控制器/reducer/服务/校验为可在 Node 中测试的纯 TypeScript；React Native 仅用于 `screens/*.tsx` 与 `shared/ui/*`。单测在 vitest（node 环境）+ mock fetch 下运行，不访问真实网络。
- **零新增运行时依赖**：运行时依赖仅 `react`、`react-native`、`@niceshoply/sdk-ts`；测试/类型依赖 `typescript`、`vitest`、`@types/react`、`@types/node`。
- **适配器隔离平台能力**：`storage`/`secureStorage`/`network`/`linking`/`push`/`payment` 均为接口 + 内存/占位实现，原生壳阶段通过 bridge 注入（见债务）。
- **金额与状态**：金额仅做 `Intl` 展示格式化；支付/订单状态以服务端返回为准。

## 测试与 E2E

- 单元测试：`tests/auth-pkce.test.ts`（UC-APP-001，27）、`tests/catalog-cart.test.ts`（UC-APP-002，32）、`tests/checkout-orders.test.ts`（UC-APP-003，27）、`tests/payments.test.ts`（UC-APP-004，20）、`tests/offline-deeplink.test.ts`（UC-APP-005，23）、`tests/config.test.ts`（UC-APP-006，18）、`tests/remote-config.test.ts`（UC-APP-007，15），共 162 例；全部通过。启动时匿名拉取 `GET /api/v1/meta/flags`，失败/离线静默回落默认配置。
- 规格追踪：`docs/spec/uc/UC-APP-001..007.yaml` + `docs/spec/traceability.yaml`（由共享仓库 `spec-gate` 校验）。
- Maestro E2E：`e2e/flows/*.yaml`（4 条流程：登录→浏览→加购→结算→沙箱支付→订单详情；搜索→详情→加购；订单取消/确认；地址新增）。**本机无模拟器/真机，未执行**，需在具备 Maestro CLI 与原生壳工程的环境中运行，环境变量见各 yaml 文件头注释。
- 共享仓库校验（工作区根）：`.\.agents\verify-spec.ps1`、`.\.agents\verify-arch.ps1`。

## 限制与已知债务

详见 `docs/ai/debt.md`。要点：无原生 Android/iOS 壳工程与真机运行；Maestro 未执行；RN 原生模块（AsyncStorage/Keychain/NetInfo/Linking/推送/支付 SDK）未接线；推送 token 注册、账号注销/数据导出、远程配置拉取端点未在契约中提供（占位实现）；`@react-native/babel-preset`、`@react-native/metro-config` 未安装（`babel.config.js` 声明了标准 preset 名，`metro.config.js` 回退到 `metro-config`），原生 bundler 未验证；无 ESLint 与 RN 组件渲染测试。

## 许可证

本仓库以 [Apache License 2.0](LICENSE) 开源（Copyright 2026 NiceShoply）。

## 治理与发布

- 参与贡献：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全披露：[SECURITY.md](SECURITY.md)（请勿通过公开 Issue 提交安全漏洞）
- 行为准则：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- 许可证：[Apache License 2.0](LICENSE)
- 发布：发布检查清单与 SBOM/校验和/签名工具位于共享仓库 `niceshoply-shared/tools/release/`（`RELEASE_CHECKLIST.md`、`sbom.sh`、`checksums.sh`）。
