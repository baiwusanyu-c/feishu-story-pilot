import { useEffect, useState } from 'react';
import { FolderOpen, KeyRound, RefreshCw } from 'lucide-react';
import { ActionButton } from './ActionButton';
import { Chip } from './Chip';
import { DialogFooter, Drawer, Modal } from './Drawer';
import { FormField, Input, Select, Textarea } from './Form';
import { useApp } from '../state/AppContext';
import { CONNECTOR_STATUS_CHIP, relativeTime } from '../lib/format';
import type { AgentKind, Project } from '../types';

function parseReferenceFilesText(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    ),
  ];
}

function ProjectSettingsBody({
  project,
  onClose,
  scope = 'full',
}: {
  project: Project;
  onClose: () => void;
  scope?: 'full' | 'defaults';
}) {
  const { state, actions } = useApp();
  const defaultsOnly = scope === 'defaults';
  const source = state.snapshot?.settings;
  const [agent, setAgent] = useState<AgentKind>(project.defaults.agent);
  const [mockPrefix, setMockPrefix] = useState(project.defaults.apiMockPrefix);
  const [realPrefix, setRealPrefix] = useState(project.defaults.apiRealPrefix);
  const [targetBranch, setTargetBranch] = useState(project.defaults.targetBranch);
  const [referenceFilesText, setReferenceFilesText] = useState(project.defaults.referenceFiles.join('\n'));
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
    if (defaultsOnly || !apifox?.configured) return;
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
    // Only preload once per form mount; later refreshes are explicit user actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, defaultsOnly]);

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
        setReferenceFilesText((current) =>
          [...new Set([...parseReferenceFilesText(current), ...result.files])].join('\n'),
        );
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
          referenceFiles: parseReferenceFilesText(referenceFilesText),
        },
      });
      if (!ok) return;
      if (!defaultsOnly) await actions.saveProjectSelfCheck(project.id, selfCheck.trim() ? selfCheck : null);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <section className="panel inset">
        {!defaultsOnly ? (
          <div className="panel-head no-border">
            <div>
              <div className="panel-title">默认配置</div>
            </div>
          </div>
        ) : null}
        <div className="panel-body">
          {!defaultsOnly ? (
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
          ) : null}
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
            hint="每行一个路径，可直接手写，也可通过「选择本地文件」追加。参考文件只读，用于学习项目现有 API 分层、命名与类型风格；仓库内文件保存相对路径。"
          >
            <Textarea
              aria-label="默认参考文件"
              rows={4}
              value={referenceFilesText}
              placeholder={'packages/panel/src/api/commodity.ts\npackages/panel/src/api/types/commodity.d.ts'}
              onChange={(event) => setReferenceFilesText(event.target.value)}
              data-testid="project-ref-input"
            />
            <div className="row gap8 mt8">
              <ActionButton
                tone="clear"
                size="sm"
                icon={<FolderOpen size={13} aria-hidden />}
                loading={pickingFiles}
                onClick={() => void pickReferenceFiles()}
                data-testid="project-ref-pick"
              >
                选择本地文件
              </ActionButton>
              <span className="caption">打开系统文件选择器，支持多选；选中路径会追加到文本末尾。</span>
            </div>
          </FormField>
        </div>
      </section>
      {!defaultsOnly ? (
        <>
          <section className="panel inset" data-testid="project-apifox-section">
            <div className="panel-head no-border">
              <div>
                <div className="panel-title">
                  <KeyRound size={14} aria-hidden /> Apifox MCP（项目级）
                </div>
                <div className="panel-sub">
                  访问令牌在「设置 → 连接器与凭证」全局配置；这里选择当前项目使用的 Apifox
                  项目与分支，迭代与任务自动继承。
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
                <div className="row fsp-action-row">
                  <ActionButton
                    tone="clear"
                    size="sm"
                    disabled={!apifox?.configured}
                    onClick={() => void testApifox()}
                    data-testid="project-apifox-test"
                  >
                    测试连接
                  </ActionButton>
                  <ActionButton
                    tone="primary"
                    size="sm"
                    loading={Boolean(state.busy[`project-apifox:${project.id}`])}
                    onClick={() => void saveApifox()}
                    data-testid="project-apifox-save"
                  >
                    保存并测试 Apifox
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
                  rows={4}
                  placeholder="留空则继承全局默认或内置模板"
                  onChange={(event) => setSelfCheck(event.target.value)}
                />
              </FormField>
              <div className="caption mt8">
                路径：<span className="mono-code">.story-pilot/self-check.md</span>。恢复继承请清空后保存。
              </div>
            </div>
          </section>
        </>
      ) : null}
      <DialogFooter>
        <div className="side-actions">
          <ActionButton tone="clear" size="sm" onClick={onClose}>
            取消
          </ActionButton>
          <ActionButton
            tone="primary"
            size="sm"
            loading={busy}
            onClick={() => void save()}
            data-testid="save-project-settings"
          >
            {defaultsOnly ? '保存配置' : '保存项目设置'}
          </ActionButton>
        </div>
      </DialogFooter>
    </>
  );
}

export function ProjectSettingsDrawer({ project, onClose }: { project: Project; onClose: () => void }) {
  return (
    <Drawer
      title="项目设置"
      caption={`${project.title} · 项目默认不会影响进行中的迭代；新建设计时继承。`}
      top={<Chip tone="brand">项目设置</Chip>}
      onClose={onClose}
      testId="project-settings-drawer"
    >
      <ProjectSettingsBody project={project} onClose={onClose} />
    </Drawer>
  );
}

export function ProjectSettingsModal({ project, onClose }: { project: Project; onClose: () => void }) {
  return (
    <Modal
      title="项目级配置"
      description={`${project.title} · 项目默认不会影响进行中的迭代；新建设计时继承。`}
      onClose={onClose}
      testId="wizard-project-settings-dialog"
      width={760}
    >
      <ProjectSettingsBody project={project} onClose={onClose} scope="defaults" />
    </Modal>
  );
}
