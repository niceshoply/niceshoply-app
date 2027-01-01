# 功能规格：独立客户端 App MVP（TASK-M3-01）

- 需求 ID：`REQ-APP-001` ~ `REQ-APP-012`（`REQ-APP-013` 评价/收藏/客服为 P2 后续，不在本期）
- 所属系统/产品目录：`niceshoply-app` / `niceshoply-app/`
- 状态：In Progress（MVP 代码与 162 个单元测试全部通过；真机/模拟器与 Maestro E2E 尚未运行，见 §13 与 `docs/ai/debt.md`；波次 5 已接线远程 flags/远程配置（D-APP-007）并将 `vitest.config` 迁移为 `.mts`（D-APP-014））
- 版本：v0.1
- 负责人/评审人：TASK-M3-01 客户端 worker / 待评审
- 关联契约：`niceshoply-public-v1`（OpenAPI v1，`contracts.lock` contractsVersion=0.1.0，`sdk-ts: 0.1.0`）
- 关联 ADR/RFC/TASK：ADR-019（独立产品仓库）、ADR-012（租户隔离，客户端不持有业务主数据）、TASK-M3-01 / W32 brief

## 1. 背景与目标

- 用户/业务问题：NiceShoply 需要一个独立客户端 App，通过主商城 OIDC（授权码 + PKCE）+ Public API + 生成 SDK 接入交易能力，不拥有任何业务主数据。
- 本功能目标：在 `niceshoply-app` 新建 React Native + TypeScript 工程，覆盖启动配置、OIDC 登录/注册/登出、商品浏览/搜索、购物车、结算下单（幂等）、支付（沙箱 + 可插拔）、订单中心、地址/个人资料、推送/深链（P1）、离线缓存与弱网、设置与隐私合规（REQ-APP-001..012）。
- 成功度量（可观察）：
  - `pnpm run typecheck` 通过（`tsc --noEmit -p tsconfig.json`，exit 0）；
  - `pnpm run test` 通过：7 个测试文件、162 个真实用例全部通过（不访问真实网络），无 Vite `configLoader: 'native'` 的 ESM 警告；
  - 共享仓库 `spec-gate` 对本产品 target 0 failure（7 张 UC 卡 UC-APP-001..007、162 条映射测试与 `traceability.yaml` 双向一致；其中 UC-APP-007 的 traceability 条目由 lead 合并）；
  - `archcheck` 前端导入边界检查通过（无跨产品相对路径导入，仅依赖 `@niceshoply/sdk-ts` 0.1.0）。

## 2. 非目标

- `REQ-APP-013` 评价/收藏/在线客服（P2，后续里程碑）。
- 真实支付 SDK（支付宝/微信/Stripe 等）接入：本期只提供 `PlatformPaymentAdapter` 接口、默认 `SandboxPaymentAdapter` 与 `ExternalRedirectPaymentAdapter` 占位实现。
- 推送后台与真实推送 SDK（FCM/APNs）：契约未提供推送 token 注册端点，`UnavailablePushTokenRegistrar` 为占位实现（best-effort，失败不影响主流程）。
- 账号注销/数据导出线上办理：契约未提供端点，仅保留设置页入口与 `CompliancePort` 占位（返回“暂未开放线上办理”，不伪造请求）。
- 原生 Android/iOS 壳工程（`android/`、`ios/`）与真机/模拟器运行、Maestro E2E 执行。
- 小程序/网页等其它平台登录（独立客户端不涉及）。
- 管理后台、主题渲染、评论等内容域接口（契约中存在但本期 App MVP 不消费）。

## 3. 角色与权限

| 角色 | 能做什么 | 不能做什么 |
|---|---|---|
| 游客 | 浏览首页/商品列表/详情/分类、搜索与筛选、使用游客购物车（`X-Cart-Token`）、查看设置与法律页面、按订单号 + 邮箱查询游客订单、通过 OIDC/密码注册与登录 | 结算下单、支付、查看/取消/确认自己的订单、地址簿与个人资料（需登录） |
| 会员 | 全部游客能力 + 结算报价/下单、支付、订单列表/详情/取消/确认收货、地址簿 CRUD、个人资料、登录后合并游客购物车 | 读取其他用户订单/地址（服务端以 401/403/404 拒绝，客户端无越权入口） |
| 未配置/非法启动配置 | 不进入业务界面：显示 `config-error-view` 配置错误视图 | 发起任何 API 请求 |
| 系统适配（平台支付/推送/深链） | 调起平台支付、接收推送通知点击、打开深链 | 不直接改写本地会话或余额状态；支付最终状态以服务端为准 |

权限点/scope：OIDC `oidcScope` 默认 `openid profile email offline_access`，启动校验强制包含 `openid`；服务端错误码 `AUTH_UNAUTHENTICATED` / `AUTH_TOKEN_EXPIRED` / `AUTH_FORBIDDEN` / `AUTH_INSUFFICIENT_SCOPE` 由 `normalizeError` 映射为中文提示。

## 4. 用户流程与交互

1. 前置条件：构建期注入环境变量（`APP_ENV`、`API_BASE_URL`、`OIDC_CLIENT_ID`、`OIDC_REDIRECT_URI`、`OIDC_SCOPE`、`DEEP_LINK_HOST` 等）或 `globalThis.__NICESHOPLY_CONFIG__`；启动时 `validateAppConfig` 校验通过。
2. 主流程：
   - 启动 → `createAppRuntime` 装配：恢复安全存储会话 → 尽力拉取公开 flags（`GET /api/v1/meta/flags`，不 await、失败静默回落默认配置）→ 绑定网络恢复刷新 → 处理冷启动深链 → 绑定推送点击路由。
   - 远程配置/feature flags（D-APP-007）：`runtime.remoteConfig`（`createRemoteConfigService`）经 `AppClient.getFlags()` 匿名拉取 `GET /api/v1/meta/flags`，响应经 `sanitizeFlagsPayload`（内部复用 `sanitizeRemoteConfig` 白名单清洗）得到安全子集存入可订阅状态；页面通过 `useRemoteConfig()` 订阅，`resolveAppFeatureFlags` 只消费已登记 `client_visible` flag：`niceshoply.storefront.new_nav` 开启时首页快捷导航新增“订单查询”入口；`niceshoply.catalog.search_v2` 开启时搜索页显示新版排序提示；`niceshoply.checkout.express` 开启时结算页显示快捷支付提示并在报价返回后自动选择推荐配送方式重新报价一次；`maintenance`/`announcement`（若远程配置源提供）在应用壳展示全局提示（维护优先）。
   - 登录：`LoginScreen` 支持账号密码（`POST /api/v1/auth/login`）或 OIDC PKCE（`authorize` → 系统授权会话 → 回调 → `/oauth2/token`）；注册走 `RegisterScreen` → `POST /api/v1/auth/register` 后登录；登录成功 `cart.afterLogin()` 合并游客购物车并触发 `push.register()`（best-effort）。
   - 首页/浏览：`HomeScreen` 加载分类与商品列表（游标分页）；`ProductListScreen` 按分类筛选/排序/加载更多；`ProductDetailScreen` 选择规格（仅基于 API 返回的 SKU/选项可用性）、输入自由文本选项、数量 1~999、加入购物车。
   - 搜索：`SearchScreen` 输入关键词、价格区间（最小货币单位整数）、属性 token、排序 → `GET /api/v1/catalog/search`，空态/错误态/加载更多。
   - 购物车：`CartScreen` 展示有效行、失效行（`available=false`）与价格变化提示（`price_changed=true`），修改数量（0 触发删除）、删除；金额明细直接展示 API 返回的 `subtotal/discount_total/tax_total/shipping_total/grand_total`。
   - 结算：`CheckoutScreen` 选择/管理收货地址、填写邮箱 → 获取报价（`POST /api/v1/checkout/quote`）→ 选择配送方式（重新报价）→ 提交订单（`POST /api/v1/orders`，同一逻辑提交重试复用 `Idempotency-Key`，进行中防重复提交）→ 成功后 `cart.resetAfterOrder()` 并 `replace` 到 `PaymentScreen`。
   - 支付：`PaymentScreen` 加载订单 → 点击“立即支付（沙箱）” → 创建支付意图（`POST /api/v1/orders/{orderId}/payments`）→ 调起适配器 → 轮询 `GET /api/v1/payments/{paymentId}` 至终态 → 成功后刷新订单并可查看订单详情。
   - 订单：`OrdersScreen` 按状态筛选分页、`OrderDetailScreen` 查看金额/履约/退款状态、取消（可填原因）、确认收货、去支付、刷新；`OrderLookupScreen` 游客订单查询（`POST /api/v1/orders/lookup`，不携带 Authorization）。
   - 我的：`ProfileScreen` 查看/更新姓名与手机号、进入地址簿与设置、退出登录；`AddressListScreen` / `AddressFormScreen` 新增/编辑/删除/设为默认地址。
   - 设置：`SettingsScreen` 语言（zh-CN/en）与币种（USD/CNY/EUR/GBP/JPY）偏好校验保存、隐私政策/服务条款/客服页面（仅 https）、账号注销/数据导出占位入口。
3. 分支/异常流程：
   - 配置错误：`App.tsx` 渲染配置错误视图（列出校验错误，不含敏感值），不创建 runtime。
   - 401：`AppClient` 以 `SessionManager.refresh()` 刷新一次并重放原请求；刷新失败或不可刷新则清理会话并回调 `onSessionExpired`（清空本地购物车、提示重新登录）；`auth:'none'` 的游客订单查询不触发刷新。
   - 深链：冷启动初始 URL 与运行期 `onUrl` 事件经 `parseDeepLink` 校验后 `navigate/replace`；非法/不可信 URL 只记录 `onReject`，不跳转。
   - 推送：通知点击提取 `deepLink/deep_link/url/link` 或 `orderId` 生成深链路由；无效数据忽略。
4. 空态/错误态/加载态/无权限态：
   - 分页列表：`idle/loading/ready/error`、空态（`EmptyState`）、加载更多失败保留已有列表并展示 `loadMoreError`、过期响应丢弃；
   - 购物车空态、地址簿空态、订单空态；
   - 错误统一为 `ErrorBanner` 中文提示（`toUserMessage`/`CODE_USER_MESSAGES`）；
   - 离线：结算/支付本地拦截并显示 `Notice` 提示，绝不入离线队列、绝不脱机提交。

## 5. 业务规则

| 规则 ID | 规则描述 | 来源/备注 |
|---|---|---|
| R-001 | `APP_ENV` 仅允许 `development/staging/production`；生产/预发 `apiBaseUrl` 必须 https；开发环境 http 仅允许回环地址（localhost/127.0.0.1/[::1]/::1/10.0.2.2/`*.localhost`） | REQ-APP-001，`src/platform/config.ts` |
| R-002 | 客户端配置禁止任何密钥类字段（secret/password/privateKey/apiKey 等），报错只含字段名不回显值；`apiBaseUrl` 不得含凭据/查询串/片段 | REQ-APP-001 |
| R-003 | 远程配置只能覆盖白名单展示字段；出现 API/OIDC 地址、env、deepLinkHost 或密钥类字段时整体拒绝，不覆盖启动配置 | REQ-APP-001，`src/platform/remoteConfig.ts` |
| R-004 | 会话令牌与 PKCE `code_verifier/state` 只存 `SecureStorage`（品牌标记 `isSecureStorage`），普通 `KeyValueStorage` 会被 `assertSecureStorage` 拒绝；日志脱敏不含令牌明文 | REQ-APP-002 / REQ-APP-012 |
| R-005 | OIDC 使用授权码 + PKCE S256；回调必须校验 state 匹配、redirectUri 匹配、未过期（默认 10 分钟）、无重复参数、含 code；重放/无 pending 拒绝；state 不匹配不消费 pending 允许重试 | REQ-APP-002，`src/api/oauthCallback.ts`、`src/api/session.ts` |
| R-006 | 访问令牌到期前 60 秒内主动刷新；并发刷新去重为一次；刷新失败清理会话并回调 `onSessionExpired`；登出调用 `/api/v1/auth/logout` 与 `/oauth2/revoke`（尽力而为）并清本地会话与 pending | REQ-APP-002 |
| R-007 | SKU 组合可用性只基于 API 返回的 `sku.available` 与 `option_values`，不在客户端计算库存规则；价格只取 `sku.price` | REQ-APP-003 |
| R-008 | 金额只做展示格式化（`formatMoney(minor, currency)`，最小单位整数 + ISO 4217），不在客户端重算价格/优惠/税费/运费 | REQ-APP-004 / REQ-APP-005 |
| R-009 | 游标分页：首次加载替换列表，`loadMore` 按 `next_cursor` 追加并按 id 去重；加载中/无更多时不重复请求；过期响应丢弃 | REQ-APP-003 / REQ-APP-004 / REQ-APP-008 |
| R-010 | 游客购物车令牌存 `SecureStorage` 并通过 `X-Cart-Token` 发送（仅游客）；登录会员只带 Bearer；登录后 `afterLogin` 以 `guest_cart_token` 调用 `/api/v1/cart/merge`，成功后清除令牌，404 时清令牌并拉取会员车，其他错误保留令牌待重试 | REQ-APP-005 |
| R-011 | 购物车数量 1~999 整数，修改为 0 等价删除；失效商品（`available=false`）与价格变化商品（`price_changed=true`）单独识别；含失效商品或空车时阻止进入结算 | REQ-APP-005 |
| R-012 | 结算报价 `POST /api/v1/checkout/quote` 需地址与合法邮箱；修改地址/邮箱/配送方式即清除旧报价；离线时拦截报价与提交 | REQ-APP-006 |
| R-013 | 下单幂等：同一逻辑提交（报价 id + pricing_version + 请求体签名相同）的失败重试（网络/超时/5xx）复用同一 `Idempotency-Key`；成功、`PRICE_CHANGED`、`STOCK_UNAVAILABLE`、非可重试错误后清除/轮换键；进行中并发提交复用同一 Promise | REQ-006，`src/features/checkout/checkoutFlow.ts` |
| R-014 | 支付状态一律以 NiceShoply 返回的 Payment 为准：适配器 `completed/cancelled` 后仍轮询 `GET /api/v1/payments/{paymentId}`；成功刷新订单；失败取 `failure_reason`；过期提示重新发起；轮询超时进入 `timeout` 且不宣称成功 | REQ-APP-007，`src/features/payments/paymentFlow.ts` |
| R-015 | 创建支付意图的幂等键在同一订单重试间复用，创建成功后清除；切换订单轮换新键；进行中 `pay()` 防抖复用同一 Promise；已成功订单重复支付直接返回成功；离线/非待支付订单/未知 provider 拦截 | REQ-APP-007 |
| R-016 | 订单状态标签、可取消（pending_payment/paid/processing）、可确认收货（fulfillment_status=fulfilled 且非 completed/cancelled）、可支付（pending_payment）、退款摘要均由纯函数判定 | REQ-APP-008，`src/features/orders/orderStatus.ts` |
| R-017 | 地址表单校验与契约 `AddressInput` 对齐（recipient_name/line1/city/country_code 必填、country_code 2 位大写字母、手机号格式、长度上限）；默认地址唯一；PATCH 提交完整 `AddressInput`（剔除 id/created_at 等只读字段） | REQ-APP-009 |
| R-018 | 推送 token 注册 best-effort：权限拒绝/token 不可用/适配器异常/注册接口失败均返回失败结果不抛出；通知数据无法解析为合法深链时忽略 | REQ-APP-010 |
| R-019 | 深链仅接受 `niceshoply://`（或配置 scheme）与受信任域名 `https://<host>/...`；拒绝 http（`insecure_url`）、其他 scheme、凭据、非受信任主机/端口、未知路由、非法参数（`..`、斜杠、空格/控制字符、超长 id/query） | REQ-APP-010 |
| R-020 | 离线缓存只允许 `product-list/product-detail/collections/orders/order-detail`；拒绝交易类型（checkout-quote/order-create/payment-create/payment/cart/session）与含令牌/密码/卡号字段的数据；条目带 `storedAt/expiresAt`（默认 TTL 5 分钟），读取标记 `source='cache'`，过期/损坏清理 | REQ-APP-011 |
| R-021 | 弱网重试只针对网络错误、超时、408/425/429/5xx，指数退避 `base*2^(n-1)` 上限 5s 并加 0~20% 抖动，最多 3 次尝试；4xx 不重试；写请求重试必须携带显式幂等键 | REQ-APP-011，`src/api/retry.ts`、`src/api/client.ts` |
| R-022 | 结算/支付等交易操作前 `assertOnlineForTransaction` 离线抛 `OfflineBlockedError`；网络恢复 online 时 `bindRefreshOnReconnect` 触发刷新（每次恢复只触发一次） | REQ-APP-011 |
| R-023 | 设置偏好仅允许受支持语言（zh-CN/en）与币种（USD/CNY/EUR/GBP/JPY）；法律/客服链接强制 https；账号注销/数据导出无契约端点时返回占位结果不发请求 | REQ-APP-012 |
| R-024 | 401 自动刷新重放一次，刷新失败清会话并通知；`auth:'none'` 请求（游客订单查询、公开 flags）不触发刷新/清会话 | REQ-APP-002 |
| R-025 | 公开 feature flags 远程接线：`AppRuntime.start()` 后台尽力拉取 `GET /api/v1/meta/flags`（匿名，不附带 Authorization、不触发令牌刷新；不 await、不阻塞启动）；`sanitizeFlagsPayload` 只提取 `CLIENT_VISIBLE_FLAG_KEYS`（`niceshoply.storefront.new_nav`、`niceshoply.catalog.search_v2`、`niceshoply.checkout.express`）的布尔 `enabled`（丢弃 `variant`，未登记 key 记入 `ignoredKeys`），`flags` 缺失/非对象或 `enabled` 非布尔整体拒绝，顶层安全敏感字段经 `sanitizeRemoteConfig` 整体拒绝；离线/HTTP 失败/响应非法时静默回落默认配置（全部 flag 关闭），`refresh()` 不 reject 且并发调用复用同一请求；`maintenance` 优先于 `announcement` 作为全局提示 | REQ-APP-001，`src/platform/remoteConfig.ts`、`src/features/remoteConfig/*`、`src/api/client.ts`（`getFlags`） |

## 6. 状态机与生命周期

**认证流程（`authFlowReducer`）**

| 当前状态 | 事件/动作 | 下一状态 | 条件/副作用 |
|---|---|---|---|
| idle | `loginWithOidc` 生成授权 URL | authorizing | pending 写入 SecureStorage；打开系统授权会话 |
| authorizing / idle | `completeOidcCallback(callbackUrl)` | exchanging | 校验回调并兑换令牌 |
| exchanging | token exchange 成功 | authenticated | 保存会话、合并游客车、注册推送（best-effort） |
| authorizing / exchanging | 取消/失败 | error{reason,message} | 中文错误消息；取消清理 pending |
| authenticated / error | `logout` / `reset` | idle | 清理本地会话与 pending |

**分页列表（`PagedListController`）**：`idle → loading → ready | error`；`loadMore` 仅在 `ready && hasMore && !loadingMore` 时进入 `loadingMore=true`，失败保留列表并写 `loadMoreError`；`reset → idle`。

**结算（`CheckoutController`）**：`idle → quoting → quoted → submitting → submitted`；`submitting` 期间输入变更被忽略并复用同一 Promise；`PRICE_CHANGED → idle（quote=null）`；`STOCK_UNAVAILABLE → quoted（保留报价，轮换键）`；离线进入 `offlineBlocked=true`；`reset()` 仅在不处于提交中时可用。

**支付（`PaymentController`）**：`idle → creating → invoking → polling → succeeded | failed | expired | cancelled | timeout | error`；创建失败保留幂等键绑定；终态成功后 `reset()` 清空；`refreshPayment` 只查询服务端。

**购物车（`cartReducer`）**：`idle | loading | ready | error`，`pendingItemId` 标记进行中的行/加购；`CLEAR` 回到初始态。

**地址簿（`addressReducer`）**：`idle | loading | ready | error`，`saving` 标记保存中；新建/更新为默认地址时取消其他默认；删除移除条目。

## 7. 数据模型

客户端不拥有业务主数据，无本地数据库/表/迁移；仅使用以下本地键（均不包含 `tenant_id`，租户由服务端按令牌判定）：

| 存储 | 键 | 内容 | 说明 |
|---|---|---|---|
| SecureStorage（Keychain/Keystore 抽象） | `niceshoply.app.session.v1` | `Session{accessToken, refreshToken?, tokenType, expiresAt, scope?, customer?}` | 仅安全存储；普通存储被 `assertSecureStorage` 拒绝 |
| SecureStorage | `niceshoply.app.pending_auth.v1` | `PendingAuthorization{state, codeVerifier, redirectUri, createdAt, authorizeUrl?}` | PKCE 待完成授权，默认 10 分钟过期，登出/取消/成功消费 |
| SecureStorage | `niceshoply.app.guest_cart_token.v1` | 游客购物车令牌字符串 | 登录合并成功或 404 后清除 |
| KeyValueStorage（AsyncStorage 抽象） | `niceshoply.cache.v1:<kind>:<key>` 与 `niceshoply.cache.v1:_index` | `CacheEntry{kind,key,data,storedAt,expiresAt,source:'cache'}` | 仅白名单可展示数据；TTL 默认 300000ms；拒绝敏感字段 |

- 数据所有权：交易事实（商品、购物车、报价、订单、支付、会员、地址）全部归 `niceshoply` 服务端；App 只读缓存展示数据与只读订单快照。
- 审计/保留/隐私：日志只记录脱敏摘要（`toLogSafeSession`、`redactHeaders`、`redactForLog`）；缓存可按 `clear()` 清空；不缓存令牌/结算报价/支付/购物车数据。
- Feature Flag：远程配置 `flags` 仅接受白名单键名（`^[a-z][a-z0-9_.-]{0,63}$`）与布尔值，最多 50 个；启动/刷新时由 `createRemoteConfigService` 经 `AppClient.getFlags()` 拉取契约公开端点 `GET /api/v1/meta/flags`（仅返回 `client_visible=true` 的 `enabled`/`variant`），再经 `sanitizeFlagsPayload` → `sanitizeRemoteConfig` 清洗为 `RemoteConfig`（`runtime.remoteConfig`，可注入/可订阅，默认值 `createDefaultRemoteConfig()`：全部 flag 关闭、无公告）；`variant` 不进入客户端安全配置，未登记 key 忽略；离线/失败静默回落默认值。`maintenance`/`maintenanceMessage`/`announcement` 字段暂无远程来源，保留在 `RemoteConfig` 与全局提示 UI（`resolveRemoteNotice`）中。

## 8. 接口与事件

| 类型 | 名称/ID | 契约版本 | 说明 |
|---|---|---|---|
| OIDC | `GET /oauth2/authorize`、`POST /oauth2/token`、`POST /oauth2/revoke` | public v1 | 授权码 + PKCE S256；token/revoke 由 SDK 助手调用 |
| API | `GET /api/v1/meta/flags`（`getClientFlags`） | public v1 | 客户端可见特性开关：匿名请求（不附带 Authorization、401 不刷新令牌），响应 `ClientFlags{flags:{<key>:{enabled,variant?}}}` 经 `sanitizeFlagsPayload` 清洗；启动时尽力拉取、失败静默回落默认配置 |
| API | `POST /api/v1/auth/register`、`POST /api/v1/auth/login`、`POST /api/v1/auth/refresh`、`POST /api/v1/auth/logout`、`GET /api/v1/auth/me` | public v1 | 注册/密码登录/刷新/登出；`auth/me` 由 SDK 会话恢复使用 |
| API | `GET /api/v1/catalog/products`、`GET /api/v1/catalog/products/{productId}`、`GET /api/v1/catalog/search`、`GET /api/v1/catalog/collections`、`GET /api/v1/catalog/collections/{handle}`、`GET /api/v1/catalog/brands` | public v1 | 游标分页/筛选/搜索；attributes 重复 query 参数 |
| API | `GET /api/v1/cart`、`POST /api/v1/cart/items`、`PATCH /api/v1/cart/items/{itemId}`、`DELETE /api/v1/cart/items/{itemId}`、`POST /api/v1/cart/merge` | public v1 | 游客 `X-Cart-Token`，会员 Bearer；写请求均带 `Idempotency-Key` |
| API | `POST /api/v1/checkout/quote` | public v1 | 报价请求 `{address, email, shipping_method_id?}` |
| API | `POST /api/v1/orders`、`GET /api/v1/orders`、`GET /api/v1/orders/{orderId}`、`POST /api/v1/orders/{orderId}/cancel`、`POST /api/v1/orders/{orderId}/confirm`、`POST /api/v1/orders/lookup` | public v1 | 下单带 `Idempotency-Key`；lookup 不携带 Authorization |
| API | `POST /api/v1/orders/{orderId}/payments`、`GET /api/v1/payments/{paymentId}` | public v1 | 创建支付意图带 `Idempotency-Key`；轮询以服务端状态为准 |
| API | `GET/PATCH /api/v1/customers/me`、`GET/POST /api/v1/customers/me/addresses`、`PATCH/DELETE /api/v1/customers/me/addresses/{addressId}` | public v1 | 个人资料与地址簿；DELETE 返回 204 |
| Event/Webhook | （无） | — | App 不消费 Webhook；支付结果通过轮询 `GET /payments/{id}` 确认 |

错误码（`CODE_USER_MESSAGES` 中文映射）：`AUTH_UNAUTHENTICATED`/`AUTH_TOKEN_EXPIRED`/`AUTH_FORBIDDEN`/`AUTH_INSUFFICIENT_SCOPE`、`VALIDATION_FAILED`/`VALIDATION_REQUIRED_FIELD`/`VALIDATION_INVALID_FORMAT`/`VALIDATION_OUT_OF_RANGE`/`VALIDATION_UNSUPPORTED_VALUE`、`CONFLICT_VERSION`/`CONFLICT_DUPLICATE`/`CONFLICT_IDEMPOTENCY`/`CONFLICT_STATE`、`STOCK_UNAVAILABLE`、`PRICE_CHANGED`、`NOT_FOUND`、`RATE_LIMITED`、`UPSTREAM_UNAVAILABLE`、`INTERNAL_ERROR`、`UNKNOWN_ERROR`；未知错误按 HTTP 状态类别兜底；网络错误/超时/取消/配置错误单独归类。

**契约缺口（不伪造请求）**：无推送 token 注册端点、无账号注销/数据导出端点、无独立订单支付列表端点（仅 `POST /orders/{id}/payments` 与 `GET /payments/{id}`）。

## 9. 边界与失败处理

- 幂等/并发：
  - `IdempotencyScope` 管理一次逻辑写入的键；`AppClient` 对每次逻辑写调用只生成一次键，内部重试复用同一 `Idempotency-Key`；结算与支付控制器在重试间复用、成功/换报价/业务冲突后清除或轮换；
  - 并发提交守卫：结算 `submitting` Promise 复用；支付 `inFlight` Promise 复用；`afterLogin` 合并去重；`SessionManager.refresh()` 并发去重；分页 `seq` 丢弃过期响应。
- 超时/重试/补偿/对账：
  - SDK 传输层不做重试，App 层 `withRetry` 仅重试可重试错误（网络/超时/408/425/429/5xx），默认最多 3 次、指数退避 300ms 起、上限 5s、20% 抖动；4xx 不重试；
  - 支付轮询默认间隔 1500ms、最多 10 次、总超时 30s；超时进入 `timeout` 提示到订单中刷新，不宣称成功；
  - 409 `PRICE_CHANGED` 清空报价要求重新报价；`STOCK_UNAVAILABLE` 保留报价并轮换键；订单取消/确认 409 显示中文提示。
- 降级：`loadWithCache` 在线成功写缓存，可重试网络错误回退未过期缓存（`source='cache'`、`stale=true`），不可重试错误直接抛出；离线只读缓存、未命中抛 `OfflineBlockedError`；无网络监控 adapter 时默认在线（`AlwaysOnlineNetworkMonitor`）。
- 安全/越权/输入校验：
  - 配置/远程配置/深链/地址/注册/登录/订单查询/数量/手机号等本地校验；
  - `Idempotency-Key` 长度 16~255 且不含空白；非法键发请求前拒绝；
  - 令牌、`code_verifier` 仅存 `SecureStorage`；日志脱敏；错误消息不回显敏感值；法律链接强制 https；
  - 缓存敏感字段递归检测（access_token/refresh_token/password/secret/authorization/cvv/card_number 等）。
- 依赖系统故障：API 5xx/429/网络错误展示中文提示并可重试；支付渠道不可用（`UPSTREAM_UNAVAILABLE`）提示稍后重试；推送/深链/远程配置/合规占位失败不影响登录、浏览、下单、支付主流程。

## 10. 验收标准

> 每条验收标准同时落成 `docs/spec/uc/UC-APP-001..007.yaml` 并在 `docs/spec/traceability.yaml` 中映射到至少一个自动化测试（全部 `status: passing`；UC-APP-007 的 traceability 条目由 lead 在波次 5 收尾时合并）。

| 用例 ID | Given | When | Then | 测试文件/名称 | 状态 |
|---|---|---|---|---|---|
| UC-APP-001 | 用户登录/注册/登出；OAuth 回调可能非法；API 可能返回 401 | 发起 OIDC PKCE 或密码登录、处理回调、刷新/登出 | 授权 URL 含 S256；非法回调被拒；会话入安全存储；401 刷新重放一次；登出清理（27 例） | `niceshoply-app/tests/auth-pkce.test.ts`（见 UC-APP-001.yaml 全部 27 个映射） | passing |
| UC-APP-002 | 游客/会员浏览、搜索、选规格、加购、改数量、删除、登录合并 | 调用目录/搜索/购物车服务与控制器 | 分页去重/空错态；SKU 只读 API；金额只格式化；游客/会员令牌头正确；合并一次并清令牌；失效商品阻止结算（32 例） | `niceshoply-app/tests/catalog-cart.test.ts` | passing |
| UC-APP-003 | 会员或有地址的游客结算；订单/地址簿/资料操作 | 报价→下单（失败重试/双击/离线/价格或库存变化）、订单取消/确认/查询、地址 CRUD、资料更新 | 重试复用同一幂等键、成功后轮换；并发只发一次；离线拦截；lookup 无 Authorization；地址默认唯一（27 例） | `niceshoply-app/tests/checkout-orders.test.ts` | passing |
| UC-APP-004 | 待支付订单 + 沙箱/外部重定向适配器 | 支付创建→调起→服务端轮询；失败/取消/超时/离线/重复点击/刷新 | 最终状态以服务端为准；同订单重试复用幂等键；超时进入 timeout 不宣称成功；离线与非法状态拦截（20 例） | `niceshoply-app/tests/payments.test.ts` | passing |
| UC-APP-005 | 在线/离线/弱网；合法/非法深链；推送注册可能失败；设置/合规入口 | loadWithCache、重连刷新、深链与通知点击、推送注册、重试与错误归一、偏好/法律链接/合规占位、日志脱敏 | 缓存白名单+TTL+拒绝敏感/交易数据；离线不请求；深链安全拒绝；推送失败不抛出；重试只对可重试错误；合规占位不发请求（23 例） | `niceshoply-app/tests/offline-deeplink.test.ts` | passing |
| UC-APP-006 | 环境变量/注入配置、不可信远程配置、SecureStorage 与普通存储 | validateAppConfig/createAppConfig、sanitizeRemoteConfig、SessionManager 初始化/落盘/登出、表单校验 | 缺失/非法/密钥字段报错且不回显值；生产 https 强制；远程配置白名单；令牌只入 secureStorage；校验与格式化稳定（18 例） | `niceshoply-app/tests/config.test.ts` | passing |
| UC-APP-007 | 公开 flags 端点返回已登记 client_visible flag/未登记 key/非法 enabled/顶层敏感字段；接口失败或未返回；启动尚未完成 flags 拉取 | AppRuntime.start()/refresh() 拉取 `GET /api/v1/meta/flags`，sanitizeFlagsPayload 清洗，页面按 flag 渲染首页导航入口/搜索提示/结算快捷支付/全局维护公告 | 匿名请求不带 Authorization、401 不刷新会话；仅提取白名单布尔值（丢弃 variant）；非法/敏感响应整体拒绝；失败静默回落默认配置且不阻塞启动；并发 refresh 去重；flag 默认关闭、开启后对应 UI 行为生效（15 例） | `niceshoply-app/tests/remote-config.test.ts`（见 UC-APP-007.yaml 全部 15 个映射） | passing |

## 11. 测试与证据

- 单元测试（vitest，Node 环境，注入 mock fetch，无真实网络）：
  - `tests/auth-pkce.test.ts` — 27 例（`// spec: UC-APP-001`）
  - `tests/catalog-cart.test.ts` — 32 例（`// spec: UC-APP-002`）
  - `tests/checkout-orders.test.ts` — 27 例（`// spec: UC-APP-003`）
  - `tests/payments.test.ts` — 20 例（`// spec: UC-APP-004`）
  - `tests/offline-deeplink.test.ts` — 23 例（`// spec: UC-APP-005`）
  - `tests/config.test.ts` — 18 例（`// spec: UC-APP-006`）
  - `tests/remote-config.test.ts` — 15 例（`// spec: UC-APP-007`：远程配置/公开 flags 清洗、`AppClient.getFlags`、`createRemoteConfigService`、`createAppRuntime` 启动接线与 flag 驱动的 UI 解析）
  - 合计 **7 个文件、162 个用例**；公共夹具 `tests/helpers/mockApi.ts`（可编程 mock server、虚拟时钟、契约夹具、`createTestAuth`）。
  - 契约断言覆盖：OIDC token、auth register/login/refresh/logout、catalog products/search、cart items/merge、checkout quote、orders 创建（幂等头）/cancel/confirm/lookup、payments 创建/查询、customers me/addresses CRUD、`GET /api/v1/meta/flags`（匿名、无 Authorization）。
- 集成/契约/E2E：Maestro 流程 4 条位于 `e2e/flows/*.yaml`（登录→浏览→加购→结算→沙箱支付→订单详情；搜索→详情→加购；订单取消/确认；地址新增）。**本机无模拟器/真机，未执行**；需 Maestro CLI + 原生壳工程后运行。
- Parity fixture：不适用（非主题/插件/DSL 产品）。
- 安全/性能/可访问性：单测覆盖令牌安全存储约束、日志脱敏、缓存敏感字段拒绝、深链拒绝不安全 URL、配置密钥字段拒绝；性能/可访问性未做专项测试（记入债务）。
- 手动验证：无（无原生壳工程/模拟器）。
- 命令：
  - `cd niceshoply-app && pnpm run typecheck` → exit 0
  - `cd niceshoply-app && pnpm run test` → `Test Files 7 passed (7)` / `Tests 162 passed (162)`（`vitest.config.mts` 以 ESM 加载，无 Vite `configLoader: 'native'` 警告）
  - 共享仓库 spec-gate（本地 Go 或 `verify-spec.ps1`）：本产品 target 0 failure（7 UC、162 mapped tests；UC-APP-007 的 traceability 条目在 lead 合并后生效）；其他 target 的瞬时失败记录于 `.agents/reports/w32-app-mvp.md`
  - `verify-arch.ps1` / archcheck：OK（0 warning）

## 12. 指标与告警

- 业务指标：OIDC 登录成功率、注册转化、商品详情→加购率、购物车→下单转化、支付成功率/取消率/超时率、订单取消率。
- 技术指标：API 错误分布（按契约错误码/状态类别）、401 刷新成功率与失效登出次数、重试次数与退避延迟、支付轮询次数与 timeout 比例、缓存命中/回退次数（`source='cache'`）、深链拒绝原因分布、推送注册失败原因分布。
- 审计日志：仅记录脱敏摘要（事件名、请求 id、错误码、耗时）；不记录 access/refresh token、密码、完整卡号或请求体敏感字段。
- 告警条件（接入正式监控后）：登录失败率突增、支付 timeout 比例升高、`UPSTREAM_UNAVAILABLE`/5xx 比例升高、缓存敏感字段拒绝事件出现（视为缺陷）、配置校验失败上报。

## 13. 未解决问题

| 问题 | 负责人 | 截止时间 |
|---|---|---|
| 无原生壳工程（android/ios）、无真机/模拟器运行，Maestro E2E 未执行 | 客户端 / DevOps | 下一里程碑（原生壳工程建立后） |
| RN 原生模块未接线：AsyncStorage、Keychain/Keystore、NetInfo、Linking、推送 SDK、平台支付 SDK 均为适配器接口 + 内存/占位实现 | 客户端 | 原生壳工程阶段 |
| 推送 token 注册端点、账号注销/数据导出端点未在契约中提供（占位实现）；远程配置仅接入契约公开的 `GET /api/v1/meta/flags`（仅下发 client_visible flags），`maintenance`/`announcement` 等展示字段暂无远程来源（`RemoteConfig`/全局提示 UI 已就绪，待远程配置源） | 服务端/契约 RFC | 契约补充后 |
| `@react-native/babel-preset`、`@react-native/metro-config` 未安装（仅 `metro-config` 回退），babel/metro 原生构建未验证 | 客户端 | 原生壳工程阶段 |
| 无 ESLint/格式化与 RN 组件渲染测试（仅 tsc + vitest Node 单测） | 客户端 | 后续 |
| 详见 `docs/ai/debt.md` | — | — |
