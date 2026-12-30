import { useEffect, useState } from 'react';
import {
  Plus,
  SlidersHorizontal,
  GitBranch,
  Folder,
  FolderOpen,
  FileText,
  ExternalLink,
  KeyRound,
  RefreshCw,
  X,
} from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { TaskRow } from '../components/TaskRow';
import { Drawer } from '../components/Drawer';
import { FormField, Input, Select, Textarea } from '../components/Form';
import { useApp } from '../state/AppContext';
import {
  CONNECTOR_STATUS_CHIP,
  NODE_LABEL,
  agentLabel,
  formatShortDate,
  platformLabel,
  relativeTime,
} from '../lib/format';
import type { AgentKind, Iteration, Project } from '../types';

function ProjectSettingsDrawer({ project, onClose }: { project: Project; onClose: () => void }) {
  const { state, actions } = useApp();
  const source = state.snapshot?.settings;
  const [agent, setAgent] = useState<AgentKind>(project.defaults.agent);
  const [mockPrefix, setMockPrefix] = useState(project.defaults.apiMockPrefix);
  const [realPrefix, setRealPrefix] = useState(project.defaults.apiRealPrefix);
  const [targetBranch, setTargetBranch] = useState(project.defaults.targetBranch);
  const [referenceFiles, setReferenceFiles] = useState<string[]>([...project.defaults.referenceFiles]);
  const [pickingFiles, setPickingFiles] = useState(false);
  const [selfCheck, setSelfCheck] = useState(project.selfCheckPrompt ?? '');
  const [apifoxProjectId, setApifoxProjectId] = useState(project.apifox?.projectId ?? '');
  const [apifoxProjectName, setApifoxProjectName] = useState(project.apifox?.projectName ?? '');
  const [apifoxBranch, setApifoxBranch] = useState(project.apifox?.branch ?? '');
  const [apifoxProjects, setApifoxProjects] = useState<Array<{ id: string | number; name: string }>>([]);
  const [apifoxLoading, setApifoxLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = Object.keys(state.busy).length > 0 || saving;
  const apifox = project.apifox;
  const binding = project.binding;
  const apifoxStatus = CONNECTOR_STATUS_CHIP[apifox?.status ?? 'unconfigured'] ?? CONNECTOR_STATUS_CHIP.unconfigured!;

  useEffect(() => {
    if (!apifox?.configured) return;
    let alive = true;
    void actions
      .listProjectApifoxProjects(project.id)
      .then((result) => {
        if (alive && result?.projects) setApifoxProjects(result.projects);
      })
      .finally(() => undefined);
    return () => {
      alive = false;
    };
    // Only preload once per drawer mount; later refreshes are explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id]);

  const loadApifoxProjects = async () => {
    setApifoxLoading(true);
    try {
      const result = await actions.listProjectApifoxProjects(project.id);
      if (result?.projects) setApifoxProjects(result.projects);
    } finally {
      setApifoxLoading(false);
    }
  };

  const saveApifox = async () => {
    const result = await actions.saveProjectApifox(project.id, {
      projectId: apifoxProjectId.trim() || null,
      projectName: apifoxProjectName.trim() || null,
      branch: apifoxBranch.trim() || null,
    });
    if (result?.projects?.length) setApifoxProjects(result.projects);
    if (result?.ok) {
      const matched = result.projects?.find((item) => String(item.id) === apifoxProjectId.trim());
      if (matched) setApifoxProjectName(matched.name);
    }
  };

  const testApifox = async () => {
    const result = await actions.verifyProjectApifox(project.id);
    if (result?.projects?.length) setApifoxProjects(result.projects);
  };

  const pickReferenceFiles = async () => {
    setPickingFiles(true);
    try {
      const result = await actions.pickReferenceFiles(project.id);
      if (result?.files?.length) {
        setReferenceFiles((current) => [...new Set([...current, ...result.files])]);
      }
    } finally {
      setPickingFiles(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      if (!mockPrefix.startsWith('/') || !realPrefix.startsWith('/')) return;
      const ok = await actions.updateProjectDefaults(project.id, {
        defaults: {
          agent,
          apiMockPrefix: mockPrefix,
          apiRealPrefix: realPrefix,
          targetBranch: targetBranch.trim() || 'qa',
          referenceFiles,
        },
      });
      if (!ok) return;
      await actions.saveProjectSelfCheck(project.id, selfCheck.trim() ? selfCheck : null);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <Drawer
      title="项目设置"
      caption={`${project.title} · 项目默认不会影响进行中的迭代；新建设计时继承。`}
      top={<Chip tone="brand">项目设置</Chip>}
      onClose={onClose}
      testId="project-settings-drawer"
    >
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">默认配置</div>
          </div>
        </div>
        <div className="panel-body">
          <div className="row between settings-binding-row">
            <div>
              <div className="caption">飞书绑定</div>
              <div className="strong">
                {binding
                  ? `${binding.projectName ?? binding.projectKey} · ${binding.devNodeName ?? binding.devNodeId}`
                  : '未绑定飞书空间与开发联调节点'}
              </div>
            </div>
            <ActionButton
              tone="clear"
              size="sm"
              onClick={() => actions.openBinding(project.id)}
              data-testid="project-settings-binding"
            >
              {binding ? '修改绑定' : '配置绑定'}
            </ActionButton>
          </div>
          <div className="form-grid" style={{ marginTop: 0 }}>
            <FormField label="默认 Code Agent">
              <Select
                aria-label="默认 Code Agent"
                value={agent}
                onChange={(event) => setAgent(event.target.value as AgentKind)}
              >
                {(source?.agents ?? []).map((item) => (
                  <option key={item.kind} value={item.kind}>
                    {item.label}
                    {item.available ? '' : '（不可用）'}
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="提测目标分支">
              <Input
                aria-label="提测目标分支"
                value={targetBranch}
                onChange={(event) => setTargetBranch(event.target.value)}
              />
            </FormField>
            <FormField label="Mock 前缀">
              <Input
                aria-label="Mock 前缀"
                value={mockPrefix}
                onChange={(event) => setMockPrefix(event.target.value)}
              />
            </FormField>
            <FormField label="真实前缀">
              <Input aria-label="真实前缀" value={realPrefix} onChange={(event) => setRealPrefix(event.target.value)} />
            </FormField>
          </div>
          <FormField
            label="默认参考文件"
            hint="参考文件只读；用于学习项目现有 API 分层、命名与类型风格。选择仓库内文件时保存相对路径。"
          >
            <div className="ref-picker" data-testid="project-ref-list">
              {referenceFiles.length === 0 ? (
                <div className="caption">尚未选择参考文件。</div>
              ) : (
                <ul className="ref-list">
                  {referenceFiles.map((file) => (
                    <li key={file} className="ref-item" data-testid={`project-ref-${file}`}>
                      <FileText size={14} aria-hidden />
                      <span className="mono-code ref-path">{file}</span>
                      <button
                        type="button"
                        className="ref-remove"
                        aria-label={`移除参考文件 ${file}`}
                        onClick={() => setReferenceFiles((current) => current.filter((item) => item !== file))}
                        data-testid={`project-ref-remove-${file}`}
                      >
                        <X size={13} aria-hidden />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="row gap8 mt8">
                <ActionButton
                  tone="clear"
                  size="sm"
                  icon={<FolderOpen size={13} aria-hidden />}
                  loading={pickingFiles}
                  onClick={() => void pickReferenceFiles()}
                  data-testid="project-ref-pick"
                >
                  选择文件
                </ActionButton>
                <span className="caption">打开系统文件选择器，支持多选。</span>
              </div>
            </div>
          </FormField>
        </div>
      </section>
      <section className="panel inset" data-testid="project-apifox-section">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">
              <KeyRound size={14} aria-hidden /> Apifox MCP（项目级）
            </div>
            <div className="panel-sub">
              访问令牌在「设置 → 连接器与凭证」全局配置；这里选择当前项目使用的 Apifox 项目与分支，迭代与任务自动继承。
            </div>
          </div>
          <Chip tone={apifoxStatus.tone}>{apifoxStatus.label}</Chip>
        </div>
        <div className="panel-body">
          <div className="caption">
            {apifox?.configured
              ? `全局 Apifox 访问令牌已配置${apifox.tail ? `（尾号 ${apifox.tail}）` : ''}${apifox.verifiedAt ? ` · 验证于 ${relativeTime(apifox.verifiedAt)}` : ''}`
              : '尚未配置全局 Apifox 访问令牌'}
            {apifox?.message ? ` · ${apifox.message}` : ''}
            {apifox?.detail ? ` · ${apifox.detail}` : ''}
          </div>
          {!apifox?.configured ? (
            <div className="mt6">
              <button
                type="button"
                className="quiet-link is-primary fsp-plain-btn"
                onClick={() => actions.goSettings('connectors')}
                data-testid="project-apifox-go-settings"
              >
                去全局设置配置 Apifox 凭证 →
              </button>
            </div>
          ) : null}
          <div className="stack gap12 mt12">
            <div className="row gap8" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <div style={{ flex: '1 1 260px', minWidth: 220 }}>
                <FormField label="Apifox 项目">
                  {apifoxProjects.length > 0 ? (
                    <Select
                      aria-label="Apifox 项目"
                      value={apifoxProjectId}
                      onChange={(event) => {
                        const value = event.target.value;
                        setApifoxProjectId(value);
                        const matched = apifoxProjects.find((item) => String(item.id) === value);
                        setApifoxProjectName(matched?.name ?? '');
                      }}
                      data-testid="project-apifox-project"
                    >
                      <option value="">请选择 Apifox 项目</option>
                      {apifoxProjectId && !apifoxProjects.some((item) => String(item.id) === apifoxProjectId) ? (
                        <option value={apifoxProjectId}>
                          {apifoxProjectName || '当前项目'}（#{apifoxProjectId}）
                        </option>
                      ) : null}
                      {apifoxProjects.map((item) => (
                        <option key={String(item.id)} value={String(item.id)}>
                          {item.name || '未命名项目'}（#{item.id}）
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Input
                      aria-label="Apifox 项目 ID"
                      placeholder="可先读取项目列表，或直接填写项目 ID"
                      value={apifoxProjectId}
                      onChange={(event) => setApifoxProjectId(event.target.value)}
                      data-testid="project-apifox-project-id"
                    />
                  )}
                </FormField>
              </div>
              <ActionButton
                tone="clear"
                size="sm"
                icon={<RefreshCw size={13} aria-hidden />}
                loading={apifoxLoading}
                onClick={() => void loadApifoxProjects()}
                data-testid="project-apifox-load-projects"
              >
                读取项目列表
              </ActionButton>
            </div>
            {apifoxProjects.length === 0 ? (
              <FormField label="Apifox 项目名称（填写项目 ID 时可选）">
                <Input
                  aria-label="Apifox 项目名称"
                  placeholder="用于提示词与展示，可留空"
                  value={apifoxProjectName}
                  onChange={(event) => setApifoxProjectName(event.target.value)}
                  data-testid="project-apifox-project-name"
                />
              </FormField>
            ) : null}
            <FormField label="Apifox 分支（可选，默认主分支）">
              <Input
                aria-label="Apifox 分支"
                placeholder="留空使用主分支"
                value={apifoxBranch}
                onChange={(event) => setApifoxBranch(event.target.value)}
                data-testid="project-apifox-branch"
              />
            </FormField>
            <div className="row">
              <ActionButton
                tone="primary"
                size="sm"
                loading={Boolean(state.busy[`project-apifox:${project.id}`])}
                onClick={() => void saveApifox()}
                data-testid="project-apifox-save"
              >
                保存并测试 Apifox
              </ActionButton>
              <ActionButton
                tone="clear"
                size="sm"
                disabled={!apifox?.configured}
                onClick={() => void testApifox()}
                data-testid="project-apifox-test"
              >
                测试连接
              </ActionButton>
            </div>
          </div>
        </div>
      </section>
      <section className="panel inset">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">项目级自检提示词</div>
            <div className="panel-sub">
              写入 .story-pilot/self-check.md；非空时覆盖全局默认，不自动 gitignore / 提交。
            </div>
          </div>
          <Chip tone="neutral">仅对新迭代生效</Chip>
        </div>
        <div className="panel-body">
          <FormField label="项目级自检提示词">
            <Textarea
              aria-label="项目级自检提示词"
              value={selfCheck}
              rows={5}
              placeholder="留空则继承全局默认或内置模板"
              onChange={(event) => setSelfCheck(event.target.value)}
            />
          </FormField>
          <div className="caption mt8">
            路径：<span className="mono-code">.story-pilot/self-check.md</span>。恢复继承请清空后保存。
          </div>
        </div>
      </section>
      <div className="side-actions">
        <ActionButton
          tone="primary"
          size="sm"
          loading={busy}
          onClick={() => void save()}
          data-testid="save-project-settings"
        >
          保存项目设置
        </ActionButton>
        <button type="button" className="quiet-link fsp-plain-btn" onClick={onClose}>
          取消
        </button>
      </div>
    </Drawer>
  );
}

function IterationRow({ iteration }: { iteration: Iteration }) {
  const { actions } = useApp();
  const stage = iteration.stages[iteration.stage];
  const waiting = iteration.status === 'active' && stepWaiting(iteration);
  const completed = iteration.status === 'completed';
  const cancelled = iteration.status === 'cancelled';
  const orb = completed ? '✓' : waiting ? '!' : cancelled ? '–' : String(iteration.tasks.length || '·');
  const orbTone = completed ? 'done' : waiting ? 'wait' : 'default';
  const detail =
    iteration.stage === 'accept' && iteration.validationBranch
      ? `${iteration.validationBranch} · ${stage?.summary ?? '等待验收'}`
      : `${iteration.developmentBranch} · ${stage?.summary ?? (waiting ? '等待人工' : '处理中')}`;
  return (
    <TaskRow
      orb={orb}
      orbTone={orbTone}
      title={`#${iteration.workItemId} · ${iteration.title}`}
      chips={
        <>
          {completed ? (
            <Chip tone="green">已提测</Chip>
          ) : cancelled ? (
            <Chip tone="neutral">已取消</Chip>
          ) : (
            <Chip tone="blue">{NODE_LABEL[iteration.stage]}</Chip>
          )}
          <span className="caption">{formatShortDate(iteration.updatedAt)}</span>
        </>
      }
      description={detail}
      testId={`iteration-row-${iteration.id}`}
      onOpen={() => actions.openWorkbench(iteration.projectId, iteration.id, iteration.stage)}
      actions={
        completed && iteration.submit?.mr ? (
          <a className="quiet-link" href={iteration.submit.mr.url} target="_blank" rel="noreferrer">
            打开 {iteration.submit.mr.platform === 'yunxiao' ? 'MR' : 'PR'} →
          </a>
        ) : cancelled ? (
          <button
            type="button"
            className="quiet-link fsp-plain-btn"
            onClick={() => actions.openWorkbench(iteration.projectId, iteration.id, iteration.stage)}
          >
            查看 →
          </button>
        ) : (
          <button
            type="button"
            className="quiet-link is-primary fsp-plain-btn"
            onClick={() => actions.openWorkbench(iteration.projectId, iteration.id, iteration.stage)}
          >
            {waiting ? '继续处理 →' : '查看 →'}
          </button>
        )
      }
    />
  );
}

function stepWaiting(iteration: Iteration): boolean {
  return Object.values(iteration.stages).some((stage) => stage?.status === 'waiting') || iteration.stage === 'clarify';
}

export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const { state, actions } = useApp();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const snapshot = state.snapshot;
  if (!snapshot) return null;
  const project = snapshot.projects.find((item) => item.id === projectId);
  if (!project) {
    return (
      <>
        <Crumb items={[{ label: '项目' }]} onHome={() => actions.goProjects()} />
        <EmptyState
          icon={<Folder size={20} aria-hidden />}
          title="这个项目已不在关联列表里"
          description="它可能刚被移出，或者链接已经过期。回到项目列表重新进入即可。"
          action={
            <ActionButton tone="primary" size="sm" onClick={() => actions.goProjects()}>
              回到项目列表
            </ActionButton>
          }
        />
      </>
    );
  }

  const iterations = snapshot.iterations
    .filter((iteration) => iteration.projectId === project.id)
    .sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') return -1;
      if (b.status === 'active' && a.status !== 'active') return 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  const activeCount = iterations.filter((iteration) => iteration.status === 'active').length;
  const binding = project.binding;
  const blocked = project.platform === 'unsupported' || !project.trellisOk;

  return (
    <>
      <Crumb items={[{ label: project.title }]} onHome={() => actions.goProjects()} />
      <PageHeader
        tagline="PROJECT DETAIL"
        title={project.title}
        meta={
          <>
            <span className="path">{project.path}</span>
            <Chip tone={project.trellisOk ? 'green' : 'red'}>
              {project.trellisOk ? `Trellis ${project.trellisVersion ?? ''}`.trim() : 'Trellis 未就绪'}
            </Chip>
            <Chip tone="neutral">{platformLabel(project.platform)}</Chip>
            {project.dirty ? <Chip tone="amber">工作区有未提交改动</Chip> : null}
            {!binding ? <Chip tone="amber">未绑定飞书</Chip> : null}
          </>
        }
        actions={
          <>
            <ActionButton
              tone="clear"
              size="md"
              icon={<SlidersHorizontal size={13} aria-hidden />}
              onClick={() => setSettingsOpen(true)}
              data-testid="open-project-settings"
            >
              项目设置
            </ActionButton>
            <ActionButton
              tone="primary"
              size="md"
              icon={<Plus size={13} aria-hidden />}
              disabled={blocked}
              onClick={() => actions.openWizard(project.id)}
              data-testid="new-iteration-button"
              title={blocked ? 'Trellis 未就绪或远端平台不受支持，不能启动迭代' : undefined}
            >
              新建迭代
            </ActionButton>
          </>
        }
      />

      <section className="project-settings-card pcd-card" data-testid="project-settings-card">
        <header className="pcd-head">
          <div className="pcd-head-icon" aria-hidden>
            <SlidersHorizontal size={18} />
          </div>
          <div className="pcd-headtext">
            <h2 className="pcd-title">项目设置</h2>
            <p className="pcd-sub">飞书绑定、默认 Agent、API 前缀、提测目标、Apifox 项目与项目级自检提示词。</p>
          </div>
          <Chip tone="brand">新迭代继承</Chip>
        </header>
        <dl className="project-config-desc">
          <div className="pcd-col">
            <div className="pcd-row">
              <dt>飞书绑定</dt>
              <dd>
                {binding ? (
                  <>
                    <span className="pcd-state is-ok">
                      <i aria-hidden /> 已绑定
                    </span>
                    <span className="pcd-strong">
                      {binding.projectName ?? binding.projectKey} · {binding.devNodeName ?? binding.devNodeId}
                    </span>
                  </>
                ) : (
                  <span className="pcd-state">
                    <i aria-hidden /> 未绑定
                  </span>
                )}
              </dd>
            </div>
            <div className="pcd-row">
              <dt>默认 Agent / 提测目标</dt>
              <dd>
                <span className="pcd-strong">{agentLabel(project.defaults.agent)}</span>
                <span className="pcd-dot" aria-hidden />
                <span className="pcd-code">{project.defaults.targetBranch}</span>
              </dd>
            </div>
            <div className="pcd-row">
              <dt>API 前缀</dt>
              <dd>
                <span className="pcd-muted">Mock</span>
                <span className="pcd-code">{project.defaults.apiMockPrefix}</span>
                <span className="pcd-muted">真实</span>
                <span className="pcd-code">{project.defaults.apiRealPrefix}</span>
              </dd>
            </div>
          </div>
          <div className="pcd-col">
            <div className="pcd-row">
              <dt>Apifox MCP</dt>
              <dd>
                {project.apifox?.configured && project.apifox.projectId ? (
                  <>
                    <span className={`pcd-state${project.apifox.status === 'connected' ? ' is-ok' : ' is-warn'}`}>
                      <i aria-hidden />
                      {(CONNECTOR_STATUS_CHIP[project.apifox.status] ?? CONNECTOR_STATUS_CHIP.unknown!).label}
                    </span>
                    <span className="pcd-strong">{project.apifox.projectName ?? `#${project.apifox.projectId}`}</span>
                    {project.apifox.branch ? <span className="pcd-muted">分支 {project.apifox.branch}</span> : null}
                  </>
                ) : project.apifox?.configured ? (
                  <>
                    <span className="pcd-state is-warn">
                      <i aria-hidden /> 待选择项目
                    </span>
                    <span className="pcd-muted">全局访问令牌已配置</span>
                  </>
                ) : (
                  <span className="pcd-state">
                    <i aria-hidden /> 未配置
                  </span>
                )}
              </dd>
            </div>
            <div className="pcd-row">
              <dt>默认参考文件</dt>
              <dd>
                {project.defaults.referenceFiles.length > 0 ? (
                  <>
                    <span className="pcd-strong">{project.defaults.referenceFiles.length} 个文件</span>
                    <span className="pcd-muted pcd-truncate">{project.defaults.referenceFiles[0]}</span>
                  </>
                ) : (
                  <span className="pcd-muted">未选择</span>
                )}
              </dd>
            </div>
            <div className="pcd-row">
              <dt>项目级自检提示词</dt>
              <dd>
                <span className={`pcd-state${project.selfCheckPrompt ? ' is-ok' : ''}`}>
                  <i aria-hidden /> {project.selfCheckPrompt ? '项目覆盖' : '继承全局'}
                </span>
                <span className="pcd-code">.story-pilot/self-check.md</span>
              </dd>
            </div>
          </div>
        </dl>
      </section>

      {blocked ? (
        <div className="banner error mt14" role="alert">
          <div>
            <b>暂不能启动迭代：</b>
            {project.platform === 'unsupported' ? '远端平台不受支持；可以查看项目，但不能自动提交 MR / PR。' : null}
            {!project.trellisOk
              ? `Trellis 未就绪：${project.trellisWarnings.join('；') || '缺少 .trellis 或技能视图'}`
              : null}
          </div>
        </div>
      ) : null}

      <section className="panel mt16" data-testid="project-iterations">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <GitBranch size={15} aria-hidden /> 需求与迭代
            </div>
          </div>
          <span className="caption">
            {activeCount} 个活跃 · 共 {iterations.length} 个
          </span>
        </div>
        <div className="task-list">
          {iterations.length === 0 ? (
            <div className="task-row compact">
              <div className="task-main">
                <div className="task-desc">还没有迭代。新建迭代会从一条飞书需求开始，启动后配置冻结。</div>
              </div>
            </div>
          ) : (
            iterations.map((iteration) => <IterationRow key={iteration.id} iteration={iteration} />)
          )}
        </div>
      </section>

      {project.trellisWarnings.length > 0 ? (
        <div className="subtle-note mt14">
          <ExternalLink size={13} aria-hidden /> {project.trellisWarnings.join('；')}
        </div>
      ) : null}

      {settingsOpen ? <ProjectSettingsDrawer project={project} onClose={() => setSettingsOpen(false)} /> : null}
    </>
  );
}
