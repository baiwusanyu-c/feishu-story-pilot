import { useRef, useState } from 'react';
import { Bell, Blocks, CloudUpload, Info, KeyRound, Layers, ShieldCheck, Sparkles, Plus } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { Switch } from '../components/liquid-glass/controls/Switch';
import { Textarea } from '../components/Form';
import { useApp } from '../state/AppContext';
import { CONNECTOR_DESCRIPTIONS, CONNECTOR_LABELS, CONNECTOR_STATUS_CHIP, relativeTime } from '../lib/format';
import type { ConnectorKind } from '../types';
import type { SettingsSection } from '../lib/route';

const NAV_ITEMS: Array<{ section: SettingsSection; label: string }> = [
  { section: 'connectors', label: '连接器与凭证' },
  { section: 'skills', label: '内置技能' },
  { section: 'defaults', label: '全局默认与提醒' },
  { section: 'agents', label: 'Agent 状态' },
];

function SettingsNav({ section, note }: { section: SettingsSection; note?: React.ReactNode }) {
  const { actions } = useApp();
  return (
    <nav className="setting-nav" aria-label="设置分区">
      {NAV_ITEMS.map((item) => (
        <a
          key={item.section}
          href={`#/settings/${item.section}`}
          className={item.section === section ? 'is-active' : undefined}
          aria-current={item.section === section ? 'page' : undefined}
          onClick={(event) => {
            event.preventDefault();
            actions.setSettingsSection(item.section);
          }}
        >
          {item.label}
        </a>
      ))}
      <div className="sn-note">
        {note ?? (
          <>
            原始凭证只存宿主凭据库或外部文件引用。
            <br />
            <br />
            Git push 与平台 API 凭据分开检查。
          </>
        )}
      </div>
    </nav>
  );
}

function ConnectorsSection() {
  const { state, actions } = useApp();
  const settings = state.snapshot?.settings;
  if (!settings) return null;
  const connectors = settings.connectors;
  const availableAgents = settings.agents.filter((agent) => agent.available);
  const unconfigured = connectors.find((item) => !item.configured);

  return (
    <>
      <nav className="setting-nav" aria-label="设置分区">
        {NAV_ITEMS.map((item) => (
          <a
            key={item.section}
            href={`#/settings/${item.section}`}
            className={item.section === 'connectors' ? 'is-active' : undefined}
            aria-current={item.section === 'connectors' ? 'page' : undefined}
            onClick={(event) => {
              event.preventDefault();
              actions.setSettingsSection(item.section);
            }}
          >
            {item.label}
          </a>
        ))}
        <div className="sn-note">
          原始凭证只存宿主凭据库或外部文件引用。
          <br />
          <br />
          Git push 与平台 API 凭据分开检查。
        </div>
      </nav>
      <section className="card settings-card lean" data-testid="connectors-section">
        <div className="sh">
          <div>
            <h3>
              <KeyRound size={16} aria-hidden /> 外部连接器
            </h3>
            <p>Registry 只保存 connectorId、脱敏尾号、账号标签与健康状态。</p>
          </div>
          <ActionButton
            tone="clear"
            size="sm"
            icon={<Plus size={13} aria-hidden />}
            onClick={() => actions.openCredentialDialog((unconfigured?.kind ?? 'feishuProject') as ConnectorKind)}
            data-testid="add-connector"
          >
            添加连接器
          </ActionButton>
        </div>
        <div className="connector-grid">
          {connectors.map((connector) => {
            const status = CONNECTOR_STATUS_CHIP[connector.status] ?? CONNECTOR_STATUS_CHIP.unknown!;
            return (
              <div key={connector.kind} className="connector" data-testid={`connector-${connector.kind}`}>
                <h4>
                  <span>{CONNECTOR_LABELS[connector.kind]}</span>
                  <Chip tone={status.tone}>{status.label}</Chip>
                </h4>
                <p>{CONNECTOR_DESCRIPTIONS[connector.kind]}</p>
                <div className="conn-foot">
                  <span>
                    {connector.configured
                      ? (connector.detail ??
                        `尾号 ${connector.tail ?? '—'}${connector.verifiedAt ? ` · 验证于 ${relativeTime(connector.verifiedAt)}` : ''}`)
                      : connector.kind === 'feishuDoc'
                        ? '未配置：需单独配置飞书云文档凭证'
                        : connector.kind === 'feishuProject'
                          ? '未配置：可导入全局飞书项目 MCP'
                          : '未配置凭证'}
                    {connector.kind === 'yunxiao' || connector.kind === 'github'
                      ? ` · Git push ${connector.gitPushOk ? '✓' : connector.gitPushOk === false ? '✗' : '未验证'}`
                      : ''}
                  </span>
                  <span className="right row">
                    <button
                      type="button"
                      className="quiet-link fsp-plain-btn"
                      onClick={() => void actions.verifyConnector(connector.kind)}
                      data-testid={`verify-connector-${connector.kind}`}
                    >
                      测试
                    </button>
                    <button
                      type="button"
                      className="quiet-link fsp-plain-btn"
                      onClick={() => actions.openCredentialDialog(connector.kind)}
                      data-testid={`configure-connector-${connector.kind}`}
                    >
                      配置
                    </button>
                  </span>
                </div>
              </div>
            );
          })}
          <div className="connector" data-testid="connector-agents">
            <h4>
              <span>Code Agent</span>
              <Chip tone="brand">{availableAgents.length} 个可用</Chip>
            </h4>
            <p>只读探测 DSH / Claude Code / Codex 的安装与可执行状态。</p>
            <div className="conn-foot">
              <span>当前默认：{availableAgents[0]?.label ?? '无可用 Agent'}</span>
              <span className="right fsp-inline-actions">
                <button
                  type="button"
                  className="quiet-link fsp-plain-btn"
                  onClick={() => actions.openAgentConfigDialog()}
                  data-testid="configure-agent"
                >
                  配置
                </button>
                <button
                  type="button"
                  className="quiet-link fsp-plain-btn"
                  onClick={() => actions.setSettingsSection('agents')}
                >
                  查看状态
                </button>
              </span>
            </div>
          </div>
        </div>
        <div className="subtle-note mt12">
          <ShieldCheck size={13} aria-hidden /> 原始密钥不进入迭代快照、提示词、日志或
          MR；连接器只暴露本阶段所需的最小权限。
        </div>
      </section>
    </>
  );
}

function SkillsSection() {
  const { state, actions } = useApp();
  const settings = state.snapshot?.settings;
  const fileRef = useRef<HTMLInputElement>(null);
  if (!settings) return null;
  const left = settings.skills.filter((_, index) => index % 2 === 0);
  const right = settings.skills.filter((_, index) => index % 2 === 1);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    await actions.previewSkillUpload(file.name, text);
    if (fileRef.current) fileRef.current.value = '';
  };

  const skillRow = (skill: (typeof settings.skills)[number]) => (
    <div key={skill.skillId} className="skill-row" data-testid={`skill-${skill.skillId}`}>
      <div className="skill-ico">
        <Sparkles size={13} aria-hidden />
      </div>
      <div className="skill-main">
        <div className="skill-name">{skill.name}</div>
        <div className="skill-meta">
          <span className="mono-code">{skill.skillId}</span> · {skill.stageLabel} · v{skill.version}{' '}
          <Chip tone={skill.source === 'upload' ? 'brand' : 'neutral'}>
            {skill.source === 'upload' ? '上传覆盖' : '内置默认'}
          </Chip>
          {skill.hasOverride && skill.builtinVersion !== skill.version ? (
            <span className="caption"> · 内置 v{skill.builtinVersion}</span>
          ) : null}
        </div>
        <div className="row wrap mt6">
          <button
            type="button"
            className="quiet-link fsp-plain-btn"
            onClick={() => void actions.openSkillContent(skill.skillId)}
            data-testid={`skill-view-${skill.skillId}`}
          >
            查看内容
          </button>
          <button type="button" className="quiet-link fsp-plain-btn" onClick={() => fileRef.current?.click()}>
            上传覆盖
          </button>
          {skill.hasOverride ? (
            <>
              <button
                type="button"
                className="quiet-link fsp-plain-btn"
                onClick={() => actions.requestRestoreSkillDefault(skill.skillId)}
                data-testid={`skill-restore-${skill.skillId}`}
              >
                恢复内置默认
              </button>
              {skill.previousVersion ? (
                <button
                  type="button"
                  className="quiet-link fsp-plain-btn"
                  onClick={() => actions.requestRollbackSkill(skill.skillId)}
                  data-testid={`skill-rollback-${skill.skillId}`}
                >
                  回退上一覆盖 v{skill.previousVersion}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      <SettingsNav
        section="skills"
        note={<>Artideck、trellis-start / finish-work 由所选 Agent 环境管理，不在这六个内置技能内。</>}
      />
      <section className="card settings-card lean" data-testid="skills-section">
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          aria-hidden
          tabIndex={-1}
          data-testid="skill-upload-input"
          onChange={(event) => void onFile(event.target.files?.[0])}
        />
        <div className="upload-zone">
          <div className="icon-tile">
            <CloudUpload size={15} aria-hidden />
          </div>
          <div className="grow">
            <div className="strong">上传技能包覆盖内置版本</div>
            <div className="caption">先校验并展示文件、版本与差异，再确认覆盖；非法包不会替换当前版本。</div>
          </div>
          <ActionButton
            tone="primary"
            size="sm"
            icon={<CloudUpload size={13} aria-hidden />}
            onClick={() => fileRef.current?.click()}
            data-testid="skill-upload-button"
          >
            选择技能包
          </ActionButton>
        </div>
        <div className="split-2 mt14">
          <div>{left.map(skillRow)}</div>
          <div>{right.map(skillRow)}</div>
        </div>
        <div className="row wrap mt14">
          <Chip tone="brand">上传版本 &gt; 内置默认</Chip>
          <Chip tone="outline">恢复内置默认</Chip>
          <Chip tone="outline">回退上一覆盖</Chip>
          <Chip tone="neutral">无在线代码编辑器</Chip>
        </div>
      </section>
    </>
  );
}

function DefaultsSection() {
  const { state, actions } = useApp();
  const settings = state.snapshot?.settings;
  const [text, setText] = useState(settings?.globalSelfCheckPrompt ?? '');
  const [rounds, setRounds] = useState(String(settings?.selfCheckMaxRounds ?? 3));
  const saving = Boolean(state.busy['settings']) || Boolean(state.busy['settings:notifications']);

  if (!settings) return null;
  const roundsNumber = Number(rounds);
  const roundsValid = Number.isInteger(roundsNumber) && roundsNumber >= 1 && roundsNumber <= 10;

  const save = async () => {
    if (!roundsValid) return;
    const ok = await actions.saveSettings({
      globalSelfCheckPrompt: text.trim() ? text : null,
      selfCheckMaxRounds: roundsNumber,
    });
    if (ok) {
      setText(text.trim());
      setRounds(String(roundsNumber));
    }
  };

  return (
    <>
      <SettingsNav
        section="defaults"
        note={
          <>
            项目级自检在「项目设置」中配置；
            <br />
            任务级自检在「自检与合入」阶段设置。
          </>
        }
      />
      <div className="settings-col">
        <section className="card settings-card lean" data-testid="defaults-section">
          <div className="sh">
            <div>
              <h3>
                <Layers size={16} aria-hidden /> 全局自检默认
              </h3>
              <p>仅在项目没有覆盖时使用；留空则回退内置模板。修改只影响新迭代。</p>
            </div>
            <Chip tone="neutral">可恢复内置默认</Chip>
          </div>
          <div className="feedback-box">
            <Textarea
              aria-label="全局自检默认提示词"
              data-testid="global-selfcheck-prompt"
              placeholder="填写全局默认自检提示词；留空使用内置模板"
              rows={4}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
          <div className="form-field mt12" style={{ maxWidth: 220 }}>
            <label htmlFor="selfcheck-max-rounds">自检最大轮次（1–10）</label>
            <input
              id="selfcheck-max-rounds"
              className="fsp-text-input"
              type="number"
              min={1}
              max={10}
              step={1}
              value={rounds}
              onChange={(event) => setRounds(event.target.value)}
              data-testid="selfcheck-max-rounds"
            />
          </div>
          {!roundsValid ? <div className="caption error-text mt6">最大轮次必须是 1–10 的整数</div> : null}
          <div className="side-actions">
            <ActionButton
              tone="primary"
              size="sm"
              loading={saving}
              disabled={!roundsValid}
              icon={<Sparkles size={13} aria-hidden />}
              onClick={() => void save()}
              data-testid="save-global-defaults"
            >
              保存全局默认
            </ActionButton>
            <button
              type="button"
              className="quiet-link fsp-plain-btn"
              onClick={async () => {
                const ok = await actions.saveSettings({ globalSelfCheckPrompt: null });
                if (ok) setText('');
              }}
              data-testid="restore-global-defaults"
            >
              恢复内置默认
            </button>
          </div>
          <div className="caption mt10">
            解析优先级：任务级 &gt; 项目级 &gt; 全局自定义 &gt; 内置模板；内置模板：
            {settings.builtinSelfCheckPrompt.slice(0, 26)}…
          </div>
          <div className="subtle-note mt12">
            <Info size={13} aria-hidden /> 项目级自检在项目设置中维护；任务级覆盖在「自检与合入」时设置。
          </div>
        </section>

        <section className="card settings-card lean" data-testid="reminder-toggle-section">
          <div className="sh">
            <div>
              <h3>
                <Bell size={16} aria-hidden /> 阶段强提醒
              </h3>
              <p>只保留一个总开关。</p>
            </div>
            <Chip tone={settings.notificationsEnabled ? 'green' : 'neutral'}>
              {settings.notificationsEnabled ? '已开启' : '已关闭'}
            </Chip>
          </div>
          <div className="row between" style={{ padding: '4px 0' }}>
            <div>
              <div className="strong">每个阶段的强提醒</div>
              <div className="caption mt4">开启后，所有项目、所有需求、每个阶段完成时都会提醒。</div>
            </div>
            <Switch
              label=""
              size="md"
              checked={settings.notificationsEnabled}
              disabled={saving}
              onChange={(next) => void actions.toggleNotifications(next)}
            />
          </div>
          <div className="row mt12">
            <button type="button" className="quiet-link is-primary fsp-plain-btn" onClick={() => actions.goReminders()}>
              打开提醒中心 →
            </button>
          </div>
        </section>
      </div>
    </>
  );
}

function AgentsSection() {
  const { actions } = useApp();
  const snapshot = useApp().state.snapshot;
  const settings = snapshot?.settings;
  if (!settings) return null;
  return (
    <>
      <SettingsNav section="agents" note={<>Agent 状态为只读探测；不保存登录凭证。</>} />
      <section className="card settings-card lean" data-testid="agents-section">
        <div className="sh">
          <div>
            <h3>
              <Blocks size={16} aria-hidden /> Code Agent 状态
            </h3>
            <p>只读探测安装与可执行状态；登录由各 Agent / DSH 自行管理。</p>
          </div>
          <Chip tone={settings.agents.some((agent) => agent.available) ? 'green' : 'red'}>
            {settings.agents.filter((agent) => agent.available).length} 个可用
          </Chip>
        </div>
        <div className="connector-grid">
          {settings.agents.map((agent) => (
            <div key={agent.kind} className="connector">
              <h4>
                <span>{agent.label}</span>
                <Chip tone={agent.available ? 'green' : 'red'}>{agent.available ? '可用' : '不可用'}</Chip>
              </h4>
              <p>{agent.detail ?? (agent.available ? '本机已探测到该 Agent' : '本机未探测到该 Agent 或未登录')}</p>
              <div className="conn-foot">
                <span>版本：{agent.version ?? '—'}</span>
                <span className="right caption">只读探测</span>
              </div>
            </div>
          ))}
        </div>
        <div className="subtle-note mt12">
          <ShieldCheck size={13} aria-hidden /> Agent 选定后贯穿整个迭代；首版不支持中途切换。
        </div>
        <div className="row between mt12">
          <button
            type="button"
            className="quiet-link is-primary fsp-plain-btn"
            onClick={() => actions.openAgentConfigDialog()}
            data-testid="agent-config-open"
          >
            配置指引
          </button>
          <button
            type="button"
            className="quiet-link fsp-plain-btn"
            onClick={() => actions.setSettingsSection('connectors')}
          >
            ← 返回连接器与凭证
          </button>
        </div>
      </section>
    </>
  );
}

export function SettingsPage() {
  const { state, actions } = useApp();
  const settings = state.snapshot?.settings;
  if (!settings) return null;
  const section = state.settingsSection;
  const connected = settings.connectors.filter((item) => item.status === 'connected').length;

  const head = (() => {
    switch (section) {
      case 'skills':
        return {
          tagline: 'SETTINGS · SKILLS',
          title: '内置技能',
          subtitle: '支持同 skillId 上传覆盖；覆盖版本只用于之后的新迭代。',
          actions: <Chip tone="brand">{settings.skills.filter((skill) => skill.hasOverride).length} 个覆盖生效</Chip>,
        };
      case 'defaults':
        return {
          tagline: 'SETTINGS · DEFAULTS',
          title: '全局默认与提醒',
          subtitle: '全局只维护默认值和一个阶段提醒总开关。',
          actions: null,
        };
      case 'agents':
        return {
          tagline: 'SETTINGS · AGENTS',
          title: 'Agent 状态',
          subtitle: '只读探测 DSH / Claude Code / Codex 的安装与可执行状态。',
          actions: <Chip tone="brand">{settings.agents.filter((agent) => agent.available).length} 个可用</Chip>,
        };
      default:
        return {
          tagline: 'SETTINGS · CONNECTIONS',
          title: '连接器与凭证',
          subtitle: '飞书项目与飞书云文档分别配置；保存后自动测试连接。',
          actions: (
            <Chip tone={connected === settings.connectors.length ? 'green' : 'amber'}>
              {connected} / {settings.connectors.length} 已连接
            </Chip>
          ),
        };
    }
  })();

  return (
    <>
      <Crumb items={[{ label: '需求领航员', onClick: () => actions.goProjects() }, { label: '设置' }]} />
      <PageHeader tagline={head.tagline} title={head.title} subtitle={head.subtitle} actions={head.actions} />
      <div className="settings-layout">
        {section === 'connectors' ? (
          <ConnectorsSection />
        ) : section === 'skills' ? (
          <SkillsSection />
        ) : section === 'defaults' ? (
          <DefaultsSection />
        ) : (
          <AgentsSection />
        )}
      </div>
    </>
  );
}
