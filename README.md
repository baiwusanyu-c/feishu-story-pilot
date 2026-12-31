# Story Pilot · feishu-story-pilot

**Pilot one Feishu story from PRD to a reviewable MR / PR.**

`feishu-story-pilot` is a local plugin for DeepSeek Harness (DSH): a React 19 + Liquid Glass workbench (Client) plus a Cordis Host. It treats **one Feishu story** as the unit of delivery and chains clarification, page design, API implementation, per-task worktrees, human acceptance, self-check archiving and MR / PR creation into a pipeline with gates, durable artifacts and recovery.

- **One story, one pipeline.** Project settings are maintained once; a three-step wizard picks the story, development branch and API source, then freezes an immutable snapshot; clarify → design ∥ API → sync → implement → accept → self-check → recovery → submit, each stage with artifacts, gates and run records.
- **Humans decide the key gates; the Runner verifies facts.** Task list, page design, acceptance and mock recovery need a human verdict. Agents return structured results; the Runner cross-checks Git and files, and owns branches, merges, pushes, Feishu tasks and MR / PR creation.
- **Recoverable, traceable, retryable.** Every task keeps one worktree / branch / session; the validation branch is a real local branch; `.pilot-log` records every round; restarts mark running work as interrupted and never replay it; external writes are idempotent.

> Current version: `0.0.1-rc.1` (release candidate). `pnpm dev` previews the real UI over demo data; real runs need the DSH host and valid credentials.

---

## Feature overview

### Projects and Feishu binding

- Adding a local folder probes it: normalizes to the Git top level, detects the remote platform (Yunxiao / GitHub) from `origin`, checks Trellis (`trellis-start`, `trellis-finish-work`), lists branches, reports uncommitted changes and probes DSH / Claude Code / Codex availability.
- One local project binds one Feishu space and account: the binding dialog reads the authorized spaces, the stories/iterations the account participates in, and the selected iteration's workflow nodes (defaulting to the dev-integration node) from the configured Feishu credential, so space and node are chosen from lists instead of typed IDs; saving verifies that the space and node are accessible. Stories are linked by stable `workItemId`; titles are display snapshots only.
- Only one active iteration per project + development branch and per story; the same path cannot be registered twice.

### New iteration: three-step wizard and immutable snapshot

1. **Story and PRD** — pick a story from "Stories I'm involved in" and paste one Feishu cloud-doc link as the PRD.
2. **Development branch and API** — pick an existing development branch, one primary source (Apifox / Yunxiao / local Markdown / Feishu doc / PRD + code inference) and `mock` or `real` mode.
3. **Confirm and start** — review the inherited project settings (Agent, target branch, Mock / real prefixes, reference files, Apifox project) and skill versions; the frozen snapshot is written and clarification starts immediately.

Agent, target branch (default `qa`), Mock / real prefixes, reference files and the Apifox project selection are maintained per project in Project settings and inherited by every iteration and task. The Apifox access token is a global connector credential saved under Settings → Connectors & credentials; Project settings only pick the Apifox project and branch.

Configuration is frozen at start; Mock recovery is the only window that accepts additional input.

### Clarify: per-task approval, rework, unlock

- The Agent returns a structured task list (title and goal, types, scope / non-goals, description, verification points, estimate hours, needsDesign, base prompt, dependencies).
- The main view lists tasks and a compact summary; **details, approval and editing happen in a drawer**.
- Each task is independently pending / approved / rejected. Rejection requires feedback and only rejected tasks go back to the Agent; approved tasks stay locked and must be explicitly unlocked to change.
- When all tasks pass, the list version and base prompts are frozen and **page design and API implementation start in parallel**. A stage with no matching tasks is skipped with a recorded reason.

### Page design ∥ API implementation (parallel gates)

- Both stages get their own branch, worktree and session and run without waiting for each other, then converge at sync. Retrying one side never restarts the other.
- The **design view** keeps only the Artideck link and a multiline change note: after annotating in Artideck the user submits text, and the Agent reads the latest project in the same stage session. Artideck annotations are never parsed or synced. Third-party design links stay as a disabled placeholder.
- The **API view** lists generated / changed files and open questions, with one multiline note box to request a rerun. Conflicting or missing source facts put the stage in waiting-for-input instead of guessing.
- The API stage has an **evidence gate**: "completed" from the Agent is not enough; the Runner verifies real file changes in the worktree and fails a claim with no changes.

### Stage sync and per-task worktrees

- Once both design and API pass (or are skipped), the Runner merges both branches into the development branch (the Agent resolves conflicts in a temporary integration worktree), freezes design / API artifacts, assembles a read-only final prompt per task, and creates `【前端】<title>` tasks under the bound dev node (sync failures never block local work and can be retried idempotently).
- Each task branches off the synced development branch into its own branch and worktree and runs `trellis-start`. Retries, acceptance rework and self-check always reuse that worktree / branch / session.
- The Runner drains the task queue serially (one task at a time, and a task is never started twice); Agents never touch the user's main checkout.

### Acceptance and the local validation branch

- When every task is implemented, the iteration creates or updates its **local validation branch** — a real `refs/heads/verify/...` branch, not a worktree, never pushed, with no aggregate MR. The UI shows the branch, baseline, latest commit and a copyable `git switch <branch>` command.
- The acceptance drawer shows verification points, design, API changes, changed files / commits and Feishu task links. A native radio group selects pass / fail; fail requires feedback.
- Rejected tasks rework in their original worktree / session with the feedback, refresh the same validation branch and return to pending acceptance. Other tasks keep their verdict. When everything passes, the iteration enters self-check.

### Self-check and merge (manually triggered)

- Passing acceptance **does not** start self-check; the user triggers one task or the whole batch from the "Self-check & merge" node.
- Task-level prompts are edited in a self-check settings drawer and inherit project / global when empty; the effective prompt and its source are snapshotted when the task's self-check starts.
- Each round first runs a read-only reviewer prompt; on failure the Agent fixes in the same worktree / session and the task is reviewed again, up to the max rounds. On success the Runner runs `trellis-finish-work` and records the receipt.
- When all tasks pass, all changes (including Trellis task files) are merged back into the development branch. If self-check reports `behaviorChanged`, affected tasks go back to acceptance for re-verification instead of silently entering submit.

### Optional Mock recovery

- Sits after self-check merge and before submit; always skippable. The UI keeps only two actions:
  - **Switch prefix directly** — the Agent switches the Mock prefix to the real prefix (default `/api/`) in the recovery worktree, then merges back into the development branch.
  - **Configure API docs** — a dialog selects new source / docs; the Agent reruns API implementation against the real material and updates types, unified functions and call sites, showing changed files and verification evidence.
- The user approves the diff or skips; the outcome lands in logs and the MR / PR description.

### Submit MR / PR

- Creates an MR (Yunxiao) or PR (GitHub) from the development branch to the target branch. Preflight checks the development branch is clean, a normal push succeeds (no force push) and platform / target are available.
- The title carries the story identifier and title; the description aggregates story, PRD, tasks, acceptance, recovery status and verification evidence.
- For GitHub, an existing open PR for the same source and target is reused; once an MR / PR has been created, clicking again does not create another. Failures keep local code and gate results and can be retried. **No auto-merge, no deploy, no Feishu status transitions.**

### Stage reminders

- One global switch in Settings ("strong reminders for every stage", on by default). When on, every project, story and stage emits one reminder when it reaches done / waiting-for-human / blocked / submitted.
- The in-app reminder center and strong toast are always persisted and deduplicated; desktop notifications are sent best-effort through the host notification service (failures are logged only). Clicking jumps to the iteration and flow node.

### Six built-in skills with upload overrides

- Ships `story-clarify`, `api-apifox`, `api-yunxiao`, `api-local-md`, `api-feishu-doc`, `api-infer`. Skills are shown as cards, each with an icon-only edit action and Upload override; editing or uploading creates a new override version (used by later iterations) after a diff preview.
- Overrides freeze per iteration: a new version only applies to iterations created afterwards.

### Credentials and health

- Five global connectors: Feishu Project, Feishu Docs, Apifox MCP, Yunxiao Codeup and GitHub. The Apifox access token is stored globally; Project settings only select the Apifox project and branch.
- The Connectors & credentials page includes a **Code Agent configuration guide card**; "配置指引 →" opens the matching dialog with local Agent status, installation / login steps and official docs (close button aligned right), instead of a separate Agent settings section.
- Credentials live in the DSH credential store (default) or a referenced protected JSON file; the Feishu token can be imported from the global MCP config. Saving verifies once and records health.
- Platform API health (`apiOk`) and the separate `gitPushOk` field are recorded independently (the real push is checked before submit); raw secrets never enter the registry, snapshots, prompts, logs or MR descriptions.

---

## Quick start (development preview)

**Requirements:** Node.js `>= 22.19.0`; pnpm `11.5.1` (`packageManager`); DSH `^0.4.0-rc.1` (`engines.dsh`) for installation.

```bash
pnpm install          # also installs Git hooks through prepare
pnpm dev              # Vite preview: http://127.0.0.1:4173
pnpm storybook        # Storybook: http://127.0.0.1:6006
pnpm test             # Vitest: tests/host + tests/unit + tests/scripts
pnpm test:coverage    # coverage report under coverage/
pnpm test:e2e         # Playwright (starts Vite on 4173)
pnpm build            # build:client + build:storybook
pnpm verify           # gate (format:check + lint + typecheck + test + build) + test:e2e
pnpm hooks:install    # (re)install pre-commit / commit-msg hooks
```

`pnpm dev` does not talk to a DSH host: `MockStoryPilotApi` and demo fixtures in `fixtures.ts` drive the real UI, so no credentials are needed. Query switches:

| Parameter     | Values                                                                                                               |
| ------------- | -------------------------------------------------------------------------------------------------------------------- |
| `scenario`    | `clarify` (default), `design`, `api`, `parallel`, `implement`, `accept`, `self-check`, `recovery`, `submit`, `empty` |
| `state=empty` | empty workbench (no projects yet)                                                                                    |
| `theme`       | `light`, `dark`, `system`                                                                                            |
| `pick`        | absolute path returned by the preview's folder picker                                                                |

Routes are hash-based: `#/projects`, `#/projects/<id>`, `#/projects/<id>/wizard?step=1..3`, `#/projects/<id>/iterations/<iterationId>/<node>`, `#/settings/<section>`, `#/reminders`. The preview's folder picker is `window.prompt`; DSH uses the system directory picker.

**Coverage thresholds** (`vitest.config.ts`, v8): lines / statements / functions `95`, branches `90`. Covered: `src/**/*.{ts,tsx,js}`, excluding type declarations, `*.stories.*`, vendored `src/client/components/liquid-glass/**`, the preview bootstrap `src/client/dev/**`, the type-only `src/client/types.ts` and demo data `src/client/lib/fixtures.ts`.

---

## Install into DSH

1. Build the Client bundle: `pnpm install && pnpm build:client` → `dist/client.js` (`scripts/build-client.mjs` builds with Vite and wraps it in `window.__ModuleLoader__.load({ id: <package name>, factory })`; React is shared with the host).
2. Install the plugin, either way:
   - from npm: `dsh plugin add feishu-story-pilot`;
   - from a local checkout: `dsh plugin add ./feishu-story-pilot` (or an absolute path).
3. `package.json`'s `dsh.bundle.patch` (`./cordis.patch.yml`) inserts the plugin row and its config into the profile. For a hand-written profile, merge the `- insert:` row from `cordis.patch.yml`. Disabling or removing the bundle releases routes, tools and background work through Cordis effects.
4. Restart / refresh DSH and open "需求领航员" / "Story pilot" in the sidebar; a trailing badge shows iterations waiting for a human.

### `cordis.patch.yml` configuration

| Key                  | Default                                       | Meaning                                                                                                              |
| -------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `dataDir`            | `D:/dsh-default-workspace/feishu-story-pilot` | Plugin data root: `data/registry.json`, `skills/<skillId>/<version>/`, `secrets/`                                    |
| `concurrency`        | `3` (1–20)                                    | Task concurrency knob; the current Runner does not read it (each stage is single-flight), kept for future scheduling |
| `selfCheckMaxRounds` | `3` (1–10)                                    | Default max self-check rounds; the value saved in Settings wins and is frozen into the baseline at iteration start   |
| `pilotLogDir`        | `.pilot-log`                                  | Log root inside a project; `..` and path separators are rejected and fall back to the default                        |
| `timezone`           | `Asia/Shanghai`                               | `clientTimeZone` passed to DSH sessions                                                                              |
| `feishuMcpEndpoint`  | `https://project.feishu.cn/mcp_server/v1`     | Feishu Project MCP endpoint                                                                                          |
| `tickIntervalMs`     | `60000`                                       | Runtime knob; currently unused (no scheduler)                                                                        |
| `watchHeartbeatMs`   | `15000`                                       | SSE `/watch` heartbeat interval (minimum 10 ms)                                                                      |

`src/host/config.js` also accepts `feishuOpenApiBase` (`https://open.feishu.cn/open-apis`), `apifoxEndpoint` (`https://api.apifox.com`), `globalMcpServersFile` (`D:/common-ai/global/mcp/servers.json`), `globalSecretsFile` (`D:/common-ai/local/secrets.json`), `expectedTrellisVersion` (`0.6.17`), `retryDelayMs`, `webhookTimeoutMs`, `maxConcurrentRuns` (the last three are not wired into the Runner today), and `agentCommands` (CLI templates such as `{ claude: { command, args } }`). Deployment / test seams: `worktreesRoot`, `secretFilePathDefault`, `gitExecutable`, `trellisExecutable`, `pythonExecutable`.

**Environment variables** (only used when resolving tokens during global MCP import): `FEISHU_MCP_TOKEN`, `FEISHU_STORY_PILOT_FEISHU_TOKEN`, `FEISHU_STORY_PILOT_TOKEN`, plus `${secret:<name>}` / `${env:<name>}` placeholders in `servers.json`.

### Plugin data directory

```
D:/dsh-default-workspace/feishu-story-pilot/
├─ data/registry.json            # projects, iterations, settings, skill overrides, notifications, credential metadata (no secrets)
├─ skills/<skillId>/<version>/   # uploaded skill packages (files + a package.json manifest)
└─ secrets/                      # protected credential file (0600) and storageMode references when DSH has no credential service
```

On start the service loads the registry and reconciles work: running stages / tasks / self-checks / jobs become `interrupted` and are **never replayed automatically**; the user retries or continues explicitly.

---

## Walkthrough

1. **Add a project** — Projects → "Add project" → enter / pick a local folder → review the probe (repo, platform, Trellis, Agents, branches, dirty state) → add.
2. **Bind Feishu and project defaults** — clicking anywhere on a project card opens project detail; the detail page presents Feishu binding, default Agent, API prefixes, Apifox project and self-check prompt as a description card with a brand icon, status dots and two-column label/value groups (Artideck design `html/project-settings-card`); the card is read-only and has no Edit or Change binding buttons. The header's "Project settings" button opens the drawer for Feishu binding (Edit / Configure binding), default Agent, Mock / real prefixes, target branch, default reference files and the project self-check file: default reference files are a multiline text area that accepts typed paths, with "Choose local files" appending paths from the OS file picker (multi-select; files inside the repo are stored as relative paths), and there is no Mock sample. The project "Apifox MCP" section loads the project list, picks an Apifox project and branch, then saves / tests; the access token is configured globally under Settings → Connectors & credentials, with a shortcut there when missing. The binding drawer selects the Feishu space, one of the account's participating iterations/stories, and the dev-integration workflow node (defaulting to the dev-integration node) from dropdowns, then saves / verifies.
3. **New iteration** — the three-step wizard picks story and PRD, development branch and API options, then confirms the inherited project settings; clarification starts on submit.
4. **Clarify** — wait for the Agent's tasks; open a task's drawer to view, edit, approve or reject. Approving everything freezes the list and starts design and API.
5. **Design & API** — in the `Design` node open Artideck, annotate, submit a change note and confirm the design; in the `API` node inspect files, answer open questions, submit a change note to rerun.
6. **Implement** — when both gates pass, sync and the task queue start automatically. Task drawers show worktree, branch, session, final prompt and run log; failures can be retried and Feishu task sync can be retried separately.
7. **Accept** — once every task is implemented the validation branch is ready. Copy `git switch <branch>` to run the app locally, then pass / fail each task in its acceptance drawer; failures rework automatically.
8. **Self-check & merge** — after full acceptance, set per-task self-check prompts (or keep inheriting) and start one task or the whole batch. Review rounds and evidence; passing tasks are archived with `trellis-finish-work` and merged back into the development branch.
9. **Mock recovery** — run "switch prefix" or "configure API docs", review changed files and evidence, then approve or skip.
10. **Submit** — review preflight checks and create the MR / PR; open the link, or fix the cause and retry (a successful submit is not duplicated).

**Settings** has four sections: connectors & credentials, built-in skills, global self-check (global prompt and max rounds) and reminder settings (master switch). Built-in skills are shown as a card grid with only an icon edit action and Upload override. The **reminder center** lists all notifications with read / unread, mark-all-read, the reminder switch and a test-notification button. Every page shares one breadcrumb: a liquid-glass "需求领航员" pill → `>` → the current project or page. Inputs, textareas, selects, radios, switches, dialogs and primary actions use the official Liquid Glass v4 kit (GlassInput / GlassSelect / GlassButtonGroup / Switch / GlassDialog / GlassLayer, hybrid/liquid surfaces); DSH's resolved theme is mirrored to `<html data-theme>` so kit portals follow dark mode. Every clickable element shows `cursor: pointer` and disabled controls show `not-allowed`.

---

## Configuration and credentials

### Five connectors

| Connector      | `kind`          | Purpose                                                                                         |
| -------------- | --------------- | ----------------------------------------------------------------------------------------------- |
| Feishu Project | `feishuProject` | Load "stories I'm involved in", validate work items, create `【前端】` tasks under the dev node |
| Feishu Docs    | `feishuDoc`     | Read PRD and API docs into content snapshots (`sha256`)                                         |
| Apifox         | `apifox`        | Read API definitions                                                                            |
| Yunxiao Codeup | `yunxiao`       | Read Yunxiao files, create MRs                                                                  |
| GitHub         | `github`        | Create PRs, reuse open PRs                                                                      |

### Storage and protection

- **DSH credential store** (default): written through `ctx.credentials` under `feishu-story-pilot:<kind>` (`{ kind: 'api-key', key }`). Without a credential service the Host falls back to the protected file `<dataDir>/secrets/credentials.json` (0600 where possible).
- **File reference**: point at an existing JSON file (`{ "<kind>": "<secret>" }`, several kinds may share one file); only the path is remembered and the file is never copied into the project.
- **Global MCP import**: reads `X-Mcp-Token` / `token` / `env` from `globalMcpServersFile` (default `D:/common-ai/global/mcp/servers.json`), resolving `${secret:...}` / `${env:...}` via `FEISHU_MCP_TOKEN` and friends or `globalSecretsFile`; only the Feishu Project token is imported.
- The registry stores only `tail` (last four), `storageMode`, `filePath` (file mode), account label, health and last verification time. **Raw secrets never appear in the registry, snapshots, prompts, `.pilot-log`, logs or MR descriptions**; logs and error messages are redacted before they reach disk.
- Health states: `unconfigured`, `connected`, `auth_failed`, `permission_denied`, `unreachable`, `unknown`. Saving a credential verifies once; failures only show in health and dependent stages, never delete iterations or logs.
- Yunxiao / GitHub health checks record `apiOk`, and a separate `gitPushOk` field exists: **a platform API token is not a Git push credential**. Current connector `verify` calls do not populate `gitPushOk`; actual push capability is exercised by the Runner right before MR / PR creation (a failed push blocks submission). Git runs through the local `git` executable with normal credentials; the Runner sets `SKIP_SIMPLE_GIT_HOOKS=1` and `HUSKY=0` so repository hooks cannot block automation commits.

---

## Built-in skills and upload overrides

| `skillId`        | Name                              | Stage   | Dependencies              | Built-in version |
| ---------------- | --------------------------------- | ------- | ------------------------- | ---------------- |
| `story-clarify`  | Story clarification & task split  | Clarify | Feishu Docs, project code | 1.3.0            |
| `api-apifox`     | Apifox API implementation         | API     | Apifox MCP                | 1.2.0            |
| `api-yunxiao`    | Yunxiao-file API implementation   | API     | Yunxiao                   | 1.0.0            |
| `api-local-md`   | Local Markdown API implementation | API     | Local file snapshot       | 1.1.0            |
| `api-feishu-doc` | Feishu-doc API implementation     | API     | Feishu Docs               | 1.1.0            |
| `api-infer`      | PRD + code inferred API           | API     | PRD, project code         | 1.0.0            |

**Package format** (a JSON file):

```json
{
  "skillId": "story-clarify",
  "version": "1.4.0",
  "entry": "entry.md",
  "files": {
    "SKILL.md": "# ...",
    "entry.md": "# ..."
  },
  "scripts": []
}
```

- `skillId` must match one of the six; packages cannot add skills or rebind stages. `version` is SemVer (e.g. `1.4.0`, `1.4.0-rc.1`); `entry` must exist in `files` and be non-empty; `files` keys are relative paths (no absolute paths, `..` or illegal characters) with non-empty string values; optional `scripts` must name existing files.
- Uploading first shows a **preview**: added / modified / unchanged files, version change, `contentSha256`, executable scripts and warnings. Invalid packages never replace the current version; expired previews must be re-selected.
- Confirming writes `<dataDir>/skills/<skillId>/<version>/` plus a `package.json` manifest, appends history in the registry's `skillState[skillId]` and makes it current. **The built-in version always remains**: "restore built-in" clears the current override (history kept); "roll back" moves to the previous upload when at least two are recorded.
- Effective versions are written to `config.skills` at iteration creation and frozen; logs carry `skillId`, `version`, `source`, `sha256`. Uploaded skill content is executed by the selected Agent — verify its source and scripts before confirming.
- `Artideck`, `trellis-start` and `trellis-finish-work` are Agent / project environment dependencies, not overridable here; `feishu-story-pilot` does not install Trellis.

---

## Three-level self-check

Prompts resolve along one explicit chain: **task > project > global custom > built-in**.

| Level         | Where                                                                      | Behaviour                                                                                                                             |
| ------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Task          | Task self-check settings drawer in "Self-check & merge"                    | Non-empty text fully overrides this task's prompt; empty inherits project / global; the editor is prefilled with the effective prompt |
| Project       | "Project settings" card; written to `<project>/.story-pilot/self-check.md` | A normal repository file: never auto-gitignored, never auto-committed; non-empty overrides global                                     |
| Global custom | Settings → Global self-check                                               | Edit / reset the global prompt; falls back to the built-in template when empty                                                        |
| Built-in      | `BUILTIN_SELF_CHECK_PROMPT` in `src/host/prompts.js`                       | Read-only fallback                                                                                                                    |

- **Rounds**: max rounds come from Settings (1–10, default 3) and config `selfCheckMaxRounds`, clamped and frozen into `config.selfCheck.maxRounds` at iteration start.
- **Snapshots**: the baseline and `promptSha256` are snapshotted at iteration start; when a task's self-check starts its final prompt, source (`task` / `project` / `global` / `builtin`) and hash are snapshotted into the task log.
- **Manual trigger**: passing acceptance only enters "waiting"; `startSelfCheck(iterationId, taskId?)` starts it. Without `taskId` it starts every task not yet passed.
- **Auto-fix + re-review**: each round's reviewer only reviews (`{ passed, findings }`); on failure the Agent fixes in the same task worktree / session and the next round reviews again. Exhausting max rounds keeps `residual` findings, sets the task to `failed` and blocks the stage; retry from the drawer.
- **Archive on pass**: `trellis-finish-work` runs in the task session and the Runner records `finishWork`; failure fails the round and blocks.
- **`behaviorChanged`**: if any task reports changed user-visible behaviour, affected tasks reset to pending acceptance with feedback and the iteration returns to acceptance. Only after everything passes again are the task branches merged back into the development branch and Mock recovery entered.

---

## Architecture

### Directory tree

```text
feishu-story-pilot/
├─ index.js                     # Cordis entry: RPC / SSE routes, optional tools, service disposal
├─ cordis.patch.yml             # DSH bundle patch: plugin row + default config
├─ package.json                 # dsh.bundle / dsh.client metadata, scripts, files list
├─ src/host/                    # Host half (plain ESM, Node 24)
│  ├─ service.js                # StoryPilotService: projects / binding / settings / credentials / skills / iterations / gates / snapshots / RPC
│  ├─ runner.js                 # Async executor: clarify → design ∥ API → sync → implement → accept → self-check → recovery → submit
│  ├─ agent.js                  # AgentDriver: DSH sessionController or CLI fallback; result.json protocol
│  ├─ git.js                    # Branches / worktrees / merges / push / validation branch / conflict checks
│  ├─ registry.js               # data/registry.json atomic read/write, corrupt backup, snapshot events
│  ├─ skills.js                 # Six built-in skills, upload override / rollback / disk fallback
│  ├─ self-check.js             # Prompt resolution and project-file read/write
│  ├─ logstore.js               # .pilot-log layout, redaction, gitignore
│  ├─ notify.js                 # Notification center, dedupe, best-effort desktop notify
│  ├─ prompts.js                # Stage / task / conflict / MR prompts and descriptions
│  ├─ report.js / tools.js      # story_pilot_report / story_pilot_status tools
│  ├─ rpc.js                    # RPC method table, HTTP envelope, SSE watch
│  ├─ config.js / credentials.js / errors.js / trellis.js / remote-url.js
│  ├─ clients/                  # feishu-project, feishu-doc, apifox, codeup, github, http
│  └─ util/                     # ids, jsonfile (atomic write), lock, phase, rrule-lite
├─ src/client/                  # Client half (React 19 + TypeScript + Tailwind v4)
│  ├─ App.tsx / dsh-entry.tsx   # App shell and DSH page registration (sidebar entry, pending badge)
│  ├─ pages/                    # Projects, ProjectDetail, Wizard, Workbench, Settings, Reminders
│  ├─ pages/workbench/          # Clarify, Design, Api, Implement, Accept, SelfCheck, Recovery, Submit
│  ├─ components/               # ActionButton, AppInput, Drawer, Dialogs, TaskDrawer, FlowBoard, ...
│  ├─ components/liquid-glass/  # vendored bilalgursen/liquid-glass (MIT)
│  ├─ state/                    # useReducer controller, AppContext
│  ├─ lib/                      # flow derivation, fixtures, mockApi, route, format
│  ├─ styles/                   # artideck-tokens / artideck-app / overrides / story-extra / story-pilot
│  └─ dev/                      # Standalone Vite preview bootstrap
├─ tests/host|unit|scripts|e2e  # Vitest and Playwright
├─ src/client/**/*.stories.tsx  # Storybook (config in .storybook/)
├─ scripts/                     # build-client, verify-package, release-verify, changelog, dsh-market, ...
└─ .github/workflows/           # test.yml, release.yml
```

`.artideck/` is the locally mounted / copied Artideck design board and is gitignored; `DESIGN.md` records its provenance and how it maps into the plugin.

### Host / Client contract

- **Host**: `index.js` creates `StoryPilotService`, registers `POST /api/feishu-story-pilot/rpc` and `GET /api/feishu-story-pilot/watch`, and best-effort registers the `story_pilot_report` and `story_pilot_status` tools. Everything is registered through `ctx.effect`, so unload releases it.
- **Client**: `dsh-entry.tsx` registers the "需求领航员" page and a pending-count badge in the host sidebar; `App.tsx` renders pages from the hash route and calls the Host (or `MockStoryPilotApi`) through `StoryPilotApi` in `src/client/types.ts`.
- **RPC**: `POST` body `{ method, args }`; success `{ ok: true, value }`; domain / validation errors `{ ok: false, error: { code, message } }` with HTTP 200. Malformed bodies, unknown methods and non-array `args` return HTTP 400. Responses and logs never contain stack traces or secrets.
- **SSE**: a `snapshot` frame on connect, a fresh snapshot on every registry mutation, an extra `notification` frame for a new reminder, and a `heartbeat` every `watchHeartbeatMs`. Historical notifications are not replayed on connect.

**RPC methods** (`RPC_METHODS` in `src/host/rpc.js`, mirrored by `StoryPilotApi` in `src/client/types.ts`):

| Area                   | Methods                                                                                                                                                           |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Projects & binding     | `probeProject`, `addProject`, `removeProject`, `updateProjectConfig`, `saveBinding`, `verifyBinding`, `loadMyStories`                                             |
| Iteration & clarify    | `createIteration`, `cancelIteration`, `getIteration`, `startClarify`, `reworkClarify`, `updateTask`, `approveTask`, `rejectTask`, `unlockTask`, `approveAllTasks` |
| Design & API           | `submitDesignFeedback`, `approveDesign`, `submitApiFeedback`, `answerApiQuestions`                                                                                |
| Implement & accept     | `syncFeishuTasks`, `startImplementation`, `retryTask`, `startAcceptance`, `submitAcceptance`                                                                      |
| Self-check             | `saveTaskSelfCheck`, `startSelfCheck`                                                                                                                             |
| Recovery & submit      | `recoverySwitchPrefix`, `recoveryConfigureDocs`, `approveRecovery`, `skipRecovery`, `createMr`                                                                    |
| Settings & credentials | `getSettings`, `setSettings`, `saveCredential`, `clearCredential`, `verifyConnector`, `importGlobalFeishu`, `sendTestNotification`                                |
| Skills                 | `previewSkillUpload`, `confirmSkillUpload`, `restoreSkillDefault`, `rollbackSkill`, `readSkill`                                                                   |
| Notifications & logs   | `listNotifications`, `markNotificationRead`, `markAllNotificationsRead`, `readLog`                                                                                |

`watchSnapshot` exists in the contract but is served only by `GET /watch`; calling it over RPC returns `unsupported`.

### State machine and invariants

Three dimensions are kept apart: **stage** (flow position), **gate** (`pending` / `waiting` / `passed` / `rejected` / `skipped` / `blocked`) and **job** (`queued` / `running` / `succeeded` / `failed` / `interrupted`). Stage statuses: `not_started` / `running` / `waiting` / `passed` / `blocked` / `failed` / `skipped` / `interrupted`.

```text
clarify ──► design ─┐
            api ────┴─► sync ──► implement ──► accept ──► self-check ──► integration ──► recovery ──► submit
                (either may pass / skip; when both finish, sync and the task queue start automatically)
```

- All clarify tasks approved → design and API start in parallel; when both are `passed` / `skipped`, sync runs (merges into the development branch, freezes prompts, creates Feishu tasks) and the task queue starts.
- All tasks `implemented` → the validation branch is created / updated and the iteration enters `accept`; all accepted → `self-check` (waiting for a manual start).
- Self-check passes and archives → task branches merge back into the development branch (`integration` is recorded) → `recovery`; approval or skip → `submit` (`createMr`).
- `behaviorChanged` in self-check → back to `accept`; any stage failure keeps completed artifacts and gate results, marks the stage `failed` / `blocked` with a reason, and can be retried.

Invariants the implementation follows:

1. Stable IDs: stories by `workItemId`, tasks by local `taskId`, MR / PR by platform ID; titles are display only.
2. Configuration freezes at start: Agent, skill versions, self-check baseline, development branch, API source / mode / prefixes, reference files, target branch; only Mock recovery may add input.
3. Task context is stable: rework, self-check and retries reuse one worktree / branch / session.
4. Stage artifacts are frozen before flowing downstream; downstream prompts reference only gated artifacts.
5. Acceptance targets final code: the validation branch is real and local; user-visible changes from self-check return to acceptance.
6. External side effects are never faked: failed Feishu tasks, pushes or MR / PR creation keep local code, show the failure and can be retried idempotently.
7. Agents only work in Runner-assigned workspaces; branches, merges, pushes, external objects and MR / PR creation belong to the Runner.

### Branch, worktree and log naming

`storyKey` is `<workItemId>` at first; reopening the same story in the same project after an iteration ends appends `-r2`, `-r3` (this also affects the iteration ID, branches, worktrees and log directory).

| Purpose                 | Local branch                                              | Worktree (root: `<project parent>/.fsp-worktrees/<project name>/`)                                     |
| ----------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Page design             | `story/<storyKey>/design`                                 | `wt-story-<storyKey>-design`                                                                           |
| API implementation      | `story/<storyKey>/api`                                    | `wt-story-<storyKey>-api`                                                                              |
| Task implementation     | `story/<storyKey>/task-<NN>` (approved order, two digits) | `wt-story-<storyKey>-task-<NN>`                                                                        |
| Mock recovery           | `story/<storyKey>/recovery`                               | `wt-story-<storyKey>-recovery`                                                                         |
| Local validation branch | `verify/<YYYY-MM-DD>_id_<workItemId>[_r<n>]`              | Not an acceptance object; temporary integration worktrees (`wt-integrate-*`) are removed after merging |
| Integration merges      | Merged into the target (development / validation branch)  | Temporary integration worktree, removed afterwards                                                     |

- Reuse order: a valid worktree on the right branch → reuse; path missing but branch exists → `worktree add`; only the remote branch exists → fetch and restore; none → create from the baseline. Identity mismatches stop with a message; nothing is deleted and recreated.
- `.pilot-log/` (added to the project `.gitignore` automatically):

```text
<project>/.pilot-log/
└─ <YYYY-MM-DD>_id_<workItemId>[_r<n>]/
   ├─ iteration.json
   ├─ stages/<stageKey>/round-<nn>.json     # clarify|design|api|sync|implement|accept|self-check|integration|recovery|submit
   ├─ tasks/task-<nn>/round-<nn>.json
   ├─ artifacts/index.json
   ├─ external.json
   └─ notifications.json
```

- Log JSON records `schemaVersion`, stage / task, round, status, timestamps, session, branch, worktree, skill refs, evidence and error; it is redacted before writing (Authorization, cookie, token, secret, password, API key, Bearer strings). Rounds are append-only; the UI "run log" is read through `readLog`.

### Interrupt recovery

On plugin start `Runner.reconcile()` marks running stages, tasks, self-checks and jobs as `interrupted` and replays nothing. Completed artifacts, merges, Feishu task IDs and MR / PR links stay. A later trigger prefers the saved session and worktree and checks existing external receipts before pushing or submitting.

### Agent driver protocol

- **DSH**: `AgentDriver` drives sessions through Cordis' `sessionController` (`create` / `prompt` / `wait` / `cancel`, optional `resolveAgent` / `rename` and `workingDirectory.set`). Sessions first belong to the project workspace resolved (or created) from the project path, then project their working directory onto the current stage worktree, so clarify, design, API, implementation, self-check, conflict and recovery sessions all live under the project workspace. Session titles look like `[<workItemId>] <story title> · <stageKey>` or `... · task-<NN> <title>`. Retries, rework and acceptance rejections reuse the original session and worktree; after more than 10 task reworks the session is forked, and an unusable fork or session falls back to a fresh session with full context. `wait` timeouts keep waiting; `input-required` is retried up to 5 times and then ends safely as `blocked` (never auto-rejected); the structured report is read after the session goes idle.
- **CLI fallback**: `claude` / `codex` run the `agentCommands` template (default `claude -p {prompt} --permission-mode acceptEdits`, `codex exec {prompt}`) in the task worktree with a 30-minute timeout; the old result file is removed first and the same file is read afterwards.
- **Structured result**: the `story_pilot_report` tool stores a `ReportStore` entry keyed by session; otherwise the driver reads `.story-pilot/result.json` in the worktree root. Fields: `status` (`completed` / `blocked` / `failed`), `summary`, `data`, `artifacts`, `changedFiles`, `evidence`, `openQuestions`, `behaviorChanged`, `affectedTaskIds` (plus optional `reason`, `session_id`). Stage-specific `data`: clarify `{ tasks }`, design `{ designs }`, API `{ files, endpoints, questions }`, implementation `{ commits, changedFiles, verification }`, self-check review `{ passed, findings }`.
- No structured result means `failed`; even `completed` is cross-checked against Git / file facts.

---

## Engineering

### Scripts

| Script                                                                         | Purpose                                                                                    |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| `dev` / `dev:preview`                                                          | Vite preview (127.0.0.1:4173)                                                              |
| `build` / `build:client` / `build:storybook`                                   | Full build / DSH client bundle (`dist/client.js`) / static Storybook (`storybook-static/`) |
| `preview`                                                                      | `vite preview` (127.0.0.1:4173)                                                            |
| `typecheck` / `lint` / `lint:fix` / `format` / `format:check`                  | `tsc --noEmit` / ESLint / Prettier                                                         |
| `test` / `test:unit` / `test:coverage` / `test:watch`                          | Vitest (host, unit, scripts)                                                               |
| `test:e2e`                                                                     | Playwright                                                                                 |
| `storybook`                                                                    | Storybook dev server (127.0.0.1:6006)                                                      |
| `gate`                                                                         | `format:check && lint && typecheck && test && build:client && build:storybook`             |
| `gate:commit`                                                                  | `lint && typecheck && test:unit`                                                           |
| `commit:check`                                                                 | Validate a commit message (`scripts/check-commit-message.mjs`)                             |
| `verify`                                                                       | `gate` then `test:e2e`                                                                     |
| `hooks:install` / `prepare`                                                    | Install simple-git-hooks hooks (skipped in linked worktrees)                               |
| `pack:verify`                                                                  | `npm pack` and validate the tarball (`scripts/verify-package.mjs`)                         |
| `release` / `release:rc` / `release:patch` / `release:minor` / `release:major` | bumpp release (preflight, commit, tag, push)                                               |
| `release:verify`                                                               | Release preflight (tag / version / dist-tag / working tree)                                |
| `changelog`                                                                    | Generate CHANGELOG / release notes from Conventional Commits                               |
| `deps:check` / `deps:update`                                                   | taze dependency check / upgrade                                                            |
| `dsh:market:check` / `dsh:market:submit`                                       | Check the awesome-dsh-plugin catalog / open the listing PR                                 |

### Git hooks

- `pre-commit`: `lint-staged` (`eslint --fix` + `prettier --write` for `*.{ts,tsx,js,mjs,cjs}`; `prettier --write` for `*.{css,json,md,yml,yaml,html}`).
- `commit-msg`: `scripts/check-commit-message.mjs` checks `<type>(<scope>): <subject>` (subject 1–50 chars; types `feat|fix|docs|style|refactor|perf|test|build|ci|chore|types|wip|release|update|dx|workflow`; supports a `revert:` prefix). It does not enforce requirement IDs or Co-Authored-By; those follow the repository / workspace commit policy.
- `prepare` installs the hooks after `pnpm install`; linked worktrees share the main checkout's hooks and are skipped without failing.

### Test layout

- `tests/host/`: Host behaviour (`agent`, `clients`, `credentials`, `flow`, `flow-failures`, `flow-gates`, `git`, `logstore`, `notify`, `plugin-entry`, `prompts`, `registry`, `remote-url`, `report`, `rpc`, `self-check`, `service`, `service-branches`, `skills`, plus `helpers.js`).
- `tests/unit/`: Client logic and component tests (`api`, `app.smoke`, `appearance`, `appReducer`, `clipboard`, `components`, `dialogs`, `directory-picker`, `drawers`, `dsh-entry`, `flow`, `format`, `mockApi`, `pages`, `route`, `workbench`).
- `tests/scripts/`: release and packaging scripts (`release-scripts`).
- `tests/e2e/`: Playwright specs `projects`, `wizard`, `workbench`, `accept-selfcheck-recovery-submit`, `settings-reminders`, `a11y-and-edge` plus `helpers.ts` (`playwright.config.ts` starts Vite on 4173; CI uses Chromium, local Windows uses installed Chrome; `reducedMotion: 'reduce'` by default, `PW_MOTION=full` exercises normal motion; `PW_CHANNEL` selects the browser channel).
- `src/client/stories/` (and any `src/client/**/*.stories.tsx`): Storybook stories, currently `foundation`, `pages`, `states` and `feedback`. `.storybook/main.ts` scans `../src/client/**/*.stories.tsx`; `preview.tsx` wraps stories in `fsp-root` with a light / dark toggle.

### Release and CI

- Workflows: `.github/workflows/test.yml` (push / PR to `main`, also `workflow_call`; jobs `unit`, `quality`, `e2e`) and `.github/workflows/release.yml` (push of tag `v*`; jobs `test` → `preflight` → `pack` → `publish-npm` → `verify-dsh-install` / `release-notes` / `dsh-market`).
- Release steps, tag and dist-tag policy, npm package contents and the manual checklist: [RELEASE.md](RELEASE.md).

---

## Known limits / non-goals

- Third-party design links remain a disabled placeholder ("coming soon"); nothing is read, imported, parsed or saved.
- No auto-merge, no auto-deploy, no automatic Feishu status transitions, no scheduled or unattended runs.
- Real connectors need valid credentials and permissions; different tenants may need endpoint tweaks (`feishuMcpEndpoint`, `feishuOpenApiBase`, `apifoxEndpoint`) or extra scopes.
- Feishu task creation needs the bound dev node; failures never block local work but must be retried manually.
- Desktop notifications rely on a DSH host channel (`ctx.get('notifications')` / `ctx.get('ui')` / `ctx.notifications`) and are best-effort; the in-app reminder center and strong toast are always recorded, so a missing desktop channel never blocks the flow.
- CLI Agents (Claude Code / Codex) need the local CLIs and must write `.story-pilot/result.json`; the DSH mode needs `sessionController`.
- Stage prompts rely on the selected Agent following the `story_pilot_report` / `.story-pilot/result.json` protocol; a missing report is a failure.
- `feishu-story-pilot` never installs or repairs Trellis; a project without `.trellis` / required skills cannot start an iteration.
- `concurrency`, `maxConcurrentRuns` and `tickIntervalMs` are normalized and stored only; the Runner does not use a concurrency queue or scheduler yet.
- One project binds one Feishu space / account; one story has one primary PRD, one primary API source and one development branch. No cross-repo stories, merged PRDs or mid-iteration Agent / branch switches.

---

## Security and privacy

- Raw credentials live only in the DSH credential store or a protected local file; the registry, snapshots, prompts, `.pilot-log`, error messages and MR / PR descriptions use only `connectorId`, a tail and status.
- Connectors are scoped: Feishu Project, Feishu Docs, Apifox, Yunxiao and GitHub are independent, and each exposes only the read / write capability its stage needs.
- Logs and errors are redacted; RPC never returns stack traces; SSE carries only snapshots and notifications, never secrets.
- Git work happens in Runner-managed worktrees, never in the user's main checkout (only validation-branch integration, the submit preflight and push touch the development branch); no force pushes, no deletion of user branches or worktrees.
- Uploaded skill content is executed by the Agent — inspect files, scripts and origin before confirming; skills cannot read raw secrets.
- The `pnpm dev` preview uses demo data; real data stays inside the local DSH host and flows only to the connectors and Git remotes you configure.

---

## License

[MIT](LICENSE) © baiwusanyu-c

Third-party: `src/client/components/liquid-glass/**` is vendored from [bilalgursen/liquid-glass](https://github.com/bilalgursen/liquid-glass) (MIT), original comments preserved. Other dependency licenses are in `pnpm-lock.yaml` and each package's metadata.
