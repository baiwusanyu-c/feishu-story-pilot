import { CircleCheck, GitBranch, Send, ShieldCheck, Bell, ExternalLink } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { SimpleSummary } from '../../components/SimpleSummary';
import { useApp } from '../../state/AppContext';
import { agentLabel, platformLabel } from '../../lib/format';
import type { Iteration } from '../../types';

export function SubmitView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.submit;
  const submit = iteration.submit;
  const busy = Boolean(state.busy[`submit:${iteration.id}`]);
  const project = state.snapshot?.projects.find((item) => item.id === iteration.projectId);
  const platform = project?.platform ?? 'unsupported';
  const mr = submit?.mr ?? null;
  const created = submit?.status === 'created' || stage?.status === 'passed';
  const failed = submit?.status === 'failed';
  const checks = submit?.checks ?? { clean: true, push: true, api: true, target: true };
  const tasksPassed = iteration.tasks.filter((task) => task.selfCheck?.status === 'passed').length;
  const recoveryState = iteration.recovery?.status ?? 'pending';
  const title = `feat: ${iteration.title} [${iteration.workItemId}]`;
  const logDir = `.pilot-log/${iteration.createdAt.slice(0, 10)}_id_${iteration.workItemId}/`;

  if (!stage) return null;

  const plannedDescription = [
    `# ${title}`,
    '',
    `- 飞书需求：#${iteration.workItemId} ${iteration.title}`,
    `- PRD：${iteration.prd.title ?? 'PRD'}（sha256 ${iteration.prd.sha256.slice(0, 8)}…）`,
    `- 任务清单：${iteration.tasks.length} 个任务；验收 ${tasksPassed}/${iteration.tasks.length} 通过`,
    `- 自检：${tasksPassed}/${iteration.tasks.length} 通过；Mock 回收：${recoveryState}`,
    `- 验证分支：${iteration.validationBranch ?? '—'}`,
  ].join('\n');

  return (
    <>
      <SimpleSummary
        kicker={created ? '已提测' : '可以提测'}
        title={created ? 'MR / PR 已创建' : '开发主分支已包含全部任务与 Trellis 文件'}
        description={
          created
            ? '已保存链接；不自动合并、不自动部署、不自动流转飞书状态。'
            : '创建成功后进入「已提测」；不自动合并，也不自动部署。'
        }
      >
        <div className="context-line">
          <span className="branch-code">{iteration.developmentBranch}</span>
          <span aria-hidden>→</span>
          <span className="branch-code accent">{iteration.targetBranch}</span>
          <Chip tone="brand">
            {platform === 'github' ? 'GitHub PR' : platform === 'yunxiao' ? '云效 MR' : '未支持的远端'}
          </Chip>
          <Chip tone="neutral">{agentLabel(iteration.agent)}</Chip>
        </div>
      </SimpleSummary>

      {failed ? (
        <div className="banner error mt14" role="alert">
          <div className="grow">
            <b>提测创建失败：</b>
            {submit?.error ?? '外部平台返回错误；本地代码与已通过门禁不受影响，可幂等重试。'}
          </div>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            onClick={() => void actions.createMr(iteration.id)}
            data-testid="retry-create-mr"
          >
            重试创建
          </ActionButton>
        </div>
      ) : null}

      {mr ? (
        <section className="panel mt14" data-testid="mr-result">
          <div className="panel-head">
            <div>
              <div className="panel-title">
                <CircleCheck size={15} aria-hidden /> {mr.platform === 'github' ? 'Pull Request' : 'Merge Request'}{' '}
                已创建
              </div>
              <div className="panel-sub">{mr.title}</div>
            </div>
            <Chip tone="green">
              {mr.platform === 'github' ? 'PR' : 'MR'} #{mr.number ?? mr.id}
            </Chip>
          </div>
          <div className="panel-body row between">
            <div>
              <div className="mono-code">{mr.url}</div>
              <div className="caption mt6">
                {mr.sourceBranch} → {mr.targetBranch} · {platformLabel(platform)}
              </div>
            </div>
            <a className="btn btn-primary btn-sm" href={mr.url} target="_blank" rel="noreferrer" data-testid="open-mr">
              <ExternalLink size={13} aria-hidden /> 打开 {mr.platform === 'github' ? 'PR' : 'MR'}
            </a>
          </div>
        </section>
      ) : null}

      <div className="workbench-grid mt14">
        <div className="workbench-main">
          <section className="panel">
            <div className="panel-head">
              <div>
                <div className="panel-title">
                  <Send size={15} aria-hidden /> 提测摘要
                </div>
              </div>
              <button
                type="button"
                className="quiet-link fsp-plain-btn"
                onClick={() =>
                  actions.openDialog({
                    kind: 'info',
                    title: 'MR / PR 描述预览',
                    message: plannedDescription,
                  })
                }
              >
                编辑描述
              </button>
            </div>
            <div className="panel-body">
              <div className="form-value">
                <span>{title}</span>
              </div>
              <div className="divider-title mt16">
                <span>MR 描述将包含</span>
              </div>
              <div className="checklist">
                <div className="check-item">
                  <i>1</i>
                  <span>
                    飞书需求、PRD 快照与{' '}
                    {(iteration.stages.design?.designs ?? []).filter((d) => d.approved).length || 0} 个已通过 Artideck
                    产物。
                  </span>
                </div>
                <div className="check-item">
                  <i>2</i>
                  <span>
                    {iteration.tasks.length} 个任务的验收结果与 {tasksPassed}/{iteration.tasks.length} 自检记录。
                  </span>
                </div>
                <div className="check-item">
                  <i>3</i>
                  <span>Mock 回收状态、API 来源与验证证据。</span>
                </div>
              </div>
              <div className="side-actions fsp-action-row">
                <button
                  type="button"
                  className="quiet-link fsp-plain-btn"
                  onClick={() => void actions.openLog(iteration.id, '迭代日志', 'iteration.json')}
                  data-testid="open-submit-log"
                >
                  打开本地日志
                </button>
                <ActionButton
                  tone="primary"
                  size="sm"
                  loading={busy}
                  disabled={created || platform === 'unsupported'}
                  icon={<Send size={13} aria-hidden />}
                  onClick={() => void actions.createMr(iteration.id)}
                  data-testid="create-mr"
                >
                  {created ? '已创建' : platform === 'github' ? '创建 PR' : '创建 MR'} →
                </ActionButton>
              </div>
            </div>
          </section>
          <div className="subtle-note">
            <ShieldCheck size={13} aria-hidden /> 已有同源 / 同目标打开 MR
            时复用并更新描述，不重复创建；源分支只允许正常推送，不强制覆盖远端。
          </div>
        </div>
        <aside className="workbench-side">
          <section className="panel side-plain">
            <div className="row between">
              <h3>提交前检查</h3>
              <Chip tone={Object.values(checks).every(Boolean) ? 'green' : 'amber'}>
                {Object.values(checks).every(Boolean) ? '全部通过' : '待处理'}
              </Chip>
            </div>
            <div className="checklist mt12">
              <div className="check-item">
                <i>{checks.clean ? '✓' : '!'}</i>
                <span>开发主分支工作区干净</span>
              </div>
              <div className="check-item">
                <i>{checks.push ? '✓' : '!'}</i>
                <span>Git 推送预检通过</span>
              </div>
              <div className="check-item">
                <i>{checks.api ? '✓' : '!'}</i>
                <span>MR 写权限已校验</span>
              </div>
              <div className="check-item">
                <i>{checks.target ? '✓' : '!'}</i>
                <span>目标分支 {iteration.targetBranch} 可访问</span>
              </div>
            </div>
            <div className="divider-title mt16">
              <span>本地保留</span>
            </div>
            <div className="stack gap8">
              <div className="row">
                <span className="caption" style={{ width: 68 }}>
                  验证分支
                </span>
                <span className="mono-code">{iteration.validationBranch ?? '—'}</span>
              </div>
              <div className="row">
                <span className="caption" style={{ width: 68 }}>
                  日志目录
                </span>
                <span className="mono-code">{logDir}</span>
              </div>
            </div>
            <div className="subtle-note mt14">
              <Bell size={13} aria-hidden /> 创建成功或失败都会触发桌面强提醒和通知中心记录。
            </div>
          </section>
          <section className="panel side-plain">
            <div className="panel-title">
              <GitBranch size={15} aria-hidden /> 本地状态
            </div>
            <div className="checklist mt12">
              <div className="check-item">
                <i>✓</i>
                <span>不自动合并 MR / PR</span>
              </div>
              <div className="check-item">
                <i>✓</i>
                <span>不自动部署、不自动流转飞书状态</span>
              </div>
              <div className="check-item">
                <i>✓</i>
                <span>创建失败不影响本地代码与已通过门禁</span>
              </div>
            </div>
            <div className="side-actions">
              <span className="quiet-link">状态：{mr ? '已提测' : failed ? '提测失败' : '待创建 MR'}</span>
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}
