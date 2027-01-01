# 技术债台账（niceshoply-app）

> 字段：ID、描述、引入任务、原因、影响、风险等级、负责人、清理触发条件、目标版本。
> `known_failure` 的 UC 与 parity 夹具必须登记在此（`make traceability` 检查）。

## 1. known_failure 清单（main 分支允许，发布 tag 不允许）

| ID | 说明 | 引入任务 | 登记日期 |
|---|---|---|---|
| （当前无） | 7 张 UC 卡（UC-APP-001..007）全部为 `passing`，162 条映射测试全部通过（UC-APP-007 在 traceability 合并后生效） | — | — |

## 2. 技术债

| ID | 描述 | 引入任务 | 原因 | 影响 | 风险 | 负责人 | 清理触发条件 | 目标版本 |
|---|---|---|---|---|---|---|---|---|
| D-APP-001 | 无原生 Android/iOS 壳工程（`android/`、`ios/` 未创建），未在真机/模拟器构建与运行 | TASK-M3-01 | W32 范围仅交付 JS/TS 工程、配置与单测；本机无原生工具链/模拟器 | React Native 运行时渲染、导航、原生 bridge 未实测；仅纯 TS 业务层被单测覆盖 | 高 | 客户端 / DevOps | 建立原生壳工程并完成一次真机/模拟器构建 | M3.x |
| D-APP-002 | Maestro E2E 流程 4 条（`e2e/flows/*.yaml`）未执行 | TASK-M3-01 | 本机无 Maestro CLI 与模拟器/真机；流程中的 `appId` 需与未来原生壳一致 | 主流程端到端仅由 vitest 单测 + mock fetch 覆盖，未在真实 App 上验证 | 中 | 客户端 / QA | 设备农场或本地模拟器 + Maestro 可用 | 原生壳阶段 |
| D-APP-003 | RN 原生模块未接线：`AsyncStorage`、`Keychain/Keystore`、`NetInfo`、`Linking`、推送 SDK、平台支付 SDK 仅有适配器接口 + 内存/占位实现；`createDefaultPlatformBindings` 运行时使用内存实现 | TASK-M3-01 | 零新增依赖、无原生壳工程；原生模块需在壳工程通过 bridge 注入 | 真机上数据不落盘、网络状态恒为在线（`AlwaysOnlineNetworkMonitor`）、OIDC 授权会话无法真正打开、推送/支付无真实能力 | 高 | 客户端 | 原生壳接入并注入 `createNativeStorageAdapter`/`createNativeSecureStorage`/`createNativeNetworkMonitor`/`createNativeLinkingAdapter` 等 | 原生壳阶段 |
| D-APP-004 | 推送 token 注册端点与推送后台未接入：`UnavailablePushTokenRegistrar` 为占位，`registerPushTokenBestEffort` 恒返回 `register_failed`（被 best-effort 吞掉） | TASK-M3-01 | 契约 `niceshoply-public-v1` 未提供推送 token 注册端点 | 无法真实注册推送；仅通知点击深链路由逻辑可测 | 中 | 客户端 / 服务端 | 契约新增推送 token 注册端点并实现 `PushTokenRegistrar` | 契约补充后 |
| D-APP-005 | 真实支付渠道 SDK 未接入：仅 `SandboxPaymentAdapter` 与 `ExternalRedirectPaymentAdapter`（打开 `redirect_url` 后轮询） | TASK-M3-01 | 无原生壳、零新增依赖；真实渠道 SDK 需要原生模块与渠道配置 | 仅沙箱支付可用于联调；真实渠道需实现 `PlatformPaymentAdapter` 并注册到 `createPaymentAdapterRegistry` | 中 | 客户端 / 支付 | 确定渠道与原生 SDK 后 | 原生壳阶段 |
| D-APP-006 | 账号注销/数据导出仅保留入口占位：`createComplianceService()` 默认返回 `status:'unavailable'` 文案，不发起请求 | TASK-M3-01 | 契约未提供账号注销/数据导出端点 | 合规入口不可线上办理，仅提示联系客服/隐私政策页面 | 中 | 客户端 / 服务端 / 法务 | 契约新增端点并实现 `CompliancePort` 注入 | 契约补充后 |
| D-APP-007 | 远程配置拉取已接线（波次 5 清理）：`AppClient.getFlags()` 匿名拉取 `GET /api/v1/meta/flags`，`sanitizeFlagsPayload` → `sanitizeRemoteConfig` 清洗后进入可注入/可订阅的 `runtime.remoteConfig`（`createRemoteConfigService`），启动时后台拉取不阻塞、失败/离线静默回落默认值；已登记 flag 生效（`storefront.new_nav`→首页「订单查询」入口、`catalog.search_v2`→搜索页提示、`checkout.express`→结算页快捷支付自动选推荐配送方式）。残余：`maintenance`/`announcement` 等展示字段仍无远程来源（`/meta/flags` 仅下发 flags），且 App 无 RN 渲染级测试（见 D-APP-010） | TASK-M3-01 / 波次 5 | 契约仅有 `/api/v1/meta/flags`；URL/OIDC 等敏感配置仍只来自构建注入 | 维护公告暂无法远程下发（UI 已就绪）；flag 驱动的屏幕交互仅由纯函数单测覆盖 | 低 | 客户端 | 契约提供远程配置源（maintenance/announcement）并接入后 | M3.x |
| D-APP-008 | 原生构建工具链依赖未安装：`@react-native/babel-preset`、`@react-native/metro-config` 不在 `devDependencies`（`babel.config.js` 声明标准 preset 名，`metro.config.js` 回退到已安装的 `metro-config` 0.88.2） | TASK-M3-01 | 控制依赖体积与安装风险；W32 不构建原生包 | 原生 bundler（Metro/Babel）未实际打包验证；`pnpm start`/`run-android`/`run-ios` 不可用 | 中 | 客户端 | 创建原生壳工程并补齐 `@react-native/babel-preset`、`@react-native/metro-config` | 原生壳阶段 |
| D-APP-009 | 导航为轻量自研栈式 reducer（`src/app/navigation.ts`），无 `@react-navigation` | TASK-M3-01 | 避免重依赖；brief 允许轻量自研路由 | 无原生转场/手势、未接 Android 硬件返回键与状态恢复；深链跳转已实现路由映射 | 低 | 客户端 | 原生壳阶段评估是否接入 `@react-navigation` 或 BackHandler 桥接 | 原生壳阶段 |
| D-APP-010 | 无 ESLint/Prettier、无 RN 组件渲染测试（如 `@testing-library/react-native`） | TASK-M3-01 | 保持零新增依赖、单测聚焦纯 TS 业务层 | UI 组件渲染/交互仅靠类型检查与未来 Maestro 覆盖；代码风格靠约定 | 中 | 客户端 | 引入 lint 与组件测试依赖时 | M3.x |
| D-APP-011 | 开发默认绑定使用内存存储（`MemoryStorage`/`MemorySecureStorage`）：App 重启后会话、购物车令牌与离线缓存不持久化 | TASK-M3-01 | 无原生存储桥（见 D-APP-003） | 仅在接入原生 Keychain/Keystore/AsyncStorage bridge 后才具备持久化 | 中 | 客户端 | 与 D-APP-003 一并清理 | 原生壳阶段 |
| D-APP-012 | 项目 `.npmrc` 设置 `verify-deps-before-run=false`；锁文件已统一为 `pnpm-lock.yaml`（lead 于 W32 收尾删除 `package-lock.json`、`.npm-cache/` 并加入 `.gitignore`），但仓库无 `pnpm-workspace.yaml`（单包，无需）| TASK-M3-01 | pnpm 12 默认在 `pnpm run` 前自动 install（默认 store 与共享 store 不一致时缓慢/失败）；Windows 上 pnpm 回退到 `E:\.pnpm-store` | 若 `node_modules` 被清理，需手动执行 `pnpm install --store-dir <共享 store>`；CI 需固定 storeDir 并使用 `--frozen-lockfile` | 低 | 客户端 / DevOps | CI 接入并固定 pnpm storeDir 后 | M3.x |
| D-APP-013 | 独立客户端平台登录（小程序/网页等）未涉及，仅 OIDC + 邮箱密码登录 | TASK-M3-01 | 非本期范围（brief 只要求 OIDC/注册/登出） | 第三方登录（微信/Apple 等）未接入 | 低 | 产品 / 客户端 | 产品确认第三方登录需求后 | 后续里程碑 |
| D-APP-015 | OIDC 授权会话适配为内存默认实现（`MemoryLinkingAdapter.openAuthSession` 立即返回 null 触发 `cancelled`）；`createNativeLinkingAdapter` 已实现但未接原生 `Linking` | TASK-M3-01 | 无原生壳（见 D-APP-003） | 真机上 OIDC PKCE 流程需注入原生适配器后才可用；密码登录路径默认可用 | 中 | 客户端 | 与 D-APP-003 一并清理 | 原生壳阶段 |

## 3. 已关闭技术债（Closed）

| ID | 描述 | 关闭日期 | 关闭依据 | 遗留跟踪 |
|---|---|---|---|---|
| D-APP-014 | `vitest.config.ts` 以 CommonJS 方式加载触发 Vite ESM 警告 | 2027-01-01 | 波次 5：重命名为 `vitest.config.mts`（`tsconfig.json` include 同步），`pnpm run test` 无 `configLoader` 警告，7 文件 162 用例通过 | — |
