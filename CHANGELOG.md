# Changelog

版本号规则：只推进末级（`0.0.1 → 0.0.2 → …`）。升 `0.x.0` / `x.0.0` 必须由维护者主动提出。

## 0.0.4

修 shim 在中文路径机器上的两个硬故障 —— 开着「接管插件安装」时，插件页会报「无法获取插件信息」。

修复：
- `.ps1` shim 内容完全错误：生成时把 `.cmd` 的模板直接塞进 `.ps1`（`@echo off` / `setlocal` / `%*` / `exit /b`），Windows PowerShell 5.1 解析即 `Unexpected token ... in expression or statement`。改为真正的 PowerShell 模板：`$ErrorActionPreference = 'Stop'` → `& "<node>" "<launcher>" <id> @args` → `exit $LASTEXITCODE`
- 中文目录被读成乱码：`cmd.exe` 按系统代码页（中文 Windows 是 936）解析 `.cmd`、Windows PowerShell 5.1 按 ANSI 解析 `.ps1`，而我们写进去的是 UTF-8 路径，于是 `个人` 变成 `涓汉`，node 报 `Cannot find module 'C:\...\涓汉\dsh-pkg-manager\bin\dispatch.js'`，插件安装器拿不到版本信息，插件页显示「无法获取插件信息」
- 修法：**壳子里不出现任何非 ASCII 路径**。`.cmd` / `.ps1` 只写 `node 路径 + launch.mjs + 管理器 id`（都是 ASCII），真实 `dispatch.js` 路径写进 `dispatch-target.json`，由 `launch.mjs` 用 Node 以 UTF-8 读出来再 `import` —— JSON 不经过 cmd / PowerShell 的编码转换
- `writeShims` 前置校验：shim 目录或 node 路径含非 ASCII 字符时直接返回错误，不再默默写出一个必然坏掉的壳子
- 新增 `scripts/shim-check.mjs`：重新生成后分别用 `cmd.exe` 与 `powershell.exe`（5.1）跑 `--version` 与 `view chalk version`，并验证 `view --json` 输出仍是干净 JSON

验证（本机）：`cmd /c pnpm.cmd --version` → 12.23.0、`view chalk version` → 6.0.1；`powershell -File pnpm.ps1` 同样两值；`view chalk --json` 能被 `ConvertFrom-Json` 解析（version 6.0.1）；插件页刷新后不再出现「无法获取插件信息」。

## 0.0.3

包管理器行改成「右侧版本徽标 + 行尾升级控件」，并提供版本查询与一键升级。

新增：
- `lib/latest.js`：`parseVersion` / `compareVersions`（预发布排在正式版之前）/ `fetchLatestVersion`（按镜像源顺序问 `<registry>/<package>/latest`，第一个答上来的就用）/ `checkLatest`（比对本地 `--version` 与最新版本，给出 `outdated` / `upgradable`）
- Host 三个接口：`manager.latest`（单个）、`manager.latestAll({refresh})`（全部，5 分钟快照）、`manager.upgrade`（跑内置升级命令，之后强制重探并清空探测/统计/版本快照）
- 每个包管理器新增两项配置：`versionSource.package`（去 npm 镜像源查哪个包）与 `upgrade.command` / `upgrade.note`

界面：
- 「已安装 · 版本号」徽标从名称右侧挪到行尾，替代原来的「已就绪」按钮
- 行尾控件按状态显示：未安装 →「下载安装」；已装未检测 →「检测升级」；检测中 →「检测中…」；最新 →「已是最新」；可升级且有内置命令 →「升级到 x.y.z」主按钮；可升级但没内置命令 → 灰字「可升 x.y.z」（附升级方式提示）；没有版本源 → 灰字「无版本源」
- 卡片头加「检测升级」，一次查完五个，结果用一条 notice 汇总

真机验证（DSH 0.2.2-rc.5，desktop profile）：
- 检测：五个一起查，`bun 1.4.5` / `pnpm 12.23.0` / `yarn 4.19.0` 显示「已是最新」，`npm 11.20.0 → 12.2.3` 显示「升级到 12.2.3」，`nub` 显示「无版本源」，notice「检测完成：npm → 12.2.3 可升级」
- 升级：点按钮实跑 `npm install -g npm@latest`，34s 完成，行尾徽标立刻变「已安装 · 12.2.3」+「已是最新」，notice「已升级：npm install -g npm@latest（34s）」

刻意不做版本检测的对象：
- **nub**：npm 上的 `nub` 是另一个库（`Uniqueness functions`，homepage `github.com/substack/node-nub`），版本号与本机 0.9.6 毫无关系，拿它比会一直误报「可升级」，因此 `versionSource` 设 `null`
- **yarn**：本机是 Yarn 4（`4.19.0`），npm 上的 `yarn` 只到 `1.22.22` 不能用，改查分发包 `@yarnpkg/cli-dist`；升级由 corepack 管，只给提示不自动跑

修复：
- 没有版本源的条目曾被判成「检测失败」（`error: 没有可用的版本来源`），改为 `skipped: true` 语义，面板显示灰字「无版本源」
- `?.` 修正：`manager.versionSource?.package` 为空即短路，不发网络请求

## 0.0.2

在真实 DSH（0.2.2-rc.5，desktop profile）里从安装到交互全流程跑通，修掉五个会在真机上冒出来的问题。

修复：
- `export const inject` 由 `{ required, optional }` 改为 `['connection']`：对象形式会被宿主当作服务名逐键遍历，插件永远 `pending (waiting for services: required, optional)`，装上了也不激活
- client 半边改用 `ctx.get('styles')` 拿样式服务，取不到时退回自插 `<style data-dsh-pkg-manager>` 并在 cleanup 移除；原写法直接引用 `styles` 会 `ReferenceError` 让整个 apply 崩掉、设置页不出现
- `configEditor.entries()` 返回的是 cordis fiber 条目，**没有 `name` 字段**，接管插件安装器改为按 id（`include:plugin-manager` 等）匹配，再退回 name 兜底
- yarn 4 没有 `cache dir`（`Unsupported option name ("dir")`），缓存目录查询改用 `config get cacheFolder`
- 缓存统计提速：`dirSize` 改成「逐层 readdir 收集路径 + 并发 stat 拿体积」（原来是逐文件串行 `await stat`），`cacheStatsAll` 五个包管理器并行；本机实测 3.4s 完成，结果与 `Get-ChildItem -Recurse` 逐字节一致
- 缓存统计默认超时 4s → 10s → 20s，并在面板显示「统计超时·不完整」徽标（超时会明确标出来，不再静默给出偏小的数字）
- 开关可视化：关闭态滑块的圆点改用 `--dsw-alias-label-secondary`（原来用 `--dsw-alias-bg-base`，在深色主题下底色和圆点几乎同色，看不出开关是开是关）；轨道改成 `--dsw-alias-bg-layer-3` + `--dsw-alias-border-l3` 描边，关闭态能看出是个开关而不是一个游离的圆点
- 缓存统计加两处缓存：探测结果缓存 60s（一轮探测要跑 5 次 `--version`，本机 1.6~4s），统计结果缓存 5 分钟。切回「缓存」页直接用上次结果，只有点「重新统计」或清理过缓存才重算（`cache.stats` 返回 `cached` / `cachedAgeMs`）
- `cache.stats` 返回 `timing`（`detectMs` / `statsMs` / `totalMs`），面板与排查都能看到时间花在哪
- 更新：`index.js` 的子模块改成带版本串的动态 import —— **宿主重载插件只重新执行入口模块，相对导入的 `./lib/*.js` 会命中 ESM 模块缓存**，改 lib 里的代码重载后不生效（曾因此白查一轮：新统计逻辑 bench 3.4s，页面里仍 13.3s）。现在每次加载都带 `?v=<timestamp>`，改完禁用→启用即生效，不用重启 DSH
  - **0.0.3 实测修正**：`?v=` 这个办法在 DSH 0.2.2-rc.5 上**并不成立** —— 改 `lib/latest.js` 的 `skipped` 分支后禁用→启用，`manager.latest` 返回的仍是旧逻辑（`error: 没有可用的版本来源`）；把同一个判断搬到入口 `index.js` 后立刻生效。结论：**入口模块改动重载即生效，`lib/*` 改动仍需重启 DSH**，写逻辑时把「必须立刻验证」的部分放在入口
- 修复 `detectCached` 里误用 `createHandlers` 闭包内的 `env`（模块作用域没有它，`ReferenceError: env is not defined` 会让 `detect` / `cache.stats` 全挂），改用 `process.env`

其他：
- 端到端验证记录：`config.get` / `detect`（五项全部 found）/ `registry.testAll`（4/4 可用）/ `cache.stats`（合计 3.8GB）/ `intercept.set`（`pnpmCommand` 写入 profile `cordis.patch.yml`）/ shim `--version`、`view` 透传
- 移除临时诊断接口与 `window.__pkgManagerClientBoot` 调试标记

## 0.0.1

首个可用版本。

- 五个包管理器内置：nub / bun / pnpm / yarn / npm，默认优先级 `nub > bun > pnpm > yarn > npm`
- 真实 PATH 探测 + `--version`，面板显示版本与路径，缺失项可一键下载安装
- 多镜像源：增删、启停、排序、单源/全量测速
- 失败回退：按 `order` 逐个尝试，可整体关闭，可限制最大尝试次数；只对「换源可能救回来」的失败继续
- 缓存：定位各管理器缓存目录、带超时的体积统计、清理（优先用管理器自带命令）
- 拦截：生成终端 shim（`.cmd` / `.ps1` → `bin/dispatch.js`）；接管 `@deepseek-ai/dsh-plugin-manager` 的 `pnpmCommand`，可还原
- 设置页 `设置 → 插件 → 包管理器`，四分区
- 自检：`scripts/smoke.mjs`、`scripts/fallback-demo.mjs`

已知限制：终端 shim 目前需要手动把 `$DSH_HOME/pkg-manager/shim` 加入 PATH；宿主未提供子进程环境变量的稳定写入点。
