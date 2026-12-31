import { useRef, useState } from 'react';
import { Bell, Info, KeyRound, Layers, Pencil, PlugZap, Settings2, ShieldCheck, Sparkles, Upload } from 'lucide-react';
import { ActionButton } from '../components/ActionButton';
import { Chip } from '../components/Chip';
import { Crumb, PageHeader } from '../components/PageHeader';
import { GlassButton } from '../components/liquid-glass/glass-button';
import { Switch } from '../components/liquid-glass/controls/Switch';
import { Input, Textarea } from '../components/Form';
import { useApp } from '../state/AppContext';
import { CONNECTOR_DESCRIPTIONS, CONNECTOR_LABELS, CONNECTOR_STATUS_CHIP, relativeTime } from '../lib/format';
import type { SettingsSection } from '../lib/route';

const NAV_ITEMS: Array<{ section: SettingsSection; label: string }> = [
  { section: 'connectors', label: '连接器与凭证' },
  { section: 'skills', label: '内置技能' },
  { section: 'self-check', label: '全局自检配置' },
  { section: 'reminders', label: '提醒设置' },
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
  const agents = settings.agents ?? [];
  const availableAgents = agents.filter((agent) => agent.available).length;
  const agentsTone: 'green' | 'amber' | 'red' | 'neutral' =
    agents.length === 0
      ? 'neutral'
      : availableAgents === agents.length
        ? 'green'
        : availableAgents === 0
          ? 'red'
          : 'amber';

  return (
    <>
      <SettingsNav
        section="connectors"
        note={
          <>
            原始凭证只存宿主凭据库或外部文件引用。
            <br />
            <br />
            Apifox 访问令牌在这里全局配置；具体 Apifox 项目与分支在「项目设置」中选择。
          </>
        }
      />
      <section className="card settings-card lean" data-testid="connectors-section">
        <div className="sh">
          <div>
            <h3>
              <KeyRound size={16} aria-hidden /> 外部连接器
            </h3>
            <p>Registry 只保存 connectorId、脱敏尾号、账号标签与健康状态。</p>
          </div>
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
                  <span className="right row fsp-connector-actions">
                    <ActionButton
                      tone="clear"
                      size="sm"
                      icon={<PlugZap aria-hidden />}
                      onClick={() => void actions.verifyConnector(connector.kind)}
                      data-testid={`verify-connector-${connector.kind}`}
                    >
                      测试
                    </ActionButton>
                    <ActionButton
                      tone="primary"
                      size="sm"
                      icon={<Settings2 aria-hidden />}
                      onClick={() => actions.openCredentialDialog(connector.kind)}
                      data-testid={`configure-connector-${connector.kind}`}
                    >
                      配置
                    </ActionButton>
                  </span>
                </div>
              </div>
            );
          })}
          <div className="connector agent-card" data-testid="connector-agents">
            <h4>
              <span>Code Agent</span>
              <Chip tone={agentsTone}>{`可用 ${availableAgents}/${agents.length}`}</Chip>
            </h4>
            <p>
              本机只读探测 Agent 可用性与版本；迭代默认 Agent
              在「项目设置」中选择。需要安装、登录或检查本机环境时，打开配置指引。
            </p>
            <div className="conn-foot">
              <span>Codex / Claude Code / DSH</span>
              <span className="right row fsp-connector-actions">
                <ActionButton
                  tone="primary"
                  size="sm"
                  icon={<Settings2 aria-hidden />}
                  onClick={() => actions.openAgentConfigDialog()}
                  data-testid="configure-agent"
                >
                  配置指引
                </ActionButton>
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

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    await actions.previewSkillUpload(file.name, text);
    if (fileRef.current) fileRef.current.value = '';
  };

  const skillCard = (skill: (typeof settings.skills)[number]) => (
    <div key={skill.skillId} className="connector skill-card" data-testid={`skill-${skill.skillId}`}>
      <h4>
        <span className="skill-card-title">
          <span className="skill-ico">
            <Sparkles size={13} aria-hidden />
          </span>
          {skill.name}
        </span>
        <Chip tone={skill.source === 'upload' ? 'brand' : 'neutral'}>
          {skill.source === 'upload' ? '上传覆盖' : '内置默认'}
        </Chip>
      </h4>
      <p className="skill-card-meta">
        <span className="mono-code">{skill.skillId}</span> · {skill.stageLabel} · v{skill.version}
      </p>
      {skill.hasOverride && skill.builtinVersion !== skill.version ? (
        <div className="caption skill-card-note">内置 v{skill.builtinVersion} · 当前覆盖仅用于之后的新迭代</div>
      ) : (
        <div className="caption skill-card-note">内置默认 · 覆盖版本仅用于之后的新迭代</div>
      )}
      <div className="conn-foot skill-card-foot">
        <span>v{skill.version} 生效</span>
        <span className="right row fsp-skill-actions">
          <GlassButton
            size="sm"
            material="clear"
            className="fsp-skill-icon-btn"
            icon={<Pencil size={13} aria-hidden />}
            aria-label="编辑"
            title="编辑"
            onClick={() => actions.openSkillEdit(skill.skillId)}
            data-testid={`skill-edit-${skill.skillId}`}
          />
          <ActionButton
            tone="primary"
            size="sm"
            className="fsp-skill-action-btn"
            icon={<Upload size={13} aria-hidden />}
            onClick={() => fileRef.current?.click()}
            data-testid={`skill-upload-${skill.skillId}`}
          >
            上传覆盖
          </ActionButton>
        </span>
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
        <div className="sh">
          <div>
            <h3>
              <Sparkles size={16} aria-hidden /> 内置技能
            </h3>
            <p>直接编辑技能内容，或上传技能包覆盖；覆盖版本只用于之后的新迭代。</p>
          </div>
        </div>
        <div className="connector-grid skill-card-grid mt14">{settings.skills.map(skillCard)}</div>
      </section>
    </>
  );
}

function SelfCheckSection() {
  const { state, actions } = useApp();
  const settings = state.snapshot?.settings;
  const [text, setText] = useState(settings?.globalSelfCheckPrompt ?? '');
  const [rounds, setRounds] = useState(String(settings?.selfCheckMaxRounds ?? 3));
  const saving = Boolean(state.busy['settings']);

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
        section="self-check"
        note={
          <>
            项目级自检在「项目设置」中配置；
            <br />
            任务级自检在「自检与合入」阶段设置。
          </>
        }
      />
      <div className="settings-col">
        <section className="card settings-card lean" data-testid="self-check-section">
          <div className="sh">
            <div>
              <h3>
                <Layers size={16} aria-hidden /> 全局自检配置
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
            <Input
              id="selfcheck-max-rounds"
              aria-label="自检最大轮次"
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
          <div className="side-actions fsp-action-row">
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
            <ActionButton
              tone="primary"
              size="sm"
              loading={saving}
              disabled={!roundsValid}
              icon={<Sparkles size={13} aria-hidden />}
              onClick={() => void save()}
              data-testid="save-global-defaults"
            >
              保存全局自检配置
            </ActionButton>
          </div>
          <div className="caption mt10">
            解析优先级：任务级 &gt; 项目级 &gt; 全局自定义 &gt; 内置模板；内置模板：
            {settings.builtinSelfCheckPrompt.slice(0, 26)}…
          </div>
          <div className="subtle-note mt12">
            <Info size={13} aria-hidden /> 项目级自检在项目设置中维护；任务级覆盖在「自检与合入」时设置。
          </div>
        </section>
      </div>
    </>
  );
}

function RemindersSection() {
  const { state, actions } = useApp();
  const settings = state.snapshot?.settings;
  const saving = Boolean(state.busy['settings:notifications']);
  if (!settings) return null;
  return (
    <>
      <SettingsNav section="reminders" note={<>强提醒只保留一个总开关；所有项目、所有需求共用。</>} />
      <div className="settings-col">
        <section className="card settings-card lean" data-testid="reminder-toggle-section">
          <div className="sh">
            <div>
              <h3>
                <Bell size={16} aria-hidden /> 提醒设置
              </h3>
              <p>只保留一个总开关；阶段完成时在应用内与桌面提醒。</p>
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
              color="#42b883"
              checked={settings.notificationsEnabled}
              disabled={saving}
              onChange={(next) => void actions.toggleNotifications(next)}
            />
          </div>
          <div className="row fsp-action-row mt12">
            <button type="button" className="quiet-link is-primary fsp-plain-btn" onClick={() => actions.goReminders()}>
              打开提醒中心 →
            </button>
          </div>
        </section>
      </div>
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
          subtitle: '直接编辑技能内容，或上传技能包覆盖；覆盖版本只用于之后的新迭代。',
          actions: <Chip tone="brand">{settings.skills.filter((skill) => skill.hasOverride).length} 个覆盖生效</Chip>,
        };
      case 'self-check':
        return {
          tagline: 'SETTINGS · SELF-CHECK',
          title: '全局自检配置',
          subtitle: '全局只维护自检提示词默认值与最大轮次。',
          actions: null,
        };
      case 'reminders':
        return {
          tagline: 'SETTINGS · REMINDERS',
          title: '提醒设置',
          subtitle: '阶段强提醒只保留一个总开关。',
          actions: null,
        };
      default:
        return {
          tagline: 'SETTINGS · CONNECTIONS',
          title: '连接器与凭证',
          subtitle: '飞书项目、飞书云文档、Apifox、云效与 GitHub 的凭证都在全局配置；Apifox 项目在项目设置中选择。',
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
      <Crumb items={[{ label: '设置' }]} onHome={() => actions.goProjects()} />
      <PageHeader tagline={head.tagline} title={head.title} subtitle={head.subtitle} actions={head.actions} />
      <div className="settings-layout">
        {section === 'skills' ? (
          <SkillsSection />
        ) : section === 'self-check' ? (
          <SelfCheckSection />
        ) : section === 'reminders' ? (
          <RemindersSection />
        ) : (
          <ConnectorsSection />
        )}
      </div>
    </>
  );
}
