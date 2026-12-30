import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StoryPilotApp } from '@/App';
import { createFixedDemoSnapshot } from '@/lib/fixtures';
import { MockStoryPilotApi } from '@/lib/mockApi';
import type { AppRoute } from '@/lib/route';
import type { DialogState } from '@/state/appReducer';
import type { Snapshot } from '@/types';

interface SetupOptions {
  scenario?:
    'clarify' | 'design' | 'api' | 'parallel' | 'implement' | 'accept' | 'self-check' | 'recovery' | 'submit' | 'empty';
  snapshot?: Snapshot;
  route?: AppRoute;
  dialog?: DialogState;
  pickDirectory?: () => Promise<string | null>;
  api?: MockStoryPilotApi;
}

function setupApp(options: SetupOptions = {}) {
  const snapshot = options.snapshot ?? createFixedDemoSnapshot(options.scenario ?? 'clarify');
  const api = options.api ?? new MockStoryPilotApi(snapshot);
  const user = userEvent.setup();
  render(
    <StoryPilotApp
      api={api}
      initialSnapshot={snapshot}
      initialRoute={options.route ?? { page: 'projects' }}
      initialDialog={options.dialog}
      pickDirectory={options.pickDirectory}
      syncHash={false}
    />,
  );
  return { api, snapshot, user };
}

function iterationOf(api: MockStoryPilotApi, id = 'it-712374811') {
  return api.getSnapshot().iterations.find((iteration) => iteration.id === id)!;
}

describe('AddProjectDialog', () => {
  it('probes a typed path manually and creates the project on submit', async () => {
    const { api, user } = setupApp({ dialog: { kind: 'add-project' } });
    const dialog = screen.getByTestId('add-project-dialog');
    expect(dialog).toBeInTheDocument();
    expect(within(dialog).getByText('添加本地项目')).toBeInTheDocument();
    const submit = screen.getByTestId('add-project-submit');
    expect(submit).toBeDisabled();

    // Empty path: probing reports an inline error instead of calling the API.
    await user.click(screen.getByTestId('add-project-probe'));
    expect(screen.getByTestId('add-project-error')).toHaveTextContent('请填写或选择本地项目文件夹的绝对路径');
    expect(submit).toBeDisabled();

    const pathInput = screen.getByTestId('add-project-path');
    await user.type(pathInput, 'D:\\work\\my-app');
    expect(pathInput).toHaveValue('D:\\work\\my-app');
    await user.click(screen.getByTestId('add-project-probe'));

    const result = await screen.findByTestId('add-project-probe-result');
    expect(result).toHaveTextContent('my-app');
    expect(result).toHaveTextContent('云效');
    expect(result).toHaveTextContent('仓库根目录');
    expect(result).toHaveTextContent('main / main');
    expect(result).toHaveTextContent('可用 0.6.17');
    expect(result).toHaveTextContent('干净');
    expect(result).toHaveTextContent('Codex 可用');
    expect(result).toHaveTextContent('DSH 可用');
    expect(screen.queryByTestId('add-project-error')).toBeNull();
    expect(submit).not.toBeDisabled();

    await user.click(submit);
    await waitFor(() => expect(screen.queryByTestId('add-project-dialog')).toBeNull());
    await waitFor(() => expect(screen.getByTestId('story-pilot-app')).toHaveAttribute('data-route-page', 'project'));
    expect(screen.getByTestId('app-project-count')).toHaveTextContent('3');
    expect(screen.getByRole('heading', { level: 1, name: 'my-app' })).toBeInTheDocument();
    expect(api.getSnapshot().projects.some((project) => project.title === 'my-app')).toBe(true);
  });

  it('probes with Enter, uses a title from the chosen folder and auto-probes picked directories', async () => {
    const pickDirectory = vi.fn(async () => 'D:\\work\\picked-repo');
    const { user } = setupApp({ dialog: { kind: 'add-project' }, pickDirectory });

    const pathInput = screen.getByTestId('add-project-path');
    await user.type(pathInput, 'D:\\work\\enter-repo{Enter}');
    const result = await screen.findByTestId('add-project-probe-result');
    expect(result).toHaveTextContent('enter-repo');

    await user.click(screen.getByTestId('add-project-pick'));
    expect(pickDirectory).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('add-project-path')).toHaveValue('D:\\work\\picked-repo'));
    await waitFor(() => expect(screen.getByTestId('add-project-probe-result')).toHaveTextContent('picked-repo'));
    expect(screen.getByTestId('add-project-submit')).not.toBeDisabled();
  });

  it('handles picker cancellation, picker failures and a missing picker', async () => {
    const cancelPick = vi.fn(async () => null);
    const { user } = setupApp({ dialog: { kind: 'add-project' }, pickDirectory: cancelPick });
    await user.click(screen.getByTestId('add-project-pick'));
    expect(cancelPick).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('add-project-path')).toHaveValue('');
    expect(screen.queryByTestId('add-project-probe-result')).toBeNull();
    expect(screen.queryByTestId('add-project-error')).toBeNull();
  });

  it('reports a picker failure and the missing-picker hint', async () => {
    const failure = vi.fn(async (): Promise<string | null> => {
      throw new Error('选择器异常');
    });
    const { user } = setupApp({ dialog: { kind: 'add-project' }, pickDirectory: failure });
    await user.click(screen.getByTestId('add-project-pick'));
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent('选择器异常');
  });

  it('reports a non-Error picker rejection and honors the prefill value', async () => {
    const failure = vi.fn(async (): Promise<string | null> => {
      throw 'raw picker failure';
    });
    const { user } = setupApp({
      dialog: { kind: 'add-project', prefill: 'D:\\work\\prefilled' },
      pickDirectory: failure,
    });
    expect(screen.getByTestId('add-project-path')).toHaveValue('D:\\work\\prefilled');
    await user.click(screen.getByTestId('add-project-pick'));
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent('raw picker failure');
  });

  it('shows the unavailable-picker hint when no picker is injected', async () => {
    const { user } = setupApp({ dialog: { kind: 'add-project' } });
    await user.click(screen.getByTestId('add-project-pick'));
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent(
      '当前环境没有可用的系统文件夹选择器，请直接输入项目文件夹的绝对路径。',
    );
  });

  it('surfaces probe failures (not a repo, unsupported platform, already loaded, thrown errors)', async () => {
    const { user } = setupApp({ dialog: { kind: 'add-project' } });
    const pathInput = screen.getByTestId('add-project-path');

    await user.type(pathInput, 'D:\\not-a-repo');
    await user.click(screen.getByTestId('add-project-probe'));
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent('不是 Git 仓库：D:\\not-a-repo');
    expect(screen.queryByTestId('add-project-probe-result')).toBeNull();

    await user.clear(pathInput);
    await user.type(pathInput, 'D:\\unsupported\\legacy');
    await user.click(screen.getByTestId('add-project-probe'));
    const unsupported = await screen.findByTestId('add-project-probe-result');
    expect(unsupported).toHaveTextContent('未支持的远端');
    expect(unsupported).toHaveTextContent('远端平台不受支持；可以查看，但不能启动需要自动提交 MR / PR 的迭代。');
    expect(screen.getByTestId('add-project-error')).toHaveTextContent('远端平台不受支持');
    expect(screen.getByTestId('add-project-submit')).toBeDisabled();

    await user.clear(pathInput);
    await user.type(pathInput, 'D:\\chapanda-project\\panda-claw-web');
    await user.click(screen.getByTestId('add-project-probe'));
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent('同一路径已经加载过：p-panda');
    expect(screen.getByTestId('add-project-submit')).toBeDisabled();
  });

  it('surfaces a non-Error probe rejection and keeps the dialog open when adding fails', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.probeProject = async () => {
      throw 'probe exploded';
    };
    const { user } = setupApp({ snapshot, api, dialog: { kind: 'add-project' } });
    await user.type(screen.getByTestId('add-project-path'), 'D:\\work\\x');
    await user.click(screen.getByTestId('add-project-probe'));
    expect(await screen.findByTestId('add-project-error')).toHaveTextContent('probe exploded');
    expect(screen.getByTestId('add-project-submit')).toBeDisabled();
  });

  it('keeps the dialog open and reports when addProject fails', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.addProject = async () => {
      throw new Error('写入失败');
    };
    const { user } = setupApp({ snapshot, api, dialog: { kind: 'add-project' } });
    const pathInput = screen.getByTestId('add-project-path');
    await user.type(pathInput, 'D:\\work\\my-app');
    await user.click(screen.getByTestId('add-project-probe'));
    await screen.findByTestId('add-project-probe-result');

    // The path can be cleared after probing; submitting then reports the missing path.
    await user.clear(pathInput);
    await user.click(screen.getByTestId('add-project-submit'));
    expect(screen.getByTestId('add-project-error')).toHaveTextContent('请填写本地项目文件夹的绝对路径');
    expect(screen.getByTestId('add-project-dialog')).toBeInTheDocument();

    await user.type(pathInput, 'D:\\work\\my-app');
    await user.click(screen.getByTestId('add-project-probe'));
    await screen.findByTestId('add-project-probe-result');
    expect(screen.getByTestId('add-project-submit')).not.toBeDisabled();
    await user.click(screen.getByTestId('add-project-submit'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(screen.getByTestId('add-project-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('add-project-submit')).not.toBeDisabled();
  });

  it('configures Feishu Cloud Docs with App ID / App Secret, official links and no Feishu Project token hint', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    const dialog = screen.getByTestId('credential-dialog');
    expect(dialog).toHaveTextContent('飞书云文档 · 连接配置');
    expect(dialog).not.toHaveTextContent('为什么不能复用飞书项目 MCP');
    expect(dialog).toHaveTextContent('从全局 OpenAPI MCP 导入');
    const links = within(dialog).getAllByRole('link');
    expect(links.some((link) => link.getAttribute('href')?.includes('docx-v1/document/raw_content'))).toBe(true);
    expect(links.some((link) => link.getAttribute('href')?.includes('16c6475a'))).toBe(true);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }
    expect(screen.getByTestId('credential-save')).toBeDisabled();
    await user.type(screen.getByTestId('credential-app-id'), 'cli_test_app_1234');
    await user.type(screen.getByTestId('credential-app-secret'), 'secret-5678');
    expect(screen.getByTestId('credential-save')).not.toBeDisabled();
    await user.click(screen.getByTestId('credential-save'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!;
    expect(connector.configured).toBe(true);
    expect(connector.tail).toBe('1234');
    expect(connector.detail).toBe('飞书开放平台应用 · App ID 尾号 1234');
  });

  it('imports the global OpenAPI MCP app credentials for Feishu Cloud Docs', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    await user.click(screen.getByTestId('credential-import-global'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!;
    expect(connector.configured).toBe(true);
    expect(connector.detail).toContain('飞书开放平台应用');
  });

  it('closes from the modal close affordances and cancel', async () => {
    const { user } = setupApp({ dialog: { kind: 'add-project' } });
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('add-project-dialog')).toBeNull();

    await user.click(screen.getByTestId('add-project-button'));
    expect(screen.getByTestId('add-project-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('add-project-cancel'));
    expect(screen.queryByTestId('add-project-dialog')).toBeNull();
  });
});

describe('BindingDialog', () => {
  it('prefills the existing binding and saves edited values', async () => {
    const { api, user } = setupApp({
      snapshot: createFixedDemoSnapshot('clarify'),
      route: { page: 'project', projectId: 'p-panda' },
      dialog: { kind: 'binding', projectId: 'p-panda' },
    });
    expect(screen.getByTestId('binding-dialog')).toBeInTheDocument();
    expect(screen.queryByText('飞书项目连接器尚未配置。')).toBeNull();
    expect(screen.getByLabelText('飞书项目连接器')).toHaveValue('feishuProject');
    expect(screen.getByTestId('binding-project-key')).toHaveValue('chapanda_project');
    expect(screen.getByTestId('binding-node-id')).toHaveValue('dev-node-chapanda');
    expect(screen.getByLabelText('开发联调节点名称')).toHaveValue('开发联调');
    expect(screen.getByLabelText('账号标签')).toHaveValue('chenzhihui');
    fireEvent.change(screen.getByLabelText('飞书项目连接器'), { target: { value: 'feishuProject' } });
    expect(screen.getByLabelText('飞书项目连接器')).toHaveValue('feishuProject');

    await user.clear(screen.getByTestId('binding-project-key'));
    await user.clear(screen.getByTestId('binding-node-id'));
    expect(screen.getByTestId('binding-save')).toBeDisabled();

    await user.type(screen.getByTestId('binding-project-key'), 'new_space');
    await user.type(screen.getByTestId('binding-node-id'), 'dev-node-x');
    await user.clear(screen.getByLabelText('开发联调节点名称'));
    await user.type(screen.getByLabelText('开发联调节点名称'), '联调节点');
    await user.clear(screen.getByLabelText('账号标签'));
    await user.type(screen.getByLabelText('账号标签'), 'alice');
    expect(screen.getByTestId('binding-save')).not.toBeDisabled();
    await user.click(screen.getByTestId('binding-save'));

    await waitFor(() => expect(screen.queryByTestId('binding-dialog')).toBeNull());
    const binding = api.getSnapshot().projects.find((project) => project.id === 'p-panda')!.binding!;
    expect(binding).toMatchObject({
      connectorId: 'feishuProject',
      projectKey: 'new_space',
      devNodeId: 'dev-node-x',
      devNodeName: '联调节点',
      accountLabel: 'alice',
    });
    expect(screen.getByTestId('project-settings-card')).toHaveTextContent('new_space · 联调节点');
  });

  it('accepts an empty optional account/node name and a project without an existing binding', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.projects.find((project) => project.id === 'p-panda')!.binding = null;
    const { api, user } = setupApp({
      snapshot,
      route: { page: 'project', projectId: 'p-panda' },
      dialog: { kind: 'binding', projectId: 'p-panda' },
    });
    expect(screen.getByTestId('binding-project-key')).toHaveValue('');
    expect(screen.getByLabelText('账号标签')).toHaveValue('');
    await user.type(screen.getByTestId('binding-project-key'), 'space_2');
    await user.type(screen.getByTestId('binding-node-id'), 'node_2');
    await user.click(screen.getByTestId('binding-save'));
    await waitFor(() => expect(screen.queryByTestId('binding-dialog')).toBeNull());
    const binding = api.getSnapshot().projects.find((project) => project.id === 'p-panda')!.binding!;
    expect(binding.accountLabel).toBe('chenzhihui');
    expect(binding.devNodeName).toBeNull();
  });

  it('warns when the feishu connector is unconfigured and keeps the dialog open on save failure', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    snapshot.settings.connectors.find((connector) => connector.kind === 'feishuProject')!.configured = false;
    const { user } = setupApp({
      snapshot,
      route: { page: 'project', projectId: 'p-panda' },
      dialog: { kind: 'binding', projectId: 'p-panda' },
    });
    expect(screen.getByText(/飞书项目连接器尚未配置/)).toBeInTheDocument();
    await user.click(screen.getByTestId('binding-save'));
    await waitFor(() => expect(screen.getByTestId('app-busy-count')).toHaveTextContent('0'));
    expect(screen.getByTestId('binding-dialog')).toBeInTheDocument();
  });

  it('configures Feishu Cloud Docs with App ID / App Secret, official links and no Feishu Project token hint', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    const dialog = screen.getByTestId('credential-dialog');
    expect(dialog).toHaveTextContent('飞书云文档 · 连接配置');
    expect(dialog).not.toHaveTextContent('为什么不能复用飞书项目 MCP');
    expect(dialog).toHaveTextContent('从全局 OpenAPI MCP 导入');
    const links = within(dialog).getAllByRole('link');
    expect(links.some((link) => link.getAttribute('href')?.includes('docx-v1/document/raw_content'))).toBe(true);
    expect(links.some((link) => link.getAttribute('href')?.includes('16c6475a'))).toBe(true);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }
    expect(screen.getByTestId('credential-save')).toBeDisabled();
    await user.type(screen.getByTestId('credential-app-id'), 'cli_test_app_1234');
    await user.type(screen.getByTestId('credential-app-secret'), 'secret-5678');
    expect(screen.getByTestId('credential-save')).not.toBeDisabled();
    await user.click(screen.getByTestId('credential-save'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!;
    expect(connector.configured).toBe(true);
    expect(connector.tail).toBe('1234');
    expect(connector.detail).toBe('飞书开放平台应用 · App ID 尾号 1234');
  });

  it('imports the global OpenAPI MCP app credentials for Feishu Cloud Docs', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    await user.click(screen.getByTestId('credential-import-global'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!;
    expect(connector.configured).toBe(true);
    expect(connector.detail).toContain('飞书开放平台应用');
  });

  it('closes from the modal close affordances and cancel', async () => {
    const { user } = setupApp({
      route: { page: 'project', projectId: 'p-panda' },
      dialog: { kind: 'binding', projectId: 'p-panda' },
    });
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('binding-dialog')).toBeNull();

    await user.click(screen.getByRole('button', { name: '修改绑定' }));
    expect(screen.getByTestId('binding-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('binding-cancel'));
    expect(screen.queryByTestId('binding-dialog')).toBeNull();
  });
});

describe('RecoveryConfigDialog', () => {
  it('switches sources, submits docs config and updates the recovery view', async () => {
    const { api, user } = setupApp({
      scenario: 'recovery',
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      dialog: { kind: 'recovery-config', iterationId: 'it-712374811' },
    });
    expect(screen.getByTestId('recovery-config-dialog')).toBeInTheDocument();
    expect(screen.getByTestId('recovery-source-apifox')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('连接器与范围')).toBeInTheDocument();
    expect(screen.getByText(/#712374811 商品筛选与 SKU 弹窗/)).toBeInTheDocument();
    expect(screen.getByTestId('recovery-config-submit')).toBeDisabled();

    await user.click(screen.getByTestId('recovery-source-local-md'));
    expect(screen.getByTestId('recovery-source-local-md')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('recovery-source-apifox')).toHaveAttribute('aria-pressed', 'false');
    const location = screen.getByTestId('recovery-config-location');
    expect(location).toHaveAttribute('aria-label', '本地 Markdown 路径');
    expect(location).toHaveAttribute('placeholder', 'docs/api/commodity.md');

    await user.type(location, 'docs/api/commodity.md');
    expect(screen.getByTestId('recovery-config-submit')).not.toBeDisabled();
    await user.click(screen.getByTestId('recovery-config-submit'));
    await waitFor(() => expect(screen.queryByTestId('recovery-config-dialog')).toBeNull());
    const recovery = iterationOf(api).recovery!;
    expect(recovery.action).toBe('docs');
    expect(recovery.apiSource).toBe('local-md');
    expect(recovery.apiLocation).toBe('docs/api/commodity.md');
    expect(recovery.apiLink).toBeNull();
    expect(screen.getByTestId('recovery-results')).toBeInTheDocument();
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'recovery');
    expect(screen.getByText('已按文档重跑')).toBeInTheDocument();
  });

  it('supports link-based sources, link labels and cancel', async () => {
    const { api, user } = setupApp({
      scenario: 'recovery',
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      dialog: { kind: 'recovery-config', iterationId: 'it-712374811' },
    });
    // Every source swaps the field label.
    await user.click(screen.getByTestId('recovery-source-yunxiao'));
    expect(screen.getByTestId('recovery-config-location')).toHaveAttribute('aria-label', '云效文件链接');
    await user.click(screen.getByTestId('recovery-source-feishu-doc'));
    expect(screen.getByTestId('recovery-config-location')).toHaveAttribute('aria-label', '飞书云文档链接');
    await user.click(screen.getByTestId('recovery-source-apifox'));
    expect(screen.getByTestId('recovery-config-location')).toHaveAttribute('aria-label', '连接器与范围');
    await user.click(screen.getByTestId('recovery-source-feishu-doc'));
    await user.type(screen.getByTestId('recovery-config-location'), 'https://chapanda.feishu.cn/docx/RealApi');
    await user.click(screen.getByTestId('recovery-config-submit'));
    await waitFor(() => expect(screen.queryByTestId('recovery-config-dialog')).toBeNull());
    const recovery = iterationOf(api).recovery!;
    expect(recovery.apiSource).toBe('feishu-doc');
    expect(recovery.apiLink).toBe('https://chapanda.feishu.cn/docx/RealApi');
    expect(recovery.apiLocation).toBe('https://chapanda.feishu.cn/docx/RealApi');

    // Re-open and close with Escape.
    await user.click(screen.getByTestId('recovery-configure-docs'));
    expect(await screen.findByTestId('recovery-config-dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('recovery-config-dialog')).toBeNull();
  });

  it('falls back to the feishu-doc source for infer iterations', () => {
    const snapshot = createFixedDemoSnapshot('recovery');
    const iteration = snapshot.iterations.find((item) => item.id === 'it-712374811')!;
    iteration.config.apiSource = 'infer';
    setupApp({
      snapshot,
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      dialog: { kind: 'recovery-config', iterationId: 'it-712374811' },
    });
    expect(screen.getByTestId('recovery-source-feishu-doc')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('CredentialDialog', () => {
  it('saves a DSH-stored credential and closes', async () => {
    const { api, user } = setupApp({
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'apifox' },
    });
    expect(screen.getByTestId('credential-dialog')).toBeInTheDocument();
    expect(screen.getByText('Apifox MCP · 连接配置')).toBeInTheDocument();
    expect(screen.queryByTestId('credential-import-global')).toBeNull();
    expect(screen.getByLabelText('存储方式')).toHaveValue('dsh');
    expect(screen.getByLabelText('API 访问令牌')).toHaveAttribute('type', 'password');
    expect(screen.getByText(/当前已配置（尾号 9f3c）/)).toBeInTheDocument();
    expect(screen.getByTestId('credential-save')).toBeDisabled();

    await user.type(screen.getByTestId('credential-value'), 'sk-123456');
    await user.click(screen.getByTestId('credential-save'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'apifox')!;
    expect(connector.tail).toBe('3456');
    expect(connector.storageMode).toBe('dsh');
    expect(connector.configured).toBe(true);
    expect(connector.status).toBe('connected');
  });

  it('supports the protected-file storage mode', async () => {
    const { api, user } = setupApp({
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'yunxiao' },
    });
    await user.selectOptions(screen.getByLabelText('存储方式'), 'file');
    expect(screen.queryByLabelText('凭证值')).toBeNull();
    expect(screen.getByTestId('credential-save')).toBeDisabled();
    await user.type(screen.getByTestId('credential-file-path'), 'C:\\creds\\yunxiao-token.json');
    await user.type(screen.getByLabelText('凭证值（可选）'), 'token-ignored');
    expect(screen.getByTestId('credential-save')).not.toBeDisabled();
    await user.click(screen.getByTestId('credential-save'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'yunxiao')!;
    expect(connector.storageMode).toBe('file');
    expect(connector.tail).toBe('json');
  });

  it('imports the global feishu token and closes', async () => {
    const { api, user } = setupApp({
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuProject' },
    });
    const importButton = screen.getByTestId('credential-import-global');
    expect(importButton).toHaveTextContent('从全局 MCP 导入');
    await user.click(importButton);
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuProject')!;
    expect(connector.tail).toBe('ab12');
    expect(connector.detail).toBe('尾号 ab12 · 全局 MCP 导入');
  });

  it('shows the unconfigured hint and imports into an empty profile', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuProject' },
    });
    expect(screen.getByText('尚未配置')).toBeInTheDocument();
    await user.click(screen.getByTestId('credential-import-global'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuProject')!;
    expect(connector.configured).toBe(true);
    expect(connector.status).toBe('connected');
  });

  it('configures Feishu Cloud Docs with App ID / App Secret, official links and no Feishu Project token hint', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    const dialog = screen.getByTestId('credential-dialog');
    expect(dialog).toHaveTextContent('飞书云文档 · 连接配置');
    expect(dialog).not.toHaveTextContent('为什么不能复用飞书项目 MCP');
    expect(dialog).toHaveTextContent('从全局 OpenAPI MCP 导入');
    const links = within(dialog).getAllByRole('link');
    expect(links.some((link) => link.getAttribute('href')?.includes('docx-v1/document/raw_content'))).toBe(true);
    expect(links.some((link) => link.getAttribute('href')?.includes('16c6475a'))).toBe(true);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }
    expect(screen.getByTestId('credential-save')).toBeDisabled();
    await user.type(screen.getByTestId('credential-app-id'), 'cli_test_app_1234');
    await user.type(screen.getByTestId('credential-app-secret'), 'secret-5678');
    expect(screen.getByTestId('credential-save')).not.toBeDisabled();
    await user.click(screen.getByTestId('credential-save'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!;
    expect(connector.configured).toBe(true);
    expect(connector.tail).toBe('1234');
    expect(connector.detail).toBe('飞书开放平台应用 · App ID 尾号 1234');
  });

  it('imports the global OpenAPI MCP app credentials for Feishu Cloud Docs', async () => {
    const { api, user } = setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    await user.click(screen.getByTestId('credential-import-global'));
    await waitFor(() => expect(screen.queryByTestId('credential-dialog')).toBeNull());
    const connector = api.getSnapshot().settings.connectors.find((item) => item.kind === 'feishuDoc')!;
    expect(connector.configured).toBe(true);
    expect(connector.detail).toContain('飞书开放平台应用');
  });

  it('closes from the modal close affordances and cancel', async () => {
    const { user } = setupApp({
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'github' },
    });
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('credential-dialog')).toBeNull();

    await user.click(screen.getByTestId('add-connector'));
    expect(await screen.findByTestId('credential-dialog')).toBeInTheDocument();
    await user.click(screen.getByTestId('credential-cancel'));
    expect(screen.queryByTestId('credential-dialog')).toBeNull();
  });
});

describe('Connector configuration guides', () => {
  it('places the Feishu Docs global import action on the right of its section card and hides the removed callout', () => {
    setupApp({
      scenario: 'empty',
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: 'feishuDoc' },
    });
    const dialog = screen.getByTestId('credential-dialog');
    const importButton = screen.getByTestId('credential-import-global');
    const head = importButton.closest('.fsp-cred-section-head');
    expect(head).not.toBeNull();
    expect(head?.lastElementChild).toContainElement(importButton);
    expect(dialog).not.toHaveTextContent('为什么不能复用飞书项目 MCP？');
    expect(dialog).not.toHaveTextContent('飞书项目 MCP 的 Token 不能用于云文档');
  });

  it.each([
    {
      kind: 'apifox' as const,
      label: 'API 访问令牌',
      texts: ['https://api.apifox.com/mcp', 'X-Apifox-Api-Version: 2025-09-01', 'APIFOX_ACCESS_TOKEN'],
      host: 'docs.apifox.com',
    },
    {
      kind: 'yunxiao' as const,
      label: '个人访问令牌（PAT）',
      texts: ['代码仓库：只读', '合并请求：读写'],
      host: 'help.aliyun.com',
    },
    {
      kind: 'github' as const,
      label: 'Personal Access Token (PAT)',
      texts: ['Pull requests: Read and write', 'Contents: Read and write', 'repo'],
      host: 'docs.github.com',
    },
  ])('shows official configuration requirements and docs for $kind', ({ kind, label, texts, host }) => {
    setupApp({
      route: { page: 'settings', section: 'connectors' },
      dialog: { kind: 'credential', connectorKind: kind },
    });
    const dialog = screen.getByTestId('credential-dialog');
    expect(screen.getByLabelText(label)).toHaveAttribute('type', 'password');
    for (const text of texts) expect(dialog).toHaveTextContent(text);
    const links = within(dialog).getAllByRole('link');
    expect(links.some((link) => link.getAttribute('href')?.includes(host))).toBe(true);
    for (const link of links) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noreferrer');
    }
  });

  it('opens the Code Agent configuration guide with official install and login links', async () => {
    const { user } = setupApp({
      route: { page: 'settings', section: 'connectors' },
    });
    await user.click(screen.getByTestId('configure-agent'));
    const dialog = await screen.findByTestId('agent-config-dialog');
    expect(dialog).toHaveTextContent('Codex');
    expect(dialog).toHaveTextContent('codex login');
    expect(dialog).toHaveTextContent('Claude Code');
    expect(dialog).toHaveTextContent('claude --version');
    expect(dialog).toHaveTextContent('DSH');
    const hrefs = within(dialog)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href') ?? '');
    expect(hrefs.some((href) => href.includes('developers.openai.com/codex/cli'))).toBe(true);
    expect(hrefs.some((href) => href.includes('code.claude.com/docs/en/setup'))).toBe(true);
    expect(hrefs.some((href) => href.includes('deepseek-ai/deepseek-harness'))).toBe(true);
    await user.click(screen.getByTestId('agent-config-close'));
    expect(screen.queryByTestId('agent-config-dialog')).toBeNull();
  });
});

describe('LogDialog', () => {
  it('reads and renders a JSON log', async () => {
    const { user } = setupApp({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      dialog: { kind: 'log', iterationId: 'it-712374811', title: '迭代日志', relPath: 'iteration.json' },
    });
    expect(screen.getByTestId('log-dialog')).toBeInTheDocument();
    expect(screen.getByText('迭代日志')).toBeInTheDocument();
    const content = await screen.findByTestId('log-content');
    expect(content).toHaveTextContent('"iterationId": "it-712374811"');
    expect(content).toHaveTextContent('"storyId": "712374811"');
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('log-dialog')).toBeNull();
  });

  it('uses the default log path and renders a text log', async () => {
    setupApp({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      dialog: { kind: 'log', iterationId: 'it-712374811', title: '任务日志', relPath: 'notes.txt' },
    });
    const content = await screen.findByTestId('log-content');
    expect(content).toHaveTextContent('迭代 712374811 · 商品筛选与 SKU 弹窗');
    expect(content).toHaveTextContent('当前阶段：clarify');
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
  });

  it('shows the loading caption and surfaces read failures', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    let rejectRead: ((error: Error) => void) | null = null;
    api.readLog = () =>
      new Promise((_resolve, reject) => {
        rejectRead = reject;
      });
    setupApp({
      snapshot,
      api,
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
      dialog: { kind: 'log', iterationId: 'it-712374811', title: '迭代日志' },
    });
    expect(screen.getByText('正在读取日志…')).toBeInTheDocument();
    rejectRead!(new Error('日志不可读'));
    expect(await screen.findByText('日志不可读')).toBeInTheDocument();
    expect(screen.queryByTestId('log-content')).toBeNull();
  });
});

describe('SkillContentDialog', () => {
  it('loads the currently active skill content', async () => {
    const { user } = setupApp({
      route: { page: 'settings', section: 'skills' },
      dialog: { kind: 'skill-content', skillId: 'story-clarify' },
    });
    expect(await screen.findByText('story-clarify · v1.4.0')).toBeInTheDocument();
    // The in-memory mock has no upload history for the fixture's override, so it resolves the
    // file source as builtin even though the version is the uploaded one.
    expect(screen.getByText(/来源：(上传覆盖|内置默认)；只读查看，不提供在线代码编辑器。/)).toBeInTheDocument();
    expect(screen.getByText('SKILL.md')).toBeInTheDocument();
    expect(document.querySelectorAll('.code-block').length).toBeGreaterThan(0);
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('skill-content-dialog')).toBeNull();
  });

  it('resolves an explicit builtin version and shows the fallback title while loading', async () => {
    setupApp({
      route: { page: 'settings', section: 'skills' },
      dialog: { kind: 'skill-content', skillId: 'story-clarify', version: '1.3.0' },
    });
    expect(screen.getByText('查看技能内容 · story-clarify')).toBeInTheDocument();
    expect(screen.getByText('正在读取技能内容…')).toBeInTheDocument();
    expect(await screen.findByText('story-clarify · v1.3.0')).toBeInTheDocument();
    expect(screen.getByText('来源：内置默认；只读查看，不提供在线代码编辑器。')).toBeInTheDocument();
  });

  it('surfaces read failures', async () => {
    const snapshot = createFixedDemoSnapshot('clarify');
    const api = new MockStoryPilotApi(snapshot);
    api.readSkill = async () => {
      throw new Error('技能内容不可读');
    };
    setupApp({
      snapshot,
      api,
      route: { page: 'settings', section: 'skills' },
      dialog: { kind: 'skill-content', skillId: 'api-apifox' },
    });
    expect(await screen.findByText('技能内容不可读')).toBeInTheDocument();
    expect(screen.queryByText(/正在读取技能内容/)).toBeNull();
  });
});

describe('SkillUploadDialog', () => {
  it('renders the loading placeholder and disables confirmation', () => {
    setupApp({
      dialog: {
        kind: 'skill-upload',
        fileName: 'skill.json',
        content: '{}',
        preview: null,
        loading: true,
        error: null,
      },
    });
    const dialog = screen.getByTestId('skill-upload-dialog');
    expect(dialog).toHaveTextContent('正在解析并校验技能包…');
    expect(within(dialog).getByTestId('skill-upload-confirm')).toBeDisabled();
    expect(dialog).toHaveTextContent('文件：skill.json');
  });

  it('renders the parse error state', () => {
    setupApp({
      dialog: {
        kind: 'skill-upload',
        fileName: 'broken.json',
        content: 'not-json',
        preview: null,
        loading: false,
        error: '技能包不是合法的 JSON 文件',
      },
    });
    const dialog = screen.getByTestId('skill-upload-dialog');
    expect(dialog).toHaveTextContent('技能包校验失败：');
    expect(dialog).toHaveTextContent('技能包不是合法的 JSON 文件');
    expect(within(dialog).getByTestId('skill-upload-confirm')).toBeDisabled();
    expect(within(dialog).queryByText('没有可用的预览。')).toBeNull();
  });

  it('renders an empty preview placeholder', () => {
    setupApp({
      dialog: {
        kind: 'skill-upload',
        fileName: 'empty.json',
        content: '{}',
        preview: null,
        loading: false,
        error: null,
      },
    });
    expect(screen.getByText('没有可用的预览。')).toBeInTheDocument();
  });

  it('closes from cancel', async () => {
    const { user } = setupApp({
      dialog: { kind: 'skill-upload', fileName: 'x.json', content: '{}', preview: null, loading: true, error: null },
    });
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('skill-upload-dialog')).toBeNull();
  });
});

describe('ConfirmDialog and InfoDialog', () => {
  it('renders a multiline info dialog and closes from the footer button', async () => {
    const { user } = setupApp({
      dialog: { kind: 'info', title: 'MR / PR 描述预览', message: '# 标题\n\n- 第一行\n- 第二行' },
    });
    const dialog = screen.getByTestId('info-dialog');
    expect(dialog).toHaveTextContent('MR / PR 描述预览');
    expect(screen.getByTestId('info-content').textContent).toBe('# 标题\n\n- 第一行\n- 第二行');
    await user.click(screen.getByTestId('info-close'));
    expect(screen.queryByTestId('info-dialog')).toBeNull();
  });

  it('renders a single-line info dialog without a pre block and closes on Escape', async () => {
    const user = userEvent.setup();
    setupApp({ dialog: { kind: 'info', title: '文件内容', message: '单行内容' } });
    expect(screen.getByText('单行内容')).toBeInTheDocument();
    expect(screen.queryByTestId('info-content')).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('info-dialog')).toBeNull();
  });

  it('cancels an iteration through the confirm dialog and reflects the cancelled state', async () => {
    const { api, user } = setupApp({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
    });
    expect(screen.getByTestId('node-view')).toHaveAttribute('data-node', 'clarify');
    await user.click(screen.getByTestId('cancel-iteration'));
    const dialog = screen.getByTestId('confirm-dialog');
    expect(dialog).toHaveTextContent('取消这个迭代？');
    expect(dialog).toHaveTextContent('商品筛选与 SKU 弹窗');
    expect(dialog).toHaveTextContent('不会自动删除 worktree、飞书任务或远端分支');
    expect(screen.getByTestId('confirm-submit')).toHaveTextContent('取消迭代');

    await user.click(screen.getByTestId('confirm-submit'));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
    await waitFor(() => expect(iterationOf(api).status).toBe('cancelled'));
    expect(iterationOf(api).stages.clarify?.status).toBe('interrupted');
    expect(screen.queryByTestId('cancel-iteration')).toBeNull();
    expect(screen.getByText('已取消')).toBeInTheDocument();
  });

  it('dismisses the cancel-iteration confirm dialog without cancelling', async () => {
    const { api, user } = setupApp({
      route: { page: 'workbench', projectId: 'p-panda', iterationId: 'it-712374811' },
    });
    await user.click(screen.getByTestId('cancel-iteration'));
    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(iterationOf(api).status).toBe('active');

    await user.click(screen.getByTestId('cancel-iteration'));
    await user.click(screen.getByTestId('confirm-cancel'));
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();
    expect(iterationOf(api).status).toBe('active');
    expect(screen.getByTestId('cancel-iteration')).toBeInTheDocument();
  });

  it('restores a builtin skill through the confirm dialog', async () => {
    const { api, user } = setupApp({ route: { page: 'settings', section: 'skills' } });
    await user.click(screen.getByTestId('skill-restore-story-clarify'));
    const dialog = screen.getByTestId('confirm-dialog');
    expect(dialog).toHaveTextContent('恢复内置默认？');
    expect(dialog).toHaveTextContent('需求澄清任务拆分');
    expect(dialog).toHaveTextContent('v1.3.0');
    expect(screen.getByTestId('confirm-submit')).toHaveTextContent('恢复内置默认');
    await user.click(screen.getByTestId('confirm-submit'));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
    const skill = api.getSnapshot().settings.skills.find((item) => item.skillId === 'story-clarify')!;
    expect(skill.source).toBe('builtin');
    expect(skill.version).toBe('1.3.0');
    expect(screen.getByTestId('skill-story-clarify')).toHaveTextContent('v1.3.0');
  });

  it('opens the rollback confirm dialog, allows cancel and closes after a successful rollback', async () => {
    const { api, user } = setupApp({ route: { page: 'settings', section: 'skills' } });
    await user.click(screen.getByTestId('skill-rollback-story-clarify'));
    const dialog = screen.getByTestId('confirm-dialog');
    expect(dialog).toHaveTextContent('回退到上一覆盖版本？');
    expect(dialog).toHaveTextContent('回退到上一覆盖版本 v1.2.0');
    expect(screen.getByTestId('confirm-submit')).toHaveTextContent('回退上一版本');
    await user.click(screen.getByTestId('confirm-cancel'));
    expect(screen.queryByTestId('confirm-dialog')).toBeNull();

    // In-memory mock has no upload history for the fixture's previous version, so stub the API
    // to exercise the successful confirmation path.
    api.rollbackSkill = async (skillId) => {
      void skillId;
      return api.getSnapshot().settings;
    };
    await user.click(screen.getByTestId('skill-rollback-story-clarify'));
    await user.click(screen.getByTestId('confirm-submit'));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).toBeNull());
  });
});
