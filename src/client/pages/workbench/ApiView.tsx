import { useState } from 'react';
import { Blocks, Check, FileText, HelpCircle, Send } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { SimpleSummary } from '../../components/SimpleSummary';
import { Textarea } from '../../components/Form';
import { useApp } from '../../state/AppContext';
import { API_MODE_LABELS, apiSourceLabel } from '../../lib/format';
import { openQuestionCount } from '../../lib/flow';
import type { Iteration } from '../../types';

export function ApiView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.api;
  const [text, setText] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const busy = Boolean(state.busy[`api:${iteration.id}`]);

  if (!stage) return null;

  if (stage.status === 'skipped') {
    return (
      <>
        <SimpleSummary
          kicker="API 实现"
          title="本迭代无需接口实现"
          description={stage.skipReason ?? '任务清单中没有需要接口 / 业务逻辑 / 集成的任务，本阶段自动跳过并留痕。'}
        />
        <div className="subtle-note mt14">
          <Check size={13} aria-hidden /> 已跳过原因已写入日志；页面设计通过后继续实现准备。
        </div>
      </>
    );
  }

  const files = stage.files ?? [];
  const questions = stage.questions ?? [];
  const open = openQuestionCount(stage);
  const passed = stage.status === 'passed';
  const running = stage.status === 'running' || busy;
  const config = iteration.config;
  const endpoints = stage.endpoints ?? { total: 12, done: passed ? 12 : 8 };
  const canFeedback = !(passed && iteration.stage !== 'api');
  const prefix = config.apiMode === 'mock' ? config.mockPrefix : config.realPrefix;

  const submitFeedback = async () => {
    const ok = await actions.submitApiFeedback(iteration.id, text.trim());
    if (ok) setText('');
  };

  const submitAnswers = async () => {
    const list = questions
      .filter((question) => question.status === 'open')
      .map((question) => ({ questionId: question.id, answer: (answers[question.id] ?? '').trim() }))
      .filter((item) => item.answer);
    if (list.length === 0) {
      void actions.answerApiQuestions(iteration.id, []);
      return;
    }
    if (list.length < open) {
      const ok = await actions.answerApiQuestions(iteration.id, list);
      void ok;
      return;
    }
    await actions.answerApiQuestions(iteration.id, list);
  };

  const openFile = (path: string, content?: string | null, summary?: string | null) => {
    actions.openDialog({
      kind: 'info',
      title: path,
      message: content ?? summary ?? '（该文件未保存内容快照，请在本地 worktree 中查看）',
    });
  };

  return (
    <>
      <SimpleSummary
        kicker="API 实现"
        title={
          running
            ? 'API 实现运行中'
            : open > 0
              ? `已生成 ${files.length} 个文件，${open} 个问题待补充`
              : passed
                ? '已生成 12 个接口与统一函数'
                : 'API 实现等待证据'
        }
        description={`来源：${config.apiSourceLabel || apiSourceLabel(config.apiSource)} | 模式：${API_MODE_LABELS[config.apiMode]} · ${prefix}`}
        metrics={[
          {
            value: `${endpoints.done}/${endpoints.total}`,
            label: '接口',
            tone: endpoints.done >= endpoints.total ? 'ok' : 'info',
          },
          { value: files.length, label: '文件' },
        ]}
      />

      {open > 0 ? (
        <section className="panel mt14" data-testid="api-questions">
          <div className="panel-head">
            <div>
              <div className="panel-title">
                <HelpCircle size={15} aria-hidden /> 待补充问题
              </div>
              <div className="panel-sub">
                权威资料存在冲突或关键字段缺失，阶段进入阻塞态；请回答或补充资料后再继续。
              </div>
            </div>
            <Chip tone="amber">{open} 个未决</Chip>
          </div>
          <div className="panel-body stack gap14">
            {questions
              .filter((question) => question.status === 'open')
              .map((question, index) => (
                <div key={question.id} className="lane-item">
                  <h4>
                    <span>
                      {index + 1}. {question.question}
                    </span>
                  </h4>
                  {question.context ? <p>{question.context}</p> : null}
                  <input
                    className="fsp-text-input mt8"
                    aria-label={`回答：${question.question}`}
                    data-testid={`api-answer-${question.id}`}
                    placeholder="填写你的回答（会作为事实输入用于重跑）"
                    value={answers[question.id] ?? ''}
                    onChange={(event) => setAnswers({ ...answers, [question.id]: event.target.value })}
                  />
                </div>
              ))}
            <div className="row between">
              <span className="caption">回答全部未决问题后，Agent 会在当前 API 阶段会话重跑并自动通过证据门禁。</span>
              <ActionButton
                tone="primary"
                size="sm"
                loading={busy}
                onClick={() => void submitAnswers()}
                data-testid="submit-api-answers"
              >
                提交回答并重跑
              </ActionButton>
            </div>
          </div>
        </section>
      ) : null}

      <section className="panel mt14" data-testid="api-files">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <FileText size={15} aria-hidden /> 生成 / 修改的文件
            </div>
            <div className="panel-sub">可逐个查看生成结果；点击「查看」打开文件内容或摘要。</div>
          </div>
          <div className="row">
            {passed ? (
              <Chip tone="green">证据门禁通过</Chip>
            ) : open > 0 ? (
              <Chip tone="amber">已阻塞</Chip>
            ) : (
              <Chip tone="blue">运行中</Chip>
            )}
            <button
              type="button"
              className="quiet-link fsp-plain-btn"
              onClick={() => void actions.openLog(iteration.id, 'API 运行日志', 'stages/api/round-01.json')}
            >
              打开完整日志 →
            </button>
          </div>
        </div>
        <div className="panel-body" style={{ paddingTop: 2, paddingBottom: 2 }}>
          {files.length === 0 ? (
            <div className="task-row compact">
              <div className="task-main">
                <div className="task-desc">
                  {running ? 'Agent 正在生成接口类型与统一函数…' : '尚无生成文件；API 阶段完成后会出现在这里。'}
                </div>
              </div>
            </div>
          ) : (
            files.map((file) => {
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
                    <div className="caption">{file.summary ?? (file.change === 'added' ? '新增文件' : '修改文件')}</div>
                  </div>
                  <button
                    type="button"
                    className="quiet-link is-primary fsp-plain-btn"
                    onClick={() => openFile(file.path, file.content, file.summary)}
                  >
                    查看
                  </button>
                </div>
              );
            })
          )}
        </div>
      </section>

      <section className="panel mt14">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <Blocks size={15} aria-hidden /> 结果不符合预期？
            </div>
          </div>
          <span className="caption">告诉 Agent 怎么改</span>
        </div>
        <div className="panel-body">
          <Textarea
            aria-label="API 结果修改说明"
            data-testid="api-feedback"
            placeholder="例如：分页类型应该复用 PageResult；库存错误码沿用旧接口的 error.code……"
            rows={3}
            value={text}
            disabled={!canFeedback}
            onChange={(event) => setText(event.target.value)}
          />
          <div className="row between mt12">
            <span className="caption">
              {canFeedback
                ? '提交后在当前 API 阶段会话重新生成，不新建任务线。'
                : 'API 阶段已通过并进入后续阶段；如需调整请通过验收反馈或 Mock 回收提交。'}
            </span>
            <ActionButton
              tone="primary"
              size="sm"
              loading={busy}
              disabled={!canFeedback || !text.trim()}
              icon={<Send size={13} aria-hidden />}
              onClick={() => void submitFeedback()}
              data-testid="submit-api-feedback"
            >
              让 Agent 修改
            </ActionButton>
          </div>
        </div>
      </section>
    </>
  );
}
