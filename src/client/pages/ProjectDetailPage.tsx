import { useState } from 'react';
import { Plus, SlidersHorizontal, GitBranch, Folder, ExternalLink } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { EmptyState } from '../components/EmptyState';
import { TaskRow } from '../components/TaskRow';
import { Drawer } from '../components/Drawer';
import { FormField, Input, Select, Textarea } from '../components/Form';
import { useApp } from '../state/AppContext';
import { NODE_LABEL, agentLabel, formatShortDate, platformLabel } from '../lib/format';
import type { AgentKind, Iteration, Project } from '../types';

function ProjectSettingsDrawer({ project, onClose }: { project: Project; onClose: () => void }) {
  const { state, actions } = useApp();
  const source = state.snapshot?.settings;
  const [agent, setAgent] = useState<AgentKind>(project.defaults.agent);
  const [mockPrefix, setMockPrefix] = useState(project.defaults.apiMockPrefix);
  const [realPrefix, setRealPrefix] = useState(project.defaults.apiRealPrefix);
  const [targetBranch, setTargetBranch] = useState(project.defaults.targetBranch);
  const [referenceFiles, setReferenceFiles] = useState(project.defaults.referenceFiles.join('\n'));
  const [selfCheck, setSelfCheck] = useState(project.selfCheckPrompt ?? '');
  const [saving, setSaving] = useState(false);
  const busy = Object.keys(state.busy).length > 0 || saving;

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
          referenceFiles: referenceFiles
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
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
            label="默认参考文件（每行一个仓库相对路径或本机绝对路径）"
            hint="参考文件只读；用于学习项目现有 API 分层、命名与类型风格。"
          >
            <Textarea
              aria-label="默认参考文件"
              value={referenceFiles}
              rows={3}
              onChange={(event) => setReferenceFiles(event.target.value)}
            />
          </FormField>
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
        <Crumb items={[{ label: '全部项目', onClick: () => actions.goProjects() }, { label: '项目' }]} />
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
      <Crumb items={[{ label: '全部项目', onClick: () => actions.goProjects() }, { label: project.title }]} />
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

      <section className="project-settings-card" data-testid="project-settings-card">
        <div className="panel-head" style={{ borderBottomColor: 'var(--dsw-alias-border-l1)' }}>
          <div>
            <div className="panel-title">
              <SlidersHorizontal size={15} aria-hidden /> 项目设置
            </div>
            <div className="panel-sub">飞书绑定、默认 Agent、API 前缀、提测目标和项目级自检提示词。</div>
          </div>
          <button type="button" className="quiet-link fsp-plain-btn" onClick={() => setSettingsOpen(true)}>
            编辑设置 →
          </button>
        </div>
        <div className="panel-body">
          <div className="split-4">
            <div className="kv">
              <div className="k">飞书绑定</div>
              <div className="v">
                {binding
                  ? `${binding.projectName ?? binding.projectKey} · ${binding.devNodeName ?? binding.devNodeId}`
                  : '未绑定'}
              </div>
              <button
                type="button"
                className="quiet-link mt6 fsp-plain-btn"
                onClick={() => actions.openBinding(project.id)}
              >
                {binding ? '修改绑定' : '配置绑定 →'}
              </button>
            </div>
            <div className="kv">
              <div className="k">默认 Agent / 提测目标</div>
              <div className="v">
                {agentLabel(project.defaults.agent)} · {project.defaults.targetBranch}
              </div>
            </div>
            <div className="kv">
              <div className="k">API 前缀</div>
              <div className="v mono">
                {project.defaults.apiRealPrefix} · {project.defaults.apiMockPrefix}
              </div>
            </div>
            <div className="kv">
              <div className="k">项目级自检提示词</div>
              <div className="v mono" style={{ fontSize: 10 }}>
                {project.selfCheckPrompt
                  ? '已配置 .story-pilot/self-check.md'
                  : '.story-pilot/self-check.md（继承全局）'}
              </div>
            </div>
          </div>
        </div>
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
