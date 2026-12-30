import type { ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import {
  BellRing,
  CircleCheck,
  FolderOpen,
  GitBranch,
  Info,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  X,
} from 'lucide-react';
import { ActionButton } from '@/components/ActionButton';
import { Chip } from '@/components/Chip';
import { EmptyState } from '@/components/EmptyState';
import { SimpleSummary } from '@/components/SimpleSummary';
import { TaskRow } from '@/components/TaskRow';
import {
  ACCEPTANCE_CHIP,
  APPROVAL_CHIP,
  CONNECTOR_STATUS_CHIP,
  EXECUTION_CHIP,
  SELF_CHECK_CHIP,
  type ChipTone,
} from '@/lib/format';

/**
 * `00 基础与组件` — the Artideck-based foundation board: design tokens, typography, buttons,
 * chips, flow-node / task-row states, surfaces and the desktop reminder toast. Static JSX over
 * existing CSS classes (plus the real ActionButton / Chip / TaskRow / SimpleSummary / EmptyState
 * components); it does not mount the App, so the preview frame supplies `.fsp-root`.
 */
const meta: Meta = {
  title: '00 基础与组件',
};

export default meta;
type Story = StoryObj;

/* ------------------------------------------------------------------ tokens */

const SWATCHES: ReadonlyArray<readonly [token: string, label: string]> = [
  ['--dsw-alias-bg-base', 'bg-base'],
  ['--dsw-alias-bg-layer-1', 'bg-layer-1'],
  ['--dsw-alias-bg-layer-2', 'bg-layer-2'],
  ['--dsw-alias-border-l1', 'border-l1'],
  ['--dsw-alias-border-l2', 'border-l2'],
  ['--dsw-alias-brand-primary', 'brand-primary'],
  ['--dsw-alias-label-primary', 'label-primary'],
  ['--dsw-alias-label-secondary', 'label-secondary'],
  ['--dsw-alias-label-caption', 'label-caption'],
  ['--dsw-alias-state-success-primary', 'state-success'],
  ['--dsw-alias-state-warn-primary', 'state-warn'],
  ['--dsw-alias-state-error-primary', 'state-error'],
  ['--dsw-alias-state-idle-primary', 'state-idle'],
  ['--fsp-accent', 'accent'],
  ['--fsp-accent-strong', 'accent-strong'],
  ['--fsp-accent-soft', 'accent-soft'],
  ['--fsp-accent-border', 'accent-border'],
  ['--fsp-success-bg', 'success-bg'],
  ['--fsp-success-border', 'success-border'],
  ['--fsp-warn-bg', 'warn-bg'],
  ['--fsp-warn-border', 'warn-border'],
  ['--fsp-error-bg', 'error-bg'],
  ['--fsp-error-border', 'error-border'],
  ['--fsp-info-bg', 'info-bg'],
  ['--fsp-info-border', 'info-border'],
  ['--fsp-neutral-bg', 'neutral-bg'],
  ['--fsp-brand-bg', 'brand-bg'],
  ['--fsp-brand-border', 'brand-border'],
  ['--fsp-code-bg', 'code-bg'],
  ['--fsp-code-fg', 'code-fg'],
];

const CODE_SAMPLE = [
  "import { mockUrl } from './config';",
  '',
  'export function fetchCommodityList(params: CommodityListParams) {',
  "  return request(mockUrl('/commodity/list'), { method: 'GET', params });",
  '}',
].join('\n');

/* ------------------------------------------------------------------ shell helpers */

function BoardShell({
  kicker,
  title,
  description,
  children,
}: {
  kicker: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <div className="fsp-scroll">
      <main className="main">
        <div className="content fsp-sb-stack">
          <header className="page-head" style={{ marginBottom: 0 }}>
            <div>
              <div className="tagline">{kicker}</div>
              <h1 className="page-title">{title}</h1>
              <p className="page-sub">{description}</p>
            </div>
            <div className="head-actions">
              <Chip tone="brand" dot>
                Artideck tokens
              </Chip>
              <Chip tone="outline">Theme → Light / Dark</Chip>
            </div>
          </header>
          {children}
        </div>
      </main>
    </div>
  );
}

function PanelTitle({ title, sub, aside }: { title: string; sub?: string; aside?: ReactNode }) {
  return (
    <div className="panel-head">
      <div>
        <div className="panel-title">{title}</div>
        {sub ? <div className="panel-sub">{sub}</div> : null}
      </div>
      {aside}
    </div>
  );
}

function StatusRow({ title, items }: { title: string; items: ReadonlyArray<{ label: string; tone: ChipTone }> }) {
  return (
    <div className="fsp-sb-col">
      <div className="strong">{title}</div>
      <div className="fsp-sb-row">
        {items.map((item, index) => (
          <Chip key={`${item.label}-${index}`} tone={item.tone}>
            {item.label}
          </Chip>
        ))}
      </div>
    </div>
  );
}

function FlowSample({
  state,
  glyph,
  step,
  label,
  meta,
}: {
  state: string;
  glyph: string;
  step: string;
  label: string;
  meta: string;
}) {
  return (
    <div className={`flow-node ${state}`}>
      <div className="fn-top">
        <span className="fn-step" aria-hidden>
          {glyph}
        </span>
        <span>{step}</span>
      </div>
      <div className="fn-label">{label}</div>
      <div className="fn-meta">{meta}</div>
    </div>
  );
}

/* ------------------------------------------------------------------ 1. tokens / type / buttons / chips */

function FoundationBoard() {
  return (
    <BoardShell
      kicker="00 · FOUNDATION"
      title="基础样式板"
      description="Artideck token 与 UI 原语：颜色只引用 CSS 变量，明暗由 data-appearance / data-ds-dark-theme 切换；状态 chip 用平铺语义色，玻璃材质只给可操作控件。"
    >
      <section className="panel">
        <PanelTitle
          title="颜色与设计令牌"
          sub="全部颜色来自 Artideck / DSH 宿主 token；不要在组件里写死色值。"
          aside={<Chip tone="outline">Tokens</Chip>}
        />
        <div className="panel-body">
          <div className="fsp-sb-swatch-grid">
            {SWATCHES.map(([token, label]) => (
              <span key={token} className="fsp-sb-swatch">
                <i style={{ background: `var(${token})` }} aria-hidden />
                <span>
                  <code className="fsp-sb-code">{label}</code>
                  <br />
                  {token}
                </span>
              </span>
            ))}
          </div>
          <p className="fsp-sb-note">
            <code className="fsp-sb-code">--dsw-alias-*</code> 是 DSH 宿主 token；
            <code className="fsp-sb-code">--fsp-*</code> 是插件的语义扩展（强调、成功 / 告警 / 错误 /
            信息、代码块、玻璃表面）。 切换工具栏 Theme 可整体验证 Light / Dark。
          </p>
        </div>
      </section>

      <div className="fsp-sb-grid-2">
        <section className="panel">
          <PanelTitle
            title="排版"
            sub="系统字体 + 等宽代码；标题字重 600–650。"
            aside={<Chip tone="outline">Typography</Chip>}
          />
          <div className="panel-body fsp-sb-col">
            <div className="tagline">03 · 需求澄清</div>
            <div className="page-title">页面标题 · 25px</div>
            <div className="workbench-head">
              <h1>工作台标题 · 23px</h1>
            </div>
            <div className="strong" style={{ fontSize: 17 }}>
              区块标题 · 17px
            </div>
            <div className="strong">小标题 / strong · 13px</div>
            <div>正文 · 13px / 1.5 —— 把一条飞书需求从 PRD 推进到可提测的 MR / PR。</div>
            <div className="caption">说明文字 caption · 11px · 用于补充规则、时间与路径。</div>
            <div className="row wrap">
              <span className="mono-code">packages/panel/src/api/commodity.ts</span>
              <span className="branch-code accent">feature/712374811-product-filter</span>
              <span className="path">{'D:\\chapanda-project\\panda-claw-web'}</span>
            </div>
            <div className="code-block">{CODE_SAMPLE}</div>
            <div className="checklist">
              <div className="check-item">
                <i>1</i>
                <span>check-item：验证点 / 自动执行步骤用序号圆圈。</span>
              </div>
              <div className="check-item">
                <i>2</i>
                <span>序号底色 = accent-soft，文字 = brand-primary。</span>
              </div>
            </div>
          </div>
        </section>

        <section className="panel">
          <PanelTitle
            title="按钮"
            sub="ActionButton 是真实 GlassButton 的语义封装；plain .btn 用于链接式或简单按钮。"
            aside={<Chip tone="outline">Actions</Chip>}
          />
          <div className="panel-body fsp-sb-col">
            <div className="fsp-sb-row">
              <ActionButton tone="primary" size="md" icon={<Play size={15} aria-hidden />}>
                开始需求澄清
              </ActionButton>
              <ActionButton tone="clear" size="md" icon={<FolderOpen size={15} aria-hidden />}>
                打开日志
              </ActionButton>
              <ActionButton tone="danger" size="md" icon={<X size={15} aria-hidden />}>
                取消迭代
              </ActionButton>
            </div>
            <div className="fsp-sb-row">
              <ActionButton tone="primary" size="sm" icon={<Plus size={13} aria-hidden />}>
                新建迭代
              </ActionButton>
              <ActionButton tone="clear" size="sm" icon={<RefreshCw size={13} aria-hidden />}>
                重新获取
              </ActionButton>
              <ActionButton tone="success" size="sm" icon={<ShieldCheck size={13} aria-hidden />}>
                通过并锁定
              </ActionButton>
              <ActionButton tone="clear" size="sm" loading>
                保存中…
              </ActionButton>
              <ActionButton tone="clear" size="sm" disabled>
                禁用态
              </ActionButton>
            </div>
            <div className="fsp-sb-row">
              <button type="button" className="btn btn-sm">
                默认
              </button>
              <button type="button" className="btn btn-primary btn-sm">
                <Plus size={13} aria-hidden /> 主按钮
              </button>
              <button type="button" className="btn btn-soft btn-sm">
                柔和
              </button>
              <button type="button" className="btn btn-ghost btn-sm">
                幽灵
              </button>
              <button type="button" className="btn btn-sm" disabled>
                禁用
              </button>
            </div>
            <p className="fsp-sb-note">
              一行只用一个 size：md = 40px 常规工具栏，sm = 列表内操作，lg = 含选择器的行。loading
              时按钮禁用并显示旋转图标；危险操作用 danger 质感。
            </p>
          </div>
        </section>
      </div>

      <section className="panel">
        <PanelTitle
          title="Chip · 语义色与状态映射"
          sub="状态 chip 是平铺的语义色标签，不使用玻璃材质；label / tone 与流程日志字段一一对应。"
          aside={<Chip tone="outline">7 tones</Chip>}
        />
        <div className="panel-body">
          <div className="fsp-sb-row">
            <Chip tone="green" dot>
              已连接
            </Chip>
            <Chip tone="amber" dot>
              待审批
            </Chip>
            <Chip tone="red">已退回</Chip>
            <Chip tone="blue">实现中</Chip>
            <Chip tone="neutral">未开始</Chip>
            <Chip tone="brand" dot>
              上传覆盖
            </Chip>
            <Chip tone="outline">仅本地</Chip>
          </div>
          <div className="fsp-sb-row mt12">
            <span className="chip chip-green">chip-green</span>
            <span className="chip chip-amber">chip-amber</span>
            <span className="chip chip-red">chip-red</span>
            <span className="chip chip-blue">chip-blue</span>
            <span className="chip chip-neutral">chip-neutral</span>
            <span className="chip chip-brand">chip-brand</span>
            <span className="chip chip-outline">chip-outline</span>
          </div>
          <div className="divider-title mt16">
            <span>状态映射</span>
            <span className="caption">format.ts 中的映射直接驱动 chip 的 label 与 tone</span>
          </div>
          <div className="fsp-sb-grid-2">
            <StatusRow title="任务审批 · APPROVAL_CHIP" items={Object.values(APPROVAL_CHIP)} />
            <StatusRow title="实现执行 · EXECUTION_CHIP" items={Object.values(EXECUTION_CHIP)} />
            <StatusRow title="实现验收 · ACCEPTANCE_CHIP" items={Object.values(ACCEPTANCE_CHIP)} />
            <StatusRow title="自检与合入 · SELF_CHECK_CHIP" items={Object.values(SELF_CHECK_CHIP)} />
            <StatusRow title="连接器 · CONNECTOR_STATUS_CHIP" items={Object.values(CONNECTOR_STATUS_CHIP)} />
            <div className="fsp-sb-col">
              <div className="strong">带图标 / 计数的 chip</div>
              <div className="fsp-sb-row">
                <Chip tone="outline">
                  <GitBranch size={11} aria-hidden /> main
                </Chip>
                <Chip tone="brand">
                  <Sparkles size={11} aria-hidden /> 需求澄清
                </Chip>
                <Chip tone="neutral" className="chip-count">
                  4
                </Chip>
              </div>
            </div>
          </div>
        </div>
      </section>
    </BoardShell>
  );
}

/* ------------------------------------------------------------------ 2. flow nodes & task rows */

function FlowAndRowsBoard() {
  return (
    <BoardShell
      kicker="00 · FLOW & ROWS"
      title="流程节点与任务行状态"
      description="顶部流程图节点的 6 种视觉状态与任务行（TaskRow）的常见状态；节点只是导航，不改变流程状态。"
    >
      <section className="panel">
        <PanelTitle
          title="流程图节点 · .flow-node"
          sub="visual：done / active / waiting / running / blocked / future / skipped"
          aside={<Chip tone="outline">FlowBoard</Chip>}
        />
        <div className="panel-body">
          <div className="fsp-sb-row" style={{ alignItems: 'stretch', gap: 10 }}>
            <FlowSample state="is-done" glyph="✓" step="1" label="已完成" meta="已通过" />
            <FlowSample state="is-waiting" glyph="!" step="2A" label="等待人工" meta="3 项待审批" />
            <FlowSample state="is-running" glyph="…" step="2B" label="运行中" meta="8/12 接口" />
            <FlowSample state="is-blocked" glyph="!" step="3" label="已阻塞" meta="2 个问题待补充" />
            <FlowSample state="is-future" glyph="4" step="4" label="未开始" meta="等待汇合" />
            <FlowSample state="is-skipped" glyph="–" step="6" label="已跳过" meta="无需该阶段" />
            <FlowSample state="is-done is-active" glyph="✓" step="5" label="当前步骤" meta="4/4" />
          </div>
          <p className="fsp-sb-note">
            done = 绿边 + ✓；waiting / blocked = 告警 / 错误底色；running = 信息蓝；future / skipped =
            虚线降透明；active = 强调边 + 上浮 + 步骤徽标实心。
          </p>
        </div>
      </section>

      <section className="panel">
        <PanelTitle
          title="任务行 · TaskRow"
          sub="行内操作是独立文字按钮；标题是键盘可达的打开入口；选中态左缘 3px 强调条。"
          aside={<Chip tone="outline">TaskRow</Chip>}
        />
        <div className="task-list">
          <TaskRow
            orb="2"
            orbTone="wait"
            title={
              <>
                <span className="task-id">T-02</span>
                <span>商品列表筛选与分页</span>
              </>
            }
            chips={
              <>
                <Chip tone="amber">待审批</Chip>
                <Chip tone="brand">需设计</Chip>
              </>
            }
            description="筛选、分页、URL 同步与空态 · 2.5h · 页面 / 业务逻辑 / 集成 · 依赖 T-04"
            actions={
              <>
                <button type="button" className="quiet-link is-primary fsp-plain-btn">
                  审批
                </button>
                <button type="button" className="quiet-link fsp-plain-btn">
                  查看
                </button>
                <button type="button" className="quiet-link fsp-plain-btn">
                  修改
                </button>
              </>
            }
          />
          <TaskRow
            orb="3"
            orbTone="wait"
            selected
            title={
              <>
                <span className="task-id">T-03</span>
                <span>SKU 规格弹窗状态联动</span>
              </>
            }
            chips={
              <>
                <Chip tone="amber">待审批</Chip>
                <Chip tone="blue">已解锁</Chip>
                <Chip tone="brand">需设计</Chip>
              </>
            }
            description="选中态：左侧 3px 强调条 + 浅品牌底；仍可正常操作。"
            actions={
              <>
                <button type="button" className="quiet-link is-primary fsp-plain-btn">
                  审批
                </button>
                <button type="button" className="quiet-link fsp-plain-btn">
                  查看
                </button>
              </>
            }
          />
          <TaskRow
            orb="✓"
            orbTone="done"
            title={
              <>
                <span className="task-id">T-01</span>
                <span>页面骨架与路由接入</span>
              </>
            }
            chips={<Chip tone="green">已通过</Chip>}
            description="审批通过后任务规格锁定；解锁后才能继续修改并重新审批。"
            actions={
              <>
                <button type="button" className="quiet-link fsp-plain-btn">
                  查看
                </button>
                <button type="button" className="quiet-link fsp-plain-btn">
                  解锁
                </button>
              </>
            }
          />
          <TaskRow
            orb="!"
            orbTone="error"
            title={
              <>
                <span className="task-id">T-03</span>
                <span>SKU 规格弹窗状态联动</span>
              </>
            }
            chips={
              <>
                <Chip tone="red">已退回</Chip>
                <Chip tone="red">退回意见：分页类型应复用 PageResult</Chip>
              </>
            }
            description="重新拆解只处理已退回任务；已通过任务保持锁定。"
            actions={
              <button type="button" className="quiet-link is-primary fsp-plain-btn">
                重新拆解
              </button>
            }
          />
          <TaskRow
            orb="✓"
            orbTone="done"
            title={
              <>
                <span className="task-id">T-02</span>
                <span>商品列表筛选与分页</span>
              </>
            }
            chips={
              <>
                <Chip tone="green">已完成</Chip>
                <Chip tone="brand">需设计</Chip>
              </>
            }
            description="story/712374811/task-02 · session #s-04 · 飞书任务 98713 · 2 个提交"
            actions={
              <button type="button" className="quiet-link fsp-plain-btn">
                详情
              </button>
            }
          />
          <TaskRow
            orb="4"
            title={
              <>
                <span className="task-id">T-04</span>
                <span>统一商品 API 类型与函数</span>
              </>
            }
            chips={<Chip tone="neutral">排队中</Chip>}
            description="等待分配 worktree 与会话"
            actions={
              <button type="button" className="quiet-link fsp-plain-btn">
                详情
              </button>
            }
          />
        </div>
      </section>
    </BoardShell>
  );
}

/* ------------------------------------------------------------------ 3. surfaces, table, toast */

function SurfacesBoard() {
  return (
    <BoardShell
      kicker="00 · SURFACES & TOAST"
      title="表面、摘要与提醒弹窗"
      description="面板、摘要条、键值、横幅、差异行、清单、表格与桌面强提醒——数据面板保持平实，玻璃只出现在操作控件与强提醒上。"
    >
      <SimpleSummary
        kicker="任务清单 v2"
        title="4 个任务展示，2 个待你审批"
        description="点击「查看」看详情，点击「修改」进入编辑抽屉；审批通过的任务会锁定。"
        metrics={[
          { value: 4, label: '当前任务' },
          { value: 2, label: '待审批', tone: 'wait' },
          { value: 2, label: '已通过', tone: 'ok' },
        ]}
      />

      <div className="fsp-sb-grid-2">
        <section className="panel">
          <PanelTitle title="键值信息 · .kv-grid / .kv" sub="任务摘要、执行上下文与项目设置里的信息块。" />
          <div className="panel-body">
            <div className="kv-grid">
              <div className="kv">
                <div className="k">目标</div>
                <div className="v">交付可用的商品列表筛选、分页、URL 同步与空态。</div>
              </div>
              <div className="kv">
                <div className="k">预估工时 / 类型</div>
                <div className="v">2.5h · 页面 / 业务逻辑 / 集成</div>
              </div>
              <div className="kv">
                <div className="k">范围</div>
                <div className="v">筛选条件、分页、URL 同步、空态与错误态。</div>
              </div>
              <div className="kv">
                <div className="k">非目标</div>
                <div className="v">不改 SKU 弹窗，不改接口契约定义。</div>
              </div>
            </div>
          </div>
        </section>

        <section className="panel">
          <PanelTitle title="面板与横幅" sub=".panel 承载数据；.banner 用于 info / warn / error / success 反馈。" />
          <div className="panel-body fsp-sb-col">
            <div className="banner">
              <Info size={14} aria-hidden />
              <div>
                <b>启动后第一项动作：需求澄清。</b> 使用选定 Agent 与当前生效技能版本输出结构化任务清单。
              </div>
            </div>
            <div className="banner warn">
              <TriangleAlert size={14} aria-hidden />
              <div>
                <b>还有 2 个任务待审批。</b> 你可以逐条审批，也可以一键通过全部待审批任务。
              </div>
            </div>
            <div className="banner error" role="alert">
              <TriangleAlert size={14} aria-hidden />
              <div>
                <b>当前阻塞：</b>接口文档与旧代码冲突，2 个问题待补充。
              </div>
            </div>
            <div className="banner success">
              <CircleCheck size={14} aria-hidden />
              <div>
                <b>全部任务已完成自检与归档。</b> 改动已合回开发主分支。
              </div>
            </div>
            <div className="subtle-note">
              <ShieldCheck size={13} aria-hidden />{' '}
              subtle-note：原始凭证只存宿主凭据库或外部文件引用，不进入迭代快照与日志。
            </div>
          </div>
        </section>
      </div>

      <div className="fsp-sb-grid-2">
        <section className="panel">
          <PanelTitle title="差异行 · .diff-row" sub="API 生成文件、Mock 回收与技能包差异的通用行。" />
          <div className="panel-body" style={{ paddingTop: 2, paddingBottom: 2 }}>
            <div className="diff-row add">
              <span className="sign" aria-hidden>
                +
              </span>
              <div>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  packages/panel/src/api/commodity.ts
                </b>
                <div className="caption">新增统一接口函数</div>
              </div>
              <span className="quiet-link is-primary">查看</span>
            </div>
            <div className="diff-row mod">
              <span className="sign" aria-hidden>
                M
              </span>
              <div>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  packages/panel/src/api/index.ts
                </b>
                <div className="caption">导出新增接口函数</div>
              </div>
              <span className="quiet-link is-primary">查看</span>
            </div>
            <div className="diff-row del">
              <span className="sign" aria-hidden>
                −
              </span>
              <div>
                <b className="mono" style={{ fontSize: 10.5 }}>
                  packages/panel/src/api/legacy.ts
                </b>
                <div className="caption">删除旧 Mock 适配</div>
              </div>
              <span className="quiet-link">已删除</span>
            </div>
          </div>
        </section>

        <section className="panel">
          <PanelTitle title="检查清单与执行记录" sub=".checklist / .check-item 与 .check-round / .round-num。" />
          <div className="panel-body">
            <div className="checklist">
              <div className="check-item">
                <i>1</i>
                <span>筛选条件同步到 URL，刷新后可恢复</span>
              </div>
              <div className="check-item">
                <i>2</i>
                <span>切换分页不清空筛选，参数与 Mock 一致</span>
              </div>
              <div className="check-item">
                <i>3</i>
                <span>无数据与请求失败显示不同空态</span>
              </div>
            </div>
            <div className="divider-title mt16">
              <span>自检轮次</span>
              <span className="caption">2 / 3 轮</span>
            </div>
            <div className="check-round">
              <div className="round-num warn">1</div>
              <div>
                <div className="strong">自检不通过 → Agent 自动修改</div>
                <div className="task-desc">发现旧请求回填问题，已在当前 worktree 修复。</div>
              </div>
            </div>
            <div className="check-round">
              <div className="round-num">2</div>
              <div>
                <div className="strong">正在重新自检</div>
                <div className="task-desc">检查竞态修复、验证点与移动端滚动。</div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <div className="fsp-sb-grid-2">
        <section className="panel">
          <PanelTitle title="表格 · .history-table" sub="历史列表 / 运行明细的紧凑表格样式。" />
          <div className="panel-body" style={{ padding: 0 }}>
            <table className="history-table">
              <thead>
                <tr>
                  <th style={{ width: '32%' }}>阶段</th>
                  <th style={{ width: '26%' }}>状态</th>
                  <th style={{ width: '20%' }}>轮次</th>
                  <th>时间</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>需求澄清</td>
                  <td className="num-ok">已通过</td>
                  <td className="t-nums">
                    <b>2</b> 轮
                  </td>
                  <td className="t-time">12-29 10:52</td>
                </tr>
                <tr>
                  <td>API 实现</td>
                  <td>运行中</td>
                  <td className="t-nums">
                    <b>1</b> 轮
                  </td>
                  <td className="t-time">12-29 11:08</td>
                </tr>
                <tr>
                  <td>实现验收</td>
                  <td className="num-bad">2 个待验收</td>
                  <td className="t-nums">
                    <b>1</b> 轮
                  </td>
                  <td className="t-time">12-29 12:58</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel">
          <PanelTitle title="空态 · EmptyState" sub="无项目 / 无提醒 / 找不到迭代时使用同一套空态。" />
          <div className="panel-body">
            <EmptyState
              icon={<BellRing size={20} aria-hidden />}
              title="还没有提醒记录"
              description="阶段到达完成 / 等待人工 / 阻塞 / 提测节点时会在这里留下记录，并触发一次桌面强提醒。"
            />
          </div>
        </section>
      </div>

      <section className="panel">
        <PanelTitle
          title="桌面强提醒 · .strong-toast"
          sub="左下角玻璃通知窗；每轮次 1 次，点击直达对应流程节点。"
          aside={
            <Chip tone="brand" dot>
              waiting · 等待人工
            </Chip>
          }
        />
        <div className="panel-body">
          <div className="fsp-sb-grid-2">
            <div
              style={{
                position: 'relative',
                minHeight: 318,
                borderRadius: 16,
                border: '1px dashed var(--dsw-alias-border-l2)',
                background: 'var(--dsw-alias-bg-layer-2)',
                overflow: 'hidden',
              }}
            >
              <aside className="strong-toast" role="note" aria-label="强提醒弹窗样式示例">
                <div className="toast-head">
                  <div className="toast-logo">
                    <Sparkles size={14} aria-hidden />
                  </div>
                  <div className="toast-app">需求领航员</div>
                  <span className="toast-time">1 分钟前</span>
                  <button type="button" className="btn ghost btn-xs right" aria-label="关闭提醒">
                    <X size={13} aria-hidden />
                  </button>
                </div>
                <div className="toast-title">页面设计已完成，等待你审批</div>
                <div className="toast-body">
                  panda-claw-web · #712374811 商品筛选与 SKU 弹窗 · 3 个 Artideck 设计
                  <br />
                  点击回到对应流程节点。
                </div>
                <div className="toast-actions">
                  <ActionButton tone="primary" size="sm">
                    查看设计
                  </ActionButton>
                  <ActionButton tone="clear" size="sm">
                    稍后处理
                  </ActionButton>
                </div>
              </aside>
            </div>
            <div className="fsp-sb-col">
              <p className="fsp-sb-note">
                强提醒固定出现在桌面左下角（position: absolute; left/bottom: 20px; width:
                374px），带玻璃折射、品牌色左缘与两枚操作：主操作直达节点，次操作稍后处理并标为已读。
              </p>
              <div className="fsp-sb-row">
                <Chip tone="amber">每轮次 1 次</Chip>
                <Chip tone="neutral">不抢焦点</Chip>
                <Chip tone="brand">点击直达节点</Chip>
              </div>
              <p className="fsp-sb-note">
                App.tsx 的 ReminderToast 读取 snapshot notifications 的 notification 帧；关闭后同一 round
                不再重复弹，但通知中心仍保留待办。
              </p>
            </div>
          </div>
        </div>
      </section>
    </BoardShell>
  );
}

/* ------------------------------------------------------------------ stories */

export const Foundation: Story = {
  name: '基础样式板 · 颜色 / 排版 / 按钮 / chip 与状态',
  render: () => <FoundationBoard />,
};

export const FlowAndRows: Story = {
  name: '流程节点与任务行状态',
  render: () => <FlowAndRowsBoard />,
};

export const Surfaces: Story = {
  name: '表面 · 摘要 / 横幅 / 差异行 / 表格 / 提醒弹窗',
  render: () => <SurfacesBoard />,
};
