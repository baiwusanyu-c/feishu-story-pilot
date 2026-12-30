# Releasing feishu-story-pilot

This document explains how `feishu-story-pilot` is released to npm, GitHub Releases and the dsh-market catalog. Current version: **`0.0.1-rc.1`** (release candidate). A local `bumpp` run triggers everything; CI runs tests, pack verification, npm publish, changelog, GitHub Release, an install smoke test and the catalog sync.

Related files: `bump.config.ts`, `scripts/release-verify.mjs`, `scripts/verify-package.mjs`, `scripts/changelog.mjs`, `scripts/dsh-market.mjs`, `.github/workflows/release.yml`, `.github/workflows/test.yml`, `package.json`.

---

## 1. Release model

```text
main (clean working tree)
  └─ pnpm release:rc | patch | minor | major | release
       └─ bumpp: bump package.json → release:verify → commit `chore(release): v<version>`
                → annotated tag `v<version>` → push branch and tag
            └─ tag push triggers .github/workflows/release.yml
                 ├─ test (reuses test.yml: unit / quality / e2e)
                 ├─ preflight (tag / version / reachable from main / dist-tag)
                 ├─ pack (build:client → npm pack → validate tarball → upload artifact)
                 ├─ publish-npm (skip if already published; `pnpm publish --access public --provenance --tag latest`; wait for registry)
                 ├─ verify-dsh-install (`dsh plugin add feishu-story-pilot@<version>` in a throwaway profile + `--dump-config`)
                 ├─ release-notes (changelog.mjs writes CHANGELOG + notes → commit to main or open a PR → create / update GitHub Release with tgz + sha256)
                 └─ dsh-market (submit the catalog entry when DSH_MARKET_TOKEN is configured)
```

Key `bump.config.ts` settings: `files: ['package.json']`, `release: 'prompt'`, `preid: 'rc'`, `confirm: true`, `noGitCheck: false`, `push: true`, `commit: 'chore(release): v{version}'`, `tag: 'v{version}'`, `execute: 'pnpm run release:verify'`. bumpp 12 does not check the working tree on a normal bump, so `release:verify` enforces it: only the single ` M package.json` change is allowed; anything else blocks the release.

---

## 2. Prerequisites

1. You are on `main`, synced with `origin/main`, and the release commit is pushed.
2. The working tree is clean (only `package.json` changes after `bumpp`). Uncommitted source, tests, scripts or docs must never ship.
3. The version is valid SemVer and the tag `v<version>` matches `package.json` exactly (`release:verify` enforces this).
4. The tagged commit is reachable from `origin/main` (CI's `--require-main` runs `git merge-base --is-ancestor HEAD origin/main`). Do not tag from side branches.
5. Repository secrets: `NPM_TOKEN` for npm publishing (the publish job also requests `id-token: write` for provenance; `publishConfig.provenance = true`); `DSH_MARKET_TOKEN` is optional (classic PAT with `public_repo`; without it the `dsh-market` job prints a notice and skips).
6. If the catalog sync is desired, the repo must contain `.github/dsh-market/entry.yml`; validate it locally with `node scripts/dsh-market.mjs submit --dry-run`. The job reads that entry and opens a PR against `awesome-dsh-plugin/awesome-dsh-plugin` under `data/plugins/`, reusing an existing open PR and no-oping when the plugin is already listed.
7. For user-visible changes, update the root docs (`README*.md`, `DESIGN.md`, `CONTRIBUTING*.md`) and any hand-written notes in `CHANGELOG.md` first.

---

## 3. Steps

### 3.1 Local preflight

```bash
git switch main
git pull --ff-only origin main
pnpm install --frozen-lockfile
pnpm verify                               # format:check + lint + typecheck + test + build + e2e
node scripts/changelog.mjs --unreleased   # optional preview of the upcoming changelog section
```

Running `pnpm release:verify` alone is **local mode**: it requires a clean working tree except `package.json`, only warns when the current branch is not `main`, and does not compare a tag (bumpp guarantees the tag matches). CI runs it as `--tag <vX.Y.Z> --require-main --github-output`, which is strict.

### 3.2 Bump and publish

```bash
pnpm release          # interactive bumpp version prompt
pnpm release:rc       # prerelease: --release prerelease, preid rc, e.g. 0.0.1-rc.2
pnpm release:patch    # 0.0.x
pnpm release:minor    # 0.x.0
pnpm release:major    # x.0.0
```

bumpp bumps `package.json`, runs `pnpm run release:verify` (aborts before committing or tagging on failure), commits `chore(release): v<version>`, creates the annotated tag `v<version>` and pushes both. **Pushing the tag triggers `release.yml`**; no manual workflow dispatch is needed.

### 3.3 Watch the workflow

| Job                  | Needs                        | What it does                                                                                                                                                                                                                                                                                                                                         | If it fails                                                                                               |
| -------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `test`               | —                            | Calls `test.yml`: `unit` (Vitest), `quality` (typecheck / lint / format:check), `e2e` (Playwright + report artifact)                                                                                                                                                                                                                                 | Fix and release a new version; do not reuse the tag                                                       |
| `preflight`          | —                            | `release-verify.mjs --tag <tag> --require-main --github-output`; outputs `version`, `tag`, `prerelease`, `npm_tag`                                                                                                                                                                                                                                   | Fails on tag / `package.json` mismatch or a tag not on `origin/main`                                      |
| `pack`               | test, preflight              | `pnpm run pack:verify`: build client, `npm pack`, validate tarball and bundle, write checksum; uploads `dist/*.tgz` and `dist/*.sha256` as the `npm-package` artifact (14 days)                                                                                                                                                                      | Read `[pack] ✗`, fix runtime files, release a new version                                                 |
| `publish-npm`        | preflight, pack              | Skips when that version already exists on npm (re-run safe); otherwise `pnpm publish --no-git-checks --access public --provenance --tag <npm_tag>`; then waits up to 20 × 15 s for `npm view` to resolve                                                                                                                                             | Usually token permission / provenance / registry lag; a re-run skips publishing but still runs later jobs |
| `verify-dsh-install` | preflight, publish-npm       | Installs `@deepseek-ai/dsh@0.4.0-rc.1`, runs `dsh plugin add feishu-story-pilot@<version>` up to 6 times in a throwaway `DSH_HOME` / `release-smoke` profile, and checks `dsh --profile release-smoke --dump-config`                                                                                                                                 | Check npm visibility and package / `cordis.patch.yml` contents                                            |
| `release-notes`      | preflight, pack, publish-npm | On `origin/main` runs `changelog.mjs --to <tag> --version <version> --write --notes <file>`, formats with Prettier, commits `docs(changelog): <tag>` to `main` (or pushes `changelog/<tag>` and opens / reuses a PR when main is protected); creates or updates the GitHub Release, uploading tgz + sha256 and adding `--prerelease` for prereleases | Merge the changelog PR and re-run; the Release can be updated repeatedly                                  |
| `dsh-market`         | preflight, publish-npm       | With `DSH_MARKET_TOKEN`, runs `node scripts/dsh-market.mjs submit --token ...`; without it, skips                                                                                                                                                                                                                                                    | Retry locally with `pnpm run dsh:market:submit`; the script is idempotent                                 |

`release.yml` sets top-level `permissions.contents: read`; `publish-npm` adds `id-token: write` and `release-notes` needs `contents: write`. `concurrency.group = release-<tag>` with `cancel-in-progress: false` keeps re-runs of the same tag from cancelling each other.

### 3.4 Post-release checks

- npm: `npm view feishu-story-pilot version dist-tags` shows the version and `latest`.
- GitHub: the Release contains notes, `feishu-story-pilot-<version>.tgz` and `.sha256`.
- `CHANGELOG.md` contains the version section (if main is protected, confirm the changelog PR was merged).
- The new version installs in DSH and opens "需求领航员"; `dsh plugin add feishu-story-pilot` resolves to `latest`.

---

## 4. dist-tag and version policy

- **Every release, including `-rc.N`, is published under `latest`.** `npmDistTag()` in `scripts/release-verify.mjs` currently always returns `latest`, because `dsh plugin add feishu-story-pilot` (no version) and the dsh-market npm probe both read `dist-tags.latest`; an rc published only under `next` would leave default installs and the catalog mapping pointing at nothing.
- Pin an exact version when a specific build is needed: `feishu-story-pilot@<version>` (the CI smoke install does exactly that).
- Versions follow SemVer; prereleases use `-rc.N` (`preid: 'rc'`). Before 1.0.0 APIs may change; mark breaking changes with `!` or `BREAKING CHANGE:` so the changelog emits a Breaking Changes section.
- Published versions are immutable: `publish-npm` skips a version that already exists on npm. Fix by bumping and releasing again.
- Never move a published tag or force-push `main`. If a tag is wrong and nothing has been published, delete the remote tag and re-tag, but check for a half-published state first (an npm version cannot be reused).

---

## 5. npm package contents

`package.json` `files`:

| Entry              | Purpose                                                         |
| ------------------ | --------------------------------------------------------------- |
| `index.js`         | Cordis entry                                                    |
| `cordis.patch.yml` | Bundle patch (plugin row + default config)                      |
| `dist/client.js`   | Built client bundle (`prepack` re-runs `pnpm run build:client`) |
| `locale/*.json`    | zh / en page metadata                                           |
| `icon.svg`         | Plugin icon                                                     |
| `src/host`         | All Host runtime code (`clients/`, `util/`, `prompts/`, ...)    |

npm always adds `package.json`, `README.md` and `LICENSE`; `exports` exposes `.`, `./client`, `./icon`, `./locale/*.json` and `./package.json`. `src/client/`, tests, scripts, CI, Storybook, docs and build intermediates never ship (`pack:verify` explicitly rejects `.github/`, `docs/`, `scripts/`, `src/client/`, `tests/`, `*.map`, `*.ts`, `*.tsx`, `*.tgz`, etc.).

`publishConfig`: `access: public`, `provenance: true`, `registry: https://registry.npmjs.org/`.

---

## 6. Pack verification (`pnpm pack:verify`)

`scripts/verify-package.mjs` runs a real `npm pack --json --pack-destination=dist` (which triggers `prepack` and rebuilds `dist/client.js`), then:

1. Checks the file list reported by npm (not the `files` array) against **required runtime files**: `LICENSE`, `README.md`, `cordis.patch.yml`, `dist/client.js`, `icon.svg`, `index.js`, `locale/en.json`, `locale/zh.json`, `package.json`, `src/host/prompts.js`, `src/host/runner.js`, `src/host/service.js`; it also walks the checkout and requires **every** file under `src/host/**` plus all `locale/*.json`, so new Host modules cannot be forgotten.
2. Rejects non-runtime paths and source / map / archive suffixes in the tarball.
3. Validates `dist/client.js`: it contains the `window.__ModuleLoader__.load(` envelope, its module id equals `package.json` `name`, and it no longer mentions the old `@local/` identity.
4. Validates `cordis.patch.yml`: it is a YAML array, inserts at least one row, and every inserted row's `name` equals the package name.
5. Writes `dist/<name>-<version>.tgz` and a sibling `.sha256`, printing file counts, packed / unpacked sizes and the checksum.

Run `pnpm pack:verify` locally at any time after `pnpm install`; CI's `pack` job uses the same script.

---

## 7. CHANGELOG and release notes

- `scripts/changelog.mjs` renders Conventional Commits into sections: Features, Bug Fixes, Performance, Refactoring, Documentation, Tests, Build System, Continuous Integration, Chores, Styles, Reverts and Other Changes. `!` or `BREAKING CHANGE:` goes into Breaking Changes. It skips `chore(release)`, `docs(changelog)` and merge commits, links each commit and adds a compare link when a previous tag exists.
- Commands:
  - `node scripts/changelog.mjs --unreleased` — preview since the last `v*` tag (stdout only).
  - `node scripts/changelog.mjs --to v0.0.1-rc.2 --version 0.0.1-rc.2 --write --notes release-notes.md` — the CI form: insert or replace that version's section at the top of `CHANGELOG.md` and write the same body to the notes file. Re-running for the same version replaces the section instead of duplicating it.
  - Optional `--from <ref>`, `--date YYYY-MM-DD`, `--output <file>`, `--stdout`.
- The initial `0.0.1-rc.1` section is **hand-written** (Keep a Changelog 1.1.0, SemVer 2.0.0, see `CHANGELOG.md`) because there is no earlier tag; every later version is generated and committed by the `release-notes` job.
- Use conventional types (`feat`, `fix`, `docs`, `refactor`, `test`, `build`, `ci`, `chore`, ...) or your change lands in Other Changes / is skipped. Follow the workspace commit policy for any requirement-ID suffix or `Co-Authored-By` trailer; the changelog keeps the body and strips a trailing `[digits]` marker from the subject.

---

## 8. Manual checklist

- [ ] `git switch main && git pull --ff-only origin main && git status --short` is clean.
- [ ] `pnpm install --frozen-lockfile` succeeds.
- [ ] `pnpm verify` passes (`gate` + `test:e2e`; `gate` includes `format:check`, `lint`, `typecheck`, `test`, `build:client`, `build:storybook`).
- [ ] `pnpm pack:verify` passes and `dist/*.tgz` + `.sha256` exist; spot-check the tarball (`tar -tzf`) for leaked source / tests / docs.
- [ ] `node scripts/release-verify.mjs` passes on a clean tree (local mode only checks that nothing outside `package.json` changed).
- [ ] `node scripts/changelog.mjs --unreleased` looks reasonable.
- [ ] `README*.md`, `DESIGN.md`, `CONTRIBUTING*.md`, `CHANGELOG.md` match reality; `pnpm exec prettier --check "*.md"` passes.
- [ ] Optional local install smoke: `dsh plugin --profile <tmp> add ./feishu-story-pilot` then `dsh --profile <tmp> --dump-config` lists the plugin (CI does the same with the npm package).
- [ ] For dsh-market: `node scripts/dsh-market.mjs submit --dry-run` passes and CI has `DSH_MARKET_TOKEN`.
- [ ] Run `pnpm release:rc` (or the chosen level) and watch every `release.yml` job pass.

---

## 9. Troubleshooting

| Symptom                                                                  | Action                                                                                                                                            |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release:verify`: working tree has changes outside the package.json bump | Commit or stash other changes; releases only accept a clean tree                                                                                  |
| CI preflight: tag does not match `package.json`                          | Do not move a pushed tag to hide it; release the correct version again                                                                            |
| CI preflight: tag is not reachable from `origin/main`                    | Merge the release commit to `main`, then re-tag / release                                                                                         |
| `pack` reports a missing runtime file                                    | Check `src/host/**`, `locale/*.json` are committed; add them and release again                                                                    |
| npm publish fails (E403 / provenance)                                    | Check `NPM_TOKEN`, npm account permissions, `id-token: write` and `publishConfig.provenance`; an existing version cannot be overwritten — bump it |
| `verify-dsh-install` fails                                               | Usually npm not yet visible or `cordis.patch.yml` did not compose; re-run the workflow (`publish-npm` skips an existing version)                  |
| Changelog not pushed to main                                             | With protected main, the workflow opens a `changelog/<tag>` PR; merge it and re-run `release-notes`, or run `changelog.mjs` locally               |
| dsh-market fails                                                         | Run `pnpm run dsh:market:submit` locally (needs a classic PAT with `public_repo`); the script is idempotent                                       |
