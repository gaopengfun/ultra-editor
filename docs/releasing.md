# 发布与运维手册

面向维护者。描述从「功能分支合并」到「npm 上出现新版本」的全过程、一次性配置，以及本仓库实际踩过的坑。

## 一页速查

```bash
# 1. 功能分支上描述本次变更
pnpm changeset

# 2. 功能 PR 合并到 main
# 3. Release 工作流自动开/更新「发布 PR」（chore(release): 发布新版本）
# 4. 审核并合并发布 PR
# 5. Release 执行 changeset publish → npm
```

发布完成后验证：

```bash
npm view @ultra-editor/core version
npm view @ultra-editor/vue version
```

## 1. 发布模型

- pnpm workspace + [changesets](https://github.com/changesets/changesets)。
- `@ultra-editor/core` 与 `@ultra-editor/vue` 在 `.changeset/config.json` 里是 `fixed` 组：**版本号永远一致**，一起升、一起发。
- 两个 GitHub Actions：
  - `ci.yml`：PR 和 push `main` 时运行，只做检查（`pnpm verify`），不发布。
  - `release.yml`：push `main` 时运行，先 `pnpm verify`，再由 `changesets/action` 决定「开发布 PR」还是「发布到 npm」。
- `release.yml` 的 `changesets/action` 有两种模式：
  - **存在未消费的 changeset**：运行 `changeset version`，提升版本、更新 `CHANGELOG`、删除 changeset，并创建/更新发布 PR（`changeset-release/main` → `main`）。**不发布**。
  - **没有未消费的 changeset**：运行 `changeset publish`，把包发到 npm。
- 所以完整发布是**两次合并**：

```
功能 PR ──合并──▶ main ──Release 开──▶ 发布 PR ──合并──▶ main ──Release 发──▶ npm
```

- `concurrency` 保证同一时间只有一个 Release 在跑，避免并发改版本号。

### 1.1 类型声明与双格式产物

- `tsc` / `vue-tsc` 只负责产出逐文件声明；`scripts/fix-declarations.mjs` 在 `build:types` 末尾补相对导入扩展名、把 `.vue` 声明改名，并生成 `.d.cts` 副本。
- `exports` 的 `import` 条件指向 `.d.ts`，`require` 条件指向 `.d.cts`：包是 `"type": "module"`，CJS 消费者若解析到 `.d.ts` 会被 TypeScript 判成 ESM（TS1479）。
- 发布构建关闭 `declarationMap`（映射指向未随包发布的 `src`）；JS sourcemap 自带 `sourcesContent`，调试信息不丢。
- `pnpm test:dist` 会递归校验 `exports` 的每个 `types` / `default` 目标，并断言 `require.types` 以 `.d.cts` 结尾——新增入口漏配会在这里失败。
- `pnpm test:pack` 用 `pnpm pack` 产出的**真实 tarball** 跑 `publint` 与 `attw`（Node 16+ 解析模式），覆盖 `test:dist` 看不到的打包后行为（`files` 清单、exports 条件、类型落点）。

## 2. 一次性配置

### 2.1 npm 侧

仓库使用 `@ultra-editor` 这个 **组织 scope**。首次发布前必须满足：

1. npmjs.com 上存在 `ultra-editor` 组织，且发布账号是其成员并有 publish 权限。
   - 个人 username scope（`@yourname/...`）不需要建组织；本仓库不是这种情况。
2. 创建一个 **Granular Access Token**：
   - 权限：**Read and write**；
   - scope：限定到 `@ultra-editor`（或全量）；
   - 建议设置过期时间，到期前轮换。

> **为什么不用 npm trusted publishing（OIDC）？**
> `release.yml` 的发布命令是 `pnpm exec changeset publish`，底层走 pnpm 的 publish；当前这条链路没有完成 OIDC 认证，日志会显示 `No NPM_TOKEN found, but OIDC is available - using npm trusted publishing`，随后 `ERR_PNPM_FAILED_TO_PUBLISH undefined`。目前以 `NPM_TOKEN` 为准。

### 2.2 GitHub 侧

在仓库 **Settings** 中完成：

1. **Secrets and variables → Actions → New repository secret**
   - Name: `NPM_TOKEN`
   - Value: 上一步的 npm token
   - `release.yml` 会同时把它注入 `NPM_TOKEN` 与 `NODE_AUTH_TOKEN`，无需改 workflow。
2. **Actions → General → Workflow permissions**
   - 选择 **Read and write permissions**；
   - 勾选 **Allow GitHub Actions to create and approve pull requests**。
   - 不勾选时，`changesets/action` 推送版本分支成功，但创建 PR 会失败（见 4.2）。

### 2.3 校验清单（首次）

- [ ] `npm whoami` 能看到发布账号
- [ ] 该账号在 `ultra-editor` 组织里有写权限
- [ ] 仓库 secret `NPM_TOKEN` 已配置
- [ ] Actions 允许创建 PR
- [ ] `pnpm verify` 在本地和 CI 都绿

## 3. 日常发布流程

1. **加 changeset**（功能分支上）：

   ```bash
   pnpm changeset
   # 选择 @ultra-editor/core / @ultra-editor/vue
   # 选择 patch / minor / major，并写中文说明
   ```

   two 个包是 fixed 组，通常两个都选、级别一致。changeset 文件随功能 PR 一起提交。

2. **开功能 PR**，等 CI `verify` 通过后合并到 `main`。

3. **Release 自动开/更新发布 PR**：
   - 标题：`chore(release): 发布新版本`
   - 分支：`changeset-release/main`
   - 内容：版本号、`CHANGELOG.md`、删除已消费的 changeset。

4. **审核发布 PR**：确认版本号、CHANGELOG 和包内容，然后合并。

5. **Release 执行发布**。完成后验证：

   ```bash
   npm view @ultra-editor/core version
   npm view @ultra-editor/vue version
   ```

   两个包版本应一致，并且都能 `npm view` 到。

## 4. 故障排查

### 4.1 `Verify` 步骤失败

先看失败的是不是**计时/性能测试**。本仓库的线性时间断言在 CI 与 Release 并行运行时偶发抖动：

```
FAIL parse.test.ts > scans a long ... in linear time
AssertionError: expected 13.2 to be less than or equal to 12
```

- 同一 commit 的 CI 通过、Release 失败，基本就是抖动；
- 处理：重跑失败作业；反复出现则放宽该测试的阈值（保证仍远低于二次方增长）。

其他 `Verify` 失败按普通 CI 失败处理：`format:check` / `lint` / `type-check` / `test:coverage`（100% 门槛）/ `build` / `test:dist` / `smoke:playground`。

### 4.2 `GitHub Actions is not permitted to create or approve pull requests`

**现象**：Release 在 `changesets/action` 步骤失败，日志里版本分支已经推送到 `changeset-release/main`，但创建 PR 被拒绝。

**原因**：仓库没有开启「Allow GitHub Actions to create and approve pull requests」。

**处理（二选一）**：

- 开启该设置后重跑；
- 手动创建发布 PR：`changeset-release/main` → `main`，标题 `chore(release): 发布新版本`。
  网页直达：`https://github.com/gaopengfun/ultra-editor/compare/main...changeset-release/main?expand=1`

### 4.3 `No NPM_TOKEN found` / `ERR_PNPM_FAILED_TO_PUBLISH undefined`

**现象**：

```
No NPM_TOKEN found, but OIDC is available - using npm trusted publishing
Publishing "@ultra-editor/core" at "1.2.0"
ERR_PNPM_FAILED_TO_PUBLISH undefined
```

**原因**：仓库 secret `NPM_TOKEN` 未配置（或为空），changesets 回退到 OIDC，而当前发布命令走 pnpm，未完成 OIDC 认证。

**处理**：按 2.1 / 2.2 配置 npm token 与仓库 secret，然后重跑 Release。不需要改 workflow。

### 4.4 `Received 404 for npm info "@ultra-editor/..."`

首次发布时正常：npm 上还没有这个包。只要后面的 publish 成功即可。

### 4.5 发布被 npm 拒绝（权限 / scope）

- `E404 Not Found` 或权限错误：确认 `@ultra-editor` 组织存在、账号是成员且有写权限，token 的 scope 覆盖该组织。
- `cannot publish over the previously published versions`：该版本已存在。npm **不允许覆盖已发布版本**，需要提升版本号（新的 patch）重新走流程。

### 4.6 只成功了一个包

两个包是 fixed 组，通常一起发布。若 `core` 成功、`vue` 失败，重跑 Release 时 changesets 会检查 npm 上已有的版本，跳过已发布的包，只补发失败的包。

## 5. 重跑发布

修复配置后，在失败的 Release 运行页点 **Re-run failed jobs**：

```
https://github.com/gaopengfun/ultra-editor/actions/runs/<run-id>
```

前提是 `main` 上已没有待发布 changeset（发布 PR 已合并）；否则重跑会再次进入「开发布 PR」模式。

## 6. 回滚

- **不要 force push `main`**，也不要在 `main` 上直接提交；回滚走 revert PR。
- npm 的 `unpublish` 限制很多（24 小时内、无依赖等），一般优先用：

  ```bash
  npm deprecate @ultra-editor/core@1.2.0 "原因"
  ```

- 需要发修复版本时，正常走 changeset → PR → 发布 PR 流程。

## 7. 发布前检查清单

- [ ] 功能 PR 带 changeset，类型（patch/minor/major）与变更相符
- [ ] `pnpm verify` 本地通过
- [ ] CI `verify` 通过
- [ ] 发布 PR 的版本号、CHANGELOG 正确
- [ ] 仓库 secret `NPM_TOKEN` 未过期
- [ ] 合并发布 PR 后，`npm view` 两个包版本一致
