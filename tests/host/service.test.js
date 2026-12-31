import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  CLARIFY_TASKS,
  PRD_URL,
  StoryPilotError,
  createIterationViaRpc,
  createTestHost,
  makeTempDir,
  writeTempFile,
} from './helpers.js';

describe('StoryPilotService — projects & defaults', () => {
  it('probes a local git project (normalizing to toplevel) and reports trellis/agents', async () => {
    const { service, repoDir } = await createTestHost({ seedProject: false });
    const probe = await service.probeProject(repoDir);
    expect(probe.toplevel).toBe(repoDir);
    expect(probe.platform).toBe('yunxiao');
    expect(probe.trellisOk).toBe(true);
    expect(probe.trellisVersion).toBe('0.6.17');
    expect(probe.agents).toHaveLength(3);
    expect(probe.existingProjectId).toBeNull();
    // Registering the project now marks the probe as duplicate.
    const project = await service.addProject(repoDir);
    const again = await service.probeProject(repoDir);
    expect(again.existingProjectId).toBe(project.id);
    expect(project.title).toBe('demo-app');
    expect(project.path).toBe(repoDir);
  });

  it('rejects invalid paths and non-git folders with stable codes', async () => {
    const { service, base } = await createTestHost({ seedProject: false });
    await expect(service.probeProject('')).rejects.toMatchObject({ code: 'invalid_path' });
    await expect(service.probeProject(path.join(base, 'missing-dir'))).rejects.toMatchObject({ code: 'invalid_path' });
    const file = await writeTempFile(base, 'plain.txt', 'x');
    await expect(service.probeProject(file)).rejects.toMatchObject({ code: 'invalid_path' });
    service.git.failProbe = new StoryPilotError('not_git_repo', '不是 Git 仓库');
    await expect(service.probeProject(base)).rejects.toMatchObject({ code: 'not_git_repo' });
  });

  it('treats unsupported remotes as viewable but warns', async () => {
    const { service, base } = await createTestHost({ seedProject: false });
    service.git.probe = async (projectPath) => ({
      path: projectPath,
      toplevel: projectPath,
      title: 'demo',
      defaultBranch: 'main',
      currentBranch: 'main',
      remoteUrl: 'https://git.example.com/a/b.git',
      remoteHost: 'git.example.com',
      platform: 'unsupported',
      org: null,
      repo: null,
      branches: ['main'],
      dirty: true,
      dirtySummary: ' M file',
      warnings: ['working tree dirty'],
    });
    service.trellis.probe = async () => ({
      ok: false,
      version: null,
      warnings: [],
      missing: ['未找到 .trellis/ 目录'],
    });
    const probe = await service.probeProject(base);
    expect(probe.platform).toBe('unsupported');
    expect(probe.warnings.join(' ')).toContain('远端平台不受支持');
    expect(probe.trellisOk).toBe(false);
  });

  it('rejects duplicate project registration and removes only plugin-side records', async () => {
    const { service, project, repoDir } = await createTestHost();
    await expect(service.addProject(repoDir)).rejects.toMatchObject({ code: 'duplicate' });
    await service.removeProject(project.id);
    expect(service.getSnapshot().projects).toHaveLength(0);
    // Re-adding is possible after removal and the repo still exists on disk.
    const again = await service.addProject(repoDir);
    expect(again.id).not.toBe(project.id);
    await expect(fs.stat(repoDir)).resolves.toBeTruthy();
  });

  it('updates project defaults, validates prefixes and stores project self-check in the repo', async () => {
    const { service, project, repoDir } = await createTestHost();
    const updated = await service.updateProjectConfig(project.id, {
      defaults: {
        agent: 'claude',
        targetBranch: 'release',
        apiMockPrefix: '/m/',
        apiRealPrefix: '/r/',
        referenceFiles: ['packages/panel/src/api/commodity.ts'],
      },
      selfCheckPrompt: '项目级自检：核对验证点。',
    });
    expect(updated.defaults.agent).toBe('claude');
    expect(updated.defaults.targetBranch).toBe('release');
    expect(updated.selfCheckPrompt).toBe('项目级自检：核对验证点。');
    const file = path.join(repoDir, '.story-pilot', 'self-check.md');
    expect(await fs.readFile(file, 'utf8')).toContain('项目级自检');
    await expect(
      service.updateProjectConfig(project.id, { defaults: { apiMockPrefix: 'mock' } }),
    ).rejects.toMatchObject({ code: 'invalid_prefix' });
    await expect(service.updateProjectConfig(project.id, { defaults: { apiRealPrefix: 'api' } })).rejects.toMatchObject(
      { code: 'invalid_prefix' },
    );
    await expect(service.updateProjectConfig(project.id, { defaults: { targetBranch: ' ' } })).rejects.toMatchObject({
      code: 'invalid_branch',
    });
    // Clearing the prompt removes the file (inherit global again).
    const cleared = await service.updateProjectConfig(project.id, { selfCheckPrompt: null });
    expect(cleared.selfCheckPrompt).toBeNull();
    await expect(fs.stat(file)).rejects.toThrow();
    await expect(service.updateProjectConfig('missing', {})).rejects.toMatchObject({ code: 'project_not_found' });
  });

  it('binds a Feishu space after live verification and loads only story requirements', async () => {
    const { service, project, feishu } = await createTestHost({ seedBinding: false });
    await expect(
      service.saveBinding(project.id, { connectorId: 'x', projectKey: '', devNodeId: '' }),
    ).rejects.toMatchObject({ code: 'invalid_binding' });
    await expect(
      service.saveBinding(project.id, { connectorId: 'feishuProject', projectKey: 'p', devNodeId: 'n' }),
    ).rejects.toMatchObject({ code: 'connector_unconfigured' });
    await service.saveCredential('feishuProject', { value: 'token-abcdef', storageMode: 'dsh' });
    const bound = await service.saveBinding(project.id, {
      connectorId: 'feishuProject',
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node-1',
      accountLabel: 'chenzhihui',
    });
    expect(bound.binding.projectKey).toBe('chapanda_project');
    expect(bound.binding.devNodeName).toBe('开发联调');
    expect(bound.binding.verifiedAt).toBeTruthy();
    const verify = await service.verifyBinding(project.id);
    expect(verify.ok).toBe(true);
    expect(verify.detail).toContain('开发联调');
    const stories = await service.loadMyStories(project.id);
    expect(stories.length).toBe(2);
    expect(stories[0]).toMatchObject({ workItemId: '712374811', alreadyLinked: false, activeIterationId: null });
    // Failure paths.
    feishu.failVerify = true;
    await expect(
      service.saveBinding(project.id, { connectorId: 'feishuProject', projectKey: 'p2', devNodeId: 'n2' }),
    ).rejects.toMatchObject({ code: 'binding_verify_failed' });
    expect((await service.verifyBinding(project.id)).ok).toBe(false);
  });

  it('refreshes project branches from git and updates the snapshot', async () => {
    const { service, project, git } = await createTestHost();
    git.branches.push('dev-v2.8-next');
    const refreshed = await service.refreshProject(project.id);
    expect(refreshed.branches).toContain('dev-v2.8-next');
    const snapshotProject = service.getSnapshot().projects.find((item) => item.id === project.id);
    expect(snapshotProject.branches).toContain('dev-v2.8-next');
    await expect(service.refreshProject('missing')).rejects.toMatchObject({ code: 'project_not_found' });
    git.failProbe = new Error('git probe exploded');
    await expect(service.refreshProject(project.id)).rejects.toMatchObject({ code: 'not_git_repo' });
  });

  it('verifyBinding reports missing binding and unconfigured connector', async () => {
    const { service, project } = await createTestHost({ seedBinding: false });
    expect(await service.verifyBinding(project.id)).toMatchObject({ ok: false, status: 'unconfigured' });
    await expect(service.loadMyStories(project.id)).rejects.toMatchObject({ code: 'binding_missing' });
  });

  it('lists authorized spaces, participating iterations and workflow nodes, then saves the node key', async () => {
    const { service, project, feishu } = await createTestHost({ seedBinding: false });
    await service.saveCredential('feishuProject', { value: 'token-abcdef', storageMode: 'dsh' });
    const spaces = await service.listFeishuSpaces(project.id);
    expect(spaces).toMatchObject({ ok: true });
    expect(spaces.spaces).toEqual([{ id: 'chapanda_project', name: 'Chapanda 前端', simpleName: 'chapanda_project' }]);
    const stories = await service.listFeishuStories(project.id, 'chapanda_project');
    expect(stories.ok).toBe(true);
    expect(stories.stories.map((story) => story.workItemId)).toEqual(['712374811', '712374812']);
    const nodes = await service.listFeishuWorkItemNodes(project.id, 'chapanda_project', '712374811');
    expect(nodes).toMatchObject({ ok: true });
    expect(nodes.nodes.find((node) => node.name === '开发联调')).toEqual({
      id: 'node_state_6_712374811',
      key: 'state_6',
      name: '开发联调',
      status: 'not_started',
    });
    const bound = await service.saveBinding(project.id, {
      connectorId: 'feishuProject',
      projectKey: 'chapanda_project',
      devNodeId: 'state_6',
      devNodeName: '手填会被覆盖',
      sampleWorkItemId: '712374811',
    });
    expect(bound.binding).toMatchObject({
      projectKey: 'chapanda_project',
      projectName: 'Chapanda 前端',
      projectSimpleName: 'chapanda_project',
      devNodeId: 'state_6',
      devNodeName: '开发联调',
      sampleWorkItemId: '712374811',
    });
    expect(feishu.calls).toContainEqual(['getDevNode', 'chapanda_project', 'state_6', '712374811']);
    const verify = await service.verifyBinding(project.id);
    expect(verify).toMatchObject({ ok: true, status: 'connected' });
    expect(verify.detail).toContain('Chapanda 前端 · 开发联调');

    await expect(
      service.saveBinding(project.id, {
        connectorId: 'feishuProject',
        projectKey: 'unknown_space',
        devNodeId: 'state_6',
        sampleWorkItemId: '712374811',
      }),
    ).rejects.toMatchObject({ code: 'binding_space_forbidden' });

    await expect(service.listFeishuSpaces('missing')).rejects.toMatchObject({ code: 'project_not_found' });
    expect(await service.listFeishuStories(project.id, '')).toMatchObject({ ok: false, stories: [] });
    expect(await service.listFeishuWorkItemNodes(project.id, 'chapanda_project', '')).toMatchObject({
      ok: false,
      nodes: [],
    });
  });

  it('rejects a binding when the chosen node cannot be resolved in the selected iteration', async () => {
    const { service, project } = await createTestHost();
    service.overrides.clients.feishuProject = {
      verify: async () => ({
        ok: true,
        spaces: [{ id: 'chapanda_project', name: 'Chapanda 前端', simpleName: 'chapanda_project' }],
      }),
      getDevNode: async () => ({ ok: false, message: '节点不存在' }),
    };
    await expect(
      service.saveBinding(project.id, {
        connectorId: 'feishuProject',
        projectKey: 'chapanda_project',
        devNodeId: 'missing_node',
        sampleWorkItemId: '712374811',
      }),
    ).rejects.toMatchObject({ code: 'binding_node_not_found' });
  });

  it('returns readable errors when binding option lookups fail', async () => {
    const { service, project } = await createTestHost({ seedBinding: false });
    expect(await service.listFeishuSpaces(project.id)).toMatchObject({ ok: false, spaces: [] });
    await service.saveCredential('feishuProject', { value: 'token-abcdef', storageMode: 'dsh' });
    service.overrides.clients.feishuProject = {
      listSpaces: async () => {
        throw new Error('spaces exploded');
      },
      loadMyStories: async () => {
        throw new Error('stories exploded');
      },
    };
    expect(await service.listFeishuSpaces(project.id)).toMatchObject({ ok: false, spaces: [] });
    expect(await service.listFeishuStories(project.id, 'chapanda_project')).toMatchObject({ ok: false, stories: [] });
    expect(await service.listFeishuWorkItemNodes(project.id, 'chapanda_project', '712374811')).toMatchObject({
      ok: false,
      nodes: [],
    });
  });
});

describe('StoryPilotService — settings & connectors', () => {
  it('returns settings with connector, agent and skill views', async () => {
    const { service } = await createTestHost();
    const settings = await service.getSettings();
    expect(settings.dataDir).toContain('data-root');
    expect(settings.connectors).toHaveLength(5);
    expect(settings.connectors.find((c) => c.kind === 'feishuProject').status).toBe('connected');
    expect(settings.agents).toHaveLength(3);
    expect(settings.skills).toHaveLength(6);
    expect(settings.notificationsEnabled).toBe(true);
    expect(settings.builtinSelfCheckPrompt.length).toBeGreaterThan(20);
    expect(settings.globalSelfCheckPrompt).toBeNull();
  });

  it('validates and persists settings (global self-check, max rounds, reminder switch)', async () => {
    const { service } = await createTestHost();
    const saved = await service.setSettings({
      globalSelfCheckPrompt: '  自定义全局自检  ',
      selfCheckMaxRounds: 5,
      notificationsEnabled: false,
    });
    expect(saved.globalSelfCheckPrompt).toBe('自定义全局自检');
    expect(saved.globalSelfCheckPromptIsCustom).toBe(true);
    expect(saved.selfCheckMaxRounds).toBe(5);
    expect(saved.notificationsEnabled).toBe(false);
    await expect(service.setSettings({ selfCheckMaxRounds: 0 })).rejects.toMatchObject({ code: 'invalid_rounds' });
    await expect(service.setSettings({ selfCheckMaxRounds: 11 })).rejects.toMatchObject({ code: 'invalid_rounds' });
    const restored = await service.setSettings({ globalSelfCheckPrompt: '   ' });
    expect(restored.globalSelfCheckPrompt).toBeNull();
    expect(restored.globalSelfCheckPromptIsCustom).toBe(false);
  });

  it('saves, verifies and clears credentials for each connector kind', async () => {
    const { service, review, docClient } = await createTestHost();
    // Save without verification for connectors that need a project look-up.
    for (const kind of ['feishuDoc', 'yunxiao', 'github']) {
      const settings = await service.saveCredential(kind, { value: `token-${kind}-9876`, storageMode: 'dsh' });
      const connector = settings.connectors.find((c) => c.kind === kind);
      expect(connector.configured).toBe(true);
      expect(connector.tail).toBe('9876');
      expect(connector.status).toBe('connected');
    }
    const verified = await service.verifyConnector('feishuDoc');
    expect(verified).toMatchObject({ ok: true, status: 'connected' });
    const verifiedProject = await service.verifyConnector('feishuProject', 1);
    expect(verifiedProject).toBeTruthy();
    expect(docClient.verify).toBeTruthy();
    void review;
    const cleared = await service.clearCredential('github');
    expect(cleared.connectors.find((c) => c.kind === 'github')).toMatchObject({
      configured: false,
      status: 'unconfigured',
      tail: null,
    });
    await expect(service.saveCredential('github', { value: '  ' })).rejects.toMatchObject({
      code: 'invalid_credential',
    });
    await expect(service.saveCredential('nope', { value: 'x' })).rejects.toMatchObject({ code: 'connector_not_found' });
    await expect(service.clearCredential('nope')).rejects.toMatchObject({ code: 'connector_not_found' });
    await expect(service.verifyConnector('nope')).rejects.toMatchObject({ code: 'connector_not_found' });
  });

  it('supports external credential-file mode and reports verify failures without throwing', async () => {
    const { service, base } = await createTestHost();
    const secretFile = path.join(base, 'yunxiao-secret.json');
    await fs.writeFile(secretFile, JSON.stringify({ yunxiao: 'file-token-abcdef' }), 'utf8');
    const settings = await service.saveCredential('yunxiao', { value: '', storageMode: 'file', filePath: secretFile });
    const connector = settings.connectors.find((c) => c.kind === 'yunxiao');
    expect(connector.storageMode).toBe('file');
    // Verify path with a failing client.
    service._clients.clear();
    service.overrides.clients.feishuDoc = {
      verify: async () => {
        throw new Error('network down');
      },
      fetchDocument: async () => {
        throw new Error('nope');
      },
    };
    const failed = await service.verifyConnector('feishuDoc');
    expect(failed.ok).toBe(false);
    expect(failed.status).toBe('unreachable');
  });

  it('imports the global Feishu token (success and failure)', async () => {
    const base = await makeTempDir('fsp-global-');
    const serversFile = path.join(base, 'servers.json');
    await fs.writeFile(
      serversFile,
      JSON.stringify({
        mcpServers: {
          'feishu-project': {
            url: 'https://project.feishu.cn/mcp_server/v1',
            headers: { 'X-Mcp-Token': '${secret:feishuMcpToken}' },
          },
        },
      }),
      'utf8',
    );
    const secretsFile = path.join(base, 'secrets.json');
    await fs.writeFile(
      secretsFile,
      JSON.stringify({ secrets: { feishuMcpToken: 'global-feishu-token-abcdef' } }),
      'utf8',
    );
    const { service } = await createTestHost({
      seedBinding: false,
      config: { globalMcpServersFile: serversFile, globalSecretsFile: secretsFile },
    });
    const result = await service.importGlobalFeishu();
    expect(result.ok).toBe(true);
    expect(result.message).toContain('导入');
    const settings = await service.getSettings();
    expect(settings.connectors.find((c) => c.kind === 'feishuProject')).toMatchObject({
      configured: true,
      tail: 'cdef',
      detail: '全局 MCP 导入',
    });

    const bare = await createTestHost({ seedBinding: false });
    const missing = await bare.service.importGlobalFeishu();
    expect(missing.ok).toBe(false);
  });

  it('sends a test notification through the notification center and respects the switch', async () => {
    const { service } = await createTestHost();
    const ok = await service.sendTestNotification();
    expect(ok.ok).toBe(true);
    const list = await service.listNotifications();
    expect(list.some((item) => item.title.includes('测试通知'))).toBe(true);
    await service.setSettings({ notificationsEnabled: false });
    const blocked = await service.sendTestNotification();
    expect(blocked.ok).toBe(false);
    expect(blocked.message).toContain('已关闭');
  });
});

describe('StoryPilotService — iteration creation & validation', () => {
  it('creates an iteration with an immutable config snapshot and starts clarify', async () => {
    const { service, project, docClient } = await createTestHost({
      projectDefaults: { referenceFiles: ['packages/panel/src/api/commodity.ts'] },
    });
    await service.setSettings({ globalSelfCheckPrompt: '全局自检', selfCheckMaxRounds: 4 });
    const input = {
      projectId: project.id,
      workItemId: '712374811',
      title: '商品筛选与 SKU 弹窗',
      prdUrl: PRD_URL,
      agent: 'codex',
      developmentBranch: 'feature/712374811-product-filter',
      targetBranch: 'qa',
      apiSource: 'apifox',
      apiLocation: 'Apifox · 商品中心',
      apiMode: 'mock',
      referenceFiles: ['packages/panel/src/api/commodity.ts'],
    };
    const created = await service.createIteration(input);
    expect(created.id).toBe('it-712374811');
    expect(created.config.agent).toBe('codex');
    expect(created.config.apiSourceLabel).toBe('Apifox MCP');
    expect(created.config.selfCheck).toMatchObject({ source: 'global', maxRounds: 4, globalPrompt: '全局自检' });
    expect(created.config.skills).toHaveLength(6);
    expect(created.config.referenceFiles).toEqual(['packages/panel/src/api/commodity.ts']);
    expect(created.prd.sha256).toBe('abc123');
    expect(docClient.calls).toHaveLength(1);
    // Clarify is running immediately after creation.
    expect(created.stages.clarify.status).toBe('running');
    await service.runner.waitForIdle();
    const after = await service.getIteration(created.id);
    expect(after.stages.clarify.status).toBe('waiting');
    expect(after.stages.clarify.round).toBe(1);
    expect(after.tasks).toHaveLength(3);
    expect(after.tasks[0].taskId).toBe('T-01');
    expect(after.tasks[0].approval).toBe('pending');
    expect(after.tasks[1].verificationPoints.length).toBe(3);
    expect(after.tasks[1].dependencies).toEqual(['T-03']);
    // PRD snapshot & config are persisted in the iteration log.
    const log = await service.readLog(created.id);
    expect(log.exists).toBe(true);
    expect(JSON.parse(log.content).config.agent).toBe('codex');
    expect(await fs.readFile(path.join(project.path, '.gitignore'), 'utf8')).toContain('.pilot-log/');
  });

  it('rejects every invalid creation input with a precise code', async () => {
    const { service, project } = await createTestHost();
    const base = {
      projectId: project.id,
      workItemId: '712374811',
      title: '商品筛选与 SKU 弹窗',
      prdUrl: PRD_URL,
      agent: 'codex',
      developmentBranch: 'feature/712374811-product-filter',
      targetBranch: 'qa',
      apiSource: 'apifox',
      apiLocation: 'range',
      apiMode: 'mock',
    };
    const cases = [
      [{ workItemId: ' ' }, 'invalid_story'],
      [{ title: ' ' }, 'invalid_story'],
      [{ prdUrl: 'ftp://x' }, 'invalid_prd'],
      [{ developmentBranch: 'no-such-branch' }, 'branch_missing'],
      [{ developmentBranch: '' }, 'invalid_branch'],
      [{ apiSource: 'bogus' }, 'invalid_source'],
      [{ apiSource: 'local-md', apiLocation: '', apiLink: '' }, 'invalid_location'],
    ];
    for (const [patch, code] of cases) {
      await expect(service.createIteration({ ...base, ...patch })).rejects.toMatchObject({ code });
    }
    // Project-level defaults are validated the same way when an iteration inherits them.
    const invalidDefaults = [
      [{ targetBranch: ' ' }, 'invalid_branch'],
      [{ apiMockPrefix: 'mock' }, 'invalid_prefix'],
      [{ apiRealPrefix: 'api' }, 'invalid_prefix'],
      [{ referenceFiles: ['no/such/file.ts'] }, 'reference_missing'],
    ];
    for (const [patch, code] of invalidDefaults) {
      const host = await createTestHost();
      await host.service.registry.mutate((draft) => {
        Object.assign(draft.projects[0].defaults, patch);
      });
      await expect(
        host.service.createIteration({
          ...base,
          projectId: host.project.id,
        }),
      ).rejects.toMatchObject({ code });
    }
    const unavailableHost = await createTestHost();
    unavailableHost.service.overrides.probeAgents = async () => [
      { kind: 'codex', label: 'Codex', available: false, version: null, detail: null },
    ];
    await expect(
      unavailableHost.service.createIteration({ ...base, projectId: unavailableHost.project.id }),
    ).rejects.toMatchObject({ code: 'agent_unavailable' });
    // Active branch / story conflicts after a real iteration exists.
    await createIterationViaRpc(service, project);
    await expect(service.createIteration(base)).rejects.toMatchObject({ code: 'branch_conflict' });
    await expect(
      service.createIteration({ ...base, developmentBranch: 'main', workItemId: '712374811' }),
    ).rejects.toMatchObject({ code: 'story_conflict' });
    void CLARIFY_TASKS;
  });

  it('rejects creation when binding is missing, agent unavailable, or PRD cannot be read', async () => {
    const unbound = await createTestHost({ seedBinding: false });
    await expect(
      unbound.service.createIteration({
        projectId: unbound.project.id,
        workItemId: '1',
        title: 't',
        prdUrl: PRD_URL,
        agent: 'codex',
        developmentBranch: 'feature/712374811-product-filter',
        targetBranch: 'qa',
        apiSource: 'infer',
        apiMode: 'mock',
      }),
    ).rejects.toMatchObject({ code: 'binding_missing' });

    const bound = await createTestHost();
    // Unavailable agent.
    bound.service.overrides.probeAgents = async () => [{ kind: 'codex', label: 'Codex', available: false }];
    await expect(
      bound.service.createIteration({
        projectId: bound.project.id,
        workItemId: '9',
        title: 't',
        prdUrl: PRD_URL,
        agent: 'codex',
        developmentBranch: 'main',
        targetBranch: 'qa',
        apiSource: 'infer',
        apiMode: 'mock',
      }),
    ).rejects.toMatchObject({ code: 'agent_unavailable' });
    // PRD read failure.
    bound.service.overrides.probeAgents = async () => [{ kind: 'codex', label: 'Codex', available: true }];
    bound.docClient.fail = new Error('document not readable');
    await expect(
      bound.service.createIteration({
        projectId: bound.project.id,
        workItemId: '9',
        title: 't',
        prdUrl: PRD_URL,
        agent: 'codex',
        developmentBranch: 'main',
        targetBranch: 'qa',
        apiSource: 'infer',
        apiMode: 'mock',
      }),
    ).rejects.toMatchObject({ code: 'prd_unreachable' });
  });

  it('reuses storyKey with revision suffixes after a completed iteration', async () => {
    const { service, project } = await createTestHost();
    const first = await createIterationViaRpc(service, project);
    await service.cancelIteration(first.id);
    const second = await service.createIteration({
      projectId: project.id,
      workItemId: '712374811',
      title: '商品筛选与 SKU 弹窗（二轮）',
      prdUrl: PRD_URL,
      agent: 'codex',
      developmentBranch: 'feature/712374811-product-filter',
      targetBranch: 'qa',
      apiSource: 'infer',
      apiMode: 'mock',
    });
    await service.runner.waitForIdle();
    expect(second.storyKey).toBe('712374811-r2');
    expect(second.revision).toBe(2);
    expect(second.id).toBe('it-712374811-r2');
  });

  it('cancels an active iteration, interrupting running work, and refuses double cancel', async () => {
    const { service, project, agentDriver } = await createTestHost();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    agentDriver.setHandler(async () => {
      await gate;
      return { outcome: 'completed', summary: 'late', data: { tasks: CLARIFY_TASKS } };
    });
    const created = await service.createIteration({
      projectId: project.id,
      workItemId: '712374811',
      title: 'x',
      prdUrl: PRD_URL,
      agent: 'codex',
      developmentBranch: 'main',
      targetBranch: 'qa',
      apiSource: 'infer',
      apiMode: 'mock',
    });
    const cancelled = await service.cancelIteration(created.id);
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.finishedAt).toBeTruthy();
    await expect(service.cancelIteration(created.id)).rejects.toMatchObject({ code: 'iteration_closed' });
    release();
    await service.runner.waitForIdle();
  });
});
