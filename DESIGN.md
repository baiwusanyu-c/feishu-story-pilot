# 设计系统与界面说明 · feishu-story-pilot

本文记录 `feishu-story-pilot`（需求领航员）已落地界面的视觉来源、token、组件、页面清单、状态与可访问性约定，以及设计稿到代码的映射。所有数值与类名以 `src/client/**` 当前实现为准；新增界面请沿用这里的结构与 token，而不是另起一套视觉。

---

## 1. 来源与落地方式

| 来源                                                                                                                   | 内容                                                                                                                                                                                                                                                                                                                                                                                                                                           | 落地位置                                                                                                    |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Artideck 设计板 `story-pilot-pages`（`.artideck/artifacts/artboard/story-pilot-pages/pages/`，本地挂载、已 gitignore） | 30 余个页面稿与 `tokens.css`、`story.css`、`story-extra.css`：`projects`、`project-detail`、`wizard-step1/2/4`、`clarify`、`clarify-detail/approve/edit`、`design-view`、`api-view`、`parallel`、`implement`、`implement-drawer`、`accept`、`selfcheck`、`selfcheck-settings`、`selfcheck-drawer`、`recovery`、`recovery-config`、`submit`、`settings`、`settings-skills`、`settings-rules`、`reminder`、`states`、`foundation`、`task-drawer` | `src/client/styles/artideck-app.css`、`artideck-tokens.css`、`story-extra.css`（适配复制）                  |
| 参考插件 `feishu-bug-doctor` 的运行时整合层                                                                            | 作用域 reset、玻璃控件与平实面板之间的对齐、弹窗 / 抽屉 / 过渡                                                                                                                                                                                                                                                                                                                                                                                 | `src/client/styles/overrides.css`（`fbd-` 前缀统一改为 `fsp-`，无 `fbd-` 残留）                             |
| 参考插件 tokens                                                                                                        | 语义 token 命名与取值                                                                                                                                                                                                                                                                                                                                                                                                                          | `src/client/styles/design-tokens.css`（参考副本，当前未被 `styles.css` 导入）                               |
| Liquid Glass v4.0.7（MIT；bilalgursen/liquid-glass + moerat/unzoid 等）                                                | GlassButton、GlassInput、GlassSelect、GlassTabs、GlassButtonGroup、GlassDialog、Switch、GlassToaster、混合/磨砂/液态玻璃表面与 WebGL 渲染                                                                                                                                                                                                                                                                                                      | `src/client/components/liquid-glass/**`（vendored；保留原注释与版权声明）                                   |
| 本项目自研                                                                                                             | 页面骨架、流程导航、抽屉 / 弹窗逻辑、工作台节点视图                                                                                                                                                                                                                                                                                                                                                                                            | `src/client/pages/**`、`src/client/components/**` 非 liquid-glass 文件、`src/client/styles/story-pilot.css` |

**主入口** `src/client/styles/styles.css` 的导入顺序（顺序有语义）：

```css
@layer theme, base, components, utilities;
@import 'tailwindcss/theme.css' layer(theme);
@import 'tailwindcss/utilities.css' layer(utilities); /* 不引入 Tailwind preflight，避免污染宿主页面 */
@import './artideck-tokens.css'; /* 宿主别名 + --fsp-* 语义 token，限定在 .fsp-root */
@import './artideck-app.css'; /* 设计板页面骨架与平实面板 */
@import './overrides.css'; /* 作用域 reset 与玻璃控件适配 */
@import './story-extra.css'; /* 设计板补充版式 */
@import './story-pilot.css'; /* 本项目交互补充 */
```

- `story.css`、`design-tokens.css` 是同目录下保留的设计参考副本，**没有**被 `styles.css` 引用；真正生效的是上表文件名。
- 所有页面样式限定在 `.fsp-root` / `.fsp-scope` 或玻璃弹层属性下，不污染 DSH 宿主；`appearance.tsx` 的 `syncDocumentTheme` 把 DSH 解析出的 scheme 同步为 `<html data-theme>` / `[data-appearance]`，`@custom-variant dark` 同时识别 `body[data-ds-dark-theme]`、`[data-theme='dark']` 与 `[data-appearance='dark']`，玻璃 portal（Dialog/Toast/Select）也跟随深色。
- 设计板与代码的主要差异：设计稿名为 `story.css`，落地时拆为 `artideck-app.css`（应用骨架）+ `tokens.css` → `artideck-tokens.css`（token），并新增 `story-pilot.css` 补齐按钮化节点、焦点环与状态样式。

---

## 2. 设计原则

1. **玻璃只做控件**：按钮、输入、Select、Switch、Dialog、Toast 等交互控件使用 Liquid Glass；页面骨架、项目卡、任务行、面板、时间线、日志正文与设置表单保持平实表面。不做整页水晶风，不把玻璃 Card 当通用容器。
2. **状态用平实的语义 chip**：等待人工、运行中、阻塞、已通过、已跳过等一律用 `Chip`（语义色 + 文本，部分带图标 / 圆点），不用玻璃，文字优先于颜色。
3. **克制动效**：不做弹跳；沿用 liquid-glass 自带 spring 与 CSS fallback；尊重 `prefers-reduced-motion`；WebGL2 不可用时控件退化为平实毛玻璃面板。
4. **抽屉优先**：任务详情 / 审批 / 编辑、实现详情、验收、自检设置 / 进度都在右侧抽屉或弹窗中完成；主视图只保留摘要、列表与主要动作。
5. **流程导航即页面导航**：顶部流程图是主视图入口，点击节点只切换视图并写入 hash，不改变业务状态、不触发动作。
6. **信息密度适中**：页面内容最大宽度 1120px，13px 基准字号；标题 / 说明 / caption 层级清晰，不靠大留白撑版。
7. **状态完备**：空态、加载、运行中、阻塞、失败、中断、跳过、成功都有明确文案与视觉；首次进入项目 / 迭代时直接说明当前阶段、下一步和可执行动作。

---

## 3. 颜色与 token

Token 定义在 `src/client/styles/artideck-tokens.css`，分两套：DSH 宿主别名（`--dsw-alias-*`，命名跟随宿主主题）与本插件语义角色（`--fsp-*`）。两组都限定在 `.fsp-root` / `.fsp-scope` 下，light 为默认值，dark 通过 `body[data-ds-dark-theme]`、`.fsp-root[data-appearance='dark']` 等选择器覆盖。

### 3.1 品牌与中性色（节选）

| Token                               | Light     | Dark                   | 用途                                 |
| ----------------------------------- | --------- | ---------------------- | ------------------------------------ |
| `--fsp-accent`                      | `#42b883` | `#42b883`              | 主强调色（Vue 绿），焦点、进度、选中 |
| `--fsp-accent-strong`               | `#1e956b` | `#6fe2b3`              | 强调文字 / 图标                      |
| `--fsp-accent-bright`               | `#76e6b7` | `#96f4ce`              | 高亮渐变                             |
| `--fsp-accent-soft`                 | `#e4f8ef` | `rgba(66,184,131,.16)` | 选中底色                             |
| `--fsp-accent-border`               | `#9de2c4` | `rgba(94,224,174,.48)` | 选中边框                             |
| `--fsp-accent-contrast`             | `#042f21` | `#03281d`              | 强调底上的前景                       |
| `--dsw-alias-brand-primary`         | `#177656` | `#6fe2b3`              | 链接、主品牌文字                     |
| `--dsw-alias-bg-base`               | `#edf7f2` | `#061611`              | 页面基底（冷绿 ambient）             |
| `--dsw-alias-bg-layer-1`            | `#ffffff` | `#0c211a`              | 面板 / 卡片表面                      |
| `--dsw-alias-bg-layer-2`            | `#e7f5ee` | `#113128`              | 次级表面、嵌块                       |
| `--dsw-alias-bg-overlay`            | `#f8fffc` | `#0f281f`              | 浮层表面                             |
| `--dsw-alias-border-l1`             | `#d2e8dd` | `#1c4938`              | 常规分隔 / 边框                      |
| `--dsw-alias-border-l2`             | `#aad1bf` | `#2f6d56`              | 强分隔、hover 边框                   |
| `--dsw-alias-label-primary`         | `#0d271d` | `#f0fff9`              | 正文主色                             |
| `--dsw-alias-label-secondary`       | `#3f6355` | `#b6dacb`              | 次级说明                             |
| `--dsw-alias-label-caption`         | `#688a7c` | `#7fa798`              | 注释、时间、占位                     |
| `--dsw-alias-state-success-primary` | `#07865f` | `#67e6ad`              | 成功图标 / 文本                      |
| `--dsw-alias-state-warn-primary`    | `#ad5b00` | `#ffd166`              | 等待 / 警告                          |
| `--dsw-alias-state-error-primary`   | `#c0354f` | `#ff8fa3`              | 失败 / 阻塞                          |

### 3.2 语义配对（chip / banner 底色与前景，节选）

| 语义    | 前景      | 底色      | 边框      |
| ------- | --------- | --------- | --------- |
| success | `#057a57` | `#e6f9f0` | `#9ee0c1` |
| warn    | `#9d5200` | `#fff7e7` | `#efd08a` |
| error   | `#b4233e` | `#fff0f2` | `#f2bcc5` |
| info    | `#0b6f99` | `#ebf8ff` | `#b5def4` |
| neutral | `#4c685b` | `#eef5f1` | `#d8e7df` |
| brand   | `#177656` | `#e3f8ee` | `#9de2c4` |

深色模式对应 `--fsp-success-bg`、`--fsp-warn-bg`、`--fsp-error-bg`、`--fsp-info-bg`、`--fsp-neutral-bg`、`--fsp-brand-bg` 等半透明底与更亮的前景（如 `--fsp-fg-success: #72e9b6`、`--fsp-fg-error: #ff9aac`）。`Chip` 的 tone 为 `green | amber | red | blue | neutral | outline | brand`，由 `lib/format.ts` 的状态映射选择。

### 3.3 玻璃与阴影（节选）

| Token                      | Light                                                                                              | Dark                                                  | 用途                                                     |
| -------------------------- | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | -------------------------------------------------------- |
| `--fsp-ambient-1/2/3`      | 绿 `rgba(66,184,131,.48)`、青 `rgba(34,201,184,.25)`、蓝紫 `rgba(115,134,255,.22)`                 | 同色系、更高不透明度                                  | 页面底部冷色 ambient 光晕，为 clear glass 提供可折射内容 |
| `--fsp-glass-panel`        | `rgba(255,255,255,.62)`                                                                            | `rgba(15,43,34,.66)`                                  | 玻璃面板                                                 |
| `--fsp-glass-btn`          | `rgba(255,255,255,.48)`                                                                            | `rgba(18,52,40,.62)`                                  | 次级玻璃按钮底                                           |
| `--fsp-glass-btn-border`   | `rgba(255,255,255,.78)`                                                                            | `rgba(121,229,185,.3)`                                | 玻璃按钮描边                                             |
| `--fsp-glass-drawer`       | `rgba(247,255,251,.88)`                                                                            | `rgba(8,27,21,.92)`                                   | 抽屉表面（配合 28px backdrop blur）                      |
| `--fsp-glass-input`        | `rgba(255,255,255,.58)`                                                                            | `rgba(13,42,33,.76)`                                  | 输入底                                                   |
| `--fsp-glass-switch-thumb` | `#ffffff`                                                                                          | `#dffcef`                                             | Switch 滑块                                              |
| `--fsp-focus-ring`         | `0 0 0 3px rgba(66,184,131,.3)`                                                                    | `0 0 0 3px rgba(66,184,131,.34)`                      | 焦点环                                                   |
| `--fsp-shadow`             | `0 20px 52px rgba(24,83,62,.12), 0 2px 4px rgba(10,48,34,.05), inset 0 1px 0 rgba(255,255,255,.9)` | 深色弱化高光                                          | 面板阴影                                                 |
| `--fsp-shadow-pop`         | `0 34px 80px rgba(14,68,49,.25)`                                                                   | `0 28px 72px rgba(0,0,0,.62)`                         | 抽屉 / 弹窗阴影                                          |
| `--fsp-btn-primary-grad`   | `linear-gradient(180deg,#8df0c6 0%,#42b883 50%,#278f68 100%)`                                      | `linear-gradient(180deg,#9bf5d1,#45c08b 55%,#2a956c)` | 主按钮着色材质                                           |
| `--fsp-scrim`              | `rgba(8,34,25,.4)`                                                                                 | `rgba(0,10,7,.68)`                                    | 抽屉 / 弹窗遮罩                                          |

完整的绿色系、状态色、glass 与阴影取值见 `tokens.css` → `artideck-tokens.css` 的 226 行定义；不要在页面里写死十六进制颜色，统一用 `var(--fsp-*)` / `var(--dsw-alias-*)`。

### 3.4 主题切换

- 宿主：`body[data-ds-dark-theme]` 表示深色；`appearance.tsx` 的 `resolveAppearance(preference, systemPrefersDark)` 把 `light` / `dark` / `system` 或未知主题 id 解析为 `light` / `dark`，`useDocumentTheme` / `syncDocumentTheme` 再把结果写到 `<html data-theme>`、`<html data-appearance>` 与 `colorScheme`；Liquid Glass v4 通过 `[data-theme]` 读取深色材质。
- 预览：`src/client/dev/main.tsx` 把 `data-ds-dark-theme` 写到 `<body>`，把 `colorScheme` 写到 `<html>`，偏好持久化在 `localStorage['feishuStoryPilot.appearance']`，可用 `?theme=` 覆盖。
- Storybook：`.storybook/preview.tsx` 写 `html[data-appearance]`、`html[data-theme]`、`body[data-theme]`、`body[data-ds-dark-theme]`，提供 Light / Dark 工具栏切换；所有故事默认包在 `.fsp-root` 中（`parameters.fspRoot = false` 可关闭）。

---

## 4. 字体与排版

| 用途                     | 规则                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| 正文字体                 | `'Segoe UI', 'Microsoft YaHei', 'PingFang SC', system-ui, sans-serif`（`.fsp-root`，13px 基准）                             |
| 等宽                     | `var(--fsp-mono)` = `'Cascadia Code', 'JetBrains Mono', Consolas, 'Courier New', monospace`（任务 ID、分支名、MR 号、日志） |
| 页面标题 `.page-title`   | 25px / 1.25 / 650                                                                                                           |
| 页面副标题 `.page-sub`   | 12.5px，`--dsw-alias-label-secondary`                                                                                       |
| 抽屉标题 `.drawer-title` | 20px / 1.3 / 650，字距 -0.015em                                                                                             |
| 面板标题 `.panel-title`  | 13–14px / 600 级别（随面板头部）                                                                                            |
| 说明 `.caption`          | 11.5px，`--dsw-alias-label-caption`                                                                                         |
| 表格 / 数字              | `font-variant-numeric: tabular-nums`（`.num`、`.mono`）                                                                     |
| Chip                     | 11px / 600，高 21px，圆角 999px（`overrides.css` 覆盖设计板的 6px）                                                         |
| 按钮尺寸                 | `sm` 28px 高 / 12px 字；`md` 32–34px；`lg` 用于向导主操作；`xs` 24px                                                        |

排版保持「紧凑但不拥挤」：主视图以列表 + 摘要为主，说明文字用 caption / secondary，关键状态用 chip，路径 / 分支 / ID 用等宽。

---

## 5. 布局壳

```
.fsp-root（作用域根，宿主页面内）
└─ .fsp-scroll（页面滚动容器；抽屉 / 弹窗打开时加 inert + aria-hidden）
   └─ main.main（padding: 26px 36px 48px）
      └─ .content（max-width: 1120px，左右自动居中）
         ├─ PageHeader（tagline / h1.page-title / 副标题 / meta / 右侧动作）
         ├─ 页面主体（卡片、列表、流程图、节点视图）
         └─ sr-only 路由播报
```

- **没有插件自带的侧边栏**：左侧导航来自 DSH 宿主，插件只在 `sidebar.panellist` 注册入口、在 `sidebar.panellist.trailing` 注册待处理数徽标。设计板中的 `.sb-*` 侧栏样式保留在 `artideck-app.css`，不参与真实页面。
- **页面头部**：`Crumb`（返回上级，末项 `aria-current="page"`）+ `PageHeader`（`data-testid="page-header"`）。
- **工作台**：`PageHeader` 下方的概览条（需求标题、开发主分支、Agent、当前阶段、阻塞原因）+ `FlowBoard`（`data-testid="flow-board"`）+ 当前节点视图（`data-testid="node-view"`）。流程节点是真实 `<button>`，`aria-current="step"`、`aria-label="<节点>：<meta>"`，支持键盘 Tab / Enter。
- **抽屉**：右侧绝对定位，宽 620px（`.drawer`，`drawer-wide`），`role="dialog"`、`aria-modal="true"`、`aria-labelledby`；遮罩按钮可点击关闭；打开时主内容 `inert`。
- **弹窗**：`Modal` 包装官方 `GlassDialog`（`GlassDialogContent` + `GlassCard` 玻璃 pane，`role="dialog"`、`aria-modal="true"`、`aria-labelledby`）；仅保留本项目 `.modal-head/.modal-body/.modal-foot` 槽位与可配宽度（`--fsp-dialog-width`），焦点约束、Esc、焦点归还由 UI SDK 负责。
- **提醒 toast**：固定定位的 `.strong-toast`（`role="alert"`、`aria-live="assertive"`），含应用名、标题、正文、主操作与「稍后处理」；另有 `GlassToaster` 承载普通操作反馈。
- **响应式**：以桌面为主（Playwright 视口 1440×1000）；页面内容在窄屏下靠 `.row.wrap`、网格降列与 `max-width` 收敛；未提供移动端专用布局。

---

## 6. 组件清单

| 组件                          | 文件                                                                                | 实现与约定                                                                                                                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ActionButton`                | `components/ActionButton.tsx`                                                       | 对真实 `GlassButton` 的语义包装：`tone` 取 `primary` / `clear` / `danger` / `success`，决定 `material`（主 / 危险为 `tinted`，其余 `clear`）与背景 / 文字类；`loading` 时禁用并显示旋转图标；不改引擎或 shader                                                      |
| `TextButton`                  | 同上                                                                                | 低强调的行内文字动作（查看 / 修改 / 审批），原生 `<button>`，`muted / brand / danger` 三种色调                                                                                                                                                                      |
| `AppInput`                    | `components/AppInput.tsx`                                                           | 对真实 `GlassInput` 的包装，统一平阴影光学（`APP_INPUT_OPTICS`）并加 `fsp-input` 类                                                                                                                                                                                 |
| `Form` 控件                   | `components/Form.tsx`                                                               | `FormField`、`Input`（`GlassInput`）、`Select`（`GlassSelect` + 原生 select 透明覆盖层）、`Textarea`（`GlassLayer` hybrid 表面）、`RadioRow`（`GlassButtonGroup`，role=radiogroup/radio）、`Toggle`（`Switch`）；清除按钮沿用 kit 的透明 droplet，`clearLabel=清空` |
| `Switch`                      | `components/liquid-glass/controls/Switch.tsx`                                       | vendored 玻璃开关：用于强提醒总开关（设置页与提醒中心）                                                                                                                                                                                                             |
| `Chip`                        | `components/Chip.tsx`                                                               | 平实语义状态标签（见 §3.2），可选前导圆点 / 图标                                                                                                                                                                                                                    |
| `PageHeader` / `Crumb`        | `components/PageHeader.tsx`                                                         | 页头与面包屑；`Crumb` 渲染 `<nav aria-label="面包屑">`                                                                                                                                                                                                              |
| `EmptyState` / `SkeletonPage` | `components/EmptyState.tsx`                                                         | 空态（图标 + 标题 + 说明 + 主操作）与加载骨架；`SkeletonPage` 带 `page-loading`                                                                                                                                                                                     |
| `FlowBoard`                   | `components/FlowBoard.tsx`                                                          | 固定流程图导航：`clarify → design ∥ api → implement → accept → self-check → recovery → submit`；飞书项目式胶囊节点（状态圆点 + 标签）挂在 `GlassLayer` 液态玻璃上，并行分支用实测 SVG 贝塞尔连线分流 / 汇合；节点状态用圆点颜色 + `data-visual` + `aria-label` 表达 |
| `AgentRunProgress`            | `components/AgentRunProgress.tsx`                                                   | 流程导航下方的 Agent 实时进度条：单 Agent 阶段（澄清 / 设计 / API / Mock 回收）用流光不确定进度，任务队列（实现 / 自检）用完成数确定的进度；显示当前任务 / 轮次 / 子阶段、步骤数（DSH 会话）与已用时；无运行时隐藏                                                  |
| `TaskRow`                     | `components/TaskRow.tsx`                                                            | 任务 / 待办 / 验收行：状态 orb、可键盘到达的标题按钮、chips、说明与右侧动作；`data-selected` 标记选中                                                                                                                                                               |
| `SimpleSummary`               | `components/SimpleSummary.tsx`                                                      | 节点视图顶部的扁平摘要：kicker、标题、说明、可选指标（`ok / wait / err / info`）；替代大号玻璃卡                                                                                                                                                                    |
| `Drawer`                      | `components/Drawer.tsx`                                                             | 侧滑抽屉（见 §5），焦点移入、Tab 循环、Esc 关闭、关闭后焦点回到触发元素                                                                                                                                                                                             |
| `Modal` / `GlassDialog`       | `components/Drawer.tsx` + `components/liquid-glass/glass-dialog.tsx`                | 官方 `GlassDialog` 玻璃 pane，保留 `.modal-head/.modal-body/.modal-foot` 槽位与宽度变量；UI SDK 负责 top-layer、inert、焦点约束、Esc 与焦点归还；jsdom 测试仅在 setup 中补 Popover 可见性                                                                           |
| `TaskDrawer`                  | `components/TaskDrawer.tsx`                                                         | 任务抽屉宿主：按 `mode` 渲染 `detail / approve / edit / implement / accept / self-check-settings / self-check-progress`；`data-testid="task-drawer-mode"` 暴露当前模式；验收用 `RadioRow` + 必填反馈                                                                |
| `Dialogs`                     | `components/Dialogs.tsx`                                                            | 添加项目、绑定飞书、凭证、技能上传 / 内容 / 确认、运行日志、回收文档配置、自检设置、确认弹窗等；测试 id 见 §7                                                                                                                                                       |
| 提醒中心条目                  | `pages/RemindersPage.tsx`                                                           | 列表展示标题、正文、时间、未读 / 已读、点击跳转并标记已读；顶部有全部已读与测试通知                                                                                                                                                                                 |
| 技能上传                      | `pages/SettingsPage.tsx`                                                            | 文件选择 → `previewSkillUpload` → 预览（文件、差异、脚本、警告）→ 确认覆盖；支持查看内容、恢复默认、回退上一版                                                                                                                                                      |
| Toast / 强提醒                | `components/liquid-glass/glass-toast.tsx`、`App.tsx`（`ReminderToast`）、`toast.ts` | 普通操作反馈走 `GlassToaster`；阶段强提醒是固定左下角的 `.strong-toast`（`role="alert"`、`aria-live="assertive"`，`data-testid="strong-toast"`），由 SSE `notification` 帧触发，含主操作与「稍后处理」，不抢键盘焦点                                                |
| Recovery 场景卡               | `pages/workbench/RecoveryView.tsx`                                                  | 两张平实场景卡（`recovery-card-prefix` / `recovery-card-docs`），各有一个主操作；结果区（`recovery-results`）列出修改文件与证据，底部审批通过 / 跳过                                                                                                                |

**玻璃 / 平实分界**：`ActionButton`（GlassButton）、`AppInput`（GlassInput）、`Select`（GlassSelect）、`Switch`、`Toggle`、`RadioRow`（GlassButtonGroup）、`GlassDialog`、`GlassToaster`、`Textarea`（GlassLayer）与 `FlowBoard` 的胶囊节点（GlassLayer）是本项目实际挂载的官方 Liquid Glass v4 控件；`card`、`panel`、`task-row`、`project-card`、`table`、`timeline`、`banner`、`chip` 使用平实表面与 token 色。`GlassDialog` 内部由 kit 的 `GlassCard` 承载 pane；工作台顶部摘要条使用 `SimpleSummary` 渐变条，其余阶段内容不套玻璃卡；运行进度条是平实表面加流光进度，不做玻璃容器。

---

## 7. 页面清单与测试锚点

路由解析见 `src/client/lib/route.ts`；页面切换不刷新整页（预览写 hash，DSH 内同步 hash）。

| 页面                          | Hash 路由                                                                      | 主要内容                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 关键 `data-testid`                                                                                                                                                                                                                                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 项目列表（Projects）          | `#/projects`                                                                   | 顶部「待我处理」待办面板；整卡可点击进入详情的项目卡片网格（平台、Trellis、当前分支 / 脏状态、活跃迭代数、待处理数、最近迭代）；空态与添加项目入口                                                                                                                                                                                                                                                                                                                                                 | `pending-panel`、`project-grid`、`add-project-button`                                                                                                                                                                                                                                                                                                                                  |
| 本地项目详情（ProjectDetail） | `#/projects/<id>`                                                              | 项目设置描述卡片（Artideck 设计稿 `html/project-settings-card`：品牌图标 + 双栏标签/值 + 状态点，含飞书绑定、默认 Agent / 提测目标、Mock / 真实前缀、Apifox 项目与状态、默认参考文件、自检提示词），卡片只读：无「修改绑定」与「编辑设置」按钮；「需求与迭代」列表；新建迭代入口；项目设置抽屉（飞书绑定修改 / 配置：空间 / 参与迭代 / 开发联调节点下拉、默认 Agent、前缀、目标分支、默认参考文件多行文本 + 本地文件追加选择、项目级自检；Apifox 项目 / 分支选择与测试，令牌在全局设置）与绑定抽屉 | `project-settings-card`、`project-apifox-section`、`project-apifox-project`、`project-ref-pick`、`project-ref-input`、`project-apifox-load-projects`、`project-apifox-save`、`open-project-settings`、`project-settings-binding`、`save-project-settings`、`project-iterations`、`new-iteration-button`、`binding-space`、`binding-story`、`binding-node`                              |
| 新建迭代向导（Wizard）        | `#/projects/<id>/wizard?step=1..3`                                             | 步骤条 + 当前步骤表单；步骤 1 需求列表与 PRD 链接、步骤 2 开发主分支 / API 来源 / 模式（Agent 与目标分支等项目级配置只读继承）、步骤 3 配置核对与启动；字段级错误与底部上一步 / 下一步 / 启动                                                                                                                                                                                                                                                                                                      | `wizard-prd-input`、`wizard-dev-branch`、`wizard-project-inherited`、`wizard-apifox-summary`、`wizard-api-location`、`wizard-next`、`wizard-back`、`wizard-submit`、`wizard-errors`                                                                                                                                                                                                    |
| 迭代工作台（Workbench）       | `#/projects/<id>/iterations/<id>[/<node>]`                                     | 顶部需求信息条（标题、链接、开发主分支、Agent、阶段、阻塞原因、取消迭代）；`FlowBoard`；有 Agent 运行时在流程下方显示 `AgentRunProgress`；按节点渲染 8 个独立视图；运行记录抽屉                                                                                                                                                                                                                                                                                                                    | `node-view`、`flow-board`、`run-progress`、`back-to-current-stage`、`open-feishu-story`、`cancel-iteration`                                                                                                                                                                                                                                                                            |
| 需求澄清视图（Clarify）       | 节点 `clarify`                                                                 | 摘要 + 待审批计数；任务列表；「开始澄清 / 重新拆解」「全部通过」；任务抽屉中的详情 / 审批 / 编辑 / 解锁                                                                                                                                                                                                                                                                                                                                                                                            | `task-list`、`start-clarify`、`rework-clarify`、`approve-all-tasks`                                                                                                                                                                                                                                                                                                                    |
| 页面设计视图（Design）        | 节点 `design`                                                                  | Artideck 链接按钮、当前设计版本 / 摘要、多行修改说明与提交、确认设计、第三方设计链接占位                                                                                                                                                                                                                                                                                                                                                                                                           | `design-panel`、`open-artideck`、`design-feedback`、`submit-design-feedback`、`approve-design`                                                                                                                                                                                                                                                                                         |
| API 实现视图（Api）           | 节点 `api`                                                                     | 生成 / 修改文件列表（可展开查看）、未决问题与逐条回答、多行修改说明与重跑、空 / 跳过 / 失败提示                                                                                                                                                                                                                                                                                                                                                                                                    | `api-files`、`api-questions`、`submit-api-answers`、`api-feedback`、`submit-api-feedback`                                                                                                                                                                                                                                                                                              |
| 需求实现视图（Implement）     | 节点 `implement`                                                               | 实现进度摘要；任务列表（分支、worktree、会话、提交数、改动文件、飞书任务状态）；重试任务、重试飞书同步、开始 / 继续实现；实现详情抽屉                                                                                                                                                                                                                                                                                                                                                              | `implement-list`、`start-implementation`、`retry-feishu-sync`                                                                                                                                                                                                                                                                                                                          |
| 实现验收视图（Accept）        | 节点 `accept`                                                                  | 验证分支名、基线、最新提交与可复制 `git switch` 命令；验收进度；任务列表；验收抽屉（验证点、设计 / API 摘要、改动文件、通过 / 不通过、必填反馈）                                                                                                                                                                                                                                                                                                                                                   | `start-acceptance`、`copy-switch-command`、`accept-list`、`accept-feedback`、`submit-acceptance`                                                                                                                                                                                                                                                                                       |
| 自检与合入视图（SelfCheck）   | 节点 `self-check`                                                              | 任务列表（未开始 / 自检中 / 已通过，提示词来源）；「批量开始自检」与单任务「开始自检」；任务自检设置抽屉、进度抽屉（轮次、findings、修复文件、残留问题、finish-work 状态）                                                                                                                                                                                                                                                                                                                         | `selfcheck-list`、`start-all-selfcheck`、`selfcheck-prompt`、`save-and-start-selfcheck`、`save-selfcheck-only`                                                                                                                                                                                                                                                                         |
| Mock 回收视图（Recovery）     | 节点 `recovery`                                                                | 两张场景卡（直接修改前缀 / 配置 API 文档）、当前模式与来源摘要、配置弹窗、修改文件与证据、审批通过 / 跳过、已审批 / 已跳过横幅                                                                                                                                                                                                                                                                                                                                                                     | `recovery-card-prefix`、`recovery-switch-prefix`、`recovery-card-docs`、`recovery-configure-docs`、`recovery-results`、`recovery-approve`、`recovery-skip`、`recovery-approved-banner`、`recovery-skipped-banner`                                                                                                                                                                      |
| 完成提测视图（Submit）        | 节点 `submit`                                                                  | 预检结果（工作区、推送、平台 API、目标分支）、源 / 目标分支、创建 MR / PR、成功结果与链接、失败重试、打开运行记录                                                                                                                                                                                                                                                                                                                                                                                  | `create-mr`、`retry-create-mr`、`mr-result`、`open-mr`、`open-submit-log`                                                                                                                                                                                                                                                                                                              |
| 设置（Settings）              | `#/settings/<section>`（`connectors` / `skills` / `self-check` / `reminders`） | 四个分区：连接器与凭证（5 个全局连接器 + Code Agent 配置指引卡片；保存 / 导入全局 / 测试连接 / 健康 chip / 文件路径）、内置技能（六张技能卡片 + 图标编辑按钮 + 绿色上传覆盖；无查看按钮）、全局自检配置（全局自检提示词、最大轮次）、提醒设置（强提醒总开关与跳转提醒中心）                                                                                                                                                                                                                        | `connectors-section`、`connector-agents`、`configure-agent`、`skills-section`、`self-check-section`、`reminder-toggle-section`、`credential-value`、`credential-save`、`credential-import-global`、`skill-upload-input`、`skill-edit-*`（图标按钮，aria-label=编辑）、`skill-upload-*`、`skill-edit-dialog`、`global-selfcheck-prompt`、`save-global-defaults`、`selfcheck-max-rounds` |
| 提醒中心（Reminders）         | `#/reminders`                                                                  | 通知列表（未读 / 已读、时间、阶段 chip、点击跳转对应迭代节点）、全部标为已读、强提醒总开关与测试通知                                                                                                                                                                                                                                                                                                                                                                                               | `notification-center`、`mark-all-read`、`send-test-notification`                                                                                                                                                                                                                                                                                                                       |

**统一界面约定**：所有页面顶部使用「需求领航员」液态玻璃胶囊 → `>` → 当前项目 / 页面的面包屑；输入框、下拉框、单选、开关与主要按钮使用液态玻璃 kit；可点击元素均 `cursor: pointer`，禁用态 `not-allowed`。

**弹窗 / 抽屉测试 id**（`Dialogs.tsx`）：`add-project-dialog`、`binding-dialog`、`credential-dialog`、`confirm-dialog`、`info-dialog`、`log-dialog`、`recovery-config-dialog`、`skill-upload-dialog`、`skill-content-dialog`，以及 `*-overlay`；表单锚点包括 `add-project-path`、`add-project-pick`、`add-project-probe`、`add-project-probe-result`、`add-project-submit`、`binding-project-key`、`binding-node-id`、`binding-save`、`credential-file-path`、`recovery-config-location`、`recovery-config-submit`、`skill-upload-confirm` 等。

**其他应用级锚点**（`App.tsx`）：`story-pilot-app`（带 `data-route-page` / `data-route-node`）、`strong-toast`、`reminder-action`、`reminder-later`、`announcer`、`route-announcer`、`app-busy-count`、`app-project-count`。

---

## 8. 状态与反馈

### 8.1 流程与任务

- **流程节点视觉**（`FlowBoard`）：飞书项目式胶囊（圆点 + 标签，无步骤数字 / glyph）。`done`（绿色实心点）、`waiting`（琥珀点）、`running`（绿色脉冲点）、`blocked`（红色点）、`future`（空心灰点）、`skipped`（空心灰点）、`active`（当前视图：节点外圈绿色光环）；当前节点的 meta 显示在右上角「当前：节点 · meta」，节点本身通过 `aria-label`（节点名 + meta）与 `data-visual` 表达语义。
- **Agent 实时进度（设计已通过并接入）**（`AgentRunProgress`）：依据 Artideck 设计稿 `artboard/agent-progress-design` 落地。运行中的阶段 / 任务队列 / 自检在流程导航下方出现 `run-progress` 条；单 Agent 阶段为不确定流光进度 + 已用时 + 步骤数（DSH 会话每 4s 上报 `steps / cursor / elapsedMs`）；需求实现按 `已实现/总任务` 计算百分比并显示当前任务与步骤；自检按 `已通过/总任务` 计算百分比并显示当前任务轮次与子阶段（准备自检 / 独立评审 / 修复 / trellis-finish-work 归档）。任务行同时显示 `task-live-hint` 的步骤与用时；无运行时整条隐藏。进度条带 `role="progressbar"` 与 `aria-valuenow` / `aria-valuetext`，reduced motion 下关闭流光；并行的设计 / API 并排显示两条。
- **节点级错误重试**（`StageRetryBanner` + `retryStage`）：澄清 / 页面设计 / API / 需求实现 / 实现验收 / 自检与合入 / Mock 回收在 `blocked / failed / interrupted` 时提供「重试本节点」；需求实现在仍有任务 `running / queued / reworking` 时隐藏，实现验收仅在所有任务已实现时显示。服务端按节点分派：澄清重跑当前会话、设计与 API 复用阶段会话、实现重新排队未完成任务并在最近一次同步失败时先重试同步、验收重建 / 刷新验证分支、自检重跑未通过任务、回收重放上次前缀或文档配置（`recovery.lastInput`）。评审 / 验收 / 退回等人工反馈流保持不变；提交节点沿用 `retry-create-mr`。
- **重启续接监控**（`reconcile` + `AgentDriver.attach`）：DSH 重启后先加载持久化的未消费报告（`data/reports.json`），再逐个重连仍处于 `running` 的 DSH 阶段 / 任务 / 自检会话（不发送新提示词），由 DSH session-auto-resume 继续被中断的回合；Runner 在宽限窗口（默认 12s，`resumeGraceMs`）内等待报告并走原有收尾逻辑，随后继续任务队列、自检批次与验证分支。只有无法续接的单元才标记 `interrupted` 并进入节点重试；多个迭代 / 会话各自独立 single-flight，不依赖页面是否停留在工作台。
- **任务审批**：待审批（amber）、已通过（green）、已退回（red）。
- **任务执行**：未开始 / 排队中（neutral）、实现中（blue）、已完成（green）、阻塞（amber）、失败（red）、已中断（amber）、返工中（blue）。
- **验收**：待验收（amber）、已通过（green）、返工中（red / blue）。
- **自检**：未开始（neutral）、自检中（blue）、已通过（green）、未通过（red）、已中断（amber）。
- **连接器**：未配置（neutral）、已连接（green）、认证失效（red）、权限不足（red）、网络不可达（amber）、待验证（neutral）。
- **API 模式**：`mock` / `real` 以 chip 与文案标注；来源用 `apiSourceLabel` 展示。
- **阻塞原因**：`iteration.blockedReason` 在工作台顶部与相关节点以带图标的 banner / 文案展示，不仅靠颜色。

### 8.2 页面级状态

| 状态                | 表现                                                                                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 加载中（无快照）    | `SkeletonPage`（`page-loading`），不显示空白页                                                                                                                                                                        |
| 连接失败（无快照）  | 空态 +「重新连接」；已有快照时显示顶部错误 banner，保留最近快照可继续操作                                                                                                                                             |
| 空数据              | 各页面 `EmptyState` 说明下一步（如无项目、无任务、无通知）                                                                                                                                                            |
| 运行中              | 节点 `running`（脉冲圆点）、`run-progress` 实时进度条（阶段 / 当前任务 / 轮次 / 步骤 / 已用时；重启续接时显示「DSH 重启，正在续接会话监控…」）、按钮 loading、`app-busy-count` 记录进行中的 RPC；长任务可打开运行记录 |
| 等待人工            | 阶段 `waiting`、节点 `waiting`、提醒中心未读、侧边栏待处理徽标                                                                                                                                                        |
| 阻塞 / 失败         | 节点 `blocked` / 失败 chip、错误文案、节点级 `stage-retry`「重试本节点」（任务重试、飞书同步重试、提测重试仍保留）                                                                                                    |
| 已跳过              | 阶段 `skipped`，节点 `skipped`，保留原因（如「任务清单不需要接口实现」）                                                                                                                                              |
| 已中断              | 重启后无法续接的任务 / 自检 / 阶段标 `interrupted`，显示 `stage-retry` 并可重试本节点；能续接的会话保持 `running` 并由后台继续监控                                                                                    |
| 不可用 Agent / 平台 | 向导与设置中用 chip / 提示说明；不支持 MR / PR 的平台在启动前就被拦截                                                                                                                                                 |

---

## 9. 可访问性

- **键盘与焦点**：流程节点、任务标题、折叠面板标题都是原生 `<button>`；`Drawer` 自己管理焦点移入、Tab 循环、Esc 与归还；`Modal` 使用 `GlassDialog`（UI SDK）管理 top-layer 焦点约束、Esc 与归还。背景容器在抽屉 / 弹窗打开时设置 `inert` + `aria-hidden`。
- **语义**：`role="dialog"` + `aria-modal` + `aria-labelledby`；`RadioRow` 基于 `GlassButtonGroup`，外层 `role="radiogroup"`、选项 `role="radio"` + `aria-checked`（验收结果、存储模式），不用菜单替代；面包屑为 `<nav aria-label="面包屑">`，末项 `aria-current="page"`；流程当前节点 `aria-current="step"`；`Chip` 文本即语义，颜色不是唯一信号（另带图标 / 圆点 / 文案）。
- **实时播报**：路由切换通过 `route-announcer`；抽屉 / 弹窗与错误提示使用 `role="alert"` / `aria-live`；强提醒 toast 为 `role="alert"` + `aria-live="assertive"`，可关闭、可跳到对应节点。
- **纯图标按钮**：都提供 `aria-label`（关闭、复制、刷新等）。
- **动效**：`overrides.css`、`story-pilot.css` 与 `flow-progress.css` 中的 `@media (prefers-reduced-motion: reduce)` 规则关闭位移 / 旋转过渡与进度流光；liquid-glass 的扫光按钮在 reduced motion、无 WebGL 或无 View Transitions 时退化为普通按钮；Playwright 默认 `reducedMotion: 'reduce'`，`PW_MOTION=full` 可验证正常动效路径。
- **WebGL 降级**：liquid-glass 组件在无 WebGL2 时使用 CSS fallback（文档化的 `FALLBACK` 类 / 平实面板），不影响布局与操作；引擎对 `dispose` / 页面隐藏有清理。
- **对比度与主题**：文字主 / 次 / caption 三级 token 在 light / dark 两套下都定义；ambient 光晕只作背景，不降低文本对比；`--fsp-focus-ring` 统一焦点可见性。
- **E2E 可测性**：关键交互都有 `data-testid`（见 §7）与稳定的 `data-node` / `data-visual` / `data-mode` 属性；预览暴露 `window.__storyPilotApi` 便于状态断言。

---

## 10. 实现映射速查

| 设计概念                                                       | 代码位置                                                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Artideck token（绿色强调 `#42b883`、light / dark）             | `src/client/styles/artideck-tokens.css`                                                                                                                        |
| 设计板页面骨架 / 面板 / 卡片 / chip / 表格 / 流程样式          | `src/client/styles/artideck-app.css`、`story-extra.css`（来源：`.artideck/.../pages/story.css`、`story-extra.css`）                                            |
| 作用域 reset、玻璃控件对齐、抽屉 / 弹窗、toast、reduced-motion | `src/client/styles/overrides.css`（由参考插件整合层改名 `fbd-` → `fsp-`）                                                                                      |
| 本项目交互补充（按钮化节点、焦点环、状态样式）                 | `src/client/styles/story-pilot.css`                                                                                                                            |
| 主题解析与上下文                                               | `src/client/appearance.tsx`                                                                                                                                    |
| 玻璃控件                                                       | `src/client/components/liquid-glass/**`（vendored，MIT）                                                                                                       |
| 语义控件包装                                                   | `components/ActionButton.tsx`、`components/AppInput.tsx`、`components/Form.tsx`                                                                                |
| 抽屉 / 弹窗 / toast / 流程 / 任务行 / 摘要                     | `components/Drawer.tsx`、`Dialogs.tsx`、`TaskDrawer.tsx`、`FlowBoard.tsx`、`TaskRow.tsx`、`SimpleSummary.tsx`、`Chip.tsx`、`EmptyState.tsx`、`PageHeader.tsx`  |
| 页面                                                           | `pages/ProjectsPage.tsx`、`ProjectDetailPage.tsx`、`WizardPage.tsx`、`WorkbenchPage.tsx`、`SettingsPage.tsx`、`RemindersPage.tsx`、`pages/workbench/*View.tsx` |
| 预览与 Storybook                                               | `src/client/dev/main.tsx`（演示数据）、`.storybook/preview.tsx`（主题 + `fsp-root` 包裹）                                                                      |

**维护约定**

1. 新 token 先进入 `artideck-tokens.css` 并同时补 light / dark；页面与组件只用变量。
2. 新的交互控件优先复用 `ActionButton` / `AppInput` / `Switch` / `Form` 控件；不要再包一层仿玻璃样式，也不要改 vendored 引擎。
3. 新页面沿用 `PageHeader` + `.content`（1120px）+ 平实面板；详情放抽屉；状态用 `Chip` 并补齐文案。
4. 新页面 / 新交互同时补 `data-testid`、键盘可达路径与 Storybook 故事（`.storybook/main.ts` 扫描 `src/client/**/*.stories.tsx`）。
5. 改样式后跑 `pnpm gate`（含 format:check、lint、typecheck、test、build）与 `pnpm test:e2e`；设计板 `.artideck/` 是本地只读参考，不进仓库。
