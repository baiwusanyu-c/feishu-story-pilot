import { useEffect, useState } from 'react';
import {
  Blocks,
  Check,
  CloudUpload,
  Folder,
  GitBranch,
  MessageSquare,
  RefreshCw,
  Sparkles,
  Plus,
  X,
} from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { useApp } from '../state/AppContext';
import { API_MODE_LABELS, API_SOURCE_HINTS, API_SOURCE_LABELS, agentLabel, platformLabel } from '../lib/format';
import type { AgentKind, ApiMode, ApiSourceKind } from '../types';

const STEPS = [
  { step: 1, name: '需求与 PRD', sub: '选择需求并粘贴 PRD' },
  { step: 2, name: 'Agent 与分支', sub: 'Agent / 分支 / 目标' },
  { step: 3, name: 'API 配置', sub: '来源 / 模式 / 前缀' },
  { step: 4, name: '确认并启动', sub: '写入快照' },
] as const;

const SOURCES: Array<{ kind: ApiSourceKind; icon: typeof Blocks }> = [
  { kind: 'apifox', icon: Blocks },
  { kind: 'yunxiao', icon: Folder },
  { kind: 'local-md', icon: CloudUpload },
  { kind: 'feishu-doc', icon: MessageSquare },
  { kind: 'infer', icon: Sparkles },
];

function stepSummary(step: number): { title: string; desc: string } {
  switch (step) {
    case 1:
      return { title: '需求与 PRD', desc: '通过飞书项目接口选择需求，并粘贴飞书云文档链接作为 PRD。' };
    case 2:
      return { title: 'Agent 与分支', desc: '选择本次迭代使用的 Agent、开发主分支与提测目标分支。' };
    case 3:
      return { title: 'API 配置', desc: '选择一个主数据来源、Mock / 真实模式、两个 URL 前缀与参考文件。' };
    default:
      return { title: '确认并启动', desc: '核对本次迭代的有效配置，冻结快照并启动需求澄清。' };
  }
}

export function WizardPage() {
  const { state, actions } = useApp();
  const wizard = state.wizard;
  const project = state.snapshot?.projects.find(
    (p) => p.id === (wizard?.projectId ?? (state.route.page === 'wizard' ? state.route.projectId : '')),
  );
  const [refInput, setRefInput] = useState('');
  const [touched, setTouched] = useState(false);
  const step = wizard?.step ?? 1;
  const busy = Boolean(state.busy['create-iteration']);

  // Load "我参与的需求" once the wizard is on step 1 with a verified binding.
  useEffect(() => {
    if (!wizard || !project) return;
    if (wizard.step !== 1) return;
    if (!project.binding) return;
    if (wizard.stories.length > 0 || wizard.storiesLoading) return;
    void actions.loadMyStories(project.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wizard?.step, project?.id, project?.binding?.connectorId]);

  if (!project || !wizard) {
    return (
      <>
        <Crumb items={[{ label: '全部项目', onClick: () => actions.goProjects() }, { label: '新建迭代' }]} />
        <EmptyState
          icon={<Folder size={20} aria-hidden />}
          title="找不到要启动迭代的项目"
          description="项目可能刚被移除。回到项目列表重新进入即可。"
          action={
            <ActionButton tone="primary" size="sm" onClick={() => actions.goProjects()}>
              回到项目列表
            </ActionButton>
          }
        />
      </>
    );
  }

  const agents = state.snapshot?.settings.agents ?? [];
  const selectedAgent = agents.find((agent) => agent.kind === wizard.agent);
  const summary = stepSummary(step);

  const step1Errors: string[] = [];
  if (!wizard.workItemId) step1Errors.push('请选择一条飞书需求');
  if (!/^https?:\/\//.test(wizard.prdUrl.trim())) step1Errors.push('PRD 需要是飞书云文档链接（https://…）');
  const step2Errors: string[] = [];
  if (!selectedAgent?.available) step2Errors.push('所选 Agent 当前不可用');
  if (!project.branches.includes(wizard.developmentBranch)) step2Errors.push('开发主分支必须是项目中已存在的分支');
  if (!wizard.targetBranch.trim()) step2Errors.push('请填写提测目标分支');
  const step3Errors: string[] = [];
  if (wizard.apiSource !== 'infer' && !wizard.apiLocation.trim()) {
    step3Errors.push(wizard.apiSource === 'apifox' ? '请填写连接器与范围' : '请填写文档链接或文件定位');
  }
  if (!wizard.mockPrefix.startsWith('/')) step3Errors.push('Mock 前缀必须以 / 开头');
  if (!wizard.realPrefix.startsWith('/')) step3Errors.push('真实前缀必须以 / 开头');
  const errors =
    step === 1
      ? step1Errors
      : step === 2
        ? step2Errors
        : step === 3
          ? step3Errors
          : [...step1Errors, ...step2Errors, ...step3Errors];
  const canNext = errors.length === 0;

  const goNext = () => {
    setTouched(true);
    if (!canNext) return;
    setTouched(false);
    actions.goWizardStep(Math.min(4, step + 1));
  };
  const goBack = () => {
    setTouched(false);
    if (step <= 1) actions.cancelWizard();
    else actions.goWizardStep(step - 1);
  };
  const addReference = () => {
    const value = refInput.trim();
    if (!value) return;
    if (wizard.referenceFiles.includes(value)) return;
    actions.patchWizard({ referenceFiles: [...wizard.referenceFiles, value] });
    setRefInput('');
  };

  return (
    <>
      <Crumb
        items={[{ label: project.title, onClick: () => actions.openProject(project.id) }, { label: '新建迭代' }]}
      />
      <PageHeader
        tagline="NEW ITERATION"
        title="新建迭代"
        subtitle="一条飞书需求 = 一个迭代；配置一次，启动后冻结。"
        actions={
          <>
            <Chip tone="brand">步骤 {step} / 4</Chip>
            <ActionButton tone="clear" size="sm" onClick={() => actions.cancelWizard()} data-testid="wizard-cancel">
              取消
            </ActionButton>
          </>
        }
      />

      <div className="simple-summary">
        <div className="ss-main">
          <div className="ss-kicker">当前步骤 · {step} / 4</div>
          <h2>{summary.title}</h2>
          <p>
            {summary.desc}
            {wizard.workItemId ? ` · #${wizard.workItemId} ${wizard.storyTitle}` : ''}
          </p>
        </div>
        <div className="ss-metrics">
          <div className="ss-metric">
            <b>5</b>
            <span>数据来源</span>
          </div>
          <div className="ss-metric">
            <b>{wizard.referenceFiles.length}</b>
            <span>参考文件</span>
          </div>
          <div className="ss-metric ok">
            <b>{canNext ? '通过' : '待补'}</b>
            <span>启动门禁</span>
          </div>
        </div>
      </div>

      <div className="wizard-layout mt14" style={{ gridTemplateColumns: '188px minmax(0,1fr)' }}>
        <nav className="panel wizard-rail" aria-label="新建迭代步骤">
          {STEPS.map((item) => {
            const status = item.step < step ? 'is-done' : item.step === step ? 'is-active' : '';
            return (
              <div
                key={item.step}
                className={`wizard-step ${status}`}
                aria-current={item.step === step ? 'step' : undefined}
              >
                <div className="ws-num">{item.step < step ? '✓' : item.step}</div>
                <div>
                  <div className="ws-name">{item.name}</div>
                  <div className="ws-sub">
                    {item.step === 1
                      ? wizard.workItemId
                        ? `#${wizard.workItemId}`
                        : '待选择'
                      : item.step === 2
                        ? `${agentLabel(wizard.agent)} · ${wizard.developmentBranch || '—'}`
                        : item.step === 3
                          ? `${API_SOURCE_LABELS[wizard.apiSource]} · ${wizard.apiMode === 'mock' ? 'Mock' : '真实'}`
                          : '写入快照'}
                  </div>
                </div>
              </div>
            );
          })}
        </nav>

        <section className="card wizard-form" data-testid={`wizard-step-${step}`}>
          {step === 1 ? (
            <>
              <div className="row between">
                <div>
                  <h2>选择需求与 PRD</h2>
                  <div className="wf-sub">
                    通过飞书项目接口获取当前账号参与的需求，再为本次迭代选择一个飞书云文档 PRD。
                  </div>
                </div>
                <Chip tone={wizard.workItemId ? 'green' : 'neutral'}>{wizard.workItemId ? '已选 1 条' : '待选择'}</Chip>
              </div>

              {!project.binding ? (
                <div className="banner warn mt16" role="alert">
                  <div>
                    <b>还没有绑定飞书项目空间。</b> 需求列表来自项目绑定的飞书账号与开发联调节点。
                    <button
                      type="button"
                      className="quiet-link is-primary mt6 fsp-plain-btn"
                      onClick={() => actions.openBinding(project.id)}
                    >
                      去配置飞书绑定 →
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="divider-title mt16">
                    <span>飞书项目接口 · 我参与的需求</span>
                    <button
                      type="button"
                      className="quiet-link fsp-plain-btn"
                      onClick={() => void actions.loadMyStories(project.id)}
                      disabled={wizard.storiesLoading}
                    >
                      {wizard.storiesLoading ? '获取中…' : '重新获取'}
                    </button>
                  </div>
                  <div className="panel flat" style={{ borderRadius: 12 }}>
                    {wizard.storiesError ? (
                      <div className="task-row compact">
                        <div className="task-main">
                          <div className="task-desc error-text">获取需求列表失败：{wizard.storiesError}</div>
                        </div>
                      </div>
                    ) : wizard.stories.length === 0 ? (
                      <div className="task-row compact">
                        <div className="task-main">
                          <div className="task-desc">
                            {wizard.storiesLoading
                              ? '正在通过飞书项目接口获取“我参与的需求”…'
                              : '暂无需求；点击「重新获取」。'}
                          </div>
                        </div>
                      </div>
                    ) : (
                      wizard.stories.map((story) => {
                        const selected = story.workItemId === wizard.workItemId;
                        return (
                          <button
                            key={story.workItemId}
                            type="button"
                            className={`task-row compact wizard-story fsp-plain-btn${selected ? ' is-selected' : ''}`}
                            data-testid={`wizard-story-${story.workItemId}`}
                            aria-pressed={selected}
                            disabled={Boolean(story.activeIterationId)}
                            title={story.activeIterationId ? '该需求已有未结束的迭代' : undefined}
                            onClick={() => {
                              actions.patchWizard({
                                workItemId: story.workItemId,
                                storyTitle: story.title,
                                storyUrl: story.url,
                              });
                              setTouched(false);
                            }}
                          >
                            <div className={`task-orb${selected ? ' done' : ''}`} aria-hidden>
                              {selected ? '✓' : ''}
                            </div>
                            <div className="task-main">
                              <div className="task-title-line">
                                <span className="task-id">#{story.workItemId}</span>
                                <span className="task-title">{story.title}</span>
                                {story.activeIterationId ? (
                                  <Chip tone="green">已有迭代</Chip>
                                ) : story.alreadyLinked ? (
                                  <Chip tone="neutral">本地：曾关联</Chip>
                                ) : (
                                  <Chip tone="blue">本地：待关联</Chip>
                                )}
                              </div>
                            </div>
                          </button>
                        );
                      })
                    )}
                  </div>
                </>
              )}

              <div className="form-field mt16">
                <label htmlFor="wizard-prd-url">PRD 链接</label>
                <input
                  id="wizard-prd-url"
                  className="fsp-text-input"
                  placeholder="https://chapanda.feishu.cn/docx/…"
                  value={wizard.prdUrl}
                  onChange={(event) => actions.patchWizard({ prdUrl: event.target.value })}
                  data-testid="wizard-prd-input"
                />
                <div className="caption mt6">
                  首版只要求一个主 PRD；链接解析、正文抽取与内容快照由飞书云文档适配器完成，Agent 不直接处理登录态。
                </div>
              </div>
            </>
          ) : null}

          {step === 2 ? (
            <>
              <div className="row between">
                <div>
                  <h2>Agent 与分支</h2>
                  <div className="wf-sub">Code Agent 选定后贯穿整个迭代；首版不支持中途切换。</div>
                </div>
                <Chip tone={step2Errors.length === 0 ? 'green' : 'amber'}>
                  {step2Errors.length === 0 ? '全部可用' : '待补充'}
                </Chip>
              </div>
              <div className="divider-title mt16">
                <span>Code Agent</span>
              </div>
              <div className="split-3">
                {agents.map((agent) => {
                  const selected = agent.kind === wizard.agent;
                  return (
                    <button
                      key={agent.kind}
                      type="button"
                      className={`connector agent-card fsp-plain-btn${selected ? ' is-selected' : ''}`}
                      data-testid={`wizard-agent-${agent.kind}`}
                      aria-pressed={selected}
                      disabled={!agent.available}
                      onClick={() => actions.patchWizard({ agent: agent.kind as AgentKind })}
                    >
                      <h4>
                        <span>{agent.label}</span>
                        {selected ? (
                          <Chip tone="brand">已选择</Chip>
                        ) : agent.available ? (
                          <Chip tone="green">可用</Chip>
                        ) : (
                          <Chip tone="red">不可用</Chip>
                        )}
                      </h4>
                      <p>{agent.available ? (agent.detail ?? `v${agent.version ?? '—'}`) : '本机未探测到该 Agent'}</p>
                    </button>
                  );
                })}
              </div>
              <div className="form-grid">
                <div className="form-field">
                  <label htmlFor="wizard-dev-branch">开发主分支</label>
                  <select
                    id="wizard-dev-branch"
                    className="fsp-select"
                    value={wizard.developmentBranch}
                    onChange={(event) => actions.patchWizard({ developmentBranch: event.target.value })}
                    data-testid="wizard-dev-branch"
                  >
                    {project.branches.map((branch) => (
                      <option key={branch} value={branch}>
                        {branch}
                      </option>
                    ))}
                  </select>
                  <div className="caption mt6">阶段分支、任务 worktree、验证分支与最终 MR / PR 都从这条分支切出。</div>
                </div>
                <div className="form-field">
                  <label htmlFor="wizard-target-branch">提测目标分支</label>
                  <input
                    id="wizard-target-branch"
                    className="fsp-text-input"
                    value={wizard.targetBranch}
                    onChange={(event) => actions.patchWizard({ targetBranch: event.target.value })}
                    data-testid="wizard-target-branch"
                  />
                  <div className="caption mt6">默认 qa，来自项目配置；随迭代冻结。</div>
                </div>
              </div>
              <div className="banner warn mt14">
                <GitBranch size={14} aria-hidden />
                <div>
                  <b>同一项目 + 开发主分支同一时间只允许一个活跃迭代。</b> 远端平台：{platformLabel(project.platform)}
                  {project.dirty ? ' · 当前工作区有未提交改动，插件不会自动 stash / reset。' : ''}
                </div>
              </div>
            </>
          ) : null}

          {step === 3 ? (
            <>
              <div className="row between">
                <div>
                  <h2>API 接口配置</h2>
                  <div className="wf-sub">任务清单批准后，页面设计与 API 实现并行启动。</div>
                </div>
                <Chip tone="brand">步骤 3 / 4</Chip>
              </div>
              <div className="divider-title mt16">
                <span>主数据来源</span>
              </div>
              <div className="source-grid">
                {SOURCES.map(({ kind, icon: Icon }) => {
                  const selected = wizard.apiSource === kind;
                  return (
                    <button
                      key={kind}
                      type="button"
                      className={`source-card fsp-plain-btn${selected ? ' is-on' : ''}`}
                      data-testid={`wizard-source-${kind}`}
                      aria-pressed={selected}
                      onClick={() =>
                        actions.patchWizard({
                          apiSource: kind,
                          apiLocation: kind === 'infer' ? '' : wizard.apiLocation,
                        })
                      }
                    >
                      {selected ? (
                        <span className="sc-check" aria-hidden>
                          <Check size={10} />
                        </span>
                      ) : null}
                      <div className="sc-ico">
                        <Icon size={13} aria-hidden />
                      </div>
                      <div className="sc-name">{API_SOURCE_LABELS[kind]}</div>
                      <div className="sc-sub">{API_SOURCE_HINTS[kind]}</div>
                    </button>
                  );
                })}
              </div>
              <div className="form-grid">
                <div className="form-field">
                  <label htmlFor="wizard-api-location">
                    {wizard.apiSource === 'apifox'
                      ? '连接器与范围'
                      : wizard.apiSource === 'local-md'
                        ? '本地 Markdown 路径'
                        : wizard.apiSource === 'infer'
                          ? '无需额外资料'
                          : '文档链接'}
                  </label>
                  <input
                    id="wizard-api-location"
                    className="fsp-text-input"
                    disabled={wizard.apiSource === 'infer'}
                    placeholder={
                      wizard.apiSource === 'apifox'
                        ? 'Apifox · 商品中心 / 商品 / SKU / 库存'
                        : wizard.apiSource === 'local-md'
                          ? 'docs/api/commodity.md'
                          : wizard.apiSource === 'infer'
                            ? '从 PRD 与项目代码推导'
                            : 'https://…'
                    }
                    value={wizard.apiLocation}
                    onChange={(event) => actions.patchWizard({ apiLocation: event.target.value })}
                    data-testid="wizard-api-location"
                  />
                </div>
                <div className="form-field">
                  <label>模式</label>
                  <div className="segment" role="radiogroup" aria-label="API 模式">
                    {(['mock', 'real'] as ApiMode[]).map((mode) => {
                      const on = wizard.apiMode === mode;
                      return (
                        <button
                          key={mode}
                          type="button"
                          role="radio"
                          aria-checked={on}
                          className={`fsp-plain-btn${on ? ' is-on' : ''}`}
                          data-testid={`wizard-mode-${mode}`}
                          onClick={() => actions.patchWizard({ apiMode: mode })}
                        >
                          {API_MODE_LABELS[mode]}
                        </button>
                      );
                    })}
                  </div>
                  <div className="caption mt6">模式在迭代开始时确定；Mock 回收阶段可以调整。</div>
                </div>
                <div className="form-field">
                  <label htmlFor="wizard-mock-prefix">Mock 前缀</label>
                  <input
                    id="wizard-mock-prefix"
                    className="fsp-text-input"
                    value={wizard.mockPrefix}
                    onChange={(event) => actions.patchWizard({ mockPrefix: event.target.value })}
                    data-testid="wizard-mock-prefix"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="wizard-real-prefix">真实前缀</label>
                  <input
                    id="wizard-real-prefix"
                    className="fsp-text-input"
                    value={wizard.realPrefix}
                    onChange={(event) => actions.patchWizard({ realPrefix: event.target.value })}
                    data-testid="wizard-real-prefix"
                  />
                </div>
              </div>
              <div className="divider-title mt16">
                <span>参考文件</span>
                <span className="caption">只读；用于学习项目现有 API 分层、命名与类型风格</span>
              </div>
              <div className="row">
                <input
                  className="fsp-text-input grow"
                  aria-label="添加参考文件"
                  placeholder="packages/panel/src/api/commodity.ts（回车添加）"
                  value={refInput}
                  onChange={(event) => setRefInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      addReference();
                    }
                  }}
                  data-testid="wizard-ref-input"
                />
                <ActionButton
                  tone="clear"
                  size="sm"
                  icon={<Plus size={13} aria-hidden />}
                  onClick={addReference}
                  data-testid="wizard-ref-add"
                >
                  添加文件
                </ActionButton>
              </div>
              <div className="panel flat mt12" style={{ borderRadius: 12 }}>
                {wizard.referenceFiles.length === 0 ? (
                  <div className="task-row compact">
                    <div className="task-main">
                      <div className="task-desc">还没有参考文件；可以留空，Agent 将只依据 API 来源与项目代码。</div>
                    </div>
                  </div>
                ) : (
                  wizard.referenceFiles.map((file) => (
                    <div key={file} className="diff-row">
                      <span className="sign" aria-hidden>
                        R
                      </span>
                      <div>
                        <b className="mono" style={{ fontSize: 10.5 }}>
                          {file}
                        </b>
                        <div className="caption">只读参考 · 阶段开始时校验存在并记录摘要</div>
                      </div>
                      <div className="row">
                        <Chip tone="green">已校验</Chip>
                        <button
                          type="button"
                          className="quiet-link fsp-plain-btn"
                          aria-label={`移除参考文件 ${file}`}
                          onClick={() =>
                            actions.patchWizard({
                              referenceFiles: wizard.referenceFiles.filter((item) => item !== file),
                            })
                          }
                        >
                          <X size={12} aria-hidden />
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : null}

          {step === 4 ? (
            <>
              <div className="row between">
                <div>
                  <h2>确认并启动</h2>
                  <div className="wf-sub">以下内容会写入不可变快照；启动后只有 Mock 回收阶段允许补充真实接口文档。</div>
                </div>
                <Chip tone={canNext ? 'green' : 'amber'}>{canNext ? '启动门禁通过' : '配置待补齐'}</Chip>
              </div>
              <div className="split-2 mt16">
                <button
                  type="button"
                  className="panel flat fsp-plain-btn wizard-review"
                  style={{ padding: 13, textAlign: 'left' }}
                  onClick={() => actions.goWizardStep(1)}
                >
                  <div className="strong">需求与 PRD</div>
                  <div className="task-desc mt8">
                    #{wizard.workItemId} {wizard.storyTitle}
                  </div>
                  <div className="task-desc mono" style={{ fontSize: 10.5 }}>
                    {wizard.prdUrl}
                  </div>
                </button>
                <button
                  type="button"
                  className="panel flat fsp-plain-btn wizard-review"
                  style={{ padding: 13, textAlign: 'left' }}
                  onClick={() => actions.goWizardStep(2)}
                >
                  <div className="strong">Agent 与分支</div>
                  <div className="task-desc mt8">
                    {agentLabel(wizard.agent)} · {wizard.developmentBranch} · {wizard.targetBranch}
                  </div>
                  <div className="task-desc">提测目标：{platformLabel(project.platform)}</div>
                </button>
                <button
                  type="button"
                  className="panel flat fsp-plain-btn wizard-review"
                  style={{ padding: 13, textAlign: 'left' }}
                  onClick={() => actions.goWizardStep(3)}
                >
                  <div className="strong">API 配置</div>
                  <div className="task-desc mt8">
                    {API_SOURCE_LABELS[wizard.apiSource]} · {wizard.apiLocation || '无需额外资料'}
                  </div>
                  <div className="task-desc mono" style={{ fontSize: 10.5 }}>
                    {wizard.apiMode === 'mock' ? wizard.mockPrefix : wizard.realPrefix} · 参考文件{' '}
                    {wizard.referenceFiles.length} 个
                  </div>
                </button>
                <div className="panel flat" style={{ padding: 13 }}>
                  <div className="strong">生效技能版本</div>
                  <div className="mt8 stack gap8">
                    {(state.snapshot?.settings.skills ?? []).slice(0, 3).map((skill) => (
                      <div key={skill.skillId} className="row between">
                        <span className="caption mono-code">{skill.skillId}</span>
                        <Chip tone={skill.source === 'upload' ? 'brand' : 'neutral'}>
                          v{skill.version} · {skill.source === 'upload' ? '上传覆盖' : '内置默认'}
                        </Chip>
                      </div>
                    ))}
                    {(state.snapshot?.settings.skills ?? []).length > 3 ? (
                      <div className="caption">
                        其余 {(state.snapshot?.settings.skills ?? []).length - 3} 个技能按同样规则冻结。
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>
              <div className="banner mt14">
                <Sparkles size={14} aria-hidden />
                <div>
                  <b>启动后第一项动作：需求澄清。</b> 使用选定 Agent
                  与「需求澄清任务拆分」技能当前生效版本，以架构师视角输出结构化任务清单，随后进入逐条审批。
                </div>
              </div>
              {errors.length > 0 && touched ? (
                <div className="banner error mt12" role="alert">
                  <div>
                    <b>启动门禁未通过：</b>
                    {errors.join('；')}
                  </div>
                </div>
              ) : null}
            </>
          ) : null}

          {touched && errors.length > 0 && step !== 4 ? (
            <div className="banner error mt12" role="alert" data-testid="wizard-errors">
              <div>
                <b>请先补齐：</b>
                {errors.join('；')}
              </div>
            </div>
          ) : null}

          <div className="wizard-foot">
            <span className="caption">
              {step === 1
                ? 'PRD、Agent、分支、API 方案与技能版本会一起冻结。'
                : step === 4
                  ? '启动失败不会产生半初始化迭代。'
                  : '每一步都会校验后再进入下一步。'}
            </span>
            <div className="row">
              {step > 1 ? (
                <ActionButton tone="clear" size="sm" onClick={goBack} data-testid="wizard-back">
                  上一步
                </ActionButton>
              ) : (
                <ActionButton
                  tone="clear"
                  size="sm"
                  onClick={() => actions.cancelWizard()}
                  data-testid="wizard-cancel-foot"
                >
                  取消
                </ActionButton>
              )}
              {step < 4 ? (
                <ActionButton
                  tone="primary"
                  size="sm"
                  onClick={goNext}
                  data-testid="wizard-next"
                  icon={step === 3 ? <RefreshCw size={13} aria-hidden /> : undefined}
                >
                  {step === 3 ? '下一步：确认并启动' : '下一步'}
                </ActionButton>
              ) : (
                <ActionButton
                  tone="primary"
                  size="sm"
                  loading={busy}
                  onClick={() => {
                    setTouched(true);
                    if (!canNext) return;
                    void actions.createIteration();
                  }}
                  data-testid="wizard-submit"
                  icon={<Sparkles size={13} aria-hidden />}
                >
                  创建迭代并启动澄清
                </ActionButton>
              )}
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
