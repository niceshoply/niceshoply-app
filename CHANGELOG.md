# Changelog — niceshoply-app

## [Unreleased]
- 波次 5（2027-01-01）：D-APP-007 远程 flags 接线——`AppClient.getFlags()` 匿名 `GET /api/v1/meta/flags`，`sanitizeFlagsPayload` 仅提取已登记客户端可见 flag 的布尔 `enabled` 并复用白名单清洗，`createRemoteConfigService` 可订阅状态机（后台拉取不阻塞启动、失败静默回落默认）；`storefront.new_nav`/`catalog.search_v2`/`checkout.express` 在首页/搜索/结算页生效；新增 `tests/remote-config.test.ts`（UC-APP-007，15 例，共 7 文件 162 例）与 `docs/spec/uc/UC-APP-007.yaml`；D-APP-014：`vitest.config.ts` → `vitest.config.mts` 消除 Vite `configLoader` ESM 警告；更新 `app-mvp.md`、`app-architecture.md`、`traceability.yaml`。
- 许可证确定为 Apache-2.0（P-001，2026-12-31），落盘 `LICENSE`。
- 初始骨架（M3（TASK-M3-01） 启动实现）

### TASK-M3-01（W32）— 独立客户端 App MVP（REQ-APP-001..012）
- 工程骨架：`tsconfig.json`、`vitest.config.ts`、`babel.config.js`、`metro.config.js`、`app.json`、`index.js`、`.npmrc`；依赖 `react` 19.3.1、`react-native` 0.89.1、`typescript` 5.9.3、`vitest` 4.1.12、`@niceshoply/sdk-ts` 0.1.0（`file:` 依赖）。
- `src/platform/`：启动配置校验（`validateAppConfig`：环境分离、生产 https 强制、密钥字段拒绝、错误不回显敏感值）、远程配置白名单清洗（`sanitizeRemoteConfig`）、storage/secureStorage（品牌标记 + `assertSecureStorage`）/network/linking/deepLink/push/payment 适配器与内存/占位实现。
- `src/api/`：`AppClient`（401 刷新重放一次、显式幂等键、弱网指数退避重试、游客 `X-Cart-Token` 注入）、`SessionManager`（OIDC PKCE、密码登录/注册、刷新去重/失效清理、登出 revoke）、`redeemAuthorizationCode` 回调校验、错误归一中文映射、`IdempotencyScope`、日志脱敏。
- `src/features/`：auth 流程状态机 + 登录/注册页；catalog 分页/SKU 选择/查询映射 + 首页/列表/详情页；search 筛选映射 + 搜索页；cart 状态/服务（游客令牌、登录合并、失效/改价识别）+ 购物车页；checkout 报价与幂等下单控制器 + 结算页；payments 支付状态机（沙箱 + 可插拔、服务端轮询确认终态）+ 支付页；orders 服务/状态 + 订单列表/详情/游客查询页；addresses 校验/状态/服务 + 地址列表/表单页；account 个人资料 + 我的页；settings 偏好与隐私合规占位 + 设置页；offline 缓存白名单（TTL、`source:'cache'`、拒绝交易/敏感数据）与弱网策略；push/deepLink 路由。
- `src/app/`：`App.tsx` 启动配置校验视图、`runtime.ts` 组合根、轻量自研导航 reducer 与 React Context Provider、分页 hook。
- 测试：`tests/` 6 个 vitest 文件、147 个用例（`// spec: UC-APP-001..006`）全部通过；`tests/helpers/mockApi.ts` 提供可编程 mock server 与契约夹具。
- 规格与文档：`docs/spec/uc/UC-APP-001..006.yaml`、`docs/spec/traceability.yaml`、`docs/spec/features/app-mvp.md`、`docs/spec/domain/app-architecture.md`；更新 `README.md`、`docs/ai/INDEX.md`、`docs/ai/debt.md`（D-APP-001..015）。
- E2E：`e2e/flows/*.yaml` 4 条 Maestro 流程（未执行，需 Maestro + 模拟器/真机）。
