# 贡献指南 · feishu-story-pilot

欢迎提交 Issue 与 Pull Request。本文说明本地开发、测试、提交规范，以及新增页面 / 组件或修改 Host 契约时的检查清单。

## 环境与安装

- Node.js `>= 22.19.0`、pnpm `11.5.1`（`packageManager` 已锁定）；建议 macOS / Linux / Windows 均使用 Node 24 验证。
- `pnpm install` 会通过 `prepare` 安装 Git hooks（`simple-git-hooks`：`pre-commit` 跑 `lint-staged`，`commit-msg` 跑提交信息校验）。linked worktree 与主检出共享 hooks，脚本会自动跳过；需要时手动执行 `pnpm hooks:install`。
- 无需任何凭证即可预览界面与运行测试：`pnpm dev` 使用 `MockStoryPilotApi` 与演示数据（`src/client/lib/fixtures.ts`），默认地址 `http://127.0.0.1:4173`。

## 常用脚本

| 命令                                | 说明                                                                                                                                                                                                     |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`                          | Vite 预览（127.0.0.1:4173）                                                                                                                                                                              |
| `pnpm storybook`                    | Storybook（127.0.0.1:6006）                                                                                                                                                                              |
| `pnpm test` / `pnpm test:unit`      | Vitest 全量（`tests/host`、`tests/unit`、`tests/scripts`）                                                                                                                                               |
| `pnpm test:watch`                   | Vitest watch                                                                                                                                                                                             |
| `pnpm test:coverage`                | 覆盖率（输出 `coverage/`）                                                                                                                                                                               |
| `pnpm test:e2e`                     | Playwright（自动启动 4173 的 Vite 服务）                                                                                                                                                                 |
| `pnpm typecheck`                    | `tsc -p tsconfig.json --noEmit`                                                                                                                                                                          |
| `pnpm lint` / `pnpm lint:fix`       | ESLint（含 react-hooks、jsx-a11y、storybook 插件）                                                                                                                                                       |
| `pnpm format` / `pnpm format:check` | Prettier 写入 / 校验                                                                                                                                                                                     |
| `pnpm build:client`                 | 构建 DSH Client 包 `dist/client.js`（本地安装前必须执行）                                                                                                                                                |
| `pnpm build`                        | `build:client` + `build:storybook`                                                                                                                                                                       |
| `pnpm gate`                         | `format:check && lint && typecheck && test && build:client && build:storybook`                                                                                                                           |
| `pnpm verify`                       | `gate` + `test:e2e`（提交前的完整门槛）                                                                                                                                                                  |
| `pnpm pack:verify`                  | 校验 npm tarball（发布相关改动时运行）                                                                                                                                                                   |
| `pnpm commit:check`                 | 校验一条提交信息（`node scripts/check-commit-message.mjs <file>`）                                                                                                                                       |
| `pnpm dev` 参数                     | `?scenario=<name>`（`clarify`、`design`、`api`、`parallel`、`implement`、`accept`、`self-check`、`recovery`、`submit`、`empty`）、`?state=empty`、`?theme=light` / `dark` / `system`、`?pick=<绝对路径>` |

## 分支与提交

- 从最新 `main` 切出主题分支（如 `feat/...`、`fix/...`、`docs/...`），一个 PR 聚焦一件事；PR 目标为 `main`（`test.yml` 在 PR 与 push 到 `main` 时运行）。
- 提交信息使用 Conventional Commits：`<type>(<scope>): <subject>`。`commit-msg` 钩子校验以下类型：`feat`、`fix`、`docs`、`style`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`、`types`、`wip`、`release`、`update`、`dx`、`workflow`；允许 `revert:` 前缀；subject 长度为 1–50 个字符；scope 可选（如 `host`、`client`、`docs`、`release`、`scripts`）。
- 破坏性变更请在类型后加 `!` 或在正文写 `BREAKING CHANGE:`，changelog 会归入 Breaking Changes。
- **提交权限遵循仓库 / 工作区规范：用户未明确要求时不要执行 `git commit` / `git push`。** 若工作区要求 AI 提交附带需求 ID（如标题末尾 `[74013258315]`）或 `Co-Authored-By` 尾注，请按该规范写入；`scripts/check-commit-message.mjs` 不强制这两项，但不会阻止合法尾注。
- 不要用 `--no-verify` 绕过钩子；先修复 lint / 格式 / 提交信息问题。
- 变更用户可见行为或新增 Host 能力时，同步更新根目录文档（`README*.md`、`DESIGN.md`、`CONTRIBUTING*.md`、`RELEASE*.md`）与相关测试；`CHANGELOG.md` 由发布流程按提交生成，不要求每个 PR 手改，但首版说明与重要迁移提示可以补充。

## 测试与覆盖率

- 测试布局：`tests/host/`（Host：`agent`、`clients`、`credentials`、`flow`、`flow-failures`、`flow-gates`、`git`、`logstore`、`notify`、`plugin-entry`、`prompts`、`registry`、`remote-url`、`report`、`rpc`、`self-check`、`service`、`service-branches`、`skills` 与 `helpers.js`）、`tests/unit/`（Client：`api`、`app.smoke`、`appearance`、`appReducer`、`clipboard`、`components`、`dialogs`、`directory-picker`、`drawers`、`dsh-entry`、`flow`、`format`、`mockApi`、`pages`、`route`、`workbench`）、`tests/scripts/`（发布 / 打包脚本）、`tests/e2e/`（Playwright：`projects`、`wizard`、`workbench`、`accept-selfcheck-recovery-submit`、`settings-reminders`、`a11y-and-edge` 与 `helpers.ts`）。Vitest 配置见 `vitest.config.ts`，Playwright 配置见 `playwright.config.ts`。
- 每个改动至少运行“会走到它的测试”和 `pnpm typecheck`；提交前建议跑 `pnpm gate`，涉及界面交互 / 预览的改动再跑 `pnpm test:e2e`。修复类改动先写能复现失败的测试，再修代码。
- 覆盖率门槛（v8）：lines / statements / functions `95`，branches `90`。统计 `src/**/*.{ts,tsx,js}`，排除 `*.d.ts`、`*.stories.*`、vendored `src/client/components/liquid-glass/**`、`src/client/dev/**`、`src/client/types.ts`、`src/client/lib/fixtures.ts`。**不要通过调低门槛或扩大排除来“通过”覆盖率。**
- Host 测试使用 `tests/host/helpers.js` 的临时目录、假凭据、假 Agent / Git 等注入；`StoryPilotService` 与 `Runner` 的依赖都支持 `overrides` 注入，尽量用它们而不是真实网络 / 真实 CLI。
- 纯逻辑（流程派生、reducer、格式化、路由、发布脚本）放在 `tests/unit` 或 `tests/scripts`；涉及 React 组件的交互优先用 Storybook 故事 + Playwright 或 `@testing-library/react`（已安装）。
- 不在测试里写入真实凭证、真实仓库或个人路径；临时文件用系统临时目录。

## Storybook 与 E2E

- Storybook 配置：`.storybook/main.ts` 扫描 `src/client/**/*.stories.tsx`，addons 为 `docs`、`a11y`、`themes`；`.storybook/preview.tsx` 用 `fsp-root` 包裹并提供 Light / Dark 主题切换；`storySort` 顺序为 `00 基础与组件`、`01 业务页面`、`02 抽屉与弹窗`、`03 状态与提醒`、`04 空态与异常`。`src/client/stories/` 现有 `foundation`、`pages`、`states`、`feedback` 四组故事；新增故事放在这里或组件旁，并覆盖空态、加载、阻塞、跳过等状态。
- 交互式预览：`pnpm dev` 的 `?scenario=` 覆盖工作台各节点；Playwright 规格位于 `tests/e2e/`（`projects`、`wizard`、`workbench`、`accept-selfcheck-recovery-submit`、`settings-reminders`、`a11y-and-edge`）并使用 4173 端口。`playwright.config.ts` 默认 `reducedMotion: 'reduce'`（`PW_MOTION=full` 测正常动效）、`colorScheme: 'light'`、`locale: 'zh-CN'`；本地 Windows 默认使用已安装的 Chrome，CI 设置 `PW_CHANNEL=chromium`。
- 新增界面时同步补 `data-testid`（见 `DESIGN.md` §7），并保证标题 / 主操作是可键盘到达的按钮；E2E 优先用 role / label / test id 定位，不用易碎的结构选择器。

## 代码风格

- Prettier：单引号、尾随逗号 `all`、`printWidth 120`、分号、`endOfLine lf`、2 空格、`arrowParens always`（`.prettierrc.json`）。被忽略的路径见 `.prettierignore`（含 vendored `liquid-glass`、`artideck-app.css`、`artideck-tokens.css`、`story-extra.css` 等）。
- TypeScript：`strict`、`noUnusedLocals`、`noUnusedParameters`、`noImplicitOverride`、`noFallthroughCasesInSwitch`；`@/` 别名指向 `src/client`（`tsconfig.json` 与 Vite 配置一致）。
- ESLint：`eslint.config.js`，使用 typescript-eslint、react-hooks、react-refresh、jsx-a11y、storybook 插件；`src/client/components/liquid-glass/**` 逐字复制、不参与 lint / 覆盖率，不要修改其引擎或 shader。新增 ESLint 规则前先确认不会大面积破坏现有代码。
- 命名：CSS 类与 token 用 `fsp-` / `--fsp-*` 前缀并限定在 `.fsp-root` / `.fsp-scope` 下；Host 错误使用 `StoryPilotError` + 稳定错误码；新增界面文本保持中文（当前工作台为中文，`locale/en.json` 仅覆盖插件页面元数据）。
- Host 是纯 ESM（Node 24），不引入 TypeScript 运行时；Client 是 TypeScript / React 19。不要在前端直接读取 Node API，也不要在 Host 里引入 DOM 依赖。

## 新增页面 / 组件

1. 路由：在 `src/client/lib/route.ts` 增加 `AppRoute` 分支与 `parseRoute` / `routeToHash`，在 `src/client/App.tsx` 渲染页面；工作台节点视图在 `pages/workbench/` 注册到 `WorkbenchPage` 的节点映射。
2. 页面结构：`Crumb` + `PageHeader` + `.content`（最大 1120px）；主视图保持列表 / 摘要，详情放 `Drawer` / `Modal`。
3. 组件：优先复用 `ActionButton`（真实 `GlassButton` 包装）、`AppInput`、`Form` 控件、`RadioRow`、`Switch`、`Chip`、`TaskRow`、`SimpleSummary`、`EmptyState`；不要新写仿玻璃控件。
4. 样式：优先复用 `artideck-app.css` / `story-extra.css` 的类；插件专用交互放 `src/client/styles/story-pilot.css`；新 token 同时补 light / dark 到 `artideck-tokens.css`，不写死颜色。
5. 状态：补齐空态、加载、运行中、阻塞、跳过、失败、中断的文案与视觉；为所有纯图标按钮提供 `aria-label`，抽屉 / 弹窗遵循焦点约束与 Esc 关闭。
6. 可测性：添加必要的 `data-testid`、Storybook 故事（含 light / dark）与 Playwright 断言；更新 `DESIGN.md` 的页面 / 测试锚点表。
7. 验证：`pnpm gate`、`pnpm test:e2e`，以及与改动相关的预览场景。

## 修改 Host 契约（新增 / 修改 RPC）

RPC 方法在几处保持一致，缺一不可：

1. `src/host/service.js`：实现同名方法（通常是 `async xxx(...)`），并加入文件中的 `INVOKABLE` 白名单（`invoke()` 只允许白名单内的方法）。
2. `src/host/rpc.js`：加入 `RPC_METHODS`（`CONTRACT_METHODS` 会自动包含 `watchSnapshot`）。
3. `src/client/types.ts`：更新 `StoryPilotApi` 接口与相关数据结构；类型是 Host 与 Client 的共同契约。
4. `src/client/api.ts`：`HttpStoryPilotApi` 通过 `<method>` 名称调用 RPC；如新增方法需补上对应调用与错误映射。
5. `src/client/lib/mockApi.ts`：为预览 / Storybook / E2E 实现同样的行为（含错误码与状态变化），并同步 `fixtures.ts` 的初始数据。
6. 测试：`tests/host/rpc.test.js`、`service.test.js`、相关 `flow*.test.js` 与 `tests/unit/` 的 reducer / 流程测试；必要时补 `tests/e2e`。
7. 文档：同步 `README*.md` 的 RPC 表、`DESIGN.md` 的页面锚点与 `CHANGELOG.md`（发布时自动生成）。

其他约定：

- 领域错误用 `StoryPilotError(code, message)`，HTTP 层返回 `{ ok: false, error: { code, message } }`（HTTP 200）；不要泄露堆栈或密钥，错误消息经 `sanitizeMessage`。
- 修改 SSE 帧结构时同步 `SnapshotFrame`、`createWatchHandler` 与 `src/client/api.ts` 的解析、测试与 README 的契约说明。
- 修改 `.pilot-log` / Registry / 快照字段时保持向后兼容（读取旧字段 / 缺省值），并在 `tests/host/logstore.test.js`、`registry.test.js` 覆盖迁移或容错。
- 涉及分支 / worktree / 合并的改动必须在 `tests/host/git.test.js` 与 `flow*.test.js` 用真实临时 Git 仓库验证，不能只靠 mock。
- 涉及凭证的改动确保日志、错误、快照里不出现原始密钥；补 `credentials.test.js` / `service.test.js` 的脱敏断言。

## 报告问题

- 通过 GitHub Issues 反馈：<https://github.com/baiwusanyu-c/feishu-story-pilot/issues>。
- 请附：插件版本（`package.json`）、DSH 版本与操作系统、预览还是真实 DSH 环境、复现步骤、期望与实际结果；界面问题可附截图（请打码）。
- 日志 / 截图 / 配置**不要包含**原始凭证、token、cookie 或私有仓库地址；`.pilot-log` 已脱敏，但请再看一眼再贴。
- 涉及安全或凭证泄露的问题，请先通过维护者私下渠道沟通，不要直接公开贴出利用细节或密钥。
- 提交 PR 前请确认 `pnpm gate`（或至少相关测试 + `typecheck` + `lint` + `format:check`）通过，并在描述里写明改动点、验证方式与影响范围。

## 发布

发版流程（bumpp、tag、CI、dist-tag、npm 包内容与手工清单）见 [RELEASE.zh-CN.md](RELEASE.zh-CN.md)。贡献者通常只需保证 PR 通过 `test.yml` 的 `unit`、`quality`、`e2e` 三个 job；发版由维护者在 `main` 上执行。
