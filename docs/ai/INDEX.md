# niceshoply-app 上下文索引（docs/ai/INDEX.md）

> 独立客户端 App（React Native + TypeScript）。实现状态：TASK-M3-01（W32）MVP 完成，162 个单元测试通过；真机/模拟器与 Maestro 未执行（见 `debt.md`）。

| 任务类型 | 必读文件 | 典型允许路径 |
|---|---|---|
| 新增/修改功能 | `AGENTS.md`、`docs/spec/features/app-mvp.md`、`docs/spec/domain/app-architecture.md`、`docs/spec/traceability.yaml`、相关 UC 卡、`../niceshoply-shared/contracts/openapi/niceshoply-public-v1.yaml`、`../niceshoply-shared/packages/sdk-ts/README.md`、`contracts.lock` | `niceshoply-app/src/**`、`niceshoply-app/tests/**`、`niceshoply-app/docs/spec/**` |
| 修改启动配置/环境校验 | `src/platform/config.ts`、`src/platform/remoteConfig.ts`、`src/features/remoteConfig/*`、`docs/spec/uc/UC-APP-006.yaml`、`docs/spec/uc/UC-APP-007.yaml`、`tests/config.test.ts`、`tests/remote-config.test.ts` | `src/platform/config.ts`、`src/platform/remoteConfig.ts`、`src/features/remoteConfig/**`、`tests/config.test.ts`、`tests/remote-config.test.ts` |
| 修改 API 层（会话/客户端/错误/重试/幂等） | `src/api/{client,session,oauthCallback,errors,retry,idempotency,redact,types}.ts`、`docs/spec/domain/app-architecture.md` §1/§3、`tests/auth-pkce.test.ts` | `src/api/**`、`tests/auth-pkce.test.ts` |
| 修改功能层（状态机/服务/纯函数） | 对应 `src/features/<feature>/*.ts`、对应 `docs/spec/uc/UC-APP-00N.yaml`、对应 `tests/*.test.ts` | `src/features/<feature>/**`、`tests/**` |
| 修改屏幕组件 | `src/app/providers.tsx`、`src/app/runtime.ts`、`src/shared/ui/*`、对应 `src/features/<feature>/screens/*.tsx` | `src/features/<feature>/screens/**`、`src/shared/ui/**` |
| 修改平台适配（storage/secureStorage/network/linking/deepLink/push/payment） | `src/platform/*`、`docs/spec/domain/app-architecture.md` §1.1、`tests/offline-deeplink.test.ts`、`tests/config.test.ts` | `src/platform/**`、`tests/**` |
| 新增/修改测试用例 | `docs/spec/traceability.yaml`、共享 `tools/spec-gate/gate.go`（文件头 `// spec: UC-APP-NNN`，`tests[].name` 必须逐字出现在测试源码） | `tests/**`、`docs/spec/uc/*.yaml`、`docs/spec/traceability.yaml` |
| 修改 E2E 流程（Maestro） | `e2e/flows/*.yaml`（文件头注释含运行环境与测试数据前置）；本机无模拟器，不声称已运行 | `e2e/flows/**` |
| 修改契约/依赖 SDK | 不在本产品直接改：走共享仓库 `../niceshoply-shared/contracts/` RFC 流程与 `sdk-ts` 发布；仅通过 `file:` 依赖 0.1.0 | `../niceshoply-shared/**`（只读） |
| 排查债务/已知限制 | `docs/ai/debt.md` | — |

## 常用命令

```powershell
cd niceshoply-app
pnpm run typecheck          # tsc --noEmit -p tsconfig.json
pnpm run test               # vitest run（7 文件 / 162 用例）
```

共享仓库校验（工作区根）：`.\.agents\verify-spec.ps1`（spec-gate）、`.\.agents\verify-arch.ps1`（archcheck）。

## 关键约束速查

- 只通过 `@niceshoply/sdk-ts`（`createPublicClient` + PKCE 助手 + `ApiError`）访问 Public API；不跨产品相对路径导入源码（archcheck 校验）。
- 令牌与 PKCE pending 只存 `SecureStorage`（`isSecureStorage: true`）；不落日志/普通缓存/离线缓存。
- 金额只做展示格式化，不重算价格/优惠/税费/运费；SKU 可用性只读 API 返回数据。
- 写请求带 `Idempotency-Key`；结算/支付重试复用同一键，成功/换报价/业务冲突后清除或轮换。
- 离线只读可展示缓存（白名单 + TTL + `source='cache'`）；报价/下单/支付绝不脱机提交。
- 支付/订单最终状态以 NiceShoply 服务端返回为准；适配器结果只代表客户端动作。
- 不伪造测试、不跳过验证、不修改 `../niceshoply-shared/**` 与其它产品仓库；不 `git commit`。
