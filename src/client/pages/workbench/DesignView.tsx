import { useState } from 'react';
import { Check, ExternalLink, Layers, Send, Sparkles } from 'lucide-react';
import { ActionButton } from '../../components/ActionButton';
import { Chip } from '../../components/Chip';
import { SimpleSummary } from '../../components/SimpleSummary';
import { Textarea } from '../../components/Form';
import { useApp } from '../../state/AppContext';
import type { Iteration } from '../../types';

export function DesignView({ iteration }: { iteration: Iteration }) {
  const { state, actions } = useApp();
  const stage = iteration.stages.design;
  const [text, setText] = useState('');
  const busy = Boolean(state.busy[`design:${iteration.id}`]);

  if (!stage) return null;

  if (stage.status === 'skipped') {
    return (
      <>
        <SimpleSummary
          kicker="页面设计"
          title="本迭代无需页面设计"
          description={
            stage.skipReason ?? '已批准的任务清单中没有「是否需要页面设计 = true」的任务，本阶段自动跳过并留痕。'
          }
        />
        <div className="subtle-note mt14">
          <Check size={13} aria-hidden /> 已跳过原因已写入日志；实现准备会在 API 实现通过后继续。
        </div>
      </>
    );
  }

  const designs = stage.designs ?? [];
  const approvedCount = designs.filter((design) => design.approved).length;
  const pendingCount = designs.length - approvedCount;
  const passed = stage.status === 'passed';
  const link = stage.link ?? designs[0]?.link ?? '';
  const version = Math.max(1, ...designs.map((design) => design.version), stage.round);
  const running = stage.status === 'running' || busy;

  const submitFeedback = async () => {
    const message = text.trim() || '用户已在 Artideck 完成标注，请读取最新工程并修改。';
    const ok = await actions.submitDesignFeedback(iteration.id, message);
    if (ok) setText('');
  };

  const approveAll = async () => {
    for (const design of designs) {
      if (design.approved) continue;
      const ok = await actions.approveDesign(iteration.id, design.taskId);
      if (!ok) return;
    }
  };

  return (
    <>
      <SimpleSummary
        kicker="页面设计"
        title={
          passed
            ? '页面设计已全部通过并冻结'
            : running
              ? designs.length > 0
                ? 'Agent 正在按说明迭代页面设计…'
                : 'Agent 正在用 Artideck 产出页面设计…'
              : '在 Artideck 中查看并标注'
        }
        description={
          passed
            ? '最终设计版本已进入后续任务提示词；如需修改请通过验收反馈或 Mock 回收。'
            : '插件不读取批注内容；Agent 会读取最新 Artideck 工程与你填写的修改说明。'
        }
        metrics={[
          { value: pendingCount, label: '设计待审批', tone: pendingCount > 0 ? 'wait' : undefined },
          { value: approvedCount, label: '已通过', tone: approvedCount > 0 ? 'ok' : undefined },
        ]}
      />
      <section className="panel mt14" data-testid="design-panel">
        <div className="panel-head">
          <div>
            <div className="panel-title">
              <Sparkles size={15} aria-hidden /> Artideck 设计稿
            </div>
            <div className="panel-sub">设计任务：{designs.map((design) => design.taskId).join(' / ') || '—'}</div>
          </div>
          <Chip tone="neutral">版本 v{version}</Chip>
        </div>
        <div className="panel-body">
          <div className="row between">
            <div className="row">
              <div className="icon-tile info">
                <Layers size={15} aria-hidden />
              </div>
              <div>
                <div className="strong">
                  {iteration.title} · {designs.length} 个页面
                </div>
                <div className="caption">
                  {passed
                    ? '设计已冻结；最终版本进入后续任务提示词。'
                    : `最新标注：用户${stage.status === 'running' ? '正在' : '刚刚'}在 Artideck 中完成`}
                </div>
              </div>
            </div>
            {link ? (
              <a
                className="btn btn-primary btn-sm"
                href={link}
                target="_blank"
                rel="noreferrer"
                data-testid="open-artideck"
              >
                <ExternalLink size={13} aria-hidden /> 打开 Artideck
              </a>
            ) : (
              <Chip tone="amber">Artideck 链接待生成</Chip>
            )}
          </div>

          <div className="divider-title mt16">
            <span>告诉 Agent 如何修改</span>
            <span className="caption">可选；也可以只在 Artideck 中标注</span>
          </div>
          <div className="feedback-box">
            <Textarea
              aria-label="修改说明"
              data-testid="design-feedback"
              placeholder="例如：筛选区太重，只保留关键字与状态筛选；SKU 弹窗减少一行说明……"
              rows={3}
              value={text}
              disabled={passed}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <div className="row between mt12">
            <span className="caption">提交后复用同一阶段会话，重新读取 Artideck 最新版本并迭代设计。</span>
            <div className="row">
              {!passed ? (
                <ActionButton
                  tone="primary"
                  size="sm"
                  loading={running}
                  icon={<Send size={13} aria-hidden />}
                  onClick={() => void submitFeedback()}
                  data-testid="submit-design-feedback"
                >
                  提交给 Agent 修改
                </ActionButton>
              ) : null}
            </div>
          </div>

          {!passed ? (
            <div className="row between mt14">
              <div className="caption">
                在 Artideck 完成查看 / 标注后，确认设计稿可进入实现；审批通过后设计产物冻结。
              </div>
              <ActionButton
                tone="clear"
                size="sm"
                icon={<Check size={13} aria-hidden />}
                disabled={designs.length === 0 || pendingCount === 0 || running}
                onClick={() => void approveAll()}
                data-testid="approve-design"
              >
                审批通过页面设计（{pendingCount}）
              </ActionButton>
            </div>
          ) : (
            <div className="banner success mt14">
              <Check size={14} aria-hidden />
              <div>
                <b>页面设计已通过。</b> {designs.length} 个设计任务版本已冻结；进入后续任务提示词的只会是最终版本。
              </div>
            </div>
          )}
        </div>
      </section>
      <div className="subtle-note mt14">
        <Sparkles size={13} aria-hidden /> 第三方设计链接：
        <span className="caption">即将支持（不可输入、不可保存、不参与 Agent 输入）</span>
      </div>
    </>
  );
}
