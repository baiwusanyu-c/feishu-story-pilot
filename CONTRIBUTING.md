# Contributing to feishu-story-pilot

Issues and pull requests are welcome. This guide covers local setup, tests, commit conventions, and what to check when adding a page / component or changing the Host contract.

## Setup

- Node.js `>= 22.19.0` and pnpm `11.5.1` (`packageManager`); Node 24 is what CI uses.
- `pnpm install` installs Git hooks through `prepare` (`simple-git-hooks`: `pre-commit` runs `lint-staged`, `commit-msg` runs the message check). Linked worktrees share the main checkout's hooks and are skipped automatically; run `pnpm hooks:install` manually when needed.
- No credentials are required for previews or tests: `pnpm dev` uses `MockStoryPilotApi` and demo data from `src/client/lib/fixtures.ts` at `http://127.0.0.1:4173`.

## Scripts

| Command                             | Purpose                                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm dev`                          | Vite preview (127.0.0.1:4173)                                                                                                                                                                                |
| `pnpm storybook`                    | Storybook (127.0.0.1:6006)                                                                                                                                                                                   |
| `pnpm test` / `pnpm test:unit`      | Vitest (`tests/host`, `tests/unit`, `tests/scripts`)                                                                                                                                                         |
| `pnpm test:watch`                   | Vitest watch                                                                                                                                                                                                 |
| `pnpm test:coverage`                | Coverage report under `coverage/`                                                                                                                                                                            |
| `pnpm test:e2e`                     | Playwright (starts Vite on 4173)                                                                                                                                                                             |
| `pnpm typecheck`                    | `tsc -p tsconfig.json --noEmit`                                                                                                                                                                              |
| `pnpm lint` / `pnpm lint:fix`       | ESLint (react-hooks, jsx-a11y, storybook plugins)                                                                                                                                                            |
| `pnpm format` / `pnpm format:check` | Prettier write / check                                                                                                                                                                                       |
| `pnpm build:client`                 | Build the DSH client bundle `dist/client.js` (required before a local DSH install)                                                                                                                           |
| `pnpm build`                        | `build:client` + `build:storybook`                                                                                                                                                                           |
| `pnpm gate`                         | `format:check && lint && typecheck && test && build:client && build:storybook`                                                                                                                               |
| `pnpm verify`                       | `gate` + `test:e2e` (the full pre-submit bar)                                                                                                                                                                |
| `pnpm pack:verify`                  | Validate the npm tarball (run for release-related changes)                                                                                                                                                   |
| `pnpm commit:check`                 | Validate a commit message (`node scripts/check-commit-message.mjs <file>`)                                                                                                                                   |
| Preview switches                    | `?scenario=<name>` (`clarify`, `design`, `api`, `parallel`, `implement`, `accept`, `self-check`, `recovery`, `submit`, `empty`), `?state=empty`, `?theme=light` / `dark` / `system`, `?pick=<absolute path>` |

## Branches and commits

- Branch from up-to-date `main` with a topic branch (`feat/...`, `fix/...`, `docs/...`); keep one PR focused. PRs target `main`; `test.yml` runs on PRs and pushes to `main`.
- Use Conventional Commits: `<type>(<scope>): <subject>`. The `commit-msg` hook accepts `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `types`, `wip`, `release`, `update`, `dx`, `workflow`; a `revert:` prefix is allowed; the subject is 1–50 characters; the scope is optional (`host`, `client`, `docs`, `release`, `scripts`, ...).
- Mark breaking changes with `!` after the type or `BREAKING CHANGE:` in the body; the changelog renders a Breaking Changes section.
- **Follow the repository / workspace commit policy: do not commit or push unless the user explicitly asks.** If the workspace requires an AI commit to carry a requirement-ID suffix (e.g. `[74013258315]` at the end of the subject) or a `Co-Authored-By` trailer, add it per that policy; `scripts/check-commit-message.mjs` does not enforce either, and valid trailers are accepted.
- Never bypass hooks with `--no-verify`; fix lint / format / message issues instead.
- When user-visible behaviour or Host capabilities change, update the root docs (`README*.md`, `DESIGN.md`, `CONTRIBUTING*.md`, `RELEASE*.md`) and the relevant tests. `CHANGELOG.md` is generated from commits during release; per-PR edits are not required, though release notes may be added for important migrations.

## Tests and coverage

- Layout: `tests/host/` (`agent`, `clients`, `credentials`, `flow`, `flow-failures`, `flow-gates`, `git`, `logstore`, `notify`, `plugin-entry`, `prompts`, `registry`, `remote-url`, `report`, `rpc`, `self-check`, `service`, `service-branches`, `skills`, plus `helpers.js`), `tests/unit/` (`api`, `app.smoke`, `appearance`, `appReducer`, `clipboard`, `components`, `dialogs`, `directory-picker`, `drawers`, `dsh-entry`, `flow`, `format`, `mockApi`, `pages`, `route`, `workbench`), `tests/scripts/` (release / packaging scripts) and `tests/e2e/` (Playwright: `projects`, `wizard`, `workbench`, `accept-selfcheck-recovery-submit`, `settings-reminders`, `a11y-and-edge` specs plus `helpers.ts`). Config: `vitest.config.ts`, `playwright.config.ts`.
- Run the tests that reach your change plus `pnpm typecheck`; before submitting run `pnpm gate`, and `pnpm test:e2e` for UI / interaction changes. For a bug fix, write a test that fails before the fix.
- Coverage thresholds (v8): lines / statements / functions `95`, branches `90`, over `src/**/*.{ts,tsx,js}`, excluding `*.d.ts`, `*.stories.*`, vendored `src/client/components/liquid-glass/**`, `src/client/dev/**`, `src/client/types.ts` and `src/client/lib/fixtures.ts`. **Do not lower thresholds or widen exclusions to make coverage pass.**
- Host tests inject fakes through `tests/host/helpers.js` (temp dirs, fake credentials, fake Agent / Git, `overrides` on `StoryPilotService` and `Runner`); prefer those over real networks or real CLIs.
- Pure logic (flow derivation, reducers, formatting, routing, release scripts) belongs in `tests/unit` / `tests/scripts`. React interactions can use Storybook stories + Playwright or `@testing-library/react` (installed).
- Never put real credentials, real repositories or personal paths in tests; use system temp directories.

## Storybook and E2E

- `.storybook/main.ts` scans `src/client/**/*.stories.tsx`; addons are `docs`, `a11y`, `themes`. `.storybook/preview.tsx` wraps stories in `fsp-root` with a Light / Dark toggle; `storySort` order is `00 基础与组件`, `01 业务页面`, `02 抽屉与弹窗`, `03 状态与提醒`, `04 空态与异常`. `src/client/stories/` currently holds `foundation`, `pages`, `states` and `feedback`; add stories here or next to components and cover empty, loading, blocked and skipped states.
- Preview interactively with `pnpm dev` and `?scenario=` per workbench node. Playwright specs live in `tests/e2e/` (`projects`, `wizard`, `workbench`, `accept-selfcheck-recovery-submit`, `settings-reminders`, `a11y-and-edge`) and use port 4173. `playwright.config.ts` defaults to `reducedMotion: 'reduce'` (`PW_MOTION=full` exercises normal motion), `colorScheme: 'light'`, `locale: 'zh-CN'`; local Windows uses installed Chrome, CI sets `PW_CHANNEL=chromium`.
- New UI should add `data-testid` anchors (see `DESIGN.md` §7) and keep titles / primary actions on real keyboard-reachable buttons. Locate elements in E2E by role, label or test id, not by brittle structure.

## Code style

- Prettier: single quotes, trailing commas `all`, `printWidth 120`, semicolons, `endOfLine lf`, 2 spaces, `arrowParens always` (`.prettierrc.json`). Ignored paths are in `.prettierignore` (vendored `liquid-glass`, `artideck-app.css`, `artideck-tokens.css`, `story-extra.css`, ...).
- TypeScript: `strict`, `noUnusedLocals`, `noUnusedParameters`, `noImplicitOverride`, `noFallthroughCasesInSwitch`; the `@/` alias points at `src/client` in both `tsconfig.json` and Vite configs.
- ESLint (`eslint.config.js`) uses typescript-eslint, react-hooks, react-refresh, jsx-a11y and storybook plugins. `src/client/components/liquid-glass/**` is copied verbatim, excluded from lint / coverage, and its engine and shaders must not be modified. Check that any new rule does not break large parts of the existing code.
- Naming: CSS classes and tokens use the `fsp-` / `--fsp-*` prefix and stay scoped under `.fsp-root` / `.fsp-scope`; Host errors use `StoryPilotError` with stable codes. UI copy is Chinese today (`locale/en.json` covers plugin page metadata only).
- Host is plain ESM on Node 24 (no TypeScript runtime); Client is TypeScript + React 19. Do not use Node APIs in the browser or DOM APIs in the Host.

## Adding a page or component

1. Routing: add an `AppRoute` branch and `parseRoute` / `routeToHash` cases in `src/client/lib/route.ts`, then render the page in `src/client/App.tsx`. Workbench node views live in `pages/workbench/` and are mapped in `WorkbenchPage`.
2. Structure: `Crumb` + `PageHeader` + `.content` (max 1120 px); keep lists / summaries on the main view and details in a `Drawer` / `Modal`.
3. Components: reuse `ActionButton` (a wrapper over real `GlassButton`), `AppInput`, `Form` controls, `RadioRow`, `Switch`, `Chip`, `TaskRow`, `SimpleSummary`, `EmptyState`; do not hand-roll glass controls.
4. Styling: reuse classes from `artideck-app.css` / `story-extra.css`; plugin-specific interaction goes in `src/client/styles/story-pilot.css`; new tokens go into `artideck-tokens.css` for both light and dark, never hard-coded colours.
5. States: cover empty, loading, running, blocked, skipped, failed and interrupted copy and visuals; give every icon-only button an `aria-label`; drawers / modals must keep the focus and Esc conventions.
6. Testability: add `data-testid` anchors, Storybook stories (light / dark) and Playwright assertions; update the page / anchor table in `DESIGN.md`.
7. Verify with `pnpm gate`, `pnpm test:e2e` and the relevant preview scenarios.

## Changing the Host contract (RPC)

An RPC method is wired in several places; keep them in sync:

1. `src/host/service.js`: implement the method (usually `async xxx(...)`) and add it to the `INVOKABLE` allowlist (`invoke()` only dispatches allowlisted methods).
2. `src/host/rpc.js`: add it to `RPC_METHODS` (`CONTRACT_METHODS` adds `watchSnapshot` automatically).
3. `src/client/types.ts`: update the `StoryPilotApi` interface and related data types; these types are the shared contract.
4. `src/client/api.ts`: `HttpStoryPilotApi` calls the RPC by method name; add the wrapper and error mapping when needed.
5. `src/client/lib/mockApi.ts`: implement the same behaviour for preview / Storybook / E2E (including error codes and state transitions) and update the seed data in `fixtures.ts`.
6. Tests: `tests/host/rpc.test.js`, `service.test.js`, the relevant `flow*.test.js` and `tests/unit/` reducer / flow tests; add `tests/e2e` coverage when needed.
7. Docs: update the RPC table in `README*.md`, the page anchors in `DESIGN.md`, and `CHANGELOG.md` (generated at release).

Other rules:

- Domain errors use `StoryPilotError(code, message)`; the HTTP layer returns `{ ok: false, error: { code, message } }` with HTTP 200. Never leak stack traces or secrets; messages pass through `sanitizeMessage`.
- When changing SSE frames, update `SnapshotFrame`, `createWatchHandler`, the parser in `src/client/api.ts`, tests and the README contract.
- When changing `.pilot-log`, registry or snapshot fields, stay backward compatible (read old fields / defaults) and cover migration or tolerance in `tests/host/logstore.test.js` / `registry.test.js`.
- Branch / worktree / merge changes must be verified against real temporary Git repositories in `tests/host/git.test.js` and `flow*.test.js`, not only mocks.
- Credential changes must keep raw secrets out of logs, errors and snapshots; add redaction assertions in `credentials.test.js` / `service.test.js`.

## Reporting bugs

- Open a GitHub issue: <https://github.com/baiwusanyu-c/feishu-story-pilot/issues>.
- Include the plugin version (`package.json`), DSH version and OS, whether it was the preview or a real DSH host, reproduction steps, expected and actual results, and screenshots if useful (mask sensitive data).
- Never paste raw credentials, tokens, cookies or private repository URLs in logs, screenshots or config. `.pilot-log` is redacted, but review before sharing.
- For security issues or credential leaks, contact the maintainer privately first; do not post exploitation details or secrets publicly.
- Before opening a PR, make sure `pnpm gate` (or at least the relevant tests + `typecheck` + `lint` + `format:check`) passes, and describe the change, verification and impact in the PR.

## Releases

See [RELEASE.md](RELEASE.md) for the bumpp flow, tags, CI, dist-tag policy, npm package contents and the manual checklist. Contributors normally only need the `unit`, `quality` and `e2e` jobs of `test.yml` to pass; releases are run by maintainers from `main`.
