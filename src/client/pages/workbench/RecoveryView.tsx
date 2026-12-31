import { Check, CircleCheck, FileText, RefreshCw, Send } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { SimpleSummary } from '../../components/SimpleSummary';
import { useApp } from '../../state/AppContext';
import { API_MODE_LABELS, apiSourceLabel } from '../../lib/format';
import type { Iteration } from '../../types';

export function RecoveryView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.recovery;
  const recovery = iteration.recovery;
  const busy = Boolean(state.busy[`recovery:${iteration.id}`]);

  if (!stage) return null;

  const config = iteration.config;
  const skipped = recovery?.status === 'skipped' || stage.status === 'skipped';
  const approved = recovery?.status === 'approved' || stage.status === 'passed';
  const done = recovery?.status === 'done';
  const files = recovery?.changedFiles ?? stage.files ?? [];

  return (
    <>
      <SimpleSummary
        kicker={`可选阶段 · 当前：${API_MODE_LABELS[config.apiMode]} 模式 + ${config.apiSourceLabel || apiSourceLabel(config.apiSource)} 来源`}
        title="本阶段只处理两件事"
        description="按当前情况选择对应动作；也可以直接跳过，不影响进入提测。"
        metrics={[
          { value: 2, label: '个场景' },
          {
            value: skipped ? '已跳过' : approved ? '已通过' : '可跳过',
            label: '可选阶段',
            tone: skipped ? undefined : approved ? 'ok' : 'wait',
          },
        ]}
      />

      {skipped ? (
        <div className="banner warn mt14" role="status" data-testid="recovery-skipped-banner">
          <Check size={14} aria-hidden />
          <div>
            <b>已跳过 Mock 回收。</b> 跳过状态已写入日志与 MR / PR 描述；不影响进入完成提测。
          </div>
        </div>
      ) : null}

      {approved ? (
        <div className="banner success mt14" role="status" data-testid="recovery-approved-banner">
          <CircleCheck size={14} aria-hidden />
          <div>
            <b>Mock 回收已通过。</b> 可以进入「完成提测」，从开发主分支创建 MR / PR。
          </div>
        </div>
      ) : null}

      <div className="recovery-grid mt14">
        <section className="card recovery-card" data-testid="recovery-card-prefix">
          <div className="row between">
            <div className="rc-icon">
              <RefreshCw size={17} aria-hidden />
            </div>
            <Chip tone="brand">场景 1</Chip>
          </div>
          <h3>接口是 Mock：直接把前缀改为真实前缀</h3>
          <p>
            点击后直接把 <span className="mono-code">{config.mockPrefix}</span> 改成项目配置的真实前缀，默认{' '}
            <span className="mono-code">{config.realPrefix}</span>；统一接口函数不再走 Mock。
          </p>
          <div className="rc-foot">
            <span className="branch-code">
              {config.mockPrefix} → {config.realPrefix}
            </span>
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              icon={<RefreshCw size={13} aria-hidden />}
              disabled={skipped || approved}
              onClick={() => void actions.recoverySwitchPrefix(iteration.id)}
              data-testid="recovery-switch-prefix"
            >
              直接修改前缀
            </ActionButton>
          </div>
        </section>
        <section className="card recovery-card" data-testid="recovery-card-docs">
          <div className="row between">
            <div className="rc-icon info">
              <FileText size={17} aria-hidden />
            </div>
            <Chip tone="blue">场景 2</Chip>
          </div>
          <h3>提供真实 API 文档，重跑并修改项目代码</h3>
          <p>
            打开弹窗后，粘贴飞书云文档链接，或选择 Apifox / 云效 / 本地 Markdown 获取方式；保存后先重跑 API
            实现，再根据重跑结果对项目代码做一次完整修改，而不只改 API 文件。
          </p>
          <div className="rc-foot fsp-action-row">
            <button
              type="button"
              className="quiet-link fsp-plain-btn"
              onClick={() => actions.openRecoveryConfig(iteration.id)}
              disabled={skipped || approved}
            >
              打开配置弹窗 ↗
            </button>
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              icon={<BlocksIcon />}
              disabled={skipped || approved}
              onClick={() => actions.openRecoveryConfig(iteration.id)}
              data-testid="recovery-configure-docs"
            >
              配置文档并更新代码
            </ActionButton>
          </div>
        </section>
      </div>

      {done && files.length > 0 ? (
        <section className="panel mt14" data-testid="recovery-results">
          <div className="panel-head">
            <div>
              <div className="panel-title">
                <FileText size={15} aria-hidden /> 修改文件与校验证据
              </div>
              <div className="panel-sub">{recovery?.summary ?? '重跑与代码修改已完成，等待你确认差异。'}</div>
            </div>
            <div className="row">
              <Chip tone="brand">{recovery?.action === 'prefix' ? '已切换真实前缀' : '已按文档重跑'}</Chip>
              <span className="quiet-link is-primary">已校验</span>
            </div>
          </div>
          <div className="panel-body" style={{ paddingTop: 2, paddingBottom: 2 }}>
            {files.map((file) => {
              const sign = file.change === 'added' ? '+' : file.change === 'deleted' ? '−' : 'M';
              const rowClass = file.change === 'added' ? 'add' : file.change === 'deleted' ? 'del' : 'mod';
              return (
                <div key={file.path} className={`diff-row ${rowClass}`}>
                  <span className="sign" aria-hidden>
                    {sign}
                  </span>
                  <div>
                    <b className="mono" style={{ fontSize: 10.5 }}>
                      {file.path}
                    </b>
                    <div className="caption">{file.summary ?? '按重跑结果修改'}</div>
                  </div>
                  <button
                    type="button"
                    className="quiet-link is-primary fsp-plain-btn"
                    onClick={() =>
                      actions.openDialog({
                        kind: 'info',
                        title: file.path,
                        message: file.content ?? file.summary ?? '文件内容快照',
                      })
                    }
                  >
                    查看
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="panel mt14">
        <div className="panel-head no-border">
          <div>
            <div className="panel-title">
              <Send size={15} aria-hidden /> 完成后
            </div>
          </div>
        </div>
        <div className="panel-body">
          <div className="row between">
            <div>
              <div className="strong">处理完成后，审批通过进入「完成提测」</div>
              <div className="caption mt4">也可以跳过本阶段；跳过状态会写入日志与 MR 描述。</div>
            </div>
            <div className="row">
              <ActionButton
                tone="clear"
                size="sm"
                loading={busy}
                disabled={skipped || approved}
                onClick={() => void actions.skipRecovery(iteration.id)}
                data-testid="recovery-skip"
              >
                跳过本阶段
              </ActionButton>
              <ActionButton
                tone="primary"
                size="sm"
                loading={busy}
                icon={<CircleCheck size={13} aria-hidden />}
                disabled={skipped || approved || recovery?.status === 'pending' || !recovery}
                onClick={() => void actions.approveRecovery(iteration.id)}
                data-testid="recovery-approve"
              >
                审批通过，进入提测
              </ActionButton>
            </div>
          </div>
          {recovery?.status === 'pending' && !skipped && !approved ? (
            <div className="caption mt10">尚未执行任何回收场景；请先选择上方两个动作之一，或直接跳过。</div>
          ) : null}
        </div>
      </section>
    </>
  );
}

function BlocksIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  );
}
