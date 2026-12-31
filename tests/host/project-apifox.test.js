import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { createTestHost, createIterationViaRpc, PRD_URL } from './helpers.js';
import { buildApiPrompt } from '../../src/host/prompts.js';
import { StoryPilotError } from '../../src/host/errors.js';

describe('global Apifox credential + project-level Apifox selection', () => {
  it('starts unconfigured, requires the global token, then saves the project selection and verifies MCP', async () => {
    const host = await createTestHost({ seedProject: false });
    const project = await host.service.addProject(host.repoDir, 'apifox-demo');
    expect(project.apifox).toMatchObject({ configured: false, status: 'unconfigured' });

    const listed = await host.service.listProjectApifoxProjects(project.id);
    expect(listed).toMatchObject({ ok: false, projects: [] });
    expect(listed.message).toContain('设置 → 连接器与凭证');

    const withoutToken = await host.service.saveProjectApifox(project.id, {
      projectId: '1',
      branch: 'feature/demo',
    });
    expect(withoutToken).toMatchObject({ ok: false, status: 'unconfigured' });
    expect(withoutToken.message).toContain('设置 → 连接器与凭证');

    await host.service.saveCredential('apifox', { value: 'apifox-token-9876', storageMode: 'dsh' });
    await host.service.verifyConnector('apifox');
    const saved = await host.service.saveProjectApifox(project.id, {
      projectId: '1',
      branch: 'feature/demo',
    });
    expect(saved).toMatchObject({ ok: true, status: 'connected', message: 'Apifox 连接正常' });
    expect(saved.detail).toContain('MCP 可用');
    expect(saved.project.apifox).toMatchObject({
      configured: true,
      status: 'connected',
      projectId: '1',
      projectName: '商品中心',
      branch: 'feature/demo',
      tail: '9876',
    });
    // One global DSH credential record; the token is never written to the registry.
    expect(host.dshCredentials.map.get('feishu-story-pilot:apifox')).toMatchObject({
      kind: 'api-key',
      key: 'apifox-token-9876',
    });
    expect([...host.dshCredentials.map.keys()].filter((key) => key.includes(':apifox:'))).toEqual([]);
    const registryText = await fs.readFile(`${host.dataDir}/data/registry.json`, 'utf8');
    expect(registryText).not.toContain('apifox-token-9876');
  });

  it('derives project readiness from the global token and verifies without a project-scoped record', async () => {
    const host = await createTestHost({ seedProject: false });
    const project = await host.service.addProject(host.repoDir, 'legacy-demo');
    await host.service.saveCredential('apifox', { value: 'legacy-token-4321', storageMode: 'dsh' });
    expect((await host.service.getSnapshot()).projects[0].apifox).toMatchObject({
      configured: true,
      status: 'unknown',
      tail: '4321',
    });
    const noSelection = await host.service.verifyProjectApifox(project.id);
    expect(noSelection).toMatchObject({ ok: false, message: '请选择 Apifox 项目', status: 'unknown' });
    const verified = await host.service.saveProjectApifox(project.id, { projectId: '1' });
    expect(verified).toMatchObject({ ok: true, status: 'connected' });
    expect(host.dshCredentials.map.get('feishu-story-pilot:apifox')?.key).toBe('legacy-token-4321');
    expect(host.dshCredentials.map.has(`feishu-story-pilot:apifox:${project.id}`)).toBe(false);
    expect((await host.service.getSnapshot()).projects[0].apifox).toMatchObject({
      configured: true,
      status: 'connected',
      tail: '4321',
    });
  });

  it('uses the same global token for every project and returns the MCP project list', async () => {
    const host = await createTestHost({ seedProject: false });
    const first = await host.service.addProject(host.repoDir, 'first');
    const secondRepo = path.join(host.base, 'second-repo');
    await fs.mkdir(secondRepo, { recursive: true });
    const second = await host.service.addProject(secondRepo, 'second');
    const seen = [];
    host.service.overrides.clients.apifox = ({ token, project }) => ({
      verify: async ({ projectId }) => {
        seen.push({ token, projectId: project?.id, apifoxProjectId: projectId });
        return {
          ok: true,
          message: 'Apifox 连接正常',
          detail: 'MCP 可用 · 2 个工具',
          apiOk: true,
          projects: [
            { id: '1', name: '商品中心' },
            { id: '2', name: '订单中心' },
          ],
          project: { id: '2', name: '订单中心' },
        };
      },
      listProjects: async () => [
        { id: '1', name: '商品中心' },
        { id: '2', name: '订单中心' },
      ],
    });
    await host.service.saveCredential('apifox', { value: 'global-token-3333', storageMode: 'dsh' });
    await host.service.verifyConnector('apifox');
    await host.service.saveProjectApifox(first.id, { projectId: '1' });
    await host.service.saveProjectApifox(second.id, { projectId: '2' });
    expect(host.dshCredentials.map.get('feishu-story-pilot:apifox')?.key).toBe('global-token-3333');
    expect(seen).toEqual([
      { token: 'global-token-3333', projectId: first.id, apifoxProjectId: '1' },
      { token: 'global-token-3333', projectId: second.id, apifoxProjectId: '2' },
    ]);
    const listed = await host.service.listProjectApifoxProjects(first.id);
    expect(listed).toMatchObject({ ok: true });
    expect(listed.projects).toHaveLength(2);
  });

  it('requires a project-level Apifox selection before starting an Apifox iteration', async () => {
    const host = await createTestHost({ seedProject: false });
    const project = await host.service.addProject(host.repoDir, 'no-apifox');
    await host.service.saveCredential('apifox', { value: 'global-token-4444', storageMode: 'dsh' });
    await host.service.verifyConnector('apifox');
    await host.service.saveCredential('feishuProject', { value: 'feishu-token-123456', storageMode: 'dsh' });
    await host.service.saveBinding(project.id, {
      connectorId: 'feishuProject',
      projectKey: 'chapanda_project',
      devNodeId: 'dev-node-1',
    });
    await expect(
      host.service.createIteration({
        projectId: project.id,
        workItemId: '712374811',
        title: '默认配置',
        prdUrl: PRD_URL,
        developmentBranch: project.defaultBranch,
        apiSource: 'apifox',
        apiMode: 'mock',
      }),
    ).rejects.toMatchObject({ code: 'apifox_unconfigured' });
  });

  it('inherits agent, target branch, prefixes, reference files and Apifox scope from the project', async () => {
    const host = await createTestHost({
      projectDefaults: {
        agent: 'claude',
        targetBranch: 'release',
        apiMockPrefix: '/m/',
        apiRealPrefix: '/r/',
        referenceFiles: ['packages/panel/src/api/commodity.ts'],
      },
    });
    const iteration = await createIterationViaRpc(host.service, host.project, {
      apiLocation: undefined,
      apiLink: undefined,
    });
    expect(iteration.config).toMatchObject({
      agent: 'claude',
      targetBranch: 'release',
      mockPrefix: '/m/',
      realPrefix: '/r/',
      referenceFiles: ['packages/panel/src/api/commodity.ts'],
      apifoxProjectId: '1',
      apifoxProjectName: '商品中心',
      apiLocation: '商品中心（#1）',
    });
    expect(iteration.config.mockSample).toBeUndefined();
    const prompt = buildApiPrompt({
      iteration,
      project: host.service.getSnapshot().projects.find((item) => item.id === host.project.id),
    });
    expect(prompt).not.toContain('Mock 样例');
    expect(prompt).toContain('Apifox 项目（项目级配置）：商品中心（#1）');
  });
});

describe('pickReferenceFiles', () => {
  it('maps picked files to project-relative paths and keeps outside paths absolute', async () => {
    const host = await createTestHost({ seedProject: false });
    const project = await host.service.addProject(host.repoDir, 'picker-demo');
    const relativePick = path.join(host.repoDir, 'packages/panel/src/api/commodity.ts');
    const outsidePick = path.join(host.base, 'shared', 'api-spec.md');
    host.service.overrides.pickFiles = async () => [relativePick, outsidePick, relativePick];
    const picked = await host.service.pickReferenceFiles(project.id);
    expect(picked).toEqual({
      ok: true,
      files: ['packages/panel/src/api/commodity.ts', outsidePick],
      cancelled: false,
    });
  });

  it('reports cancellation and surfaces picker errors', async () => {
    const host = await createTestHost({ seedProject: false });
    const project = await host.service.addProject(host.repoDir, 'picker-demo');
    host.service.overrides.pickFiles = async () => [];
    expect(await host.service.pickReferenceFiles(project.id)).toEqual({
      ok: true,
      files: [],
      cancelled: true,
    });
    host.service.overrides.pickFiles = async () => {
      throw new StoryPilotError('picker_unavailable', '当前系统暂不支持原生文件选择器，请手动填写参考文件路径');
    };
    await expect(host.service.pickReferenceFiles(project.id)).rejects.toMatchObject({ code: 'picker_unavailable' });
    host.service.overrides.pickFiles = async () => {
      throw new Error('dialog crashed');
    };
    await expect(host.service.pickReferenceFiles(project.id)).rejects.toMatchObject({ code: 'picker_unavailable' });
    await expect(host.service.pickReferenceFiles('missing-project')).rejects.toMatchObject({
      code: 'project_not_found',
    });
  });

  it('picks one local Markdown file and returns a project-relative path', async () => {
    const host = await createTestHost({ seedProject: false });
    const project = await host.service.addProject(host.repoDir, 'picker-demo');
    const relativePick = path.join(host.repoDir, 'docs/api/commodity.md');
    const outsidePick = path.join(host.base, 'shared', 'api-spec.md');
    let seen = null;
    host.service.overrides.pickFiles = async (options) => {
      seen = options;
      return [relativePick, outsidePick];
    };
    expect(await host.service.pickMarkdownFile(project.id)).toEqual({
      ok: true,
      file: 'docs/api/commodity.md',
      cancelled: false,
    });
    expect(seen).toMatchObject({ purpose: 'api-doc', multi: false, markdownOnly: true });

    host.service.overrides.pickFiles = async () => [];
    expect(await host.service.pickMarkdownFile(project.id)).toEqual({ ok: true, file: null, cancelled: true });
    host.service.overrides.pickFiles = async () => {
      throw new Error('dialog crashed');
    };
    await expect(host.service.pickMarkdownFile(project.id)).rejects.toMatchObject({ code: 'picker_unavailable' });
    await expect(host.service.pickMarkdownFile('missing-project')).rejects.toMatchObject({
      code: 'project_not_found',
    });
  });
});

describe('editSkill', () => {
  it('saves an edited skill as a new override version with a bumped patch version', async () => {
    const host = await createTestHost();
    const before = (await host.service.getSettings()).skills.find((skill) => skill.skillId === 'api-apifox');
    const current = await host.service.readSkill('api-apifox');
    const saved = await host.service.editSkill('api-apifox', {
      files: { 'SKILL.md': '# 编辑后的 Apifox 技能\n' },
    });
    const after = saved.skills.find((skill) => skill.skillId === 'api-apifox');
    expect(after).toMatchObject({ source: 'upload', hasOverride: true });
    const [major, minor, patch] = before.version.split('.').map(Number);
    const [nextMajor, nextMinor, nextPatch] = after.version.split('.').map(Number);
    expect([nextMajor, nextMinor, nextPatch]).toEqual([major, minor, patch + 1]);
    const edited = await host.service.readSkill('api-apifox');
    expect(edited.files.find((file) => file.path === 'SKILL.md')?.content).toBe('# 编辑后的 Apifox 技能\n');
    // Untouched files from the effective version are preserved.
    for (const file of current.files.filter((item) => item.path !== 'SKILL.md')) {
      expect(edited.files.find((item) => item.path === file.path)?.content).toBe(file.content);
    }
    await expect(host.service.editSkill('api-apifox', { files: { 'SKILL.md': '   ' } })).rejects.toMatchObject({
      code: 'invalid_skill_package',
    });
    await expect(host.service.editSkill('api-apifox', {})).rejects.toMatchObject({ code: 'invalid_skill_package' });
  });
});
