/**
 * feishu-story-pilot — shared client-side contract.
 *
 * These types describe the snapshot streamed from the Host (or produced by the in-memory
 * MockStoryPilotApi used by Storybook / Playwright) and the RPC surface the UI calls.
 * Everything in this file is plain data: no imports, no runtime behaviour, so both the Host
 * (via JSON) and the client bundle agree on one shape.
 */

/* ------------------------------------------------------------------ enums */

export type AgentKind = 'dsh' | 'claude' | 'codex';
export type PlatformKind = 'yunxiao' | 'github' | 'unsupported';
export type ConnectorKind = 'feishuProject' | 'feishuDoc' | 'apifox' | 'yunxiao' | 'github';
export type ApiSourceKind = 'apifox' | 'yunxiao' | 'local-md' | 'feishu-doc' | 'infer';
export type ApiMode = 'mock' | 'real';
export type SkillId = 'story-clarify' | 'api-apifox' | 'api-yunxiao' | 'api-local-md' | 'api-feishu-doc' | 'api-infer';

/** Steps shown in the top flow navigator. */
export type FlowNodeKey = 'clarify' | 'design' | 'api' | 'implement' | 'accept' | 'self-check' | 'recovery' | 'submit';

/** Persistent stage buckets (`.pilot-log` stageKey values). */
export type StageKey =
  'clarify' | 'design' | 'api' | 'sync' | 'implement' | 'accept' | 'self-check' | 'integration' | 'recovery' | 'submit';

export type GateStatus = 'pending' | 'waiting' | 'passed' | 'rejected' | 'skipped' | 'blocked';
export type StageStatus =
  'not_started' | 'running' | 'waiting' | 'passed' | 'blocked' | 'failed' | 'skipped' | 'interrupted';
export type NodeVisual = 'done' | 'active' | 'waiting' | 'running' | 'blocked' | 'future' | 'skipped';

export type TaskApproval = 'pending' | 'approved' | 'rejected';
export type TaskExecutionStatus =
  'not_started' | 'queued' | 'running' | 'implemented' | 'blocked' | 'failed' | 'interrupted' | 'reworking';
export type AcceptanceStatus = 'pending' | 'passed' | 'rejected' | 'reworking';
export type SelfCheckStatus = 'not_started' | 'running' | 'passed' | 'failed' | 'interrupted';

/* ------------------------------------------------------------------ projects */

export interface ProjectDefaults {
  agent: AgentKind;
  apiMockPrefix: string;
  apiRealPrefix: string;
  targetBranch: string;
  referenceFiles: string[];
}

export interface ProjectApifoxState {
  projectId?: string | null;
  projectName?: string | null;
  branch?: string | null;
  tail?: string | null;
  configured: boolean;
  status: 'unconfigured' | 'connected' | 'auth_failed' | 'permission_denied' | 'unreachable' | 'unknown';
  message?: string | null;
  detail?: string | null;
  verifiedAt?: string | null;
}

export interface ProjectBinding {
  connectorId: string;
  accountLabel: string;
  projectKey: string;
  projectName?: string | null;
  /** Human-friendly space key used in Feishu URLs (e.g. `chapanda_project`). */
  projectSimpleName?: string | null;
  devNodeId: string;
  devNodeName?: string | null;
  /** Story used to discover the template-stable workflow node key. */
  sampleWorkItemId?: string | null;
  verifiedAt?: string | null;
}

export interface Project {
  id: string;
  title: string;
  path: string;
  platform: PlatformKind;
  remoteUrl: string;
  remoteHost: string;
  org?: string | null;
  repo?: string | null;
  trellisOk: boolean;
  trellisVersion?: string | null;
  trellisWarnings: string[];
  defaultBranch: string;
  currentBranch?: string | null;
  branches: string[];
  dirty: boolean;
  dirtySummary?: string | null;
  binding?: ProjectBinding | null;
  defaults: ProjectDefaults;
  /** Project-level Apifox MCP configuration + health (token stays in the credential store). */
  apifox?: ProjectApifoxState;
  /** Project-level self-check override from `<project>/.story-pilot/self-check.md`. */
  selfCheckPrompt?: string | null;
  selfCheckPath?: string;
  activeIterations: number;
  totalIterations: number;
  pendingCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AgentStatus {
  kind: AgentKind;
  label: string;
  available: boolean;
  version?: string | null;
  detail?: string | null;
}

export interface ProjectProbe {
  path: string;
  toplevel: string;
  title: string;
  defaultBranch: string;
  currentBranch?: string | null;
  remoteUrl: string;
  remoteHost: string;
  platform: PlatformKind;
  org?: string | null;
  repo?: string | null;
  trellisOk: boolean;
  trellisVersion?: string | null;
  trellisWarnings: string[];
  branches: string[];
  dirty: boolean;
  dirtySummary?: string | null;
  warnings: string[];
  existingProjectId?: string | null;
  agents: AgentStatus[];
}

export interface RemoteStory {
  workItemId: string;
  projectKey: string;
  title: string;
  url: string;
  status: string;
  alreadyLinked?: boolean;
  activeIterationId?: string | null;
}

export interface FeishuSpace {
  id: string;
  name?: string | null;
  simpleName?: string | null;
}

export interface FeishuWorkflowNode {
  /** Workflow node id for one work item (node_uuid). */
  id: string;
  /** Template-stable node key (e.g. `state_6`); stored as binding.devNodeId. */
  key: string;
  name: string;
  status?: string | null;
}

export interface FeishuSpaceListResult {
  ok: boolean;
  message: string;
  spaces: FeishuSpace[];
}

export interface FeishuStoryListResult {
  ok: boolean;
  message: string;
  stories: RemoteStory[];
}

export interface FeishuNodeListResult {
  ok: boolean;
  message: string;
  nodes: FeishuWorkflowNode[];
}

/* ------------------------------------------------------------------ settings */

export interface ConnectorState {
  kind: ConnectorKind;
  label: string;
  description: string;
  configured: boolean;
  status: 'unconfigured' | 'connected' | 'auth_failed' | 'permission_denied' | 'unreachable' | 'unknown';
  tail?: string | null;
  accountLabel?: string | null;
  detail?: string | null;
  storageMode?: 'dsh' | 'file' | null;
  verifiedAt?: string | null;
  message?: string | null;
  apiOk?: boolean | null;
  gitPushOk?: boolean | null;
}

export interface SkillView {
  skillId: SkillId;
  name: string;
  stageLabel: string;
  dependencies: string[];
  version: string;
  source: 'builtin' | 'upload';
  sha256: string;
  builtinVersion: string;
  hasOverride: boolean;
  previousVersion?: string | null;
  updatedAt?: string | null;
  files: string[];
}

export interface SettingsView {
  dataDir: string;
  globalSelfCheckPrompt: string | null;
  globalSelfCheckPromptIsCustom: boolean;
  builtinSelfCheckPrompt: string;
  selfCheckMaxRounds: number;
  notificationsEnabled: boolean;
  connectors: ConnectorState[];
  agents: AgentStatus[];
  skills: SkillView[];
  savedAt?: string | null;
}

export interface SettingsPatch {
  globalSelfCheckPrompt?: string | null;
  selfCheckMaxRounds?: number;
  notificationsEnabled?: boolean;
}

/* ------------------------------------------------------------------ iterations */

export interface SkillRef {
  skillId: SkillId;
  name: string;
  stageLabel: string;
  version: string;
  source: 'builtin' | 'upload';
  sha256: string;
}

export interface SelfCheckBaseline {
  source: 'project' | 'global' | 'builtin';
  projectPrompt: string | null;
  globalPrompt: string | null;
  builtinPrompt: string;
  promptSha256: string;
  maxRounds: number;
}

export interface IterationConfig {
  agent: AgentKind;
  developmentBranch: string;
  targetBranch: string;
  apiSource: ApiSourceKind;
  apiSourceLabel: string;
  apiLocation?: string | null;
  apiLink?: string | null;
  apiMode: ApiMode;
  mockPrefix: string;
  realPrefix: string;
  referenceFiles: string[];
  apifoxProjectId?: string | null;
  apifoxProjectName?: string | null;
  apifoxBranch?: string | null;
  skills: SkillRef[];
  selfCheck: SelfCheckBaseline;
}

export interface PrdSnapshot {
  url: string;
  token?: string | null;
  title?: string | null;
  sha256: string;
  content?: string | null;
  fetchedAt?: string | null;
}

export interface ArtifactFile {
  path: string;
  change: 'added' | 'modified' | 'deleted';
  summary?: string | null;
  content?: string | null;
}

export interface StageQuestion {
  id: string;
  question: string;
  context?: string | null;
  status: 'open' | 'answered';
  answer?: string | null;
}

export interface DesignArtifact {
  taskId: string;
  version: number;
  link: string;
  summary?: string | null;
  files: ArtifactFile[];
  approved: boolean;
  approvedAt?: string | null;
}

/** Live progress of one Agent session, persisted by the Runner for the workbench UI. */
export interface AgentProgress {
  /** Sub-phase key, e.g. self-check `review` / `fix` / `finish-work`. */
  phase?: string | null;
  /** Human-readable current step (stage summary or task/round label). */
  message?: string | null;
  /** Assistant steps observed in the DSH session so far. */
  steps?: number | null;
  /** DSH session event cursor (monotonic while the session runs). */
  cursor?: number | null;
  /** Completed items when the stage is a queue (tasks / self-check rounds). */
  done?: number | null;
  total?: number | null;
  /** Current self-check round. */
  round?: number | null;
  /** DSH session id to re-attach to after a Host restart (self-check sub-phases). */
  sessionId?: string | null;
  /** Elapsed running time in milliseconds. */
  elapsedMs?: number | null;
  startedAt?: string | null;
  updatedAt?: string | null;
}

export interface StageState {
  key: StageKey;
  status: StageStatus;
  gate: GateStatus;
  round: number;
  startedAt?: string | null;
  finishedAt?: string | null;
  sessionId?: string | null;
  branch?: string | null;
  worktree?: string | null;
  summary?: string | null;
  error?: string | null;
  files: ArtifactFile[];
  designs?: DesignArtifact[];
  questions?: StageQuestion[];
  evidence?: string[];
  skipReason?: string | null;
  link?: string | null;
  endpoints?: { total: number; done: number } | null;
  progress?: AgentProgress | null;
}

export interface TaskExecution {
  branch?: string | null;
  worktree?: string | null;
  sessionId?: string | null;
  sessionReused?: number;
  feishuTaskId?: string | null;
  feishuTaskStatus?: 'pending' | 'synced' | 'failed';
  feishuTaskError?: string | null;
  status: TaskExecutionStatus;
  commits?: number;
  changedFiles?: string[];
  promptSnapshot?: string | null;
  promptSha256?: string | null;
  evidence?: string[];
  error?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  reworkCount?: number;
  progress?: AgentProgress | null;
}

export interface SelfCheckRound {
  round: number;
  status: 'running' | 'passed' | 'failed' | 'fixing';
  summary?: string | null;
  findings?: string[];
  changedFiles?: string[];
  at?: string;
}

export interface TaskSelfCheck {
  /** Task-level override; null/empty means inherit project → global → built-in. */
  prompt?: string | null;
  source: 'task' | 'project' | 'global' | 'builtin';
  promptSha256?: string | null;
  maxRounds: number;
  status: SelfCheckStatus;
  rounds: SelfCheckRound[];
  passed?: boolean;
  residual: string[];
  behaviorChanged?: boolean;
  startedAt?: string | null;
  finishedAt?: string | null;
  finishWork?: { status: 'pending' | 'running' | 'done' | 'failed'; message?: string | null } | null;
  progress?: AgentProgress | null;
}

export interface TaskAcceptance {
  status: AcceptanceStatus;
  feedback?: string | null;
  decidedAt?: string | null;
}

export interface Task {
  taskId: string;
  index: number;
  version: number;
  title: string;
  goal: string;
  types: string[];
  scope: string;
  nonGoals: string;
  description: string;
  verificationPoints: string[];
  estimateHours: number;
  needsDesign: boolean;
  basePrompt: string;
  dependencies: string[];
  approval: TaskApproval;
  rejectionFeedback?: string | null;
  /** Approved tasks are locked; unlocking is an explicit user action. */
  unlocked?: boolean;
  needsUnlock?: { reason: string } | null;
  execution?: TaskExecution | null;
  acceptance?: TaskAcceptance | null;
  selfCheck?: TaskSelfCheck | null;
}

export interface TaskPatch {
  title?: string;
  goal?: string;
  types?: string[];
  scope?: string;
  nonGoals?: string;
  description?: string;
  verificationPoints?: string[];
  estimateHours?: number;
  needsDesign?: boolean;
  basePrompt?: string;
  dependencies?: string[];
}

export interface MrLink {
  platform: 'yunxiao' | 'github';
  id: string;
  number?: number | null;
  url: string;
  title: string;
  targetBranch: string;
  sourceBranch: string;
  createdAt: string;
  updatedAt?: string | null;
}

export interface RecoveryState {
  status: 'pending' | 'running' | 'done' | 'approved' | 'skipped';
  action?: 'prefix' | 'docs' | null;
  /** Last docs configuration, kept so a failed recovery can be retried with the same input. */
  lastInput?: ApiDocsInput | null;
  mode?: ApiMode | null;
  apiSource?: ApiSourceKind | null;
  apiLocation?: string | null;
  apiLink?: string | null;
  error?: string | null;
  changedFiles?: ArtifactFile[];
  summary?: string | null;
  updatedAt?: string | null;
}

export interface SubmitState {
  status: 'pending' | 'creating' | 'created' | 'failed';
  mr?: MrLink | null;
  error?: string | null;
  checks?: { clean: boolean; push: boolean; api: boolean; target: boolean };
  updatedAt?: string | null;
}

export interface Iteration {
  id: string;
  projectId: string;
  projectTitle: string;
  storyKey: string;
  workItemId: string;
  title: string;
  url: string;
  prd: PrdSnapshot;
  agent: AgentKind;
  status: 'active' | 'completed' | 'cancelled';
  stage: FlowNodeKey;
  blockedReason?: string | null;
  createdAt: string;
  updatedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  developmentBranch: string;
  targetBranch: string;
  config: IterationConfig;
  tasks: Task[];
  stages: Partial<Record<StageKey, StageState>>;
  validationBranch?: string | null;
  validationCommit?: string | null;
  recovery?: RecoveryState | null;
  submit?: SubmitState | null;
  /** Active jobs keyed by name (e.g. `clarify`, `design`, `api`, `task:T-02`, `self-check:T-01`). */
  jobs?: Record<string, JobState>;
}

export interface JobState {
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'interrupted';
  startedAt?: string | null;
  finishedAt?: string | null;
  error?: string | null;
}

export interface CreateIterationInput {
  projectId: string;
  workItemId: string;
  title: string;
  url?: string;
  prdUrl: string;
  developmentBranch: string;
  apiSource: ApiSourceKind;
  apiLocation?: string | null;
  apiLink?: string | null;
  apiMode: ApiMode;
}

export interface ProjectConfigPatch {
  defaults?: Partial<ProjectDefaults>;
  selfCheckPrompt?: string | null;
}

export interface ProjectBindingInput {
  connectorId: string;
  projectKey: string;
  projectSimpleName?: string | null;
  devNodeId: string;
  accountLabel?: string | null;
  projectName?: string | null;
  devNodeName?: string | null;
  sampleWorkItemId?: string | null;
}

export interface AnswerInput {
  questionId: string;
  answer: string;
}

export interface ApiDocsInput {
  apiSource: ApiSourceKind;
  apiLocation?: string | null;
  apiLink?: string | null;
}

export interface VerifyResult {
  ok: boolean;
  message: string;
  detail?: string | null;
  status?: ConnectorState['status'];
  at?: string;
  spaces?: FeishuSpace[];
  apiOk?: boolean | null;
  gitPushOk?: boolean | null;
}

export interface ProjectApifoxVerifyResult extends VerifyResult {
  projects?: Array<{ id: string | number; name: string }>;
  project?: Project;
}

export interface ProjectApifoxSaveInput {
  projectId?: string | null;
  projectName?: string | null;
  branch?: string | null;
}

export interface SaveCredentialInput {
  /** 通用连接器的单值凭证；飞书云文档应用凭证可不传。 */
  value?: string;
  storageMode?: 'dsh' | 'file';
  filePath?: string | null;
  /** 飞书开放平台企业自建应用凭证（仅 feishuDoc）。 */
  appId?: string;
  appSecret?: string;
}

/* ------------------------------------------------------------------ skills */

export interface SkillFileEntry {
  path: string;
  size: number;
  sha256: string;
  status: 'added' | 'modified' | 'unchanged';
  preview?: string | null;
  executable?: boolean;
}

export interface SkillUploadPreview {
  previewId: string;
  skillId: SkillId;
  skillName: string;
  version: string;
  currentVersion: string;
  files: SkillFileEntry[];
  scripts: string[];
  diffSummary: string[];
  valid: boolean;
  errors: string[];
  warnings: string[];
  requiresConfirmation: boolean;
  contentSha256: string;
}

export interface SkillContent {
  skillId: SkillId;
  version: string;
  source: 'builtin' | 'upload';
  files: Array<{ path: string; content: string }>;
}

export interface SkillPackageInput {
  fileName: string;
  content: string;
}

/* ------------------------------------------------------------------ notifications / logs */

export interface NotificationRecord {
  id: string;
  iterationId: string;
  projectId: string;
  projectTitle: string;
  storyTitle: string;
  workItemId: string;
  stage: FlowNodeKey;
  kind: 'done' | 'waiting' | 'blocked' | 'submitted' | 'failed';
  title: string;
  body: string;
  actionLabel?: string | null;
  createdAt: string;
  read: boolean;
  clickedAt?: string | null;
  dedupeKey: string;
}

export interface LogResult {
  path: string;
  content: string;
  format: 'json' | 'text';
  exists: boolean;
}

export interface Snapshot {
  rev: number;
  generatedAt: string;
  now: string;
  projects: Project[];
  iterations: Iteration[];
  settings: SettingsView;
  notifications: NotificationRecord[];
  health?: { message?: string | null; updatedAt?: string };
}

export interface SnapshotFrame {
  type: 'snapshot' | 'heartbeat' | 'notification';
  rev: number;
  at: string;
  snapshot?: Snapshot;
  notification?: NotificationRecord;
}

/* ------------------------------------------------------------------ API contract */

export interface StoryPilotApi {
  watchSnapshot(signal: AbortSignal, onFrame: (frame: SnapshotFrame) => void): Promise<void> | void;

  probeProject(path: string): Promise<ProjectProbe>;
  addProject(path: string, title?: string): Promise<Project>;
  refreshProject(projectId: string): Promise<Project>;
  removeProject(id: string): Promise<void>;
  updateProjectConfig(id: string, patch: ProjectConfigPatch): Promise<Project>;
  saveProjectApifox(projectId: string, input: ProjectApifoxSaveInput): Promise<ProjectApifoxVerifyResult>;
  verifyProjectApifox(projectId: string): Promise<ProjectApifoxVerifyResult>;
  listProjectApifoxProjects(
    projectId: string,
  ): Promise<{ ok: boolean; message: string; projects: Array<{ id: string | number; name: string }> }>;
  pickReferenceFiles(projectId: string): Promise<{ ok: boolean; files: string[]; cancelled?: boolean }>;
  pickMarkdownFile(projectId: string): Promise<{ ok: boolean; file: string | null; cancelled?: boolean }>;
  saveBinding(projectId: string, input: ProjectBindingInput): Promise<Project>;
  verifyBinding(projectId: string): Promise<VerifyResult>;
  loadMyStories(projectId: string): Promise<RemoteStory[]>;
  listFeishuSpaces(projectId: string): Promise<FeishuSpaceListResult>;
  listFeishuStories(projectId: string, projectKey: string): Promise<FeishuStoryListResult>;
  listFeishuWorkItemNodes(projectId: string, projectKey: string, workItemId: string): Promise<FeishuNodeListResult>;

  createIteration(input: CreateIterationInput): Promise<Iteration>;
  cancelIteration(id: string): Promise<Iteration>;
  getIteration(id: string): Promise<Iteration>;

  startClarify(iterationId: string): Promise<Iteration>;
  reworkClarify(iterationId: string): Promise<Iteration>;
  /** Retry a node (stage) that ended blocked / failed / interrupted after the cause was fixed. */
  retryStage(iterationId: string, node: FlowNodeKey): Promise<Iteration>;
  updateTask(iterationId: string, taskId: string, patch: TaskPatch): Promise<Iteration>;
  approveTask(iterationId: string, taskId: string): Promise<Iteration>;
  rejectTask(iterationId: string, taskId: string, feedback: string): Promise<Iteration>;
  unlockTask(iterationId: string, taskId: string): Promise<Iteration>;
  approveAllTasks(iterationId: string): Promise<Iteration>;

  submitDesignFeedback(iterationId: string, text: string): Promise<Iteration>;
  approveDesign(iterationId: string, taskId: string): Promise<Iteration>;

  submitApiFeedback(iterationId: string, text: string): Promise<Iteration>;
  answerApiQuestions(iterationId: string, answers: AnswerInput[]): Promise<Iteration>;

  syncFeishuTasks(iterationId: string): Promise<Iteration>;
  startImplementation(iterationId: string): Promise<Iteration>;
  retryTask(iterationId: string, taskId: string): Promise<Iteration>;

  startAcceptance(iterationId: string): Promise<Iteration>;
  submitAcceptance(iterationId: string, taskId: string, passed: boolean, feedback?: string): Promise<Iteration>;

  saveTaskSelfCheck(iterationId: string, taskId: string, prompt: string | null): Promise<Iteration>;
  startSelfCheck(iterationId: string, taskId?: string): Promise<Iteration>;

  recoverySwitchPrefix(iterationId: string): Promise<Iteration>;
  recoveryConfigureDocs(iterationId: string, input: ApiDocsInput): Promise<Iteration>;
  approveRecovery(iterationId: string): Promise<Iteration>;
  skipRecovery(iterationId: string): Promise<Iteration>;

  createMr(iterationId: string): Promise<Iteration>;

  getSettings(): Promise<SettingsView>;
  setSettings(patch: SettingsPatch): Promise<SettingsView>;
  saveCredential(kind: ConnectorKind, input: SaveCredentialInput): Promise<SettingsView>;
  clearCredential(kind: ConnectorKind): Promise<SettingsView>;
  verifyConnector(kind: ConnectorKind, projectId?: string): Promise<VerifyResult>;
  importGlobalFeishu(kind?: Extract<ConnectorKind, 'feishuProject' | 'feishuDoc'>): Promise<VerifyResult>;
  sendTestNotification(): Promise<VerifyResult>;

  previewSkillUpload(input: SkillPackageInput): Promise<SkillUploadPreview>;
  editSkill(skillId: SkillId, input: { files: Record<string, string> }): Promise<SettingsView>;
  confirmSkillUpload(previewId: string): Promise<SettingsView>;
  restoreSkillDefault(skillId: SkillId): Promise<SettingsView>;
  rollbackSkill(skillId: SkillId): Promise<SettingsView>;
  readSkill(skillId: SkillId, version?: string): Promise<SkillContent>;

  listNotifications(): Promise<NotificationRecord[]>;
  markNotificationRead(id: string): Promise<void>;
  markAllNotificationsRead(): Promise<void>;

  readLog(iterationId: string, relPath?: string): Promise<LogResult>;
}

/** Every API failure carries a stable code and a user-readable message. */
export class StoryPilotApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'StoryPilotApiError';
    this.code = code;
  }
}

export type { Project as LocalProject };
