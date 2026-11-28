# dsh-pkg-manager

DeepSeek Harness 的**包管理器中枢**：把本机的 `nub` / `bun` / `pnpm` / `yarn` / `npm` 收在一处管理，可配置多个镜像源、按顺序自动回退，并能接管 DSH「安装插件」按钮背后的命令。

## 它解决什么

- 装插件 / 装依赖时只想用内网源，但源偶尔抽风 —— 现在可以配一串源，失败自动换下一个。
- 机器上同时有 nub、bun、pnpm、yarn、npm，每个的缓存目录和清理命令都不一样 —— 现在一个页面看全、一键清。
- DSH 自带的插件安装器只会调 `pnpm`，不认 bun/nub —— 现在可以把它的 `pnpmCommand` 接管到本插件的分发器上，安装动作就能享受同样的多源回退。

## 安装

在 DSH 里：

```
plugin_manager(action: "install_bundle", target: "<本包绝对路径或 npm 包名>")
```

装好后打开 **设置 → 插件 → 包管理器**。

## 界面

四个分区：

| 分区 | 能做什么 |
| --- | --- |
| 包管理器 | 看每个管理器的启停、版本、真实路径；点「下载安装」按内置安装命令装缺失的（nub 需自行安装）；行尾「检测升级」查最新版本，能升的显示「升级到 x.y.z」 |
| 镜像源 | 增删镜像源、启停、↑↓ 排序、单个/全部测速；开关「失败后自动切换」并限制最多尝试数 |
| 缓存 | 统计各管理器缓存目录与占用（带超时保护，超时标「不完整」），逐个清理 |
| 拦截 | 接管「安装插件」按钮背后的命令；生成终端 shim；看最近拦截日志 |

## 工作原理

**探测**：在真实 `PATH` 里按 `id` 找可执行文件（Windows 依次试 `.exe` / `.cmd` / `.bat` / `.ps1` / `.com`），找到后问一句 `--version`。每次都重新探测，不缓存过期结论。

**回退**：镜像源按 `order` 升序，逐个执行 `add <包> --registry=<源>`，同时注入 `npm_config_registry` 环境变量。只有「换源可能救回来」的失败才继续换源（超时、DNS、TLS、5xx、`fetch failed` 等）；参数错误、包不存在这类直接终止，不做无用重试。`fallback.enabled=false` 时只用第一个启用源。

**拦截（两条独立通道）**

1. 插件安装接管 —— 用 `configEditor.edit()` 把 `@deepseek-ai/dsh-plugin-manager` 的 `pnpmCommand` 改成 shim 路径；关闭时还原成 `pnpm`。
2. 终端 shim —— 在 `$DSH_HOME/pkg-manager/shim/` 生成 `pnpm.cmd`、`npm.cmd` 等壳子，转发到 `bin/dispatch.js`。**目前只生成文件并在面板显示路径，需要你把该目录加到 PATH**；子进程环境变量由宿主管理，插件没有稳定的写入点（见 roadmap）。

**分发器**（`bin/dispatch.js`）：`dispatch.js <管理器 id> <用户原本的命令...>`

- `add` / `install` / `i` / `ci` → 走多源回退
- `view` / `info` / `outdated` / `list` / `why` → 原样透传（stdout 保持干净，插件安装器要解析 JSON）
- 其他（`run` / `build` / `exec` / `dlx` …）→ 原样透传
- 未知的管理器 id → 退出码 64，绝不悄悄换一个别的管理器去装东西

**升级检测**：把「这个包管理器自己在 npm 上发的包」当成最新版本来源，按镜像源顺序问 `<registry>/<package>/latest`，第一个答上来的就用，再和本地 `--version` 比。比不过的语义说清楚：npm 上的 `nub` 是另一个库（版本号与本机 0.9.6 无关），所以 nub 标「无版本源」而不是误报可升级；Yarn 4 查的是分发包 `@yarnpkg/cli-dist`，升级交给 corepack，面板只给提示。有内置升级命令的直接给按钮（`npm install -g npm@latest` 等）。

## 配置存储

`$DSH_HOME/pkg-manager/config.json`（原子写，先写 `.tmp` 再 rename）。读入时对默认值做归一化：字段缺失、旧版本残留、脏数据都退化为可用状态。默认优先级 `nub > bun > pnpm > yarn > npm`——本地都存在时取靠前的那个。

```jsonc
{
  "version": 1,
  "priority": ["nub", "bun", "pnpm", "yarn", "npm"],
  "managers": [{ "id": "pnpm", "command": "pnpm", "enabled": true,
                 "cacheQuery": ["store", "path"], "cacheClean": ["store", "prune"],
                 "install": { "command": "npm i -g pnpm", "note": "…" },
                 "versionSource": { "package": "pnpm" },
                 "upgrade": { "command": ["pnpm", "self-update"], "note": "pnpm self-update" } }],
  "registries": [{ "id": "npmmirror", "name": "npmmirror 淘宝源",
                   "url": "https://registry.npmmirror.com/", "enabled": true, "order": 10 }],
  "fallback": { "enabled": true, "maxAttempts": 0, "perAttemptTimeoutMs": 180000 },
  "intercept": { "pluginManager": false, "pathShim": false },
  "cache": { "statsTimeoutMs": 20000 }
}
```

## 目录结构

```
index.js            Host 半边：HTTP 路由 /api/pkg-manager + 各方法
client.js           Client 半边：设置页（window.__ModuleLoader__.load）
bin/dispatch.js     shim 背后的分发器（未知 id 拒绝、安装走回退、查询透传）
lib/config.js       默认表、归一化、原子读写
lib/detect.js       真实 PATH 探测 + --version
lib/exec.js         子进程执行（Windows 走 shell:true，参数安全校验）
lib/cache.js        缓存目录定位、目录体积统计（带 deadline）、清理
lib/runner.js       多镜像源回退执行器、命令模板
lib/intercept.js    shim 生成 + 插件安装器 Config 接管
scripts/smoke.mjs          不依赖 DSH 的冒烟测试
scripts/fallback-demo.mjs  回退演示（临时把坏源排最前，跑完自动还原）
```

## 开发

```bash
node scripts/smoke.mjs          # 配置、探测、命令拼装、缓存统计
node scripts/fallback-demo.mjs  # 多源回退：坏源失败 → 下一个源成功
```

版本规则：**只推进末级版本号**（`0.0.1 → 0.0.2 → …`）。升到 `0.x.0` / `x.0.0` 必须由维护者主动提出，不做自动大版本跳跃。

## 开发清单（TodoList）

> 约定：完成的条目不删除，勾选并保留；废弃条目保留并注明「已废弃 + 原因」。

### 已完成

- [x] 0.0.1 插件骨架：`package.json` / `cordis.patch.yml` / `icon.svg` / `locale/*.json`
- [x] 0.0.1 配置层：默认表（5 个包管理器 + 4 个镜像源）、归一化、原子写、串行写队列
- [x] 0.0.1 探测层：真实 PATH 查找（Windows 五种扩展名）、`--version`、按优先级选首选
- [x] 0.0.1 执行层：子进程封装（Windows 走 `shell:true`，参数安全校验，64KB 输出截断，超时强杀）
- [x] 0.0.1 镜像源回退：按 `order` 顺序尝试、可关闭、`maxAttempts` 限制、只对可恢复失败换源
- [x] 0.0.1 缓存：目录定位（问包管理器自己）、带 deadline 的体积统计、清理（优先内置命令）
- [x] 0.0.1 拦截：shim 生成（`.cmd` / `.ps1`）、`bin/dispatch.js` 分发器
- [x] 0.0.1 拦截：接管 `@deepseek-ai/dsh-plugin-manager` 的 `pnpmCommand`（可还原）
- [x] 0.0.1 界面：`settings.plugins.tab` 设置页，四分区（包管理器 / 镜像源 / 缓存 / 拦截）
- [x] 0.0.1 测试：`scripts/smoke.mjs`（配置归一化、5 个管理器真实探测、命令拼装、npm 缓存统计 355MB）
- [x] 0.0.1 测试：`scripts/fallback-demo.mjs`（坏源 5822ms 失败 → npmmirror 1211ms 成功）
- [x] 0.0.2 真实 DSH 环境验证：装进 desktop profile（`include:dsh-pkg-manager`），页面内 `fetch('/api/pkg-manager', {method:'config.get'})` 返回 200，默认值与五项探测结果正确
- [x] 0.0.2 修复 `export const inject` 写法：对象形式 `{required, optional}` 会被当作服务名逐键遍历导致插件永远 pending，改成 `['connection']`
- [x] 0.0.2 修复 client 崩溃：`styles` 不在 factory 作用域（`ReferenceError: styles is not defined`），改为 `ctx.get('styles')`，取不到时自己插 `<style>` 并在 cleanup 里移除
- [x] 0.0.2 修复插件安装器条目识别：`configEditor.entries()` 返回的是 cordis fiber（**没有 `name` 字段**），改按 id（`include:plugin-manager` 等）匹配，再退回 name
- [x] 0.0.2 修复 yarn 缓存定位：yarn 4 没有 `cache dir`（`Unsupported option name ("dir")`），改用 `config get cacheFolder`
- [x] 0.0.2 缓存统计提速：逐层 readdir + 并发 stat（原来逐文件串行 `await stat`），五个包管理器并行统计；本机 3.4s 完成，结果与 `Get-ChildItem -Recurse` 一致
- [x] 0.0.2 缓存统计超时 4s → 20s，超时会在面板标「统计超时·不完整」
- [x] 0.0.2 修复开关不可辨：关闭态圆点改用 `--dsw-alias-label-secondary`（原来与底色几乎同色）
- [x] 0.0.2 接管实测：`pnpmCommand` 被写进 `cordis.patch.yml`，shim 跑 `--version` / `view` 与真实 pnpm 一致，`--json` 输出无污染
- [x] 0.0.2 模块热重载：`index.js` 对 `./lib/*.js` 改成带 `?v=<timestamp>` 的动态 import —— 宿主重载插件只重跑入口模块，相对导入会被 ESM 模块缓存挡住，改 lib 代码原本必须重启 DSH 才生效
- [x] 0.0.2 缓存统计加两级缓存：探测结果 60s、统计结果 5 分钟，切回「缓存」页零等待，只有「重新统计」/清理后才重算
- [x] 0.0.2 `cache.stats` 增加 `timing`（探测 / 统计 / 合计耗时），排查慢在哪一眼可见
- [x] 0.0.2 修复 `env is not defined`：模块级函数拿不到 `createHandlers` 闭包里的 `env`，改用 `process.env`
- [x] 0.0.2 开关可视化补全：轨道改用 `--dsw-alias-bg-layer-3` 并加 `--dsw-alias-border-l3` 描边，关闭态能看出是开关
- [x] 0.0.3 版本查询：`lib/latest.js` 走镜像源问 `<package>/latest`，按 `compareVersions` 判 `outdated`；`scripts/latest-check.mjs` 可命令行复核（本机 npm 11.20.0 → 12.2.3 有升级，其余三个最新，nub 无版本源）
- [x] 0.0.3 升级检测接口：`manager.latest` / `manager.latestAll({refresh})`（5 分钟快照）/ `manager.upgrade`（内置命令，升级后强制重探并清空三份快照）
- [x] 0.0.3 配置新增 `versionSource.package` 与 `upgrade.command` / `upgrade.note`：nub 无版本源（npm 上的 `nub` 是另一个库），yarn 查 `@yarnpkg/cli-dist` 并提示 corepack 升级
- [x] 0.0.3 界面：「已安装 · 版本号」徽标移到行尾替代「已就绪」，行尾按状态显示 检测升级 / 检测中… / 已是最新 / 升级到 x.y.z / 可升 x.y.z / 无版本源；卡片头加「检测升级」批量查询
- [x] 0.0.3 修复：没有版本源的条目不判「检测失败」，改 `skipped` 语义显示灰字「无版本源」
- [x] 0.0.3 纠正 0.0.2 的结论：`?v=<timestamp>` 动态 import 在 DSH 0.2.2-rc.5 上仍被模块缓存挡住（改 `lib/latest.js` 后重载返回旧逻辑，搬进入口 `index.js` 立刻生效）。现状：**入口改动重载生效，`lib/*` 改动要重启 DSH**
- [x] 0.0.4 修复 `.ps1` shim 模板错误：原来把 `.cmd` 的内容原样塞进 `.ps1`（`@echo off`/`%*`/`exit /b`），Windows PowerShell 5.1 直接报 `Unexpected token`；改成真正的 PowerShell 模板
- [x] 0.0.4 修复中文路径乱码：`cmd.exe` 按代码页 936、PowerShell 5.1 按 ANSI 读 shim 文件，UTF-8 的中文目录被读成 `涓汉`，node 报 `Cannot find module ...\涓汉\...\bin\dispatch.js`，插件页显示「无法获取插件信息」。改为壳子只含 ASCII + `dispatch-target.json` 存真实路径 + `launch.mjs` 用 UTF-8 读出
- [x] 0.0.4 `scripts/shim-check.mjs`：重新生成后分别用 `cmd.exe` 与 `powershell.exe` 验 `--version` / `view chalk version` / `view --json` 干净度

### 待办

- [ ] 终端 PATH shim 自动注入：现在只生成壳子并要求手动加 PATH。宿主没有给插件稳定的子进程环境写入点（`subprocess.terminalEnvironment()` 只读），需要先确认是否有事件钩子可以改 agent 终端的 env
- [ ] 面板内新增/编辑自定义包管理器（现在只能改 `config.json`）
- [ ] 安装过程实时流式输出（现在等进程结束一次性回显，长安装看起来像卡住）
- [ ] 安装串行化：同一 profile 内两个安装并发时加锁
- [ ] 把界面文案抽到 `locale/*.json`（现在中文硬编码在 `client.js`）
- [ ] 发布到 npm 并在 DSH 插件市场登记
- [ ] client bundle 热更新：浏览器只在启动时列装 `client.js?rev=…`，改了界面必须手动刷新页面才生效（宿主未提供 client 热替换钩子）
- [x] 0.0.3 `manager.upgrade` 真机验证：面板点「升级到 12.2.3」，34s 跑完，npm 11.20.0 → 12.2.3，行尾随即变「已是最新」，notice 显示「已升级：npm install -g npm@latest（34s）」
- [ ] 版本检测只在「包管理器自己在 npm 上发过包」时可用，nub 这类没有就显示「无版本源」；若将来有官方 API 再补

### 已废弃

（暂无。条目废弃时保留在此并写明原因与替代方案。）
