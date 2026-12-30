# 发布流程 · feishu-story-pilot

本文说明如何把 `feishu-story-pilot` 从 `main` 发布到 npm、GitHub Release 与 dsh-market 目录。当前版本：**`0.0.1-rc.1`**（发布候选）。发布由本地 `bumpp` 触发，CI 负责测试、打包校验、npm 发布、changelog、GitHub Release、安装冒烟与目录同步。

相关文件：`bump.config.ts`、`scripts/release-verify.mjs`、`scripts/verify-package.mjs`、`scripts/changelog.mjs`、`scripts/dsh-market.mjs`、`.github/workflows/release.yml`、`.github/workflows/test.yml`、`package.json`。

---

## 1. 发布模型一览

```text
main（干净工作区）
  └─ pnpm release:rc | patch | minor | major | release
       └─ bumpp：改 package.json → release:verify → commit `chore(release): v<version>`
                 → 打 annotated tag `v<version>` → push 分支与 tag
            └─ tag push 触发 .github/workflows/release.yml
                 ├─ test（复用 test.yml：unit / quality / e2e）
                 ├─ preflight（tag / 版本 / 可达 main / dist-tag）
                 ├─ pack（build:client → npm pack → 校验 tarball → 上传 artifact）
                 ├─ publish-npm（已存在则跳过；`pnpm publish --access public --provenance --tag latest`；等待 registry 可见）
                 ├─ verify-dsh-install（临时 profile 中 `dsh plugin add feishu-story-pilot@<version>` + `--dump-config` 校验）
                 ├─ release-notes（changelog.mjs 写 CHANGELOG 与 release notes → 提交 main 或开 PR → 创建 / 更新 GitHub Release，上传 tgz + sha256）
                 └─ dsh-market（有 DSH_MARKET_TOKEN 时向 awesome-dsh-plugin 提交目录条目）
```

`bump.config.ts` 的关键配置：`files: ['package.json']`、`release: 'prompt'`、`preid: 'rc'`、`confirm: true`、`noGitCheck: false`、`push: true`、`commit: 'chore(release): v{version}'`、`tag: 'v{version}'`、`execute: 'pnpm run release:verify'`。bumpp 12 在普通 bump 时不检查工作区，因此由 `release:verify` 兜底：只允许存在 ` M package.json` 这一处改动，其他任何改动都会拒绝发布。

---

## 2. 发布前条件

1. 工作分支是 `main`，且已同步 `origin/main`；待发布代码已合入并推送。
2. 本地工作区干净（`bumpp` 之后只多出 `package.json` 的版本改动）。未提交的源码、测试、脚本、文档都不能随版本发出。
3. 版本号语义正确：`package.json` 的 `version` 与即将创建的 tag `v<version>` 完全一致（`release:verify` 严格校验）。
4. tag 指向的提交可从 `origin/main` 到达（CI 的 `--require-main` 用 `git merge-base --is-ancestor HEAD origin/main` 校验）；不要从侧分支 / 临时分支打 tag。
5. CI 配置：仓库 Secrets 需要 `NPM_TOKEN`（npm 发布；发布 job 同时申请 `id-token: write` 以生成 provenance，`publishConfig.provenance = true`）；`DSH_MARKET_TOKEN` 可选（classic PAT，`public_repo`；未配置时 `dsh-market` job 打印 notice 并跳过）。
6. 如需自动同步 dsh-market 目录，确认仓库包含 `.github/dsh-market/entry.yml`（`node scripts/dsh-market.mjs submit --dry-run` 可在本地校验条目）；该 job 使用 `scripts/dsh-market.mjs` 读取条目并向 `awesome-dsh-plugin/awesome-dsh-plugin` 的 `data/plugins/` 提 PR，已有开放 PR 时复用。
7. 若本次含用户可见变更，先更新根目录文档（`README*.md`、`DESIGN.md`、`CONTRIBUTING*.md`）与需要人工补充的 `CHANGELOG.md` 说明。

---

## 3. 发版步骤

### 3.1 本地预检

```bash
git switch main
git pull --ff-only origin main
pnpm install --frozen-lockfile
pnpm verify                     # format:check + lint + typecheck + test + build + e2e
node scripts/changelog.mjs --unreleased   # 预览本次将生成的 changelog 段落（可选）
```

`pnpm release:verify` 单独运行（无参数）是**本地模式**：要求工作区除 `package.json` 外无改动；当前分支不是 `main` 时只打印警告；此时不校验 tag（由 bumpp 生成的 tag 与版本天然一致）。CI 中则以 `--tag <vX.Y.Z> --require-main --github-output` 运行，严格校验。

### 3.2 选择版本并发布

```bash
pnpm release          # bumpp 交互式选择版本（prompt）
pnpm release:rc       # 预发布：--release prerelease，preid=rc，例如 0.0.1-rc.2
pnpm release:patch    # 0.0.x
pnpm release:minor    # 0.x.0
pnpm release:major    # x.0.0
```

bumpp 会依次：更新 `package.json` → 运行 `pnpm run release:verify`（失败即中止，不提交不打 tag）→ 提交 `chore(release): v<version>` → 打 annotated tag `v<version>` → 推送提交与 tag。**推送 tag 即触发 `release.yml`**，不需要手动运行工作流。

### 3.3 观察工作流

按 `.github/workflows/release.yml` 的 job 顺序确认结果：

| Job                  | 依赖                         | 做什么                                                                                                                                                                                                                                                                                      | 失败时                                                                                        |
| -------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `test`               | —                            | 调用 `test.yml`：`unit`（Vitest）、`quality`（typecheck / lint / format:check）、`e2e`（Playwright + 报告 artifact）                                                                                                                                                                        | 修复后重新发版；已打的 tag 不应复用，递增版本                                                 |
| `preflight`          | —                            | `release-verify.mjs --tag <tag> --require-main --github-output`；输出 `version`、`tag`、`prerelease`、`npm_tag`                                                                                                                                                                             | tag 与 `package.json` 不一致 / 不在 `origin/main` 上则直接失败                                |
| `pack`               | test, preflight              | `pnpm run pack:verify`：构建 client、`npm pack`、校验 tarball 与 bundle、输出校验和；上传 `dist/*.tgz`、`dist/*.sha256` 为 `npm-package` artifact（保留 14 天）                                                                                                                             | 查看 `[pack] ✗` 原因；补齐 / 修正运行时文件后重新发版                                         |
| `publish-npm`        | preflight, pack              | 若该版本已在 npm 上则跳过（重跑安全）；否则 `pnpm publish --no-git-checks --access public --provenance --tag <npm_tag>`；随后最多 20 次 × 15s 等待 `npm view <name>@<version>` 可见                                                                                                         | 常见为 token 权限 / provenance / registry 延迟；已发布版本重跑会跳过发布，但后续 job 仍会执行 |
| `verify-dsh-install` | preflight, publish-npm       | 安装 `@deepseek-ai/dsh@0.4.0-rc.1`，在临时 `DSH_HOME` 的 `release-smoke` profile 里 `dsh plugin add feishu-story-pilot@<version>`（最多重试 6 次），并用 `dsh --profile release-smoke --dump-config` 确认插件已组合                                                                         | 检查 npm 是否可见、包内容 / `cordis.patch.yml` 是否正确                                       |
| `release-notes`      | preflight, pack, publish-npm | 在 `origin/main` 上运行 `changelog.mjs --to <tag> --version <version> --write --notes <file>`，Prettier 格式化，提交 `docs(changelog): <tag>` 到 `main`（main 受保护时推 `changelog/<tag>` 分支并开 / 复用 PR）；创建或更新 GitHub Release，上传 tgz 与 sha256，预发布自动加 `--prerelease` | 若 changelog PR 未合并，到 main 合并后重跑；Release 可重复更新                                |
| `dsh-market`         | preflight, publish-npm       | 配置了 `DSH_MARKET_TOKEN` 时运行 `node scripts/dsh-market.mjs submit --token ...`；未配置则跳过                                                                                                                                                                                             | 本地用 `pnpm run dsh:market:submit` 重试；脚本幂等（已收录则 no-op，已有 PR 则复用）          |

`release.yml` 顶层 `permissions.contents: read`；`publish-npm` 额外需要 `id-token: write`；`release-notes` 需要 `contents: write`。`concurrency.group = release-<tag>`，`cancel-in-progress: false`，同一 tag 的重复运行不会互相取消。

### 3.4 发布后核对

- npm：`npm view feishu-story-pilot version dist-tags` 确认版本与 `latest` 指向。
- GitHub：Release 含说明、`feishu-story-pilot-<version>.tgz` 与 `.sha256`。
- `CHANGELOG.md` 已包含对应版本段落（如 main 受保护，确认 changelog PR 已合并）。
- 新版本在 DSH 中可安装并可打开「需求领航员」；`dsh plugin add feishu-story-pilot` 默认解析到 `latest`。

---

## 4. dist-tag 与版本策略

- **所有发布（包括 `-rc.N`）都发布到 npm `latest`**：`scripts/release-verify.mjs` 的 `npmDistTag()` 当前固定返回 `latest`。原因：`dsh plugin add feishu-story-pilot`（不指定版本）与 dsh-market 的 npm 探测都读取 `dist-tags.latest`；若 rc 只发到 `next`，默认安装与目录映射会指向空。
- 需要固定构建时使用精确版本：`feishu-story-pilot@<version>`（CI 冒烟安装即使用精确版本）。
- 版本号遵循 SemVer；预发布使用 `-rc.N`（`preid: 'rc'`）。在 1.0.0 之前 API 可能变化，破坏性变更请在提交里用 `!` 或 `BREAKING CHANGE:` 标注，changelog 会生成 Breaking Changes 小节。
- 已发布的版本不可覆盖：`publish-npm` 检测到 npm 上已存在同版本会跳过；需要修复时递增版本重新发版。
- 不要手工移动已发布 tag 或强推 `main`；若 tag 打错且尚未发布，可删除远端 tag 后重新打，但需确认没有半发布状态（npm 已发布则该版本不可重用）。

---

## 5. npm 包内容

`package.json` 的 `files` 决定 tarball 内容：

| 条目               | 说明                                                               |
| ------------------ | ------------------------------------------------------------------ |
| `index.js`         | Cordis 入口                                                        |
| `cordis.patch.yml` | bundle patch（插入插件行与默认配置）                               |
| `dist/client.js`   | 构建后的 Client 包（`prepack` 会重新执行 `pnpm run build:client`） |
| `locale/*.json`    | 中英文页面元数据（`zh.json`、`en.json`）                           |
| `icon.svg`         | 插件图标                                                           |
| `src/host`         | Host 全部源码（含 `clients/`、`util/`、`prompts/` 等运行时文件）   |

npm 始终附带 `package.json`、`README.md`、`LICENSE`；`exports` 暴露 `.`、`./client`、`./icon`、`./locale/*.json`、`./package.json`。源码 `src/client/`、测试、脚本、CI、Storybook、文档与构建中间产物不会进入包内（由 `pack:verify` 显式拒绝 `.github/`、`docs/`、`scripts/`、`src/client/`、`tests/`、`*.map`、`*.ts`、`*.tsx`、`*.tgz` 等）。

`publishConfig`：`access: public`、`provenance: true`、`registry: https://registry.npmjs.org/`。

---

## 6. 打包校验（`pnpm pack:verify`）

`scripts/verify-package.mjs` 执行真正的 `npm pack --json --pack-destination=dist`（触发 `prepack` 重新构建 `dist/client.js`），然后：

1. 从 npm 的文件清单（而不是信任 `files`）核对**必需文件**：`LICENSE`、`README.md`、`cordis.patch.yml`、`dist/client.js`、`icon.svg`、`index.js`、`locale/en.json`、`locale/zh.json`、`package.json`、`src/host/prompts.js`、`src/host/runner.js`、`src/host/service.js`，并自动收集当前 checkout 的 `src/host/**` 与 `locale/*.json` 一并要求存在（新增 Host 模块不会漏包）。
2. 拒绝非运行时路径与源码 / 映射 / 归档后缀进入包。
3. 校验 `dist/client.js`：包含 `window.__ModuleLoader__.load(` 包装、模块 id 等于 `package.json` 的 `name`、不含旧的 `@local/` 包身份。
4. 校验 `cordis.patch.yml`：是 YAML 数组、至少插入一行、每行 `name` 等于包名。
5. 写出 `dist/<name>-<version>.tgz` 与同名 `.sha256`，打印文件数、压缩 / 解压大小与 sha256。

本地随时可运行 `pnpm pack:verify` 检查发布包（`pnpm install` 后即可）；CI 的 `pack` job 与本地使用同一脚本。

---

## 7. CHANGELOG 与 Release Notes

- `scripts/changelog.mjs` 从 Conventional Commits 生成 changelog：按类型分组为 Features、Bug Fixes、Performance、Refactoring、Documentation、Tests、Build System、Continuous Integration、Chores、Styles、Reverts、Other Changes；`!` 或 `BREAKING CHANGE:` 进入 Breaking Changes；会跳过 `chore(release)`、`docs(changelog)` 与 merge 提交；为每个提交附 commit 链接，并在有上一个 tag 时生成 compare 链接。
- 命令：
  - `node scripts/changelog.mjs --unreleased`：预览自上一个 `v*` tag 以来的内容（只打印，不写文件）。
  - `node scripts/changelog.mjs --to v0.0.1-rc.2 --version 0.0.1-rc.2 --write --notes release-notes.md`：CI 用法；在 `CHANGELOG.md` 顶部插入或替换该版本段落，并把同一内容写入 notes 文件。重复运行同一版本会替换该段而不是重复插入。
  - 可选 `--from <ref>`、`--date YYYY-MM-DD`、`--output <file>`、`--stdout`。
- 初始版本 `0.0.1-rc.1` 的段落是**手写**的（基于 Keep a Changelog 1.1.0 与 SemVer 2.0.0，见 `CHANGELOG.md`），因为首版没有可用的历史 tag；之后每个版本由 `release-notes` job 自动生成并提交。
- 写提交时请使用规范类型（`feat`、`fix`、`docs`、`refactor`、`test`、`build`、`ci`、`chore` 等），否则会被归入 Other Changes 或跳过；工作区若要求需求 ID 后缀或 `Co-Authored-By`，按工作区规范写到提交信息末尾，changelog 会保留正文并剥离标题末尾的 `[数字]` 标记。

---

## 8. 本地手工检查清单

发版前按顺序确认（全部为当前仓库中的真实命令）：

- [ ] `git switch main && git pull --ff-only origin main && git status --short` 干净。
- [ ] `pnpm install --frozen-lockfile` 成功。
- [ ] `pnpm verify` 通过（等价于 `gate` + `test:e2e`；`gate` 含 `format:check`、`lint`、`typecheck`、`test`、`build:client`、`build:storybook`）。
- [ ] `pnpm pack:verify` 通过，`dist/*.tgz` 与 `.sha256` 已生成；`tar -tzf dist/*.tgz`（或解压）抽查无源码 / 测试 / 文档泄漏。
- [ ] `node scripts/release-verify.mjs` 在干净工作区上通过（本地模式仅检查除 `package.json` 外无改动）。
- [ ] `node scripts/changelog.mjs --unreleased` 预览内容合理，无遗漏的重要提交。
- [ ] `README*.md`、`DESIGN.md`、`CONTRIBUTING*.md`、`CHANGELOG.md` 与实际功能一致；`pnpm exec prettier --check "*.md"` 通过。
- [ ] 本地用 `dsh plugin --profile <tmp> add ./feishu-story-pilot` 安装并通过 `dsh --profile <tmp> --dump-config` 看到插件（可选，CI 会用 npm 包做同样的事）。
- [ ] 如要同步 dsh-market：`node scripts/dsh-market.mjs submit --dry-run` 通过；CI 需 `DSH_MARKET_TOKEN`。
- [ ] 执行 `pnpm release:rc`（或所选版本级别），观察 `release.yml` 全部 job 通过。

---

## 9. 失败处理速查

| 现象                                                                       | 处理                                                                                                                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `release:verify` 报 working tree has changes outside the package.json bump | 把未提交改动提交或暂存到别处；发布只接受干净的工作区                                                                |
| CI preflight：tag 与 `package.json` 版本不匹配                             | 不要移动已推送 tag 掩盖；按正确版本重新 `pnpm release:*`                                                            |
| CI preflight：tag 不在 `origin/main` 上                                    | 把发布提交合入 `main` 后重新打 tag / 发版                                                                           |
| `pack` 缺运行时文件                                                        | 检查 `src/host/**`、`locale/*.json` 是否随提交进入仓库；补上后重新发版                                              |
| npm 发布失败（E403 / provenance）                                          | 检查 `NPM_TOKEN`、npm 账号权限、`id-token: write` 与 `publishConfig.provenance`；同版本已发布时无法覆盖，需递增版本 |
| `verify-dsh-install` 失败                                                  | 多为 npm 尚未可见或 `cordis.patch.yml` 未正确组合；可重跑工作流（`publish-npm` 已存在的版本会跳过）                 |
| changelog 未推送到 main                                                    | main 受保护时工作流会开 `changelog/<tag>` PR；合并后重跑 `release-notes` 或手动执行 `changelog.mjs`                 |
| dsh-market 失败                                                            | 本地 `pnpm run dsh:market:submit`（token 需要 classic PAT 的 `public_repo`）；脚本幂等，可重复运行                  |
