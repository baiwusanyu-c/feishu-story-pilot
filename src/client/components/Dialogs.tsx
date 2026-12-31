import { useEffect, useState } from 'react';
import { Check, ExternalLink, FolderOpen, KeyRound, RefreshCw } from 'lucide-react';
import { ActionButton } from './ActionButton';
import { Chip } from './Chip';
import { Modal } from './Drawer';
import { FormField, Input, Select, Textarea } from './Form';
import { useApp } from '../state/AppContext';
import { toast } from '@/toast';
import { API_SOURCE_HINTS, API_SOURCE_LABELS, apiSourceLabel } from '../lib/format';
import type {
  ApiSourceKind,
  ConnectorKind,
  FeishuSpace,
  FeishuWorkflowNode,
  LogResult,
  ProjectProbe,
  RemoteStory,
  SkillContent,
} from '../types';
import type { PickDirectory } from '../directory-picker';

function DialogCancel({ onClick, label = '取消', testId }: { onClick: () => void; label?: string; testId: string }) {
  return (
    <ActionButton tone="clear" size="md" onClick={onClick} data-testid={testId}>
      {label}
    </ActionButton>
  );
}

/* ------------------------------------------------------------------ add project */

function AddProjectDialog({ pickDirectory, prefill }: { pickDirectory?: PickDirectory; prefill?: string }) {
  const { state, actions, api } = useApp();
  const [path, setPath] = useState(prefill ?? '');
  const [probe, setProbe] = useState<ProjectProbe | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [picking, setPicking] = useState(false);
  const submitting = Boolean(state.busy['add-project']);

  const runProbe = async (value: string) => {
    const target = value.trim();
    setProbe(null);
    setError(null);
    if (!target) {
      setError('请填写或选择本地项目文件夹的绝对路径');
      return;
    }
    setProbing(true);
    try {
      const result = await api.probeProject(target);
      setProbe(result);
      if (result.existingProjectId) setError(`同一路径已经加载过：${result.existingProjectId}`);
      if (result.platform === 'unsupported')
        setError('远端平台不受支持：可以查看，但不能启动需要自动提交 MR / PR 的迭代');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setProbing(false);
    }
  };

  const pick = async () => {
    if (!pickDirectory) {
      setError('当前环境没有可用的系统文件夹选择器，请直接输入项目文件夹的绝对路径。');
      return;
    }
    setPicking(true);
    try {
      const picked = await pickDirectory();
      if (picked) {
        setPath(picked);
        void runProbe(picked);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPicking(false);
    }
  };

  const submit = async () => {
    if (!path.trim()) return setError('请填写本地项目文件夹的绝对路径');
    const ok = await actions.addProject(path.trim());
    if (ok) actions.closeDialog();
  };

  return (
    <Modal
      title="添加本地项目"
      description="选择一个本地 Git 仓库文件夹；插件自动探测远端平台、Trellis 与可用 Code Agent。"
      onClose={() => actions.closeDialog()}
      testId="add-project-dialog"
      footer={
        <>
          <span className="caption">只读取仓库信息，不会修改你的主检出。</span>
          <div className="row">
            <DialogCancel onClick={() => actions.closeDialog()} testId="add-project-cancel" />
            <ActionButton
              tone="primary"
              size="md"
              loading={submitting}
              disabled={Boolean(error) || !probe || Boolean(probe?.existingProjectId)}
              onClick={() => void submit()}
              data-testid="add-project-submit"
            >
              关联项目
            </ActionButton>
          </div>
        </>
      }
    >
      <FormField label="本地文件夹路径">
        <div className="row">
          <Input
            className="fsp-text-input grow"
            aria-label="本地文件夹路径"
            placeholder="D:\\chapanda-project\\panda-claw-web"
            value={path}
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                void runProbe(path);
              }
            }}
            data-testid="add-project-path"
          />
          <ActionButton
            tone="clear"
            size="sm"
            loading={picking}
            icon={<FolderOpen size={13} aria-hidden />}
            onClick={() => void pick()}
            data-testid="add-project-pick"
          >
            选择文件夹
          </ActionButton>
        </div>
      </FormField>
      <div className="row mt10">
        <ActionButton
          tone="clear"
          size="sm"
          loading={probing}
          onClick={() => void runProbe(path)}
          data-testid="add-project-probe"
        >
          探测仓库
        </ActionButton>
        <span className="caption">会规范化到 Git 顶层目录，并检查远端平台与 Trellis。</span>
      </div>
      {error ? (
        <div className="banner error mt12" role="alert" data-testid="add-project-error">
          <div>{error}</div>
        </div>
      ) : null}
      {probe ? (
        <div className="panel flat mt12" style={{ padding: 13 }} data-testid="add-project-probe-result">
          <div className="row between">
            <div className="strong">{probe.title}</div>
            <Chip tone={probe.platform === 'unsupported' ? 'amber' : 'green'}>
              {probe.platform === 'github' ? 'GitHub' : probe.platform === 'yunxiao' ? '云效' : '未支持的远端'}
            </Chip>
          </div>
          <div className="kv-grid mt10">
            <div className="kv">
              <div className="k">仓库根目录</div>
              <div className="v mono" style={{ fontSize: 10 }}>
                {probe.toplevel}
              </div>
            </div>
            <div className="kv">
              <div className="k">默认分支 / 当前分支</div>
              <div className="v">
                {probe.defaultBranch} / {probe.currentBranch ?? '—'}
              </div>
            </div>
            <div className="kv">
              <div className="k">Trellis</div>
              <div className="v">{probe.trellisOk ? `可用 ${probe.trellisVersion ?? ''}` : '未就绪'}</div>
            </div>
            <div className="kv">
              <div className="k">工作区</div>
              <div className="v">{probe.dirty ? '有未提交改动' : '干净'}</div>
            </div>
          </div>
          <div className="row wrap mt10">
            {probe.agents.map((agent) => (
              <Chip key={agent.kind} tone={agent.available ? 'brand' : 'neutral'}>
                {agent.label} {agent.available ? '可用' : '不可用'}
              </Chip>
            ))}
          </div>
          {probe.warnings.length > 0 ? (
            <div className="banner warn mt10">
              <div>{probe.warnings.join('；')}</div>
            </div>
          ) : null}
        </div>
      ) : null}
    </Modal>
  );
}

/* ------------------------------------------------------------------ confirm / info */

function ConfirmDialog() {
  const { state, actions } = useApp();
  const dialog = state.dialog;
  if (!dialog || dialog.kind !== 'confirm') return null;
  const busy = Object.keys(state.busy).some((key) => key.startsWith('confirm:'));
  return (
    <Modal
      title={dialog.title}
      description={dialog.description}
      onClose={() => actions.closeDialog()}
      testId="confirm-dialog"
      width={560}
      footer={
        <div className="row right" style={{ marginLeft: 'auto' }}>
          <DialogCancel onClick={() => actions.closeDialog()} testId="confirm-cancel" />
          <ActionButton
            tone={dialog.tone === 'danger' ? 'danger' : 'primary'}
            size="md"
            loading={busy}
            onClick={() => void actions.confirmDialogAction()}
            data-testid="confirm-submit"
          >
            {dialog.confirmLabel}
          </ActionButton>
        </div>
      }
    >
      <div className="caption">
        请确认以上操作；涉及本地数据时只删除插件侧记录，不删除仓库文件、分支、worktree 或日志。
      </div>
    </Modal>
  );
}

function InfoDialog() {
  const { state, actions } = useApp();
  const dialog = state.dialog;
  if (!dialog || dialog.kind !== 'info') return null;
  const multiline = dialog.message.includes('\n');
  return (
    <Modal
      title={dialog.title}
      onClose={() => actions.closeDialog()}
      testId="info-dialog"
      footer={
        <ActionButton tone="primary" size="md" onClick={() => actions.closeDialog()} data-testid="info-close">
          关闭
        </ActionButton>
      }
    >
      {multiline ? (
        <pre className="code-block" data-testid="info-content">
          {dialog.message}
        </pre>
      ) : (
        <div className="task-desc">{dialog.message}</div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ binding */

function BindingDialog({ projectId }: { projectId: string }) {
  const { state, actions } = useApp();
  const project = state.snapshot?.projects.find((item) => item.id === projectId);
  const binding = project?.binding;
  const feishu = state.snapshot?.settings.connectors.find((item) => item.kind === 'feishuProject');
  const [connectorId] = useState(binding?.connectorId ?? 'feishuProject');
  const [spaces, setSpaces] = useState<FeishuSpace[]>([]);
  const [spacesLoaded, setSpacesLoaded] = useState(false);
  const [spacesError, setSpacesError] = useState<string | null>(null);
  const [projectKey, setProjectKey] = useState(binding?.projectKey ?? '');
  const [projectName, setProjectName] = useState(binding?.projectName ?? '');
  const [projectSimpleName, setProjectSimpleName] = useState<string | null>(binding?.projectSimpleName ?? null);
  const [storiesState, setStoriesState] = useState<{
    key: string;
    stories: RemoteStory[];
    error: string | null;
  }>({ key: '', stories: [], error: null });
  const [workItemId, setWorkItemId] = useState(binding?.sampleWorkItemId ?? '');
  const [nodesState, setNodesState] = useState<{
    key: string;
    nodes: FeishuWorkflowNode[];
    error: string | null;
  }>({ key: '', nodes: [], error: null });
  const [selectedNode, setSelectedNode] = useState<FeishuWorkflowNode | null>(
    binding?.devNodeId
      ? { id: binding.devNodeId, key: binding.devNodeId, name: binding.devNodeName ?? '', status: null }
      : null,
  );
  const busy = Boolean(state.busy[`binding:${projectId}`]);
  const spacesLoading = Boolean(feishu?.configured) && !spacesLoaded;
  const storiesView = storiesState.key === projectKey ? storiesState : null;
  const stories = storiesView?.stories ?? [];
  const storiesError = storiesView?.error ?? null;
  const storiesLoading = Boolean(feishu?.configured && projectKey) && !storiesView;
  const nodesKey = projectKey && workItemId ? `${projectKey}:${workItemId}` : '';
  const nodesView = nodesState.key === nodesKey ? nodesState : null;
  const nodes = nodesView?.nodes ?? [];
  const nodesError = nodesView?.error ?? null;
  const nodesLoading = Boolean(feishu?.configured && nodesKey) && !nodesView;
  const loading = spacesLoading || storiesLoading || nodesLoading;
  const canSubmit = Boolean(
    feishu?.configured &&
    !loading &&
    !spacesError &&
    !storiesError &&
    !nodesError &&
    projectKey &&
    workItemId &&
    selectedNode,
  );

  // Load authorized spaces from the configured connector.
  useEffect(() => {
    if (!feishu?.configured) return undefined;
    let alive = true;
    void actions
      .listFeishuSpaces(projectId)
      .then((result) => {
        if (!alive) return;
        if (!result?.ok) {
          setSpaces([]);
          setSpacesError(result?.message ?? '读取飞书空间失败，请检查连接器凭证');
          return;
        }
        const list = result.spaces ?? [];
        setSpaces(list);
        const seedKey = binding?.projectKey ?? '';
        const matched = seedKey
          ? list.find((space) => [space.id, space.simpleName, space.name].includes(seedKey))
          : null;
        if (matched) {
          setProjectKey(matched.id);
          setProjectName(matched.name ?? '');
          setProjectSimpleName(matched.simpleName ?? null);
        } else if (!seedKey && list.length === 1) {
          setProjectKey(list[0].id);
          setProjectName(list[0].name ?? '');
          setProjectSimpleName(list[0].simpleName ?? null);
        }
      })
      .finally(() => {
        if (alive) setSpacesLoaded(true);
      });
    return () => {
      alive = false;
    };
    // Spaces are loaded once per dialog mount; changing snapshots must not reset user selections.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, feishu?.configured]);

  // Load the current account's participating stories/iterations for the selected space.
  useEffect(() => {
    if (!feishu?.configured || !projectKey) return undefined;
    let alive = true;
    void actions.listFeishuStories(projectId, projectKey).then((result) => {
      if (!alive) return;
      if (!result?.ok) {
        setStoriesState({
          key: projectKey,
          stories: [],
          error: result?.message ?? '读取我参与的迭代 / 需求失败',
        });
        setWorkItemId('');
        return;
      }
      const list = result.stories ?? [];
      setStoriesState({ key: projectKey, stories: list, error: null });
      setWorkItemId((current) => {
        if (current && list.some((story) => story.workItemId === current)) return current;
        const preferred = binding?.sampleWorkItemId
          ? list.find((story) => story.workItemId === binding.sampleWorkItemId)
          : null;
        return preferred?.workItemId ?? list[0]?.workItemId ?? '';
      });
    });
    return () => {
      alive = false;
    };
    // Story loading is keyed by the selected space.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectKey, feishu?.configured]);

  // Load workflow nodes for the selected story and preselect the dev-integration node.
  useEffect(() => {
    if (!feishu?.configured || !nodesKey) return undefined;
    if (!stories.some((story) => story.workItemId === workItemId)) return undefined;
    let alive = true;
    void actions.listFeishuWorkItemNodes(projectId, projectKey, workItemId).then((result) => {
      if (!alive) return;
      if (!result?.ok) {
        setNodesState({
          key: nodesKey,
          nodes: [],
          error: result?.message ?? '读取该迭代的工作流节点失败',
        });
        return;
      }
      const list = result.nodes ?? [];
      setNodesState({ key: nodesKey, nodes: list, error: null });
      setSelectedNode((current) => {
        const currentId = current?.key || current?.id || '';
        const matched =
          list.find((node) => node.key === currentId || node.id === currentId) ??
          list.find((node) => current?.name && node.name === current.name) ??
          list.find((node) => /开发.*联调/.test(node.name)) ??
          (list.length === 1 ? list[0] : null) ??
          null;
        return matched;
      });
    });
    return () => {
      alive = false;
    };
    // Node loading is keyed by the selected space + story; the story list only gates the request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectKey, workItemId, nodesKey, stories, feishu?.configured]);

  const spaceOptions = [...spaces];
  if (projectKey && !spaceOptions.some((space) => space.id === projectKey)) {
    const current = binding && projectKey === binding.projectKey ? binding : null;
    spaceOptions.unshift({
      id: projectKey,
      name: current?.projectName ?? (projectName || projectKey),
      simpleName: current?.projectSimpleName ?? projectSimpleName,
    });
  }
  const nodeOptions = [...nodes];
  if (selectedNode && !nodeOptions.some((node) => node.key === selectedNode.key)) {
    nodeOptions.unshift(selectedNode);
  }

  const selectSpace = (value: string) => {
    const matched = spaces.find((space) => space.id === value);
    setProjectKey(value);
    setProjectName(matched?.name ?? '');
    setProjectSimpleName(matched?.simpleName ?? null);
    setWorkItemId('');
    setSelectedNode(null);
  };

  const selectStory = (value: string) => {
    setWorkItemId(value);
  };

  const selectNode = (value: string) => {
    setSelectedNode(nodeOptions.find((node) => node.key === value) ?? null);
  };

  const save = async () => {
    if (!selectedNode || !projectKey || !workItemId) return;
    const ok = await actions.saveBinding(projectId, {
      connectorId,
      projectKey,
      projectName: projectName.trim() || null,
      projectSimpleName: projectSimpleName?.trim() || null,
      devNodeId: selectedNode.key || selectedNode.id,
      devNodeName: selectedNode.name || null,
      sampleWorkItemId: workItemId || null,
      accountLabel: binding?.accountLabel ?? feishu?.accountLabel ?? null,
    });
    if (ok) actions.closeDialog();
  };

  return (
    <Modal
      title="配置飞书绑定"
      description="空间、参与迭代与工作流节点都从当前飞书项目凭证读取；选择空间与账户参与的迭代后，带出该迭代的「开发联调节点」。"
      onClose={() => actions.closeDialog()}
      testId="binding-dialog"
      width={620}
      footer={
        <>
          <span className="caption">保存前会校验空间与节点可访问；外部标题只用于展示。</span>
          <div className="row">
            <DialogCancel onClick={() => actions.closeDialog()} testId="binding-cancel" />
            <ActionButton
              tone="primary"
              size="md"
              loading={busy}
              disabled={!canSubmit}
              onClick={() => void save()}
              data-testid="binding-save"
            >
              保存绑定
            </ActionButton>
          </div>
        </>
      }
    >
      {feishu && !feishu.configured ? (
        <div className="banner warn" role="alert">
          <div>
            <b>飞书项目连接器尚未配置。</b> 请先到「设置 → 连接器与凭证」配置并测试连接。
            <button
              type="button"
              className="quiet-link is-primary fsp-plain-btn mt6"
              onClick={() => {
                actions.closeDialog();
                actions.goSettings('connectors');
              }}
              data-testid="binding-go-settings"
            >
              去配置飞书项目连接器 →
            </button>
          </div>
        </div>
      ) : null}
      <div className="stack gap12" style={{ marginTop: 0 }}>
        <FormField
          label="飞书空间"
          hint={
            spacesLoading
              ? '正在读取有权限的空间…'
              : spacesError
                ? spacesError
                : spaces.length
                  ? '来自当前飞书项目凭证；列表会随凭证权限变化。'
                  : '当前凭证下没有可选择的飞书空间。'
          }
        >
          <Select
            aria-label="飞书空间"
            className="fsp-binding-select"
            value={projectKey}
            disabled={!feishu?.configured || spacesLoading || !spaceOptions.length}
            onChange={(event) => selectSpace(event.target.value)}
            data-testid="binding-space"
          >
            <option value="">请选择飞书空间</option>
            {spaceOptions.map((space) => (
              <option key={space.id} value={space.id}>
                {space.name || space.simpleName || space.id}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          label="我参与的迭代 / 需求"
          hint={
            storiesLoading
              ? '正在读取账号参与的迭代 / 需求…'
              : storiesError
                ? storiesError
                : !projectKey
                  ? '先选择飞书空间。'
                  : !storiesLoading && stories.length === 0
                    ? '当前空间下没有账号参与的迭代 / 需求。'
                    : '读取自当前空间里账号参与的需求，用于带出工作流节点。'
          }
        >
          <Select
            aria-label="我参与的迭代 / 需求"
            className="fsp-binding-select"
            value={workItemId}
            disabled={!feishu?.configured || !projectKey || storiesLoading || stories.length === 0}
            onChange={(event) => selectStory(event.target.value)}
            data-testid="binding-story"
          >
            <option value="">请选择迭代 / 需求</option>
            {stories.map((story) => (
              <option key={story.workItemId} value={story.workItemId}>
                #{story.workItemId} · {story.title}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField
          label="开发联调节点"
          hint={
            nodesLoading
              ? '正在读取该迭代的工作流节点…'
              : nodesError
                ? nodesError
                : !workItemId
                  ? '先选择迭代 / 需求。'
                  : !nodesLoading && nodes.length === 0
                    ? '该迭代没有可读取的工作流节点。'
                    : '默认选中工作流里的「开发联调」节点；节点 key 会绑定到项目并由新迭代沿用。'
          }
        >
          <Select
            aria-label="开发联调节点"
            className="fsp-binding-select"
            value={selectedNode?.key ?? ''}
            disabled={!feishu?.configured || !workItemId || nodesLoading || nodeOptions.length === 0}
            onChange={(event) => selectNode(event.target.value)}
            data-testid="binding-node"
          >
            <option value="">请选择开发联调节点</option>
            {nodeOptions.map((node) => (
              <option key={node.key} value={node.key}>
                {node.name}
              </option>
            ))}
          </Select>
        </FormField>
      </div>
      <div className="subtle-note mt12">
        <KeyRound size={13} aria-hidden /> 原始凭证只存宿主凭据库或外部文件引用；这里只保存
        connectorId、空间标识、迭代标识与开发联调节点 key。
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ recovery config */

function RecoveryConfigDialog({ iterationId }: { iterationId: string }) {
  const { state, actions } = useApp();
  const iteration = state.snapshot?.iterations.find((item) => item.id === iterationId);
  const initialSource: ApiSourceKind =
    iteration?.config.apiSource === 'apifox' ||
    iteration?.config.apiSource === 'yunxiao' ||
    iteration?.config.apiSource === 'local-md'
      ? iteration.config.apiSource
      : 'feishu-doc';
  const [source, setSource] = useState<ApiSourceKind>(initialSource);
  const [location, setLocation] = useState('');
  const busy = Boolean(state.busy[`recovery:${iterationId}`]);
  const sources: ApiSourceKind[] = ['apifox', 'yunxiao', 'local-md', 'feishu-doc'];
  const label =
    source === 'apifox'
      ? '连接器与范围'
      : source === 'yunxiao'
        ? '云效文件链接'
        : source === 'local-md'
          ? '本地 Markdown 路径'
          : '飞书云文档链接';
  const canSubmit = Boolean(location.trim());

  const submit = async () => {
    if (!location.trim()) {
      toast.error('请填写文档链接或文件定位');
      return;
    }
    const isLink = source === 'yunxiao' || source === 'feishu-doc';
    const ok = await actions.recoveryConfigureDocs(iterationId, {
      apiSource: source,
      apiLocation: location.trim(),
      apiLink: isLink ? location.trim() : null,
    });
    if (ok) actions.closeDialog();
  };

  return (
    <Modal
      title="配置 API 文档并重跑 API 实现"
      description="选择一种接口文档来源，提供链接或定位；保存后先重跑 API 实现，再根据重跑结果修改一遍项目代码：调用点、页面 / 业务适配、相关实现与类型都要同步更新。"
      onClose={() => actions.closeDialog()}
      testId="recovery-config-dialog"
      footer={
        <>
          <span className="caption">本次配置只用于当前迭代的 Mock 回收阶段。</span>
          <div className="row">
            <DialogCancel onClick={() => actions.closeDialog()} testId="recovery-config-cancel" />
            <ActionButton
              tone="primary"
              size="md"
              loading={busy}
              disabled={!canSubmit}
              icon={<RefreshCw size={13} aria-hidden />}
              onClick={() => void submit()}
              data-testid="recovery-config-submit"
            >
              保存、重跑并更新代码
            </ActionButton>
          </div>
        </>
      }
    >
      <div className="divider-title" style={{ marginTop: 0 }}>
        <span>API 文档来源</span>
      </div>
      <div className="source-grid" style={{ gridTemplateColumns: 'repeat(4,minmax(0,1fr))' }}>
        {sources.map((kind) => {
          const on = source === kind;
          return (
            <button
              key={kind}
              type="button"
              className={`source-card fsp-plain-btn${on ? ' is-on' : ''}`}
              aria-pressed={on}
              data-testid={`recovery-source-${kind}`}
              onClick={() => setSource(kind)}
            >
              {on ? (
                <span className="sc-check" aria-hidden>
                  <Check size={10} />
                </span>
              ) : null}
              <div className="sc-name">{API_SOURCE_LABELS[kind]}</div>
              <div className="sc-sub">{API_SOURCE_HINTS[kind]}</div>
            </button>
          );
        })}
      </div>
      <FormField label={label}>
        <Input
          className="fsp-text-input"
          aria-label={label}
          placeholder={
            source === 'apifox'
              ? 'Apifox · 商品中心 / 商品 / SKU / 库存'
              : source === 'local-md'
                ? 'docs/api/commodity.md'
                : 'https://chapanda.feishu.cn/docx/CommodityApiSpec'
          }
          value={location}
          onChange={(event) => setLocation(event.target.value)}
          data-testid="recovery-config-location"
        />
      </FormField>
      <div className="row between mt12">
        <span className="caption">将读取文档并作为本次 API 实现的真实接口文档来源。</span>
        <span className="quiet-link">将校验来源可读</span>
      </div>
      <div className="panel flat mt16" style={{ padding: '13px 14px' }}>
        <div className="strong">保存后自动执行</div>
        <div className="split-2 mt10">
          <div className="check-item">
            <i>1</i>
            <span>重跑 API 实现，生成新的接口结果</span>
          </div>
          <div className="check-item">
            <i>2</i>
            <span>更新 API 类型与统一接口函数</span>
          </div>
          <div className="check-item">
            <i>3</i>
            <span>
              <b>按重跑结果修改项目代码</b>：调用点、页面 / 业务适配、相关实现
            </span>
          </div>
          <div className="check-item">
            <i>4</i>
            <span>执行类型 / 构建校验，展示修改文件</span>
          </div>
        </div>
      </div>
      {iteration ? (
        <div className="caption mt12">
          当前迭代：#{iteration.workItemId} {iteration.title} · 现有来源 {apiSourceLabel(iteration.config.apiSource)}
        </div>
      ) : null}
    </Modal>
  );
}

/* ------------------------------------------------------------------ credential */

function DocLink({ href, children }: { href: string; children: string }) {
  return (
    <a className="fsp-doc-link" href={href} target="_blank" rel="noreferrer">
      {children}
      <ExternalLink size={11} aria-hidden />
    </a>
  );
}

type ConfigurableConnectorKind = Exclude<ConnectorKind, 'feishuProject' | 'feishuDoc'>;

const CONNECTOR_CONFIG: Record<
  ConfigurableConnectorKind,
  {
    title: string;
    description: string;
    tokenLabel: string;
    tokenPlaceholder: string;
    footer: string;
  }
> = {
  apifox: {
    title: 'Apifox MCP · 连接配置',
    description: '校验 API 访问令牌；Code Agent 通过 MCP 读取接口文档。',
    tokenLabel: 'API 访问令牌',
    tokenPlaceholder: '粘贴 Apifox API 访问令牌',
    footer: '插件只保存访问令牌并校验项目可见性。',
  },
  yunxiao: {
    title: '云效 Codeup · 连接配置',
    description: '校验代码库与合并请求权限；组织和仓库从项目 remote 自动识别。',
    tokenLabel: '个人访问令牌（PAT）',
    tokenPlaceholder: '粘贴云效个人访问令牌',
    footer: 'PAT 只用于 OpenAPI；Git push 凭据单独预检。',
  },
  github: {
    title: 'GitHub · 连接配置',
    description: '校验账号与仓库权限，用于创建 PR。',
    tokenLabel: 'Personal Access Token (PAT)',
    tokenPlaceholder: '粘贴 GitHub PAT（Fine-grained 或 Classic）',
    footer: '保存后自动验证账号与仓库访问。',
  },
};

const CONNECTOR_DOC_LINKS: Record<ConfigurableConnectorKind, Array<{ href: string; label: string }>> = {
  apifox: [
    { href: 'https://docs.apifox.com/8395000m0', label: '新版 MCP 官方配置' },
    { href: 'https://docs.apifox.com/apifox-mcp-server', label: 'Apifox MCP Server 文档' },
    { href: 'https://docs.apifox.com/api-access-token', label: '创建 API 访问令牌' },
  ],
  yunxiao: [
    {
      href: 'https://help.aliyun.com/zh/yunxiao/user-guide/personal-access-token',
      label: '创建个人访问令牌',
    },
    {
      href: 'https://help.aliyun.com/zh/yunxiao/developer-reference/listrepositories-query-code-base-list',
      label: '查询代码库 API',
    },
    {
      href: 'https://help.aliyun.com/zh/yunxiao/developer-reference/createchangerequest-create-merge-request',
      label: '创建合并请求 API',
    },
  ],
  github: [
    {
      href: 'https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens',
      label: '管理 Personal Access Token',
    },
    {
      href: 'https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens',
      label: 'Fine-grained 权限清单',
    },
    { href: 'https://docs.github.com/en/rest/pulls/pulls', label: '创建 PR API' },
  ],
};

function CredentialDialog({ kind }: { kind: ConnectorKind }) {
  const { state, actions } = useApp();
  const connector = state.snapshot?.settings.connectors.find((item) => item.kind === kind);
  const [value, setValue] = useState('');
  const [storageMode, setStorageMode] = useState<'dsh' | 'file'>('dsh');
  const [filePath, setFilePath] = useState('');
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const busy = Boolean(state.busy[`credential:${kind}`]);
  const importBusy = Boolean(state.busy['verify:import-feishu']);
  const isFeishuProject = kind === 'feishuProject';
  const isFeishuDoc = kind === 'feishuDoc';
  const canSave = isFeishuDoc
    ? Boolean(appId.trim() && appSecret.trim())
    : Boolean(value.trim()) || (storageMode === 'file' && Boolean(filePath.trim()));

  const save = async () => {
    const ok = isFeishuDoc
      ? await actions.saveCredential(kind, { appId: appId.trim(), appSecret: appSecret.trim() })
      : await actions.saveCredential(kind, {
          value: storageMode === 'file' ? (filePath.trim() ?? value.trim()) : value.trim(),
          storageMode,
          filePath: filePath.trim() || null,
        });
    if (ok) actions.closeDialog();
  };

  const importGlobal = async () => {
    const ok = await actions.importGlobalFeishu(kind === 'feishuDoc' ? 'feishuDoc' : 'feishuProject');
    if (ok) actions.closeDialog();
  };

  if (isFeishuProject) {
    return (
      <Modal
        title="飞书项目 · 连接配置"
        description="读取“我参与的需求”，并同步开发联调任务。"
        onClose={() => actions.closeDialog()}
        testId="credential-dialog"
        width={640}
        footer={
          <>
            <span className="caption">凭证仅保存到宿主凭据库。</span>
            <div className="row">
              <DialogCancel onClick={() => actions.closeDialog()} testId="credential-cancel" />
              <ActionButton
                tone="primary"
                size="md"
                loading={busy}
                disabled={!value.trim()}
                onClick={() => void save()}
                data-testid="credential-save"
              >
                保存并测试
              </ActionButton>
            </div>
          </>
        }
      >
        <div className="fsp-cred-section">
          <div className="fsp-cred-section-head">
            <div>
              <div className="fsp-cred-section-title">从全局 MCP 导入</div>
              <p>读取本机已配置的飞书项目 MCP。</p>
            </div>
            <ActionButton
              tone="clear"
              size="sm"
              className="fsp-cred-import-btn"
              loading={importBusy}
              onClick={() => void importGlobal()}
              data-testid="credential-import-global"
            >
              从全局 MCP 导入
            </ActionButton>
          </div>
        </div>

        <div className="fsp-cred-or">
          <span>或手动填写</span>
        </div>

        <div className="fsp-cred-section">
          <div className="fsp-cred-section-title">X-Mcp-Token</div>
          <p>飞书项目 → 左下角头像 → 配置 MCP。</p>
          <div className="mt12">
            <FormField
              label="X-Mcp-Token"
              hint={
                connector?.configured ? `当前已配置（尾号 ${connector.tail ?? '—'}）；保存新值会覆盖。` : '尚未配置'
              }
            >
              <Input
                className="fsp-text-input"
                aria-label="X-Mcp-Token"
                type="password"
                autoComplete="off"
                placeholder="粘贴 X-Mcp-Token"
                value={value}
                onChange={(event) => setValue(event.target.value)}
                data-testid="credential-value"
              />
            </FormField>
          </div>
          <div className="fsp-doc-links">
            <DocLink href="https://project.feishu.cn/b/helpcenter/1ykiuvvj/wzb3ycsc">在 AI 工具中连接 MCP</DocLink>
            <DocLink href="https://project.feishu.cn/b/helpcenter/1ykiuvvj/qaq5d7ru">飞书项目 MCP Server</DocLink>
          </div>
        </div>
      </Modal>
    );
  }

  if (isFeishuDoc) {
    return (
      <Modal
        title="飞书云文档 · 连接配置"
        description="读取 PRD 与飞书云文档。"
        onClose={() => actions.closeDialog()}
        testId="credential-dialog"
        width={720}
        footer={
          <>
            <span className="caption">保存后自动验证凭证。</span>
            <div className="row">
              <DialogCancel onClick={() => actions.closeDialog()} testId="credential-cancel" />
              <ActionButton
                tone="primary"
                size="md"
                loading={busy}
                disabled={!canSave}
                onClick={() => void save()}
                data-testid="credential-save"
              >
                保存并测试
              </ActionButton>
            </div>
          </>
        }
      >
        <div className="fsp-cred-section">
          <div className="fsp-cred-section-head">
            <div>
              <div className="fsp-cred-section-title">从全局 OpenAPI MCP 导入</div>
              <p>读取全局 lark-mcp 的 App ID / App Secret。</p>
            </div>
            <ActionButton
              tone="clear"
              size="sm"
              className="fsp-cred-import-btn"
              loading={importBusy}
              onClick={() => void importGlobal()}
              data-testid="credential-import-global"
            >
              从全局 MCP 导入
            </ActionButton>
          </div>
        </div>

        <div className="fsp-cred-or">
          <span>或使用企业自建应用</span>
        </div>

        <div className="fsp-cred-section">
          <div className="fsp-cred-section-title">企业自建应用</div>
          <div className="fsp-cred-form-grid mt10">
            <FormField
              label="App ID"
              hint={
                connector?.configured
                  ? `当前已配置（尾号 ${connector.tail ?? '—'}）；保存新值会覆盖。`
                  : '飞书开放平台凭证'
              }
            >
              <Input
                className="fsp-text-input"
                aria-label="App ID"
                autoComplete="off"
                placeholder="cli_xxxxxxxxxxxxxxxx"
                value={appId}
                onChange={(event) => setAppId(event.target.value)}
                data-testid="credential-app-id"
              />
            </FormField>
            <FormField label="App Secret" hint="仅保存到宿主凭据库。">
              <Input
                className="fsp-text-input"
                aria-label="App Secret"
                type="password"
                autoComplete="off"
                placeholder="粘贴 App Secret"
                value={appSecret}
                onChange={(event) => setAppSecret(event.target.value)}
                data-testid="credential-app-secret"
              />
            </FormField>
          </div>
          <ol className="fsp-cred-steps">
            <li>创建并发布企业自建应用。</li>
            <li>
              开通 <code>docx:document:readonly</code>。
            </li>
            <li>在目标文档「添加文档应用」。</li>
          </ol>
        </div>

        <div className="fsp-doc-links">
          <DocLink href="https://open.feishu.cn/document/uAjLw4CM/ukTMukTMukTM/mcp_integration/mcp_installation">
            创建自建应用
          </DocLink>
          <DocLink href="https://open.feishu.cn/document/ukTMukTMukTM/uczNzUjL3czM14yN3MTN#16c6475a">
            开通文档权限
          </DocLink>
          <DocLink href="https://open.feishu.cn/document/server-docs/docs/docs/docx-v1/document/raw_content">
            读取文档 API
          </DocLink>
        </div>
      </Modal>
    );
  }

  const genericKind = kind as ConfigurableConnectorKind;
  const meta = CONNECTOR_CONFIG[genericKind];

  return (
    <Modal
      title={meta.title}
      description={meta.description}
      onClose={() => actions.closeDialog()}
      testId="credential-dialog"
      width={660}
      footer={
        <>
          <span className="caption">{meta.footer}</span>
          <div className="row">
            <DialogCancel onClick={() => actions.closeDialog()} testId="credential-cancel" />
            <ActionButton
              tone="primary"
              size="md"
              loading={busy}
              disabled={!canSave}
              onClick={() => void save()}
              data-testid="credential-save"
            >
              保存并测试
            </ActionButton>
          </div>
        </>
      }
    >
      <div className="fsp-cred-section">
        <div className="fsp-cred-section-title">官方配置方式</div>
        {genericKind === 'apifox' ? (
          <>
            <ol className="fsp-cred-steps">
              <li>Apifox 右上角头像 → 账号设置 → API 访问令牌，新建并复制令牌。</li>
              <li>在 Claude Code / Codex 的 MCP 配置中添加下方远程服务（其他客户端见官方文档）。</li>
            </ol>
            <div className="fsp-cred-config-box mt10">
              <div>
                <span>URL</span>
                <code>https://api.apifox.com/mcp</code>
              </div>
              <div>
                <span>Authorization</span>
                <code>Bearer &lt;API 访问令牌&gt;</code>
              </div>
              <div>
                <span>Header</span>
                <code>X-Apifox-Api-Version: 2025-09-01</code>
              </div>
            </div>
            <p>
              旧版本地 MCP：<code>npx apifox-mcp-server@latest --project=&lt;项目 ID&gt;</code>，环境变量{' '}
              <code>APIFOX_ACCESS_TOKEN</code>（Node.js ≥ 18）。
            </p>
          </>
        ) : genericKind === 'yunxiao' ? (
          <>
            <ol className="fsp-cred-steps">
              <li>云效工作台右上角头像 → 个人设置 → 个人访问令牌 → 新建。</li>
              <li>
                权限选择：<code>代码管理 · 代码仓库：只读</code>、<code>代码管理 · 合并请求：读写</code>。
              </li>
            </ol>
            <p>组织和仓库从项目 Git remote 自动识别；Git push 凭据单独预检。</p>
          </>
        ) : (
          <>
            <ol className="fsp-cred-steps">
              <li>
                GitHub Settings → Developer settings → Personal access tokens，新建 Fine-grained 或 Classic 令牌。
              </li>
              <li>
                Fine-grained：<code>Pull requests: Read and write</code>；若同一令牌用于 HTTPS Git push，再开{' '}
                <code>Contents: Read and write</code>。
              </li>
              <li>
                Classic：勾选 <code>repo</code>。
              </li>
            </ol>
            <p>插件只通过 API 校验账号与仓库；Git push 凭据单独预检。</p>
          </>
        )}
      </div>

      <div className="fsp-cred-section mt12">
        <div className="fsp-cred-section-title">保存凭证</div>
        <div className="mt10 stack gap12">
          <FormField label="存储方式">
            <Select
              aria-label="存储方式"
              value={storageMode}
              onChange={(event) => setStorageMode(event.target.value as 'dsh' | 'file')}
            >
              <option value="dsh">宿主凭据库（DSH credentials）</option>
              <option value="file">受保护的本机凭据文件（引用路径）</option>
            </Select>
          </FormField>
          {storageMode === 'dsh' ? (
            <FormField
              label={meta.tokenLabel}
              hint={
                connector?.configured ? `当前已配置（尾号 ${connector.tail ?? '—'}）；保存新值会覆盖。` : '尚未配置'
              }
            >
              <Input
                className="fsp-text-input"
                aria-label={meta.tokenLabel}
                type="password"
                autoComplete="off"
                placeholder={meta.tokenPlaceholder}
                value={value}
                onChange={(event) => setValue(event.target.value)}
                data-testid="credential-value"
              />
            </FormField>
          ) : (
            <>
              <FormField label="凭据文件绝对路径" hint="文件本身不得进入项目目录；插件只保存引用。">
                <Input
                  className="fsp-text-input"
                  aria-label="凭据文件绝对路径"
                  placeholder={`C:\\Users\\you\\.dsh\\credentials\\${genericKind}.json`}
                  value={filePath}
                  onChange={(event) => setFilePath(event.target.value)}
                  data-testid="credential-file-path"
                />
              </FormField>
              <FormField label="凭证值（可选，写入该文件）">
                <Input
                  className="fsp-text-input"
                  aria-label="凭证值（可选）"
                  type="password"
                  autoComplete="off"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                />
              </FormField>
            </>
          )}
        </div>
      </div>

      <div className="fsp-doc-links">
        {CONNECTOR_DOC_LINKS[genericKind].map((link) => (
          <DocLink key={link.href} href={link.href}>
            {link.label}
          </DocLink>
        ))}
      </div>
    </Modal>
  );
}

function AgentConfigDialog() {
  const { state, actions } = useApp();
  const agents = state.snapshot?.settings.agents ?? [];
  const guides = [
    {
      kind: 'codex' as const,
      title: 'Codex',
      note: '使用 OpenAI Codex CLI，登录由 Codex 自行管理。',
      steps: [
        <>
          确认 <code>codex --version</code> 可执行。
        </>,
        <>
          首次使用运行 <code>codex login</code> 完成登录。
        </>,
      ],
      linkHref: 'https://developers.openai.com/codex/cli',
      linkLabel: 'Codex CLI 官方文档',
    },
    {
      kind: 'claude' as const,
      title: 'Claude Code',
      note: '使用 Anthropic Claude Code CLI，登录由 Claude Code 自行管理。',
      steps: [
        <>
          确认 <code>claude --version</code> 可执行。
        </>,
        <>
          首次运行 <code>claude</code> 并按提示登录。
        </>,
      ],
      linkHref: 'https://code.claude.com/docs/en/setup',
      linkLabel: 'Claude Code 官方安装文档',
    },
    {
      kind: 'dsh' as const,
      title: 'DSH',
      note: '使用当前 DSH 工作台提供的会话服务，无需在插件内填写 Token。',
      steps: [<>确认当前 DSH Host 已登录并可用。</>, <>插件会优先复用当前 DSH 会话服务。</>],
      linkHref: 'https://github.com/deepseek-ai/deepseek-harness',
      linkLabel: 'DeepSeek Harness 官方仓库',
    },
  ];
  return (
    <Modal
      title="Code Agent · 配置指引"
      description="插件只探测 CLI 可执行状态；登录由各 Agent / DSH 自行管理。"
      onClose={() => actions.closeDialog()}
      testId="agent-config-dialog"
      width={700}
      footer={
        <div className="fsp-dialog-footer-end">
          <ActionButton tone="primary" size="md" onClick={() => actions.closeDialog()} data-testid="agent-config-close">
            关闭
          </ActionButton>
        </div>
      }
    >
      <div className="stack gap12">
        {guides.map((guide) => {
          const status = agents.find((agent) => agent.kind === guide.kind);
          return (
            <div key={guide.kind} className="fsp-cred-section" data-testid={`agent-guide-${guide.kind}`}>
              <div className="fsp-cred-section-head">
                <div>
                  <div className="fsp-cred-section-title">{guide.title}</div>
                  <p>{guide.note}</p>
                </div>
                <Chip tone={status?.available ? 'green' : 'red'}>
                  {status?.available ? '可用' : '不可用'}
                  {status?.version ? ` · ${status.version}` : ''}
                </Chip>
              </div>
              <ol className="fsp-cred-steps">
                {guide.steps.map((step, index) => (
                  <li key={index}>{step}</li>
                ))}
              </ol>
              <div className="fsp-doc-links">
                <DocLink href={guide.linkHref}>{guide.linkLabel}</DocLink>
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ log / skill content */

function LogDialog({ iterationId, title, relPath }: { iterationId: string; title: string; relPath?: string }) {
  const { actions, api } = useApp();
  const [result, setResult] = useState<LogResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .readLog(iterationId, relPath)
      .then((value) => {
        if (alive) setResult(value);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [api, iterationId, relPath]);
  return (
    <Modal
      title={title}
      description={result?.path ?? relPath ?? '运行日志（只追加、脱敏；原始凭证不会出现）'}
      onClose={() => actions.closeDialog()}
      testId="log-dialog"
      footer={
        <ActionButton tone="primary" size="md" onClick={() => actions.closeDialog()} data-testid="log-close">
          关闭
        </ActionButton>
      }
    >
      {error ? (
        <div className="banner error" role="alert">
          <div>{error}</div>
        </div>
      ) : !result ? (
        <div className="caption">正在读取日志…</div>
      ) : (
        <pre className="code-block" style={{ maxHeight: 460, overflow: 'auto' }} data-testid="log-content">
          {result.content}
        </pre>
      )}
    </Modal>
  );
}

function SkillContentDialog({ skillId, version }: { skillId: SkillContent['skillId']; version?: string }) {
  const { actions, api } = useApp();
  const [content, setContent] = useState<SkillContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .readSkill(skillId, version)
      .then((value) => {
        if (alive) setContent(value);
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [api, skillId, version]);
  return (
    <Modal
      title={content ? `${content.skillId} · v${content.version}` : `查看技能内容 · ${skillId}`}
      description={
        content
          ? `来源：${content.source === 'upload' ? '上传覆盖' : '内置默认'}；只读查看，需要修改请使用「编辑」。`
          : undefined
      }
      onClose={() => actions.closeDialog()}
      testId="skill-content-dialog"
      footer={
        <ActionButton tone="primary" size="md" onClick={() => actions.closeDialog()} data-testid="skill-content-close">
          关闭
        </ActionButton>
      }
    >
      {error ? (
        <div className="banner error" role="alert">
          <div>{error}</div>
        </div>
      ) : !content ? (
        <div className="caption">正在读取技能内容…</div>
      ) : (
        <div className="stack gap12">
          {content.files.map((file) => (
            <div key={file.path}>
              <div className="divider-title">
                <span className="mono-code">{file.path}</span>
              </div>
              <pre className="code-block" style={{ maxHeight: 360, overflow: 'auto' }}>
                {file.content}
              </pre>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

function SkillEditDialog({ skillId }: { skillId: SkillContent['skillId'] }) {
  const { state, actions, api } = useApp();
  const [content, setContent] = useState<SkillContent | null>(null);
  const [files, setFiles] = useState<Record<string, string>>({});
  const [active, setActive] = useState('');
  const [error, setError] = useState<string | null>(null);
  const busy = Boolean(state.busy[`skill-edit:${skillId}`]);
  useEffect(() => {
    let alive = true;
    api
      .readSkill(skillId)
      .then((value) => {
        if (!alive) return;
        setContent(value);
        setFiles(Object.fromEntries(value.files.map((file) => [file.path, file.content])));
        setActive(value.files[0]?.path ?? '');
      })
      .catch((err) => {
        if (alive) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      alive = false;
    };
  }, [api, skillId]);
  return (
    <Modal
      title={content ? `编辑技能 · ${content.skillId}` : `编辑技能 · ${skillId}`}
      description="编辑当前生效版本的内容；保存后自动生成新的覆盖版本，仅对之后的新迭代生效。"
      onClose={() => actions.closeDialog()}
      testId="skill-edit-dialog"
      width={900}
      footer={
        <>
          <span className="caption">保存前可切换文件；内容不能为空。</span>
          <div className="row">
            <DialogCancel onClick={() => actions.closeDialog()} testId="skill-edit-cancel" />
            <ActionButton
              tone="primary"
              size="md"
              loading={busy}
              disabled={!content}
              onClick={() => void actions.saveSkillEdit(skillId, files)}
              data-testid="skill-edit-save"
            >
              保存编辑
            </ActionButton>
          </div>
        </>
      }
    >
      {error ? (
        <div className="banner error" role="alert">
          <div>{error}</div>
        </div>
      ) : !content ? (
        <div className="caption">正在读取技能内容…</div>
      ) : (
        <div className="stack gap12">
          <div className="row wrap">
            {content.files.map((file) => (
              <button
                key={file.path}
                type="button"
                className={`gtab fsp-plain-btn${file.path === active ? ' is-active' : ''}`}
                onClick={() => setActive(file.path)}
                data-testid={`skill-edit-file-${file.path}`}
              >
                <span className="mono-code">{file.path}</span>
              </button>
            ))}
          </div>
          {content.files.map((file) =>
            file.path === active ? (
              <Textarea
                key={file.path}
                aria-label={`编辑 ${file.path}`}
                data-testid="skill-edit-content"
                rows={18}
                value={files[file.path] ?? ''}
                onChange={(event) => setFiles((prev) => ({ ...prev, [file.path]: event.target.value }))}
              />
            ) : null,
          )}
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ skill upload */

function SkillUploadDialog({
  fileName,
  preview,
  loading,
  error,
}: {
  fileName: string;
  preview: import('../types').SkillUploadPreview | null;
  loading: boolean;
  error: string | null;
}) {
  const { state, actions } = useApp();
  const busy = Boolean(state.busy['skill-upload']);
  return (
    <Modal
      title="校验技能包覆盖"
      description={`文件：${fileName}。上传包必须声明 skillId、版本、入口文件；先校验并展示文件、版本与差异，确认覆盖后才生效。`}
      onClose={() => actions.closeDialog()}
      testId="skill-upload-dialog"
      width={760}
      footer={
        <>
          <span className="caption">上传的技能内容会被选定 Code Agent 执行；凭证仍由连接器代调。</span>
          <div className="row">
            <DialogCancel onClick={() => actions.closeDialog()} testId="skill-upload-cancel" />
            <ActionButton
              tone="primary"
              size="md"
              loading={busy}
              disabled={!preview?.valid || loading}
              onClick={() => void actions.confirmSkillUpload()}
              data-testid="skill-upload-confirm"
            >
              确认覆盖
            </ActionButton>
          </div>
        </>
      }
    >
      {loading ? (
        <div className="caption">正在解析并校验技能包…</div>
      ) : error ? (
        <div className="banner error" role="alert">
          <div>
            <b>技能包校验失败：</b>
            {error}
          </div>
        </div>
      ) : !preview ? (
        <div className="caption">没有可用的预览。</div>
      ) : (
        <>
          <div className="row between">
            <div>
              <div className="strong">
                {preview.skillName} · {preview.skillId}
              </div>
              <div className="caption mt4">
                版本 v{preview.version}（当前生效 v{preview.currentVersion}）
              </div>
            </div>
            <Chip tone={preview.valid ? 'green' : 'red'}>{preview.valid ? '校验通过' : '校验未通过'}</Chip>
          </div>
          {preview.errors.length > 0 ? (
            <div className="banner error mt12" role="alert">
              <div>
                <b>不能覆盖当前版本：</b>
                {preview.errors.join('；')}
              </div>
            </div>
          ) : null}
          {preview.warnings.length > 0 ? (
            <div className="banner warn mt12">
              <div>{preview.warnings.join('；')}</div>
            </div>
          ) : null}
          <div className="divider-title mt16">
            <span>包内文件与差异</span>
            <span className="caption">{preview.contentSha256.slice(0, 12)}</span>
          </div>
          <div className="panel flat" style={{ borderRadius: 12 }}>
            {preview.files.map((file) => (
              <div key={file.path} className="diff-row">
                <span
                  className={`sign ${file.status === 'added' ? 'add' : file.status === 'modified' ? 'mod' : ''}`}
                  aria-hidden
                >
                  {file.status === 'added' ? '+' : file.status === 'modified' ? 'M' : '='}
                </span>
                <div>
                  <b className="mono" style={{ fontSize: 10.5 }}>
                    {file.path}
                  </b>
                  <div className="caption">
                    {file.status === 'added' ? '新增' : file.status === 'modified' ? '修改' : '未变化'} · {file.size}{' '}
                    字符 · {file.sha256.slice(0, 8)}
                    {file.executable ? ' · 可执行脚本' : ''}
                  </div>
                </div>
                <Chip tone={file.status === 'added' ? 'green' : file.status === 'modified' ? 'amber' : 'neutral'}>
                  {file.status === 'added' ? '新增' : file.status === 'modified' ? '修改' : '未变'}
                </Chip>
              </div>
            ))}
          </div>
          <div className="mt12 stack gap8">
            {preview.diffSummary.map((line) => (
              <div key={line} className="caption">
                · {line}
              </div>
            ))}
          </div>
          {preview.scripts.length > 0 ? (
            <div className="banner warn mt12">
              <div>
                <b>包含可执行脚本：</b>
                {preview.scripts.join('、')}。这些脚本会被选定 Code Agent 执行，请确认来源可信。
              </div>
            </div>
          ) : null}
          <div className="subtle-note mt12">
            覆盖版本只用于之后创建的新迭代；运行中 / 等待审批的迭代继续使用启动快照中的技能版本。
          </div>
        </>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ host */

export function DialogHost({ pickDirectory }: { pickDirectory?: PickDirectory }) {
  const { state } = useApp();
  const dialog = state.dialog;
  if (!dialog) return null;
  switch (dialog.kind) {
    case 'add-project':
      return <AddProjectDialog pickDirectory={pickDirectory} prefill={dialog.prefill} />;
    case 'confirm':
      return <ConfirmDialog />;
    case 'info':
      return <InfoDialog />;
    case 'binding':
      return <BindingDialog projectId={dialog.projectId} />;
    case 'recovery-config':
      return <RecoveryConfigDialog iterationId={dialog.iterationId} />;
    case 'credential':
      return <CredentialDialog kind={dialog.connectorKind} />;
    case 'agent-config':
      return <AgentConfigDialog />;
    case 'log':
      return <LogDialog iterationId={dialog.iterationId} title={dialog.title} relPath={dialog.relPath} />;
    case 'skill-content':
      return <SkillContentDialog skillId={dialog.skillId} version={dialog.version} />;
    case 'skill-edit':
      return <SkillEditDialog skillId={dialog.skillId} />;
    case 'skill-upload':
      return (
        <SkillUploadDialog
          fileName={dialog.fileName}
          preview={dialog.preview}
          loading={dialog.loading}
          error={dialog.error}
        />
      );
    default:
      return null;
  }
}

export { Textarea as DialogTextarea };
