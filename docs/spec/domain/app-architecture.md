# 领域规则：独立客户端 App 架构（app-architecture）

> 来源：`niceshoply-shared/docs/00-总纲/02-产品矩阵与系统边界.md` §4.2、`docs/01-产品与领域/01-功能说明与能力矩阵.md` §3、`docs/01-产品与领域/03-核心数据流与状态机.md` §2–§7、`docs/03-AI开发规格包/02-仓库地图与上下文索引.md` §4.2；`contracts/openapi/niceshoply-public-v1.yaml`（public v1）；ADR-019（独立产品仓库）、ADR-012（租户隔离）。
> 规格卡/ADR 引用：REQ-APP-001..012、UC-APP-001..007、`docs/spec/features/app-mvp.md`、`.agents/reports/w32-app-mvp.md`（W32 / TASK-M3-01）、波次 5 报告（D-APP-007 远程 flags 接线 / D-APP-014 vitest `.mts`）。
> 本文档描述客户端 App 自身的分层、边界、依赖方向与不变量；客户端**不拥有业务主数据**，交易事实（商品、购物车、报价、订单、支付、会员、地址、库存、计价）全部归 `niceshoply` 服务端所有。

## 1. 聚合与不变量

### 1.1 分层与目录

| 层 | 目录 | 职责 | 允许依赖 |
|---|---|---|---|
| 组合根 / 应用壳 | `src/app/` | `App.tsx`（启动配置校验、Provider、导航壳、远程维护/公告提示）、`runtime.ts`（装配所有服务与适配器，启动时后台拉取公开 flags）、`navigation.ts`（轻量自研路由 reducer）、`providers.tsx`（React Context：`useRuntime`/`useNavigation`/`useRemoteConfig`）、`hooks.ts`（分页 hook） | 可依赖全部下层 |
| 功能层（业务用例/状态 + 屏幕） | `src/features/<feature>/` | 纯 TS 控制器/reducer/服务/校验（`authFlow.ts`、`pagedList.ts`、`query.ts`、`skuSelection.ts`、`catalogService.ts`、`searchQuery.ts`、`cartState.ts`、`cartService.ts`、`checkoutFlow.ts`、`paymentFlow.ts`、`ordersService.ts`、`orderStatus.ts`、`address*.ts`、`accountService.ts`、`settings.ts`、`compliance.ts`、`cache.ts`、`offlineSync.ts`、`deepLinkRouter.ts`、`pushService.ts`、`remoteConfig/remoteConfigService.ts`（可订阅远程配置状态）、`remoteConfig/featureFlags.ts`（flag → UI 行为纯函数））+ 薄屏幕组件 `screens/*.tsx` | `api/`、`platform/`、`shared/`；屏幕组件额外通过 `app/providers` 注入 runtime/导航（组合根注入，纯逻辑模块不导入 `app/`） |
| API 访问层 | `src/api/` | 封装 `@niceshoply/sdk-ts`：`client.ts`（`createAppClient`：认证注入、401 刷新重放、幂等键、重试、游客车令牌、`getFlags` 匿名拉取 `GET /api/v1/meta/flags`）、`session.ts`（`SessionManager`：OIDC PKCE、密码登录/注册、刷新、登出）、`oauthCallback.ts`（回调校验纯函数）、`errors.ts`（错误归一与中文映射）、`retry.ts`（退避重试）、`idempotency.ts`（幂等键作用域）、`redact.ts`（日志脱敏）、`types.ts`（契约类型别名，含 `ClientFlags`）、`config.ts`（重导出配置类型） | `platform/config`、`platform/secureStorage`（类型）、`platform/linking`（类型）、`platform/http`、`@niceshoply/sdk-ts` |
| 平台适配层 | `src/platform/` | `config.ts`、`remoteConfig.ts`（`RemoteConfig` 白名单清洗 `sanitizeRemoteConfig`、`sanitizeFlagsPayload`、`CLIENT_VISIBLE_FLAG_KEYS`/`FLAG_KEYS`、`createDefaultRemoteConfig`/`isRemoteFlagEnabled`）、`storage.ts`（AsyncStorage 抽象 + 内存实现）、`secureStorage.ts`（Keychain/Keystore 抽象 + 品牌标记）、`network.ts`（在线状态）、`linking.ts`（深链/系统浏览器/OIDC 授权会话）、`deepLink.ts`、`push.ts`、`payment.ts`、`http.ts` | 仅标准库/`@niceshoply/sdk-ts` 类型；**不依赖** `api/`、`features/`、`app/` |
| 共享层 | `src/shared/` | `money.ts`、`validation.ts`、`format.ts`、`attributeFilter.ts`、`async.ts`、`ui/*`（主题 token 与基础组件 Button/TextField/Feedback/Screen） | 无业务依赖；仅 `ui/` 依赖 `react-native` |

依赖方向（单向，无环）：

```text
src/app  ──▶  src/features  ──▶  src/api  ──▶  src/platform
   │               │                 │
   │               ├──────────────▶ src/platform
   │               └──────────────▶ src/shared
   └────────────────────────────────────────────▶ src/shared / src/api / src/platform
```

约束：
- `src/platform/` 不导入 `api/`、`features/`、`app/`；`src/api/` 不导入 `features/`、`app/`；`src/shared/` 不导入任何业务层。
- 业务层不直接 `import '@niceshoply/sdk-ts'` 之外的外部网络库；所有后端交互经 `AppClient`（封装 `createPublicClient`）。类型可引用 SDK 的 query/type 定义以保持与契约一致；`@niceshoply/sdk-ts` 只通过 `file:../niceshoply-shared/packages/sdk-ts`（0.1.0）依赖，**不得**相对路径导入其他产品仓库（`archcheck` 校验）。
- 业务逻辑（控制器/reducer/服务/纯函数）运行在 Node 环境可测，不依赖 React Native 运行时；`react-native` 仅在屏幕组件与 `shared/ui` 中导入，测试通过 vitest（node 环境）只覆盖纯 TS 层。

### 1.2 客户端不变量

- **I-1 令牌隔离**：`Session`（access/refresh/expiresAt/customer）与 PKCE `PendingAuthorization` 只能存入 `SecureStorage`（`isSecureStorage: true` 品牌）；`assertSecureStorage` 在 `SessionManager` 构造时强制校验，传入普通 `KeyValueStorage` 立即抛 `TypeError`。令牌不进入日志、普通缓存、错误消息或离线缓存。
- **I-2 服务端为事实源**：金额展示只格式化 `Money{amount_minor:int, currency}`，客户端不重算任何价格/优惠/税费/运费；SKU 可用性只读 `sku.available/option_values`；支付/订单最终状态以服务端返回为准，平台适配器结果只代表客户端动作。
- **I-3 写操作幂等**：所有写请求（POST/PATCH/DELETE）必须带 `Idempotency-Key`（16~255 字符、无空白）；同一次逻辑提交（结算下单 / 创建支付意图 / 购物车加购等）的重试复用同一个键，成功或语义变更后清除/轮换。
- **I-4 交易不脱机**：报价、下单、支付在离线时本地拦截（`OfflineBlockedError` 或状态 `offlineBlocked/error`），绝不入离线队列、绝不脱机提交。
- **I-5 离线缓存白名单**：只缓存 `product-list`、`product-detail`、`collections`、`orders`、`order-detail` 展示数据（带 TTL 与 `source:'cache'`）；拒绝交易/敏感类型（`checkout-quote`、`order-create`、`payment-create`、`payment`、`cart`、`session`）及含令牌/密码/卡号字段的对象。
- **I-6 输入边界校验**：配置、远程配置、深链、注册/登录/地址/资料/订单查询/数量/手机号在发起请求前做本地校验；错误统一为中文用户消息（`toUserMessage`）。
- **I-7 失败隔离**：推送注册、深链路由、缓存写入、远程配置/合规占位、订单刷新同步（`syncOrderBestEffort`）等非关键路径异常不得中断登录、浏览、下单、支付主流程。
- **I-8 远程配置安全子集**：远程配置/公开 flags 只能经 `sanitizeFlagsPayload` → `sanitizeRemoteConfig` 白名单清洗后进入 `runtime.remoteConfig` 状态；只消费 `CLIENT_VISIBLE_FLAG_KEYS` 中已登记且 `client_visible=true` 的 flag 布尔值（`variant` 丢弃、未登记 key 忽略）；`GET /api/v1/meta/flags` 为匿名请求（不附带 Authorization、不触发令牌刷新/会话过期）；离线/失败/非法响应静默回落 `createDefaultRemoteConfig()`（全部 flag 关闭）且不阻塞启动。

## 2. 状态机

| 状态机 | 当前状态 | 动作 | 目标状态 | 约束 |
|---|---|---|---|---|
| 远程配置 `RemoteConfigService`（`features/remoteConfig/remoteConfigService.ts`） | idle | `refresh()`（`AppRuntime.start()` 后台触发，不 await） | loading → ready / fallback | 经 `AppClient.getFlags()` 匿名拉取 `GET /api/v1/meta/flags`；`sanitizeFlagsPayload` 清洗；失败/非法回落默认配置（flag 全部关闭），`refresh()` 不 reject；并发 `refresh()` 复用同一 Promise |
| 认证流程 `authFlowReducer`（`features/auth/authFlow.ts`） | idle | `loginWithOidc` 生成授权 URL | authorizing | pending 写 SecureStorage；`onAuthorizeUrl` 注入系统授权会话 |
| | authorizing/idle | `completeOidcCallback(callbackUrl)` | exchanging | 回调经 `redeemAuthorizationCode` 校验 |
| | exchanging | token 交换成功 | authenticated | 保存会话 → `cart.afterLogin()` → `push.register()`（best-effort） |
| | authorizing/exchanging/idle | 取消/失败 | error{reason,message} | `AuthFailureReason` 映射中文消息 |
| | 任意 | `logout` / `reset` | idle | 清理会话、pending、本地购物车状态与游客车令牌 |
| 分页列表 `PagedListController`（`features/catalog/pagedList.ts`） | idle | `loadFirst` | loading | `seq` 递增用于竞态保护 |
| | loading | `fetchPage` 成功 | ready / error | 替换列表并按 id 去重；`next_cursor` 驱动 `hasMore` |
| | ready | `loadMore` | loadingMore（`hasMore && !loadingMore`） | 追加去重；失败保留 `items`，写 `loadMoreError` |
| | 任意 | `reset` | idle | 过期响应因 `seq` 不匹配被丢弃 |
| 购物车 `cartReducer`（`features/cart/cartState.ts`） | idle | `LOAD_START` / `ITEM_PENDING` | loading / 保持 | `pendingItemId` 标记进行中的行或 `'add'` |
| | loading | `LOAD_SUCCESS` / `LOAD_ERROR` | ready / error | 金额只读 API 字段 |
| | 任意 | `CART_UPDATED` / `ITEM_ERROR` / `CLEAR` | ready / 保留 / idle | `CLEAR` 回到初始态 |
| 结算 `CheckoutController`（`features/checkout/checkoutFlow.ts`） | idle | `quote()` | quoting → quoted / idle(error) | 需地址与合法邮箱；离线 `offlineBlocked=true` 不请求 |
| | quoted | `submit()` | submitting → submitted / quoted / idle | 同一 `Idempotency-Key` 绑定 `(signature, quote_id, pricing_version)`；`PRICE_CHANGED` → idle 且 `quote=null`；`STOCK_UNAVAILABLE` → quoted 并轮换键；成功后 `onOrderCreated(order)`（清购物车并跳转支付） |
| | submitting | 输入变更 | 忽略 | 并发 `submit()` 复用同一 Promise；成功后再次 `submit()` 不再请求 |
| 支付 `PaymentController`（`features/payments/paymentFlow.ts`） | idle | `pay(order)` | creating → invoking → polling | 同订单创建失败重试复用键，创建成功后清除；切换订单轮换键 |
| | polling | 轮询 `GET /payments/{id}` | succeeded / failed / expired / timeout / error | 状态以服务端为准；可重试网络错误继续轮询；超时（`maxPollAttempts` 或 `pollTimeoutMs`）→ timeout 不宣称成功 |
| | invoking | 适配器返回 cancelled/failed | 核对一次服务端 → cancelled/failed 或服务端终态 | 服务端 succeeded 优先 |
| | 任意 | `refreshPayment` / `reset` | 按服务端支付单更新 / idle | 仅查询服务端；`reset` 在 in-flight 时忽略 |
| 深链/通知 | URL 到达 | `parseDeepLink` → `onRoute` | 导航路由 | 非法 URL 走 `onReject` 不跳转；通知数据经 `notificationDataToRoute` 复用同一校验 |
| 网络状态 | offline | `setStatus('online')` | online | `bindRefreshOnReconnect` 每次恢复只触发一次刷新回调 |

## 3. 幂等与并发

- **键生成**：`withIdempotencyKey()` 委托 SDK `createIdempotencyKey()` 生成 UUID v4；`isValidIdempotencyKey` 校验 16~255 字符且不含空白/控制字符；`AppClient` 对非法显式键在发请求前抛出。
- **客户端写入幂等**：`AppClient.execute('write')` 在进入 `withRetry` 之前确定一次键（显式传入 > 默认生成），重试循环内每次 `invoke` 复用同一键；`SessionManager` 的 token/refresh/revoke 与 `lookupOrders` 显式 `auth:false`。
- **结算下单**：`IdempotencyScope` + `KeyBinding{signature, quoteId, pricingVersion}`；`resolveKey` 在绑定一致时 `acquire()` 复用，否则 `rotate()` 新键；成功、`PRICE_CHANGED`、`STOCK_UNAVAILABLE`、非可重试错误与输入变更（`setAddress/setEmail/selectShippingMethod`/新报价 id 或 pricing_version 变化）时 `clearBinding()`。
- **支付创建**：`keyBoundOrderId` 绑定订单；同一订单创建失败保留键，创建成功清除并解除绑定；切换订单 `rotate()`。
- **购物车加购**：`pendingAdd` 以 `JSON.stringify([skuId, quantity, options])` 为签名，同参数连续重试复用同一键，成功后清空。
- **并发去重**：
  - `SessionManager.refresh()` 以共享 Promise 合并并发刷新；且刷新写回前校验 `this.session === session`，避免登出后令牌复活；
  - `CheckoutController.submit()` 的 `submitting` Promise 复用；`PaymentController.pay()` 的 `inFlight` Promise 复用；
  - `CartService.afterLogin()` 的 `merging` Promise 去重；`PagedListController` 用 `seq` 丢弃过期首次加载响应；
  - `bindRefreshOnReconnect` 仅在 `offline → online` 边沿触发一次。
- **服务端幂等依赖**：`Idempotency-Key` 的最终去重由 NiceShoply 服务端保证；客户端只保证「同一逻辑提交重试复用同一键、成功不复用」。

## 4. 事件（客户端侧，无 Outbox）

客户端不产生 Outbox/领域事件，也不消费 Webhook；采用回调/订阅（`subscribe` 返回取消函数）：

| 事件/回调 | 触发点 | 消费方 |
|---|---|---|
| `onSessionExpired(reason)` | 主动刷新失败、401 且不可刷新/刷新失败 | `runtime`：`cart.clearLocal()`（清空本地购物车状态与回调） |
| `onSessionCleared()` | 用户主动登出完成 | `runtime`：清空本地购物车状态、清除游客车令牌 |
| `onAuthEstablished(session)` | OIDC/密码登录/注册成功 | `runtime`：`cart.afterLogin()` 合并游客车 → `push.register()`（best-effort） |
| `onCartChanged(cart)` | 购物车加载/更新/清理 | 运行时把 `CartState` 同步到 UI 订阅者 |
| `onOrderCreated(order)` | 结算下单成功 | `CheckoutScreen`：`cart.resetAfterOrder()` → `nav.replace(Payment)`；`runtime` 也可注入清理 |
| `onOrderRefresh(order)` | 支付成功后 `GET /orders/{id}` | 支付页/调用方刷新订单 |
| `onNotificationRoute(route)` | 推送通知点击解析出合法路由 | `runtime`：`navigate` 到对应屏幕 |
| `onRoute(route)` / `onReject(url, reason)` | 深链冷启动/运行期 URL | `runtime` 导航 / 记录日志 |
| 网络恢复刷新 | `NetworkMonitor.subscribe` 的 offline→online | `runtime`：重新加载购物车（`cart.load()`） |
| `onStateChange` / `subscribe` | 各控制器/reducer 状态变化 | React 屏幕组件 `useState` 同步 |

## 5. 租户（`tenant_id`）规则

- 客户端 App **不拥有**任何业务表/业务数据，也不在请求体、查询参数或缓存中携带 `tenant_id`；租户归属由 NiceShoply 服务端根据访问令牌（OIDC client 绑定的商城/租户）判定。
- 本地存储只有安全存储键与离线缓存键（见 `docs/spec/features/app-mvp.md` §7），均不含 `tenant_id`；缓存仅保存服务端返回的展示 DTO 子集，不保存其他租户/其他用户数据。
- 越权边界依赖服务端：订单/地址/资料接口失败按 `AUTH_FORBIDDEN`/`NOT_FOUND` 映射为中文提示，不绕过、不重试 403/404；客户端不得把令牌写入普通存储、日志或错误消息。
- 金额、币种、语言等以 API 返回与 `AppConfig`（`locale`/`currency`）为准，不在客户端做跨租户/跨币种换算。
