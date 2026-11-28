# Changelog

版本号规则：只推进末级（`0.0.1 → 0.0.2 → …`）。升 `0.x.0` / `x.0.0` 必须由维护者主动提出。

## 0.0.7

交互收拾：拖拽排序、图标按钮、GitHub 源不再需要「用这个」。

改动：
- 镜像源与加速源都改成**拖拽排序**：按住行拖到目标位置即可，拖动中源行半透明、目标行顶部有高亮线；原来那一对 `↑` `↓` 文字按钮删掉
- 每个源上的按钮改成**图标按钮**（自带内联 SVG，不依赖宿主的 primitives 包）：闪电=单源测速、垃圾桶=删除；`aria-label` 与 `title` 都带上源名，键盘/读屏可用
- GitHub 加速源去掉「正在使用」徽标与「用这个」按钮：**排在最前的启用源就是默认**，顺序即优先级，拖一下就能换
- `lib/github.js` 的 `activePrefix()` 不再参考 `github.active`，只取第一个启用源（`index.js` 里 `firstEnabledGithubPrefix()` 做同样的计算，返回给面板的 `effectivePrefix` 与 dispatch 实际注入的前缀永远一致）
- 拖拽重排在 drop 时优先读 `dataTransfer`，不依赖 React state 是否已同步，避免快速拖放丢事件

实测：
- 面板镜像源 tab：4 行均可拖，拖第 2 行到第 1 位后顺序变成 `npm 官方源 / npmmirror 淘宝源 / …` 并提示「已调整镜像源顺序」，再拖回去复原
- GitHub tab：无「正在使用」「用这个」，只剩删除图标；卡片头显示 `本次生效: https://ghfast.top/`（第一项）
- `scripts/github-scope-check.mjs` 加到 19 项，新增「activePrefix 忽略旧版 active」断言

## 0.0.6

安装时按 `priority` 挑包管理器，让「优先用 nub」真正生效。

问题：宿主插件安装器写死了喊 `pnpm`（`pnpm add` / `pnpm view`），而分发器以前是「调用方点名谁就用谁，`priority` 只作兜底」。所以哪怕 nub 排第一、接管也开了，装插件时跑的仍然是 pnpm。

新增：
- `bin/dispatch.js` 的 `chooseInstallManager(config, requested)`：`intercept.preferManager`（默认 `true`）为真时，按 `priority`（默认 `nub > bun > pnpm > yarn > npm`）挑第一个「启用 + 有安装模板」的；挑不到才退回调用方点名的那个。`pickInstallManager()` 只对**安装类**命令生效（`add` / `install` / `i` / `ci` / `a`），`view` / `run` 这类一律原样透传
- `lib/runner.js` 导出 `hasInstallTemplate(id)`，用来判断某个管理器是否真的会装包（而不是只看它在不在）
- 面板拦截分区新增「安装时按优先级挑包管理器」开关；`intercept.set` 改成只改传进来的字段（原来面板点一个开关会把另外两个重置成 `false`）
- `scripts/prefer-manager-check.mjs`：9 项断言（点名 pnpm/npm/bun 都选 nub、关开关选回 pnpm、nub→bun→pnpm→yarn 逐级回退、改 `priority` 顺序生效、没有安装模板的 id 被跳过）

实测：
- shim `pnpm.cmd add is-odd` → 日志「按优先级用 nub 执行安装（调用方请求的是 pnpm）」，`nub add is-odd` 走 npmmirror **695ms** 成功，生成 `node_modules` + `nub.lock`
- `preferManager=false` 时同一命令仍是 pnpm 自己执行（`Done in 145ms using pnpm v12.23.0`）
- 真实面板：拦截分区出现新行，开关默认开启，三个开关状态正确（接管关 / 按优先级开 / 终端 shim 关）

已知边界：
- 换管理器会换锁文件：在 pnpm 工作区里改用 nub 安装会生成 `nub.lock`、不会写进 `pnpm-lock.yaml`。dispatch 会打一行提醒，要严格保持 pnpm 锁文件就在面板里关掉该开关
- 宿主插件页点「安装」之前，它自己的 git 连接检查（`githubConnectionTimeoutMs` 5 秒）由宿主直接跑，不经过本插件的 shim

## 0.0.5

GitHub 仓库安装加速（默认开启，可关），并修掉「添加插件」弹窗的安装源与实际情况不一致。

新增：
- `lib/github.js`：改写 GitHub 请求只对**本插件派出去的那一次调用**生效 —— 用 git 2.31+ 的环境变量配置（`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`）注入 `url.<镜像>https://github.com/.insteadOf = https://github.com/`，不写 `~/.gitconfig`、不改任何文件、不影响你自己的 `git push`
- 三个预置镜像（实测可用）：`ghfast.top` / `gh-proxy.com` / `ghproxy.net`；`hub.gitmirror.com`、`ghp.ci` 实测不通故不预置
- 测速用 `git ls-remote --exit-code -- <镜像><探针仓库> HEAD`（**不用 HTTP HEAD**：实测有两个镜像 HTTP 通、git 不通，用 HTTP 会选错）
- `bin/dispatch.js` 只在这次装的是 git 地址（`github:` / `git+https` / `git@` / `https://…`）时才注入，npm 包名一律不受影响；关闭加速即不注入
- 旧版本写过 `~/.gitconfig` 的用户会看到「检测到遗留块并已自动清理」：`clearMirror` 保留下来只干这件事，bootstrap 与保存配置时各清一次
- Host 四个接口：`github.status`（含 `effectivePrefix` 与 `legacyBlock`）/ `github.test`（全部测速并把耗时回写配置）/ `github.set`（改开关与自动测速，顺手清遗留块）/ `github.apply`（换当前生效镜像，不写文件）
- `effectivePrefix`：手动用过的镜像优先，否则取启用列表里排第一的；`github.enabled` 默认 `true`

界面：新增「GitHub 加速」tab —— 启用开关（徽标写「安装时使用 <前缀>」）、自动检测连接速度开关、加速源列表（顺序即回退顺序，可上移/下移/设为当前/删除/添加），说明文字明确写出「不写 ~/.gitconfig、不影响你自己的推送」以及覆盖边界。

修复：
- **`--registry` 不再被吞掉**：`bin/dispatch.js` 的分参以前把 `--registry` 直接丢弃，「添加插件」弹窗里选「默认安装源 registry.npmjs.org」实际仍先试 npmmirror。现在显式指定的源排到回退链最前（其余仍按配置顺序回退）
- 接管插件安装时，把安装器的 `registry` / `fallbackRegistries` 同步成本插件的镜像顺序；关闭接管时只清理确实由我们写进去的值
- `bin/dispatch.js` 增加入口守卫：被测试 `import` 时不再执行主流程，`partition` / `registriesFor` 可单测

验证（本机）：
- `node scripts/github-scope-check.mjs --net` 18 项断言全过（env 注入键值正确、不挤掉调用方已有配置、注入时 git 能读到而**不注入时读不到**、`origin` 与 `--push` 仍是直连 github、只有 git 地址才注入、`activePrefix` 四种情形、镜像 ls-remote 2121ms 可用）
- `node scripts/github-check.mjs` 全过（该脚本现在守的是「清理旧遗留块」这条路径：块幂等、只替换、clear 完全还原、外来 insteadOf 识别）
- `scripts/github-check.mjs --net`：`ghfast 1795ms` / `ghproxy 5006ms` / `ghproxynet 12804ms`
- 面板：测速 19967ms（三源串行）、`github.set {autoTest:true}` 15200ms 后 `chosenBy=speed` 选中最快源、`github.apply {mirrorId:'ghproxy'}` 1562ms 生效
- `node scripts/registry-override-check.mjs` 8 项断言全过；端到端 `npm install is-number --registry https://registry.npmjs.org/` 走 shim 分发器，stderr 显示「调用方指定 https://registry.npmjs.org/ 成功（1648ms）」，没有退回 npmmirror

已知限制：`lib/*.js` 的改动在宿主「禁用→启用」重载后不生效（ESM 模块缓存，连 `?v=` 查询串都挡不住），必须重启 DSH；入口 `index.js` 的改动重载即生效。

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
