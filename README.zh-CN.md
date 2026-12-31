# 需求领航员 · feishu-story-pilot

**把一条飞书需求，从 PRD 领航到可提测的 MR / PR。**

`feishu-story-pilot` 是 DeepSeek Harness（DSH）的本地插件：React 19 + Liquid Glass 工作台（Client）加 Cordis Host。它以**一条飞书需求**为迭代单元，把需求澄清、页面设计、API 实现、任务 worktree、人工验收、自检归档与 MR / PR 串成一条有审批、有产物、可恢复的交付流水线。

- **一条需求，一条流水线**：项目级配置只维护一次，三步向导选择需求、开发分支与 API 来源后冻结为不可变快照；需求澄清 → 页面设计 ∥ API 实现 → 阶段同步 → 任务实现 → 验收 → 自检 → Mock 回收 → 提测，每一步都有产物、门禁与运行记录。
- **人工只审关键决策，其余交给确定性 Runner**：任务清单、页面设计、实现验收、Mock 回收由人确认；Agent 只提结构化结果，Runner 用 Git 与文件事实交叉核对，分支、合并、推送、飞书任务与 MR / PR 由 Runner 执行。
- **可恢复、可追溯、可重试**：每任务固定 worktree / 分支 / 会话；验证分支是真实本地分支；`.pilot-log` 按需求与轮次落盘；重启后运行中动作标记为已中断、不盲目重放；外部写操作幂等。

> 当前版本 `0.0.1-rc.1`，处于发布候选阶段。工作台预览只需 `pnpm dev`，界面由内置示例数据驱动；真实流程需要 DSH 宿主与有效凭证。

---

## 功能总览

### 项目与飞书绑定

- 添加本地文件夹时自动探测：归一化为 Git 顶层目录、从 `origin` 识别云效 / GitHub、检查 Trellis 能力（`trellis-start`、`trellis-finish-work`）、列出现有分支、报告未提交改动、探测 DSH / Claude Code / Codex 可用性。
- 一个本地项目绑定一个飞书空间与账号：绑定抽屉从当前飞书项目凭证读取有权限的空间、账号在该空间参与的迭代 / 需求，以及选定迭代的工作流节点（默认选中「开发联调」），以列表选择代替手填 `projectKey` / 节点 ID；保存时校验空间与节点可访问。需求按稳定 `workItemId` 关联，标题只作展示快照。
- 同一项目 + 同一开发主分支同一时间只允许一个活跃迭代；同一项目同一需求只允许一个未结束迭代；同一路径不可重复加载。

### 新建迭代：三步向导与不可变快照

1. **需求与 PRD**：从「我参与的需求」列表选择一条需求，粘贴飞书云文档链接作为单个 PRD。
2. **开发分支与 API**：选择本次迭代的开发主分支、一个主数据来源（Apifox / 云效 / 本地 Markdown / 飞书云文档 / PRD + 代码推导）与 `mock` 或 `real` 模式。
3. **确认并启动**：核对项目级继承配置（Agent、提测目标分支、Mock / 真实前缀、参考文件、Apifox 项目）与技能版本，写入冻结快照并立即进入需求澄清。

Agent、提测目标分支（默认 `qa`）、Mock / 真实前缀、参考文件与 Apifox 项目位于「项目设置」，按项目维护并由迭代与任务继承；Apifox 访问令牌属于全局连接器凭证，在「设置 → 连接器与凭证」统一保存，项目设置只选择具体 Apifox 项目与分支。

启动后配置不再变更；唯一允许追加配置输入的窗口是 Mock 回收阶段。

### 需求澄清：逐条审批、退回重拆、解锁

- Agent 以架构师视角输出结构化任务清单：标题与目标、类型、范围 / 非目标、说明、验证点、预估工时、是否需要设计、基础提示词、建议依赖。
- 主视图只列任务与紧凑摘要；**详情、审批、编辑都在抽屉中完成**。
- 每个任务独立处于「待审批 / 已通过 / 已退回」；退回必须填写意见，只把被退回任务交回 Agent 重拆，已通过任务保持锁定；需要改动已通过任务时必须显式「解锁」。
- 全部通过后冻结清单版本与基础提示词，**同时启动页面设计与 API 实现**；没有设计任务或不需要接口时对应阶段自动跳过并记录原因。

### 页面设计 ∥ API 实现（并行门禁）

- 两个阶段各自有独立分支、worktree 与会话，同时运行、互不等待，在阶段同步处汇合；任一方通过 / 重试都不重启另一方。
- **页面设计节点**只保留 Artideck 链接与多行修改说明：用户标注后提交文字说明，Agent 在阶段会话中读取最新工程修改；插件不解析或同步 Artideck 批注。第三方设计链接保留为不可用入口。
- **API 实现节点**展示生成 / 修改的文件列表与未决问题，下方一个多行输入框用于反馈重跑；API 来源存在冲突或缺失时进入等待补充，不猜造接口。
- API 阶段采用**证据门禁**：Agent 声明「完成」不算完成，Runner 核对 worktree 中的真实文件改动；无改动或只有声明即判失败。

### 阶段同步与任务 worktree

- 页面设计与 API 都通过（或跳过）后，Runner 把两类分支合入开发主分支（冲突由 Agent 在临时集成 worktree 中解决），冻结设计 / API 产物，为每个任务装配只读的最终提示词，并在绑定的开发联调节点创建 `【前端】<任务标题>` 飞书任务（失败不阻塞本地实现，可幂等重试）。
- 每个任务从同步后的开发主分支切出独立分支与 worktree，运行 `trellis-start`；同一任务的重试、验收返工、自检始终复用原 worktree / 分支 / 会话。
- 任务队列由 Runner 串行调度（同一时刻执行一个任务，同一任务不会重复启动）；Agent 永远不直接操作用户主检出。

### 实现验收与本地验证分支

- 全部任务「已实现」后，自动创建或更新本迭代的**本地验证分支**（真实 `refs/heads/verify/...`，不是 worktree、不推送、不自动建汇总 MR）。界面展示分支名、基线、最新提交与可复制的 `git switch <分支>` 命令。
- 验收抽屉展示验证点、设计稿、API 变化、改动文件 / 提交摘要与飞书任务链接；用原生 radio 语义选择「验证通过 / 验证不通过」，不通过必须填写反馈。
- 不通过的任务携带反馈回到原 worktree / 会话返工，完成后更新同一条验证分支并回到待验收；其余已通过任务保持通过，全部通过后进入「自检与合入」。

### 自检与合入（手动触发）

- 所有任务验收通过后**不会自动开始自检**：在「自检与合入」节点逐个或批量手动触发。
- 任务级提示词在自检设置抽屉中编辑，留空继承项目 / 全局；开始自检时快照最终生效提示词与来源。
- 每轮先由独立评审提示词只评不改；不通过时由 Agent 在同一 worktree / 会话中按 findings 修复后重检，直到通过或达到最大轮次；通过后运行 `trellis-finish-work` 归档，Runner 校验回执与提交。
- 全部任务完成后把改动（含 Trellis 任务文件）合并回开发主分支；若自检声明 `behaviorChanged`，受影响任务退回验收复验，而不是静默带入提测。

### 可选 Mock 回收

- 位于自检合入之后、提测之前，始终可跳过；界面只保留两个动作：
  - **直接修改前缀**：Agent 在回收 worktree 中把 Mock 前缀切换为真实前缀（默认 `/api/`），合并回开发主分支。
  - **配置 API 文档**：在弹窗中选择新的来源 / 文档，Agent 按真实资料重跑 API 实现并同步修改类型、统一函数与调用点，展示修改文件与校验证据。
- 完成后等待用户审批差异，或跳过；结果写入日志与 MR / PR 描述。

### 提交 MR / PR

- 从开发主分支向目标分支创建 MR（云效）或 PR（GitHub）；提交前检查开发主分支工作区干净、正常推送成功（不强推）、平台与目标分支可用。
- 标题包含需求标识与标题，描述汇总需求、PRD、任务、验收、回收状态与验证证据。
- GitHub 会先查找同源同目标的打开 PR 并复用；MR / PR 创建成功后再次点击不会重复创建，提交失败则保留本地代码与门禁结果并可重试。**不自动合并、不自动部署、不自动流转飞书状态。**

### 阶段强提醒

- 设置中只有一个全局开关「每个阶段的强提醒」（默认开启），开启后所有项目、所有需求、每个阶段到达完成 / 等待人工 / 阻塞 / 提测节点时各提醒一次。
- 应用内提醒中心 + 强提醒 toast 始终记录并去重；桌面通知通过宿主通知服务尽力发送（失败只记日志，不阻塞流程）。点击提醒直达对应迭代与流程节点。

### 六个内置技能与上传覆盖

- 预置 `story-clarify`、`api-apifox`、`api-yunxiao`、`api-local-md`、`api-feishu-doc`、`api-infer` 六个技能；技能以卡片展示，每张卡片提供图标编辑按钮与「上传覆盖」，编辑或上传都会生成新的覆盖版本（只对之后的新迭代生效）并先预览差异。
- 覆盖版本按迭代冻结：新版本只影响之后创建的迭代，运行中的迭代继续使用启动快照。

### 凭证与健康

- 五个全局连接器：飞书项目、飞书云文档、Apifox MCP、云效 Codeup、GitHub；Apifox 访问令牌在全局保存，项目设置只选择 Apifox 项目与分支。
- 连接器与凭证页在连接器网格内展示 **Code Agent 配置指引卡片**；点击「配置指引 →」打开同名弹窗，查看本机 Agent 状态、安装 / 登录步骤与官方文档（弹窗关闭按钮右对齐），不再单列 Agent 设置分区。
- 凭证支持存入 DSH 凭据库（默认）或引用受保护的 JSON 凭据文件；支持从全局 MCP 配置导入飞书 Token；保存后自动验证并展示健康状态。
- 平台 API 校验结果与独立的 `gitPushOk` 字段分开记录（实际推送在提测前校验）；原始密钥不进入 Registry、迭代快照、提示词、日志或 MR 描述。

---

## 快速开始（开发预览）

**环境要求**：Node.js `>= 22.19.0`；pnpm `11.5.1`（`packageManager` 已锁定）。DSH 侧要求 `^0.4.0-rc.1`（`engines.dsh`）。

```bash
pnpm install          # 同时通过 prepare 安装 Git hooks
pnpm dev              # Vite 预览：http://127.0.0.1:4173
pnpm storybook        # Storybook：http://127.0.0.1:6006
pnpm test             # Vitest：tests/host + tests/unit + tests/scripts
pnpm test:coverage    # 覆盖率报告输出到 coverage/
pnpm test:e2e         # Playwright（自动启动 4173 的 Vite 服务）
pnpm build            # build:client + build:storybook
pnpm verify           # gate（format:check + lint + typecheck + test + build）+ test:e2e
pnpm hooks:install    # 手动（重新）安装 pre-commit / commit-msg 钩子
```

`pnpm dev` 不连接 DSH Host，而是用 `MockStoryPilotApi` 与 `fixtures.ts` 的演示数据驱动真实界面；不需要任何凭证。可通过查询参数切换演示状态：

| 参数          | 取值                                                                                                               |
| ------------- | ------------------------------------------------------------------------------------------------------------------ |
| `scenario`    | `clarify`（默认）、`design`、`api`、`parallel`、`implement`、`accept`、`self-check`、`recovery`、`submit`、`empty` |
| `state=empty` | 空工作台（尚未添加项目）                                                                                           |
| `theme`       | `light`、`dark`、`system`                                                                                          |
| `pick`        | 预览环境「选择文件夹」直接返回的绝对路径                                                                           |

页面路由使用 hash：`#/projects`、`#/projects/<id>`、`#/projects/<id>/wizard?step=1..3`、`#/projects/<id>/iterations/<iterationId>/<node>`、`#/settings/<section>`、`#/reminders`。预览页的文件夹选择是 `window.prompt`，真实 DSH 中使用系统目录选择器。

**覆盖率门槛**（`vitest.config.ts`，v8）：lines / statements / functions `95`，branches `90`。统计 `src/**/*.{ts,tsx,js}`，排除类型声明、`*.stories.*`、vendored `src/client/components/liquid-glass/**`、预览引导 `src/client/dev/**`、纯类型契约 `src/client/types.ts` 与演示数据 `src/client/lib/fixtures.ts`。

---

## 安装到 DSH

1. 构建 Client 包：`pnpm install && pnpm build:client`，产出 `dist/client.js`（由 `scripts/build-client.mjs` 用 Vite 构建并包进 `window.__ModuleLoader__.load({ id: <包名>, factory })`，React 由宿主共享）。
2. 安装插件，二选一：
   - 从 npm：`dsh plugin add feishu-story-pilot`；
   - 从本地目录：`dsh plugin add ./feishu-story-pilot`（或绝对路径）。
3. 插件通过 `package.json` 的 `dsh.bundle.patch`（`./cordis.patch.yml`）向 profile 插入配置行；手工配置 profile 时，把 `cordis.patch.yml` 里的 `- insert:` 行合并进 profile 即可。卸载 / 禁用 bundle 时，路由、工具与后台服务随 Cordis effect 一并释放。
4. 重启或刷新 DSH 后，在左侧导航打开「需求领航员」/「Story pilot」；侧边栏尾部会显示等待人工处理的迭代数。

### `cordis.patch.yml` 配置项

| 键                   | 默认值                                        | 说明                                                                                                           |
| -------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `dataDir`            | `D:/dsh-default-workspace/feishu-story-pilot` | 插件数据根目录：`data/registry.json`、`skills/<skillId>/<version>/`、`secrets/`（无 DSH 凭据服务或文件模式时） |
| `concurrency`        | `3`（1–20）                                   | 任务并发上限的配置项；当前 Runner 未读取该值（同一阶段通过单飞键串行），保留用于后续调度                       |
| `selfCheckMaxRounds` | `3`（1–10）                                   | 全局默认最大自检轮次；设置页保存的 `selfCheckMaxRounds` 优先，迭代启动时随基线快照冻结                         |
| `pilotLogDir`        | `.pilot-log`                                  | 项目内日志根目录名；禁止 `..` 与路径分隔符，非法值回退默认                                                     |
| `timezone`           | `Asia/Shanghai`                               | 传给 DSH 会话的 `clientTimeZone`                                                                               |
| `feishuMcpEndpoint`  | `https://project.feishu.cn/mcp_server/v1`     | 飞书项目 MCP 端点                                                                                              |
| `tickIntervalMs`     | `60000`                                       | 运行时配置项；当前实现未使用（无定时调度器）                                                                   |
| `watchHeartbeatMs`   | `15000`                                       | SSE `/watch` 心跳间隔（下限 10ms）                                                                             |

`src/host/config.js` 还接受：`feishuOpenApiBase`（`https://open.feishu.cn/open-apis`）、`apifoxEndpoint`（`https://api.apifox.com`）、`globalMcpServersFile`（`D:/common-ai/global/mcp/servers.json`）、`globalSecretsFile`（`D:/common-ai/local/secrets.json`）、`expectedTrellisVersion`（`0.6.17`）、`retryDelayMs`、`webhookTimeoutMs`、`maxConcurrentRuns`（后三者当前未接入 Runner），以及 `agentCommands`（覆盖 CLI Agent 命令模板，如 `{ claude: { command, args } }`）。部署 / 测试接缝：`worktreesRoot`、`secretFilePathDefault`、`gitExecutable`、`trellisExecutable`、`pythonExecutable`。

**环境变量**（仅用于全局 MCP 导入时解析 token）：`FEISHU_MCP_TOKEN`、`FEISHU_STORY_PILOT_FEISHU_TOKEN`、`FEISHU_STORY_PILOT_TOKEN`，以及 `servers.json` 中的 `${secret:<name>}` / `${env:<name>}` 占位符。

### 插件数据目录

```
D:/dsh-default-workspace/feishu-story-pilot/
├─ data/registry.json            # 项目、迭代、设置、技能覆盖、通知、凭据元数据（不含密钥）
├─ skills/<skillId>/<version>/   # 上传覆盖的技能包（文件 + package.json 清单）
└─ secrets/                      # 无 DSH 凭据服务时的受保护凭据文件（0600）与 storageMode 引用
```

服务启动时加载 Registry、对账中断任务；运行中的阶段 / 任务 / 自检 / Job 统一标记为 `interrupted`，**不会自动重放**，由用户重试或继续。

---

## 使用流程

1. **添加项目**：项目列表 →「添加项目」→ 输入 / 选择本地文件夹 → 查看探测结果（仓库、平台、Trellis、Agent、分支、未提交改动）→ 加入。
2. **绑定飞书与项目默认**：项目列表的整张项目卡片可点击进入项目详情；详情页以带品牌图标、状态点与双栏标签/值的描述卡片展示飞书绑定、默认 Agent、API 前缀、Apifox 项目与自检提示词（Artideck 设计稿 `html/project-settings-card`）；描述卡片只读，不放“修改绑定”或“编辑设置”按钮。顶部「项目设置」打开抽屉，维护飞书绑定（修改 / 配置绑定）、默认 Agent、Mock / 真实前缀、提测目标分支、默认参考文件与项目级自检文件：默认参考文件是多行文本，可手写路径，也可点「选择本地文件」打开系统文件选择器追加（支持多选，仓库内文件保存相对路径），不再提供 Mock 样例。在「Apifox MCP（项目级）」中读取项目列表、选择 Apifox 项目与分支并保存 / 测试；访问令牌在「设置 → 连接器与凭证」全局配置，若未配置可直接跳转过去。飞书绑定抽屉通过下拉选择飞书空间、账号参与的迭代 / 需求与开发联调节点（默认「开发联调」）并保存 / 校验。
3. **新建迭代**：三步向导依次选择需求与 PRD、开发分支与 API、核对项目级继承配置 → 启动后自动进入「需求澄清」。
4. **需求澄清**：等待 Agent 生成任务；点击任务在抽屉中查看 / 编辑 / 通过 / 退回；全部通过后冻结清单，页面设计与 API 同时启动。
5. **页面设计 & API**：在 `页面设计` 节点打开 Artideck 链接、标注后填写修改说明提交，并确认设计；在 `API 实现` 节点查看文件、回答未决问题、提交修改说明重跑。
6. **需求实现**：两边门禁通过后自动同步并启动任务队列；在任务抽屉查看 worktree、分支、会话、最终提示词与运行记录，失败可重试；飞书任务同步失败可单独重试。
7. **实现验收**：所有任务实现后验证分支就绪；复制 `git switch <验证分支>` 本地启动服务，在验收抽屉逐项选择通过 / 不通过并提交；不通过项自动进入返工。
8. **自检与合入**：验收全部通过后，在「自检与合入」节点按任务（或批量）配置任务级自检并手动开始；查看轮次与证据；全部通过后自动运行 `trellis-finish-work` 并合回开发主分支。
9. **Mock 回收**：选择「直接修改前缀」或「配置 API 文档」重跑，查看修改文件与证据后审批，或直接跳过。
10. **完成提测**：核对预检结果，点击创建 MR / PR；成功后打开链接，失败则按原因修复后重试（成功后重复点击不会重复创建）。

**设置**分四节：连接器与凭证、内置技能、全局自检配置（全局自检提示词与最大轮次）、提醒设置（强提醒开关）。内置技能以卡片网格展示，只有图标编辑与「上传覆盖」两个动作。**提醒中心**列出全部通知、未读与已读、全部标为已读，并包含强提醒开关与测试通知按钮。所有页面顶部使用统一面包屑：液态玻璃「需求领航员」胶囊 → `>` → 当前项目或页面。输入框、文本域、下拉框、单选、开关、弹窗与主要按钮统一接入官方 Liquid Glass v4 kit（GlassInput / GlassSelect / GlassButtonGroup / Switch / GlassDialog / GlassLayer，hybrid / liquid 表面）；DSH 解析出的主题会同步到 `<html data-theme>`，让 Dialog / Toast / Select 等玻璃 portal 也跟随深色模式。可点击元素均为 `cursor: pointer`，禁用态为 `not-allowed`。

---

## 配置与凭证

### 五个连接器

| 连接器      | `kind`          | 用途                                                                 |
| ----------- | --------------- | -------------------------------------------------------------------- |
| 飞书项目    | `feishuProject` | 拉取「我参与的需求」、校验工作项、在开发联调节点创建 `【前端】` 任务 |
| 飞书云文档  | `feishuDoc`     | 读取 PRD 与接口文档并生成内容快照（`sha256`）                        |
| Apifox      | `apifox`        | 读取接口定义                                                         |
| 云效 Codeup | `yunxiao`       | 读取云效文件、创建 MR                                                |
| GitHub      | `github`        | 创建 PR、复用打开的 PR                                               |

### 存储与保护

- **DSH 凭据库**（默认）：通过 `ctx.credentials` 写入记录键 `feishu-story-pilot:<kind>`（`{ kind: 'api-key', key }`）；Host 没有凭据服务时退回受保护的本地文件 `<dataDir>/secrets/credentials.json`（尽量 0600）。
- **文件引用**：指定一个已有 JSON 文件（`{ "<kind>": "<secret>" }`，一个文件可放多类），只记住文件路径；文件不复制进项目目录。
- **全局 MCP 导入**：读取 `globalMcpServersFile`（默认 `D:/common-ai/global/mcp/servers.json`）中的 `X-Mcp-Token` / `token` / `env`，用 `FEISHU_MCP_TOKEN` 等环境变量或 `globalSecretsFile` 解析 `${secret:...}` / `${env:...}`，只导入飞书项目 token。
- Registry 只保存 `tail`（后 4 位）、`storageMode`、`filePath`（文件模式）、账号标签、健康状态与最近校验时间。**原始密钥不会出现在 Registry、迭代快照、提示词、`.pilot-log`、日志或 MR / PR 描述中**；日志与错误消息在落盘前统一脱敏。
- 健康状态：`unconfigured`（未配置）、`connected`（已连接）、`auth_failed`（认证失效）、`permission_denied`（权限不足）、`unreachable`（网络不可达）、`unknown`（未验证 / 待确认）。保存凭证后自动验证一次；失败只反映在健康状态与依赖阶段，不删除迭代与日志。
- 云效 / GitHub 的健康检查记录 `apiOk`，并单独保留 `gitPushOk` 字段：**平台 API token 不等于 Git 推送凭据**，当前连接器 `verify` 不填充该字段，实际推送可用性在提交 MR / PR 前由 Runner 执行推送并校验（失败即阻止提交）。Git 操作使用本机 `git` 与常规凭据，Runner 在 Git 调用时设置 `SKIP_SIMPLE_GIT_HOOKS=1`、`HUSKY=0`，避免仓库钩子阻断自动化提交。

---

## 内置技能与上传覆盖

| `skillId`        | 名称                       | 阶段     | 依赖               | 内置版本 |
| ---------------- | -------------------------- | -------- | ------------------ | -------- |
| `story-clarify`  | 需求澄清任务拆分           | 需求澄清 | 飞书文档、项目代码 | 1.3.0    |
| `api-apifox`     | Apifox API 接口实现        | API 实现 | Apifox MCP         | 1.2.0    |
| `api-yunxiao`    | 云效文件 API 接口实现      | API 实现 | 云效               | 1.0.0    |
| `api-local-md`   | 本地 Markdown API 接口实现 | API 实现 | 本地文件快照       | 1.1.0    |
| `api-feishu-doc` | 飞书云文档 API 接口实现    | API 实现 | 飞书云文档         | 1.1.0    |
| `api-infer`      | PRD + 项目代码推导 API     | API 实现 | PRD、项目代码      | 1.0.0    |

**上传包格式**（JSON 文件）：

```json
{
  "skillId": "story-clarify",
  "version": "1.4.0",
  "entry": "entry.md",
  "files": {
    "SKILL.md": "# ...",
    "entry.md": "# ..."
  },
  "scripts": []
}
```

- `skillId` 必须是上表之一，不能新增技能或改绑阶段；`version` 需为语义化版本（如 `1.4.0`、`1.4.0-rc.1`）；`entry` 必须在 `files` 中且非空；`files` 的键是相对路径（禁止绝对路径、`..` 与非法字符），内容为非空字符串；`scripts` 可选，必须是 `files` 中存在的路径。
- 上传后先预览：展示新增 / 修改 / 未变的文件、版本变化、`contentSha256`、可执行脚本与警告；校验失败不会替换当前版本，预览失效需重新选择文件。
- 确认后写入 `<dataDir>/skills/<skillId>/<version>/` 并记录 `package.json` 清单，Registry 的 `skillState[skillId]` 追加历史并把该版本设为当前。**内置版本始终保留**；「恢复内置默认」把当前设为空（保留上传历史），「回退上一覆盖」在至少有两个上传版本时弹回上一版。
- 生效版本在创建迭代时写入 `config.skills` 并冻结，日志记录 `skillId`、`version`、`source`、`sha256`。上传的技能内容会被选定 Agent 执行，确认前请核对来源与脚本。
- `Artideck`、`trellis-start`、`trellis-finish-work` 属于所选 Agent / 项目环境的技能依赖，不在可覆盖清单内；`feishu-story-pilot` 不负责安装 Trellis。

---

## 三级自检

自检提示词按一条显式链解析：**任务级 > 项目级 > 全局自定义 > 内置模板**。

| 级别       | 配置位置                                                                | 说明                                                                        |
| ---------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 任务级     | 「自检与合入」节点的任务自检设置抽屉                                    | 非空即完整覆盖该任务的提示词；留空继承项目 / 全局；编辑时预填当前生效提示词 |
| 项目级     | 项目详情的「项目设置」卡片，写入 `<project>/.story-pilot/self-check.md` | 普通仓库文件：不自动 gitignore、不自动提交；非空时覆盖全局                  |
| 全局自定义 | 设置 → 全局自检配置                                                     | 编辑 / 恢复全局提示词；为空时回退内置模板                                   |
| 内置模板   | `src/host/prompts.js` 中的 `BUILTIN_SELF_CHECK_PROMPT`                  | 只读兜底                                                                    |

- **轮次**：最大轮次在全局设置（1–10，默认 3）与配置 `selfCheckMaxRounds` 中给出，迭代启动时 `clamp` 并冻结到 `config.selfCheck.maxRounds`。
- **快照**：迭代启动时快照项目 / 全局基线与 `promptSha256`；任务开始自检时再快照任务级最终提示词、来源（`task` / `project` / `global` / `builtin`）与摘要，写入任务日志。
- **手动触发**：验收全部通过后只进入「等待」，`startSelfCheck(iterationId, taskId?)` 才启动；不传 `taskId` 时批量启动所有未通过任务。
- **自动修复 + 重检**：每轮评审会话只评不改（`{ passed, findings }`）；不通过时由 Agent 在同一任务 worktree / 会话按 findings 修复并进入下一轮；达到最大轮次仍未通过则保留 `residual`、任务状态 `failed`、阶段阻塞，可在抽屉查看后重试。
- **通过后归档**：运行 `trellis-finish-work`（沿用任务会话），Runner 记录 `finishWork` 状态；失败则本轮不通过并阻塞。
- **`behaviorChanged`**：任一任务在自检中声明行为变化时，受影响任务验收重置为待验收并附反馈，迭代回到验收阶段复验；全部通过后才会合并回开发主分支并进入 Mock 回收。

---

## 架构

### 目录结构

```text
feishu-story-pilot/
├─ index.js                     # Cordis 入口：注册 RPC / SSE 路由、可选工具、释放服务
├─ cordis.patch.yml             # DSH bundle patch：插入插件行与默认配置
├─ package.json                 # dsh.bundle / dsh.client 元数据、脚本、发布文件清单
├─ src/host/                    # Host 半部（纯 ESM，Node 24）
│  ├─ service.js                # StoryPilotService：项目 / 绑定 / 设置 / 凭证 / 技能 / 迭代 / 门禁 / 快照 / RPC
│  ├─ runner.js                 # 异步执行器：澄清 → 设计 ∥ API → 同步 → 实现 → 验收 → 自检 → 回收 → 提测
│  ├─ agent.js                  # AgentDriver：DSH sessionController 与 CLI 回退；result.json 协议
│  ├─ git.js                    # 分支 / worktree / 合并 / 推送 / 验证分支 / 冲突核对
│  ├─ registry.js               # data/registry.json 原子读写、损坏备份、快照事件
│  ├─ skills.js                 # 六个内置技能与上传覆盖 / 回退 / 磁盘回退
│  ├─ self-check.js             # 自检提示词解析与项目文件读写
│  ├─ logstore.js               # .pilot-log 布局、脱敏与 gitignore
│  ├─ notify.js                 # 通知中心、去重、桌面通知 best-effort
│  ├─ prompts.js                # 各阶段 / 任务 / 冲突 / MR 提示词与描述模板
│  ├─ report.js / tools.js      # story_pilot_report / story_pilot_status 工具
│  ├─ rpc.js                    # RPC 方法表、HTTP 信封、SSE watch
│  ├─ config.js / credentials.js / errors.js / trellis.js / remote-url.js
│  ├─ clients/                  # feishu-project、feishu-doc、apifox、codeup、github、http
│  └─ util/                     # ids、jsonfile（原子写）、lock、phase、rrule-lite
├─ src/client/                  # Client 半部（React 19 + TypeScript + Tailwind v4）
│  ├─ App.tsx / dsh-entry.tsx   # 应用壳与 DSH 页面注册（侧边栏入口、未处理徽标）
│  ├─ pages/                    # Projects、ProjectDetail、Wizard、Workbench、Settings、Reminders
│  ├─ pages/workbench/          # Clarify、Design、Api、Implement、Accept、SelfCheck、Recovery、Submit
│  ├─ components/               # ActionButton、AppInput、Drawer、Dialogs、TaskDrawer、FlowBoard 等
│  ├─ components/liquid-glass/  # vendored bilalgursen/liquid-glass（MIT）
│  ├─ state/                    # useReducer 控制器、AppContext
│  ├─ lib/                      # flow 派生、fixtures、mockApi、route、format
│  ├─ styles/                   # artideck-tokens / artideck-app / overrides / story-extra / story-pilot
│  └─ dev/                      # 独立 Vite 预览引导
├─ tests/host|unit|scripts|e2e  # Vitest 与 Playwright
├─ src/client/**/*.stories.tsx  # Storybook（配置见 .storybook/）
├─ scripts/                     # build-client、verify-package、release-verify、changelog、dsh-market 等
└─ .github/workflows/           # test.yml、release.yml
```

`.artideck/` 是本地设计板（Artideck）的挂载 / 副本，已在 `.gitignore` 中忽略；`DESIGN.md` 记录其来源与落地映射。

### Host / Client 契约

- **Host**：`index.js` 创建 `StoryPilotService`，注册 `POST /api/feishu-story-pilot/rpc` 与 `GET /api/feishu-story-pilot/watch`，并尽力注册 `story_pilot_report`、`story_pilot_status` 工具；所有注册都通过 `ctx.effect`，卸载即释放。
- **Client**：`dsh-entry.tsx` 在宿主侧边栏注册「需求领航员」页面与待处理计数徽标；`App.tsx` 根据 hash 路由渲染页面，通过 `StoryPilotApi`（`src/client/types.ts`）调用 Host 或 `MockStoryPilotApi`。
- **RPC**：`POST` 请求体 `{ method, args }`，成功 `{ ok: true, value }`，领域 / 校验错误 `{ ok: false, error: { code, message } }`（HTTP 200）；请求体非法、未知方法、`args` 非数组返回 HTTP 400；响应与日志均不包含堆栈或密钥。
- **SSE**：连接即推送 `snapshot` 帧；每次 Registry 变更再推一帧；新通知额外发送 `notification` 帧；按 `watchHeartbeatMs` 发送 `heartbeat`。连接建立时不回放历史通知。

**RPC 方法**（`src/host/rpc.js` 的 `RPC_METHODS`，与 `src/client/types.ts` 的 `StoryPilotApi` 一一对应）：

| 领域       | 方法                                                                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目与绑定 | `probeProject`、`addProject`、`removeProject`、`updateProjectConfig`、`saveBinding`、`verifyBinding`、`loadMyStories`                                             |
| 迭代与澄清 | `createIteration`、`cancelIteration`、`getIteration`、`startClarify`、`reworkClarify`、`updateTask`、`approveTask`、`rejectTask`、`unlockTask`、`approveAllTasks` |
| 设计与 API | `submitDesignFeedback`、`approveDesign`、`submitApiFeedback`、`answerApiQuestions`                                                                                |
| 实现与验收 | `syncFeishuTasks`、`startImplementation`、`retryTask`、`startAcceptance`、`submitAcceptance`                                                                      |
| 自检       | `saveTaskSelfCheck`、`startSelfCheck`                                                                                                                             |
| 回收与提测 | `recoverySwitchPrefix`、`recoveryConfigureDocs`、`approveRecovery`、`skipRecovery`、`createMr`                                                                    |
| 设置与凭证 | `getSettings`、`setSettings`、`saveCredential`、`clearCredential`、`verifyConnector`、`importGlobalFeishu`、`sendTestNotification`                                |
| 技能       | `previewSkillUpload`、`confirmSkillUpload`、`restoreSkillDefault`、`rollbackSkill`、`readSkill`                                                                   |
| 通知与日志 | `listNotifications`、`markNotificationRead`、`markAllNotificationsRead`、`readLog`                                                                                |

`watchSnapshot` 是契约方法但只通过 `GET /watch` 提供，RPC 调用会返回 `unsupported`。

### 状态机与不变量

三个维度分开：**阶段 `stage`**（流程位置）、**门禁 `gate`**（`pending` / `waiting` / `passed` / `rejected` / `skipped` / `blocked`）、**执行 Job**（`queued` / `running` / `succeeded` / `failed` / `interrupted`）。阶段状态为 `not_started` / `running` / `waiting` / `passed` / `blocked` / `failed` / `skipped` / `interrupted`。

```text
clarify ──► design ─┐
            api ────┴─► sync ──► implement ──► accept ──► self-check ──► integration ──► recovery ──► submit
                （任一通过/跳过；两者都通过后自动同步并启动任务）
```

- `clarify` 全部任务通过 → 设计、API 并行启动；两者均 `passed` / `skipped` 后自动 `sync`（合入开发主分支、冻结提示词、创建飞书任务），随后自动启动任务队列。
- 全部任务 `implemented` → 自动创建 / 更新验证分支，进入 `accept`；全部验收通过 → `self-check`（等待手动触发）。
- 自检通过并归档 → 合并任务分支回开发主分支（`integration` 记录）→ 进入 `recovery`；回收审批或跳过 → `submit`（`createMr`）。
- 自检声明行为变化 → 回到 `accept` 复验；任一阶段失败保留已完成产物与门禁结果，相关阶段标 `failed` / `blocked` 并给出原因，可重试。

不变量（实现遵循）：

1. 身份用稳定 ID：需求按 `workItemId`，任务按本地 `taskId`，MR / PR 按平台 ID；标题只展示。
2. 配置在启动时冻结：Agent、技能版本、自检基线、开发主分支、API 来源 / 模式 / 前缀、参考文件、目标分支；仅 Mock 回收允许追加输入。
3. 任务上下文稳定：返工、自检、重试复用同一 worktree / 分支 / 会话。
4. 阶段产物先固化再向下游传递；下游提示词只引用已通过门禁的产物。
5. 验收对象是最终代码：验证分支是本地真实分支；自检改变可感知行为必须回到验收。
6. 外部副作用不伪造成功：飞书任务、推送、MR / PR 失败不回滚本地代码，但显示失败并支持幂等重试。
7. Agent 只在 Runner 分配的工作区工作；创建分支、合并、推送、创建外部对象与 MR / PR 由 Runner 执行。

### 分支、worktree 与日志命名

`storyKey` 首次为 `<workItemId>`；同一项目同一需求结束后再次开启迭代追加 `-r2`、`-r3`（同时影响迭代 ID、分支、worktree、日志目录）。

| 用途         | 本地分支                                           | worktree（根为 `<项目父目录>/.fsp-worktrees/<项目名>/`）                |
| ------------ | -------------------------------------------------- | ----------------------------------------------------------------------- |
| 页面设计     | `story/<storyKey>/design`                          | `wt-story-<storyKey>-design`                                            |
| API 实现     | `story/<storyKey>/api`                             | `wt-story-<storyKey>-api`                                               |
| 任务实现     | `story/<storyKey>/task-<NN>`（按批准顺序两位补零） | `wt-story-<storyKey>-task-<NN>`                                         |
| Mock 回收    | `story/<storyKey>/recovery`                        | `wt-story-<storyKey>-recovery`                                          |
| 本地验证分支 | `verify/<YYYY-MM-DD>_id_<workItemId>[_r<n>]`       | 不作为验收对象；合并时的临时集成 worktree（`wt-integrate-*`）用完即移除 |
| 集成合并     | 合入目标分支（开发主分支 / 验证分支）              | 临时集成 worktree，完成后移除                                           |

- 复用顺序：已有合法 worktree 且分支一致 → 直接复用；路径缺失但本地分支存在 → `worktree add`；仅远端存在同名分支 → fetch 后恢复；都不存在才从基线新建。身份不一致时停止并提示，不删除重建。
- `.pilot-log/` 目录（自动写入项目 `.gitignore`）：

```text
<project>/.pilot-log/
└─ <YYYY-MM-DD>_id_<workItemId>[_r<n>]/
   ├─ iteration.json
   ├─ stages/<stageKey>/round-<nn>.json     # clarify|design|api|sync|implement|accept|self-check|integration|recovery|submit
   ├─ tasks/task-<nn>/round-<nn>.json
   ├─ artifacts/index.json
   ├─ external.json
   └─ notifications.json
```

- 日志 JSON 记录 `schemaVersion`、阶段 / 任务、轮次、状态、起止时间、会话、分支、worktree、技能引用、证据与错误；写入前脱敏（Authorization、cookie、token、secret、password、api key、Bearer 串）。日志只追加不覆盖；UI 的「运行记录」通过 `readLog` 读取。

### 中断恢复

插件启动时 `Runner.reconcile()` 把运行中的阶段、任务、自检与 Job 标记为 `interrupted`，不自动重放任何动作；已完成的产物、合并结果、飞书任务 ID 与 MR / PR 保留。用户再次触发时优先复用原会话与 worktree，并在推送 / 提测前核对现有外部回执。

### Agent 驱动协议

- **DSH**：`AgentDriver` 通过 Cordis 的 `sessionController`（`create` / `prompt` / `wait` / `cancel`，可选的 `resolveAgent` / `rename` 与 `workingDirectory.set`）驱动会话；会话先按项目路径归属（必要时创建）项目工作区，再把工作目录投影到当前阶段的 worktree，因此澄清、设计、API、实现、自检、冲突处理与回收会话都落在项目工作区下。会话标题形如 `[<workItemId>] <需求标题> · <stageKey>` 或 `... · task-<NN> <标题>`。重试、返工与验收退回复用原会话及原 worktree；任务返工超过 10 次后基于原会话分叉，分叉或原会话不可用时回退新建并重灌上下文。`wait` 超时继续等待；`input-required` 最多重试 5 次后以 `blocked` 安全结束（不自动拒绝）；会话 `idle` 后读取结构化结果。
- **CLI 回退**：`claude` / `codex` 按 `agentCommands` 模板执行（默认 `claude -p {prompt} --permission-mode acceptEdits`、`codex exec {prompt}`），在任务 worktree 中运行，超时 30 分钟；每次先删除旧结果文件，结束后读取同目录结果。
- **结构化结果**：优先由 `story_pilot_report` 工具写入 `ReportStore`（按会话 ID 取回），否则读 worktree 根下的 `.story-pilot/result.json`。字段：`status`（`completed` / `blocked` / `failed`）、`summary`、`data`、`artifacts`、`changedFiles`、`evidence`、`openQuestions`、`behaviorChanged`、`affectedTaskIds`（可选 `reason`、`session_id`）。阶段专属 `data`：澄清 `{ tasks }`、页面设计 `{ designs }`、API `{ files, endpoints, questions }`、任务实现 `{ commits, changedFiles, verification }`、自检评审 `{ passed, findings }`。
- 没有结构化结果一律视为 `failed`；`completed` 也必须通过 Git / 文件事实核对。

---

## 工程化

### 脚本

| 脚本                                                                           | 作用                                                                                  |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `dev` / `dev:preview`                                                          | Vite 预览（127.0.0.1:4173）                                                           |
| `build` / `build:client` / `build:storybook`                                   | 全量构建 / DSH Client 包（`dist/client.js`）/ Storybook 静态站（`storybook-static/`） |
| `preview`                                                                      | `vite preview`（127.0.0.1:4173）                                                      |
| `typecheck` / `lint` / `lint:fix` / `format` / `format:check`                  | `tsc --noEmit` / ESLint / Prettier                                                    |
| `test` / `test:unit` / `test:coverage` / `test:watch`                          | Vitest（含 host、unit、scripts）                                                      |
| `test:e2e`                                                                     | Playwright                                                                            |
| `storybook`                                                                    | Storybook 开发服务（127.0.0.1:6006）                                                  |
| `gate`                                                                         | `format:check && lint && typecheck && test && build:client && build:storybook`        |
| `gate:commit`                                                                  | `lint && typecheck && test:unit`                                                      |
| `commit:check`                                                                 | 校验一条提交信息（`scripts/check-commit-message.mjs`）                                |
| `verify`                                                                       | `gate` 后运行 `test:e2e`                                                              |
| `hooks:install` / `prepare`                                                    | 安装 simple-git-hooks 钩子（linked worktree 自动跳过）                                |
| `pack:verify`                                                                  | `npm pack` 并校验 tarball（`scripts/verify-package.mjs`）                             |
| `release` / `release:rc` / `release:patch` / `release:minor` / `release:major` | bumpp 发布（预检、提交、打 tag、推送）                                                |
| `release:verify`                                                               | 发布预检（tag / 版本 / dist-tag / 工作区）                                            |
| `changelog`                                                                    | 从 Conventional Commits 生成 CHANGELOG / Release notes                                |
| `deps:check` / `deps:update`                                                   | taze 依赖检查 / 升级                                                                  |
| `dsh:market:check` / `dsh:market:submit`                                       | 检查插件是否在 awesome-dsh-plugin 目录 / 提目录 PR                                    |

### Git hooks

- `pre-commit`：`lint-staged`（`*.{ts,tsx,js,mjs,cjs}` 跑 `eslint --fix` + `prettier --write`；`*.{css,json,md,yml,yaml,html}` 跑 `prettier --write`）。
- `commit-msg`：`scripts/check-commit-message.mjs` 校验 `<type>(<scope>): <subject>`（subject 1–50 字；类型含 `feat|fix|docs|style|refactor|perf|test|build|ci|chore|types|wip|release|update|dx|workflow`；支持 `revert:` 前缀）。脚本不强制需求 ID 或 Co-Authored-By，这类要求由仓库 / 工作区提交规范约束。
- `prepare` 会在 `pnpm install` 后自动安装；linked worktree 与主检出共享 hooks，脚本会跳过而不报错。

### 测试布局

- `tests/host/`：Host 行为测试（`agent`、`clients`、`credentials`、`flow`、`flow-failures`、`flow-gates`、`git`、`logstore`、`notify`、`plugin-entry`、`prompts`、`registry`、`remote-url`、`report`、`rpc`、`self-check`、`service`、`service-branches`、`skills` 与 `helpers.js`）。
- `tests/unit/`：Client 逻辑与组件测试（`api`、`app.smoke`、`appearance`、`appReducer`、`clipboard`、`components`、`dialogs`、`directory-picker`、`drawers`、`dsh-entry`、`flow`、`format`、`mockApi`、`pages`、`route`、`workbench`）。
- `tests/scripts/`：发布与打包脚本（`release-scripts`）。
- `tests/e2e/`：Playwright 规格 `projects`、`wizard`、`workbench`、`accept-selfcheck-recovery-submit`、`settings-reminders`、`a11y-and-edge` 与 `helpers.ts`（`playwright.config.ts` 自动启动 4173 的 Vite 服务；CI 用 Chromium，本地 Windows 默认用已安装的 Chrome；默认 `reducedMotion: 'reduce'`，`PW_MOTION=full` 可测正常动效；`PW_CHANNEL` 指定浏览器通道）。
- `src/client/stories/`（及 `src/client/**/*.stories.tsx`）：Storybook 故事，现有 `foundation`、`pages`、`states`、`feedback` 四组；`.storybook/main.ts` 扫描 `../src/client/**/*.stories.tsx`，`preview.tsx` 用 `fsp-root` 包裹并提供 light / dark 主题切换。

### 发布与 CI

- 工作流：`.github/workflows/test.yml`（push / PR 到 `main`，可 `workflow_call`：`unit`、`quality`、`e2e` 三个 job）与 `.github/workflows/release.yml`（push tag `v*`：`test` → `preflight` → `pack` → `publish-npm` → `verify-dsh-install` / `release-notes` / `dsh-market`）。
- 发版步骤、tag 与 dist-tag 策略、npm 包内容与人工检查清单见 [RELEASE.zh-CN.md](RELEASE.zh-CN.md)。

---

## 已知边界 / 不做

- 第三方设计链接只保留入口占位（「即将支持」），不读取、不导入、不解析、不保存。
- 不自动合并 MR / PR、不自动部署、不自动流转飞书需求 / 任务状态；不提供定时触发、无人值守全自动提测。
- 真实连接器 API 依赖有效凭证与权限；不同租户可能需调整端点（`feishuMcpEndpoint`、`feishuOpenApiBase`、`apifoxEndpoint`）或申请对应权限范围。
- 飞书任务创建依赖绑定的开发联调节点；失败不阻塞本地实现，需手动重试。
- 桌面系统通知依赖 DSH 宿主暴露通知通道（`ctx.get('notifications')` / `ctx.get('ui')` / `ctx.notifications`），属于 best-effort；应用内提醒中心与强提醒 toast 始终记录，桌面通道不可用不影响流程。
- CLI Agent（Claude Code / Codex）需要本机安装并可执行对应命令；结构化结果必须写入 `.story-pilot/result.json`。DSH 会话模式需要宿主提供 `sessionController`。
- 需求澄清、设计、API、任务提示词依赖所选 Agent 遵守 `story_pilot_report` / `.story-pilot/result.json` 协议；未回传结果按失败处理。
- `feishu-story-pilot` 不安装或修复 Trellis；项目缺少 `.trellis` / 所需技能时无法启动迭代。
- 配置项 `concurrency`、`maxConcurrentRuns`、`tickIntervalMs` 目前只是归一化保存，Runner 未接入并发队列与定时调度。
- 首版一个项目绑定一个飞书空间与账号、一条需求一个主 PRD、一个主 API 来源、一个开发主分支；不支持跨仓库单需求、多 PRD 合并、迭代中途切换 Agent / 分支。

---

## 安全与隐私

- 原始凭据只存在 DSH 凭据库或受保护的本机凭据文件；Registry、迭代快照、提示词、`.pilot-log`、错误消息与 MR / PR 描述只使用 `connectorId`、尾号与状态。
- 连接器分域授权：飞书项目、飞书云文档、Apifox、云效、GitHub 各自独立；连接器只暴露本阶段需要的读取或写入能力。
- 日志与异常统一脱敏；RPC 不返回堆栈；SSE 只推送快照与通知，不包含密钥。
- Git 操作由 Runner 在插件管理的 worktree 中执行，不触碰用户主检出（仅验证分支合入、推送与提交前检查使用开发主分支）；不强制推送、不删除用户分支 / worktree。
- 上传的技能内容会被 Agent 执行，确认前请核对文件、脚本与来源；技能不能读取原始密钥。
- 预览页（`pnpm dev`）使用示例数据；真实数据只在本机 DSH 宿主内流转，不上传到第三方服务（除你配置的连接器与 Git 远端）。

---

## 许可证

[MIT](LICENSE) © baiwusanyu-c

第三方组件：`src/client/components/liquid-glass/**` 源自 [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass)（MIT），复制保留原注释；其余依赖许可证见 `pnpm-lock.yaml` 与各自包元数据。
