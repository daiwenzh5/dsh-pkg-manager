# Changelog

版本号规则：只推进末级（`0.0.1 → 0.0.2 → …`）。升 `0.x.0` / `x.0.0` 必须由维护者主动提出。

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
