# 参与贡献 niceshoply-app（CONTRIBUTING）

感谢关注 NiceShoply 客户端 App 仓库（`niceshoply-app`）！本仓库以 Apache License 2.0 开源，欢迎参与客户端开发、文档、测试与评审。

参与本项目即表示你同意遵守 [行为准则（CODE_OF_CONDUCT.md）](CODE_OF_CONDUCT.md)；**安全漏洞请勿通过公开 Issue/PR 提交**，请按 [安全披露（SECURITY.md）](SECURITY.md) 私下报告。

> **当前状态（请先阅读）**：本仓库目前是**骨架仓库**，客户端实现计划在里程碑 M3（TASK-M3-01，React Native + TypeScript）启动，见 `../niceshoply-shared/docs/04-实施与验收/01-阶段任务清单.md`。仓库当前**没有** `package.json`、源码目录或可执行的构建/测试脚本。因此下文“构建与测试”在实现落地前无可运行命令；实现启动后会在此文件与 `README.md` 补充真实脚本与命令。请勿假设不存在的命令或脚手架。

## 1. 本地开发环境（规划）

| 工具 | 要求 | 说明 |
|---|---|---|
| Node.js | 20+（实现启动后以仓库 `package.json` / `.tool-versions` 与 CI 为准） | React Native + TypeScript 生态 |
| pnpm | 与未来 `pnpm-lock.yaml` 兼容 | 工作区其它 JS/TS 项目（`niceshoply-theme-kit` 等）使用 pnpm；CI 使用 `corepack enable` |
| 平台工具链 | Android Studio / Xcode（按目标平台） | React Native 原生构建需要；具体版本在 M3 任务卡中确定 |
| Git | 任意近期版本 | 提交必须带 DCO `Signed-off-by` |

项目边界（务必遵守）：

- 本 App 是独立客户端：**只通过主商城 OIDC（授权码 + PKCE）+ Public API + 生成 SDK 接入**，不拥有业务主数据，不直连任何数据库，不跨产品导入源码。
- 契约、生成 SDK 与规划文档位于同工作区共享仓库 `../niceshoply-shared`（`contracts/`、`packages/`、`docs/`）；契约变更必须走 RFC，不得在本仓库私改契约或手改生成物。
- 客户端与主商城版本兼容性以 `../niceshoply-shared/deploy/compatibility-matrix.md` 与 `contracts.lock` 为准。

## 2. 构建与测试命令

- **当前（骨架仓库）**：无。仓库内只有 `README.md`、`VERSION`、`CHANGELOG.md`、`LICENSE`、`AGENTS.md`、治理文件与 `docs/` 规划说明；尚无 `package.json` 或构建脚本。
- **M3（TASK-M3-01）实现落地后**：本节必须更新为仓库内真实存在的脚本/命令（例如 `pnpm install --frozen-lockfile`、`pnpm typecheck`、`pnpm test`、`pnpm lint`、平台构建命令），并与 CI 工作流保持一致。在命令落地前，PR 中不得声称已运行构建/测试。

## 3. 代码风格与工程约束（规划）

- **TypeScript**：严格模式；`tsc --noEmit` 类型检查必须通过；公共 API 调用统一走共享仓库生成的 `@niceshoply/sdk-ts`（或任务卡指定 SDK），不得手改生成物。
- **认证与令牌**：OIDC 授权码 + PKCE；令牌保存在平台安全存储（Keychain / Keystore），不写入日志、不进入普通本地存储明文；遵守最小权限。
- **数据与隐私**：只收集/缓存完成交易与服务所必需的字段；日志脱敏（不记录手机号、邮箱、地址、支付凭据、Token、Cookie、密钥）；默认不采集不必要的分析埋点。
- **测试**：新增/修改行为需有对应测试（单元测试、组件测试或 E2E，依 M3 规格确定）；不删除/削弱既有断言，不伪造测试结果；UC 与 `traceability.yaml` 同步。
- **禁止提交**：密钥、签名文件、Token、真实个人数据、未脱敏日志、`node_modules/` 与原生构建产物。

## 4. 提交规范（Conventional Commits + DCO）

- 采用 [Conventional Commits](https://www.conventionalcommits.org/)：`<type>(<scope>): <简要说明>`；`type` 可用 `feat`、`fix`、`docs`、`test`、`refactor`、`perf`、`chore`、`ci`、`build`、`revert`；`scope` 建议 `app`、`auth`、`api`、`docs`、`ci` 等；破坏性变更使用 `!` 并在 footer 写 `BREAKING CHANGE:`。
- 关联 Issue/需求 ID 写在 footer（如 `Closes #12`、`Refs: REQ-APP-001`）。
- **DCO**：每次提交必须带 `Signed-off-by: Real Name <email>`（`git commit -s`），表示你确认 [Developer Certificate of Origin 1.1](https://developercertificate.org/)；请使用真实姓名与邮箱，缺少签署需补签（`git commit --amend -s` / `git rebase --signoff`）后才能合并。

## 5. Pull Request 流程

1. 先开 Issue 讨论（使用仓库 Issue 模板）；安全漏洞走私密渠道（`SECURITY.md`）。
2. 从 `main` 创建分支，保持 PR 小而聚焦。
3. 填写 [`.github/PULL_REQUEST_TEMPLATE.md`](.github/PULL_REQUEST_TEMPLATE.md)：变更摘要、关联 Issue/需求 ID/ADR/RFC、**测试证据**（真实命令与输出或 CI 链接；当前骨架阶段如无测试需明确说明）、兼容影响、DCO 与许可证勾选。
4. 涉及契约/跨系统兼容/架构/安全边界的变更须先走 RFC/ADR（RFC 模板位于 `../niceshoply-shared/docs/04-实施与验收/templates/RFC模板.md`）；外部贡献者可先在 Issue 描述提案，由维护者协助推进。
5. CI 必须通过（M3 落地后生效；当前仓库尚无 workflow，将在实现时补充）。
6. 至少一名维护者批准；核心/安全/契约变更需两名维护者批准；受保护的主分支禁止直接推送。
7. 合并时保留 DCO `Signed-off-by`；PR 标题遵循 Conventional Commits。

## 6. 许可证与版权声明

- 本仓库以 [Apache License 2.0](LICENSE) 开源（Copyright 2026 NiceShoply）。
- 根据 Apache License 2.0 第 5 条，你提交的任何贡献（PR、补丁、代码、文档、素材）视为按 **Apache-2.0** 授权，除非提交时明确另行声明且维护者书面接受。
- 你确认对所提交内容拥有版权或合法授权（DCO），不包含与 Apache-2.0 不兼容的代码或资产（GPL/copyleft、来源不明图片/字体/图标等）。
- 派生分发需保留版权与 NOTICE 要求；代码开源不代表可随意使用 NiceShoply 名称、Logo、域名或官方认证标识。
- 闭源仓库（`niceshoply-shared` 等）的代码不得复制到本仓库，除非版权人同意并调整许可。

## 7. 其他

- 文档与注释使用中文；提交即表示同意 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。
- 有疑问请通过 Issue 模板提问或联系维护者（联系方式占位：维护者在仓库公开后补充）。
