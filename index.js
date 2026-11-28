// dsh-pkg-manager · Host 半边
//
// 职责：所有「碰机器」的事都在这边做 —— 探测本地包管理器、跑安装/清理、统计缓存、
// 改写插件安装器的 pnpmCommand、生成 shim。Client 半边只通过一条 HTTP 路由调进来。
import { readFile } from 'node:fs/promises'
import path from 'node:path'

// 为什么要动态 import 带版本串：
// DSH 重载插件（禁用→启用）只会重新执行本入口模块，本文件里的相对导入（./lib/*.js）
// 会命中 ESM 模块缓存 —— 改了 lib 里的代码，重载插件看不到变化，必须重启整个 DSH。
// 给子模块的 URL 加一个随每次加载变化的查询串，重载后就是新代码，省掉一次重启。
const MODULE_REV = String(Date.now())
const lib = (file) => import(`./lib/${file}.js?v=${MODULE_REV}`)

const [{ configDir, loadConfig, saveConfig, normalizeConfig }, { detectAll, platformInfo }, { cacheStatsAll, cleanCache, formatBytes }, { runWithFallback, orderedRegistries, buildInstallArgv }, { runShell, runCapture }, interceptLib, latestLib, githubLib] =
  await Promise.all([
    lib('config'),
    lib('detect'),
    lib('cache'),
    lib('runner'),
    lib('exec'),
    lib('intercept'),
    lib('latest'),
    lib('github'),
  ])

const {
  applyPluginManagerIntercept,
  readPluginManagerPnpmCommand,
  resolveNodeForShim,
  shimDir,
  writeShims,
} = interceptLib

const { checkLatest } = latestLib

const { applyMirror, clearMirror, githubStatus, testMirrors } = githubLib

/**
 * 为什么「读/写插件安装器的安装源」写在本入口模块里、而不是 lib/intercept.js：
 * 宿主重载插件只会重新执行入口模块，lib/*.js 会命中 ESM 模块缓存（实测连 ?v= 查询串都挡不住），
 * 放在 lib 里的改动必须重启整个 DSH 才生效。这两件事要在「改完就重载」的节奏里可用，只能放这里。
 */
function configEditorOf(ctx) {
  try {
    return ctx.get('configEditor') ?? null
  } catch {
    return null
  }
}

/** Loader 的 fiber 条目没有 name 字段，只能按 id 认插件安装器。 */
function pluginManagerEntryOf(editor) {
  const entries = editor.entries()
  for (const id of ['include:plugin-manager', 'plugin-manager']) {
    const hit = entries.find((entry) => entry?.id === id)
    if (hit) return hit
  }
  return entries.find((entry) => typeof entry?.id === 'string' && entry.id.endsWith(':plugin-manager')) ?? null
}

/** 读插件安装器当前的安装源（「添加插件」弹窗里那个下拉写的值）。 */
function readPluginManagerRegistries(ctx) {
  const editor = configEditorOf(ctx)
  if (!editor) return null
  const entry = pluginManagerEntryOf(editor)
  if (!entry) return null
  const layers = editor.configuration().find((item) => item.entry === entry)
  const merged = { ...(layers?.inherited ?? {}), ...(layers?.override ?? {}) }
  return {
    registry: typeof merged.registry === 'string' && merged.registry !== '' ? merged.registry : null,
    fallbackRegistries: Array.isArray(merged.fallbackRegistries) ? merged.fallbackRegistries.map(String) : [],
  }
}

/**
 * 把弹窗里的安装源同步成本插件的镜像源顺序（不然后者说一套做一套）。
 * 关闭接管时只清理「确实是我们写进去的」那些键，用户自己配过的不动。
 */
async function syncPluginManagerRegistries(ctx, config, enabled) {
  const editor = configEditorOf(ctx)
  if (!editor) return { ok: false, error: '当前宿主没有 configEditor 服务' }
  const entry = pluginManagerEntryOf(editor)
  if (!entry) return { ok: false, error: '没有找到插件安装器的配置条目' }

  const urls = orderedRegistries(config).map((item) => item.url)
  const current = readPluginManagerRegistries(ctx)
  const owned = new Set(urls)

  if (!enabled) {
    const touched =
      (current?.registry && owned.has(current.registry)) ||
      (current?.fallbackRegistries ?? []).some((url) => owned.has(url))
    if (!touched) return { ok: true, changed: false, registry: current?.registry ?? null }
    await editor.edit(entry, (value) => {
      const next = { ...value }
      delete next.registry
      delete next.fallbackRegistries
      return next
    })
    return { ok: true, changed: true, registry: null, fallbackRegistries: [] }
  }

  if (urls.length === 0) return { ok: false, error: '没有启用的镜像源，无法同步安装源' }
  const registry = urls[0]
  const fallbackRegistries = urls.slice(1)
  const same =
    current?.registry === registry &&
    current.fallbackRegistries.length === fallbackRegistries.length &&
    current.fallbackRegistries.every((url, index) => url === fallbackRegistries[index])
  if (same) return { ok: true, changed: false, registry, fallbackRegistries }

  await editor.edit(entry, (value) => ({ ...value, registry, fallbackRegistries }))
  return { ok: true, changed: true, registry, fallbackRegistries }
}

/**
 * 升级检测的统一入口。
 * 没有版本源的包管理器（例如 nub：npm 上的 `nub` 是另一个库、版本号毫无关系）
 * 压根不去问镜像源，直接标 skipped —— 面板显示成灰字「无版本源」，不当成检测失败。
 */
async function latestOf(manager, row, config) {
  if (!manager.versionSource?.package) {
    return {
      id: manager.id,
      name: manager.name,
      current: row?.version ?? null,
      latest: null,
      outdated: false,
      registryId: null,
      registryName: null,
      upgradable: false,
      upgradeHint: manager.upgrade?.note ?? '',
      checkedAt: new Date().toISOString(),
      skipped: true,
      reason: '没有可用的版本来源',
      error: null,
    }
  }
  return await checkLatest(manager, row, config, { timeoutMs: 8000 })
}

export const name = 'dsh-pkg-manager'
// 只强制依赖 connection（HTTP 路由挂它）。configEditor 用 ctx.get 软取：
// 写 inject: { required, optional } 的旧形状在部分版本会被当成服务名遍历，
// 表现为 “waiting for services: required, optional” 一直 pending。
export const inject = ['connection']

const ROUTE_PATH = '/api/pkg-manager'
const CACHE_SNAPSHOT_TTL_MS = 5 * 60 * 1000
const DETECT_SNAPSHOT_TTL_MS = 60 * 1000
const LATEST_SNAPSHOT_TTL_MS = 5 * 60 * 1000

/** 缓存统计的内存快照：见 cache.stats 的注释。 */
let cacheSnapshot = null

/** 升级检测结果快照（id → 结果）：切 tab 不用每次都去问镜像源。 */
let latestSnapshot = null

/**
 * 探测结果的内存快照：一轮探测要跑 5 次 `<pm> --version`（本机 1.5~4s），
 * 而缓存统计、清理都只要「可执行路径 + 缓存目录」，短时间复用即可。
 */
let detectSnapshot = null

async function detectCached(config, force = false) {
  if (!force && detectSnapshot && Date.now() - detectSnapshot.at < DETECT_SNAPSHOT_TTL_MS) {
    return detectSnapshot.value
  }
  const value = await detectAll(config, process.env)
  detectSnapshot = { at: Date.now(), value }
  return value
}

/** 探测一个镜像源是否可用：直接请求某个包的 metadata（HEAD 有的源不支持，用 GET 但只读一小段）。 */
async function testRegistry(registry, options = {}) {
  const { timeoutMs = 8000, probePackage = 'chalk' } = options
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const url = `${registry.url.replace(/\/$/, '')}/${probePackage}`
    const response = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { accept: 'application/vnd.npm.install-v1+json, application/json' },
    })
    const elapsed = Date.now() - started
    if (!response.ok) {
      return { id: registry.id, ok: false, ms: elapsed, status: response.status, error: `HTTP ${response.status}` }
    }
    const text = await response.text()
    let parsedOk = false
    try {
      const data = JSON.parse(text)
      parsedOk = typeof data === 'object' && data !== null && Boolean(data.versions || data.name)
    } catch {
      parsedOk = false
    }
    return {
      id: registry.id,
      ok: parsedOk,
      ms: elapsed,
      status: response.status,
      error: parsedOk ? null : '返回内容不是有效的 npm metadata',
    }
  } catch (error) {
    return {
      id: registry.id,
      ok: false,
      ms: Date.now() - started,
      status: null,
      error: controller.signal.aborted ? `超时（${timeoutMs}ms）` : String(error?.message ?? error),
    }
  } finally {
    clearTimeout(timer)
  }
}

async function tailLog(lines = 100) {
  try {
    const text = await readFile(path.join(configDir(), 'logs', 'dispatch.log'), 'utf8')
    const all = text.trim().split(/\r?\n/).filter(Boolean)
    return { lines: all.slice(-Math.max(1, Math.min(lines, 500))), total: all.length }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { lines: [], total: 0 }
    return { lines: [`读取日志失败：${error?.message ?? error}`], total: 0 }
  }
}

function registrySummary(config) {
  return orderedRegistries(config).map((item) => ({ id: item.id, name: item.name, url: item.url, order: item.order }))
}

/** 当前该用哪个前缀：第一个启用的源（顺序即优先级，面板里拖拽调整）。 */
function firstEnabledGithubPrefix(github) {
  if (!github || github.enabled === false) return null
  const mirrors = [...(github.mirrors ?? [])].filter((item) => item && item.enabled).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  return mirrors[0]?.prefix ?? null
}

/** 全部 Host 方法。返回值必须是 JSON 可序列化。 */
function createHandlers(ctx) {
  const env = process.env

  const githubOf = async (github) => {
    try {
      const state = await githubStatus(github, env)
      return { ...state, effectivePrefix: firstEnabledGithubPrefix(github) }
    } catch (error) {
      return { error: String(error?.message ?? error) }
    }
  }

  const snapshot = async (config) => {
    // 面板上的「重新检测」要看到最新结果，所以这里强制重探。
    const detected = await detectCached(config, true)
    let github = null
    try {
      github = await githubOf(config.github)
    } catch (error) {
      github = { error: String(error?.message ?? error) }
    }
    return {
      config,
      detected,
      platform: platformInfo(),
      registries: registrySummary(config),
      pnpmCommand: readPluginManagerPnpmCommand(ctx),
      pluginRegistries: readPluginManagerRegistries(ctx),
      github,
      shim: { dir: shimDir(), node: await resolveNodeForShim(env) },
    }
  }

  /**
   * 保存配置后的副作用，全在一个地方，免得三个入口各写一份：
   * 拦截（shim + pnpmCommand + 安装源同步）与 GitHub 加速（只清理旧版遗留的 gitconfig 块）。
   */
  const applyEffects = async (next) => {
    const effects = {}
    if (next.intercept.pluginManager) {
      effects.shim = await writeShims(next, env)
      effects.pluginManager = await applyPluginManagerIntercept(ctx, next, true, env)
      effects.pluginRegistries = await syncPluginManagerRegistries(ctx, next, true)
    } else {
      const current = readPluginManagerPnpmCommand(ctx)
      if (typeof current === 'string' && current.includes(shimDir())) {
        effects.pluginManager = await applyPluginManagerIntercept(ctx, next, false, env)
      }
      effects.pluginRegistries = await syncPluginManagerRegistries(ctx, next, false)
    }
    try {
      // GitHub 加速不再写用户 gitconfig，只在 dispatch 调 git 时用环境变量临时注入。
      // 这里只负责把旧版本留下的镜像块清掉（装过 0.0.5 之前版本的用户会有）。
      const legacy = (await githubOf(next.github)).legacyBlock
      effects.github = legacy ? await clearMirror(env) : { ok: true, removed: false, unchanged: true }
    } catch (error) {
      effects.github = { ok: false, error: String(error?.message ?? error) }
    }
    return effects
  }

  return {
    async 'config.get'() {
      const { config, existed, error } = await loadConfig()
      const data = await snapshot(config)
      return { ...data, configExisted: existed, configError: error, configPath: configDir() }
    },

    async 'config.save'(args) {
      const next = await saveConfig(normalizeConfig(args?.config))
      // 配置可能改了命令路径/优先级，探测结果和缓存快照都要作废。
      detectSnapshot = null
      cacheSnapshot = null
      // 拦截开关、镜像源顺序、GitHub 加速随保存即时生效
      const effects = await applyEffects(next)
      return { ...(await snapshot(next)), effects }
    },

    async 'detect'() {
      const { config } = await loadConfig()
      return await snapshot(config)
    },

    async 'manager.install'(args) {
      const { config } = await loadConfig()
      const manager = config.managers.find((item) => item.id === args?.id)
      if (!manager) return { ok: false, error: `没有这个包管理器：${args?.id}` }
      const command = String(args?.command ?? manager.install?.command ?? '').trim()
      if (command === '') {
        return { ok: false, error: '该包管理器没有可用的安装命令，请先在高级设置里填写', note: manager.install?.note ?? '' }
      }
      const result = await runShell(command, { env, timeoutMs: 600000 })
      // 装完立刻重新探测，面板直接看到结果
      const detected = await detectCached(config, true)
      // 版本可能变了，升级检测结果作废
      latestSnapshot = null
      return {
        ok: result.code === 0 && !result.timedOut,
        command,
        code: result.code,
        timedOut: result.timedOut,
        output: [result.stdout, result.stderr].filter(Boolean).join('\n').slice(-4000),
        error: result.code === 0 ? null : result.error ?? `退出码 ${result.code}`,
        detected,
      }
    },

    async 'manager.latest'(args) {
      const { config } = await loadConfig()
      const manager = config.managers.find((item) => item.id === args?.id)
      if (!manager) return { ok: false, error: `没有这个包管理器：${args?.id}` }
      const detected = await detectCached(config)
      const row = detected.managers.find((item) => item.id === manager.id)
      return await latestOf(manager, row, config)
    },

    async 'manager.latestAll'(args) {
      const refresh = args?.refresh === true
      if (!refresh && latestSnapshot && Date.now() - latestSnapshot.at < LATEST_SNAPSHOT_TTL_MS) {
        return { results: latestSnapshot.value, cached: true, cachedAgeMs: Date.now() - latestSnapshot.at }
      }
      const { config } = await loadConfig()
      const detected = await detectCached(config)
      const results = await Promise.all(
        config.managers.map((manager) => {
          const row = detected.managers.find((item) => item.id === manager.id)
          return latestOf(manager, row, config)
        }),
      )
      latestSnapshot = { at: Date.now(), value: results }
      return { results, cached: false }
    },

    async 'manager.upgrade'(args) {
      const { config } = await loadConfig()
      const manager = config.managers.find((item) => item.id === args?.id)
      if (!manager) return { ok: false, error: `没有这个包管理器：${args?.id}` }
      const command = Array.isArray(manager.upgrade?.command) ? manager.upgrade.command : []
      if (command.length === 0) {
        return { ok: false, error: '该包管理器没有内置升级命令', note: manager.upgrade?.note ?? '' }
      }
      const detected = await detectCached(config, true)
      const row = detected.managers.find((item) => item.id === manager.id)
      if (!row?.found) return { ok: false, error: '该包管理器未安装，先安装再升级' }
      const result = await runCapture(command, { env, timeoutMs: 600000 })
      // 升级改了全局装的东西：探测、版本检测、缓存统计的快照全部作废
      const refreshed = await detectCached(config, true)
      latestSnapshot = null
      cacheSnapshot = null
      return {
        ok: result.code === 0 && !result.timedOut,
        argv: result.argv,
        code: result.code,
        timedOut: result.timedOut,
        durationMs: result.durationMs,
        output: [result.stdout, result.stderr].filter(Boolean).join('\n').slice(-4000),
        error: result.code === 0 ? null : result.error ?? `退出码 ${result.code}`,
        detected: refreshed,
      }
    },

    async 'registry.test'(args) {
      const { config } = await loadConfig()
      const target = config.registries.find((item) => item.id === args?.id)
      if (!target) return { ok: false, error: `没有这个镜像源：${args?.id}` }
      const result = await testRegistry(target)
      return result
    },

    async 'registry.testAll'() {
      const { config } = await loadConfig()
      const results = []
      for (const registry of config.registries) results.push(await testRegistry(registry))
      return { results }
    },

    async 'cache.stats'(args) {
      // 一次完整统计要跑 5 个 --version 再加十几万个 stat（本机约 10s），
      // 所以结果留一份内存快照：面板打开先用上次结果，只有点「重新统计」才真去数。
      const refresh = args?.refresh === true
      if (!refresh && cacheSnapshot && Date.now() - cacheSnapshot.at < CACHE_SNAPSHOT_TTL_MS) {
        return { ...cacheSnapshot.value, cached: true, cachedAgeMs: Date.now() - cacheSnapshot.at }
      }
      const { config } = await loadConfig()
      const detectStarted = Date.now()
      const detected = await detectCached(config)
      const detectMs = Date.now() - detectStarted
      const statsStarted = Date.now()
      const rows = await cacheStatsAll(config, detected.managers)
      const statsMs = Date.now() - statsStarted
      const totalBytes = rows.reduce((sum, row) => sum + (row.bytes ?? 0), 0)
      const value = {
        rows,
        totalBytes,
        totalText: formatBytes(totalBytes),
        timing: { detectMs, statsMs, totalMs: detectMs + statsMs },
      }
      cacheSnapshot = { at: Date.now(), value }
      return { ...value, cached: false }
    },

    async 'cache.clean'(args) {
      const { config } = await loadConfig()
      const manager = config.managers.find((item) => item.id === args?.id)
      if (!manager) return { ok: false, error: `没有这个包管理器：${args?.id}` }
      const detected = await detectCached(config)
      const row = detected.managers.find((item) => item.id === manager.id)
      const result = await cleanCache(manager, row, { env, timeoutMs: 300000 })
      cacheSnapshot = null
      return result
    },

    async 'intercept.set'(args) {
      const { config } = await loadConfig()
      // 只改传进来的那几项：面板每次只点一个开关，没传的保持原值
      const keep = (key) => (typeof args?.[key] === 'boolean' ? args[key] : config.intercept[key])
      const next = normalizeConfig({
        ...config,
        intercept: {
          pluginManager: keep('pluginManager'),
          pathShim: keep('pathShim'),
          preferManager: keep('preferManager'),
        },
      })
      const saved = await saveConfig(next)
      const written = await writeShims(saved, env)
      const applied = await applyPluginManagerIntercept(ctx, saved, saved.intercept.pluginManager, env)
      // 「添加插件」弹窗里的安装源也要跟着走，否则界面说一套、实际先试另一套。
      const sync = await syncPluginManagerRegistries(ctx, saved, saved.intercept.pluginManager)
      return {
        ok: written.ok && applied.ok && (sync.ok !== false),
        config: saved,
        shim: written,
        pluginManagerCommand: applied.pnpmCommand ?? null,
        pluginRegistries: sync.ok === false ? null : { registry: sync.registry ?? null, fallbackRegistries: sync.fallbackRegistries ?? [] },
        registriesSync: sync,
        error: applied.error ?? sync.error ?? written.error ?? null,
      }
    },

    async 'github.status'() {
      const { config } = await loadConfig()
      return await githubOf(config.github)
    },

    /** 测速所有启用的镜像，把耗时回写到配置里（面板显示「上次 1.5s」）。 */
    async 'github.test'() {
      const { config } = await loadConfig()
      const results = await testMirrors(config.github, env)
      const byId = new Map(results.map((row) => [row.id, row]))
      const mirrors = config.github.mirrors.map((item) => {
        const hit = byId.get(item.id)
        return hit ? { ...item, lastMs: hit.durationMs, lastOk: hit.ok, lastError: hit.ok ? null : hit.error } : item
      })
      const saved = await saveConfig(
        normalizeConfig({
          ...config,
          github: { ...config.github, mirrors, lastTestedAt: new Date().toISOString() },
        }),
      )
      return { results, github: await githubOf(saved.github) }
    },

    /**
     * 存镜像列表 / 开关 / 自动测速。
     *
     * 这里**不写任何文件**：加速走的是 `dispatch` 调 git 时的环境变量注入，
     * 用户自己的 `~/.gitconfig` 与 `git push` 不受影响。
     */
    async 'github.set'(args) {
      const { config } = await loadConfig()
      const patch = {}
      if (typeof args?.enabled === 'boolean') patch.enabled = args.enabled
      if (typeof args?.autoTest === 'boolean') patch.autoTest = args.autoTest
      if (Array.isArray(args?.mirrors)) patch.mirrors = args.mirrors
      let saved = await saveConfig(normalizeConfig({ ...config, github: { ...config.github, ...patch } }))
      let outcome
      if (saved.github.enabled) {
        outcome = await applyMirror(saved.github, env)
        if (outcome.ok && outcome.prefix && outcome.prefix !== saved.github.active) {
          saved = await saveConfig(normalizeConfig({ ...saved, github: { ...saved.github, active: outcome.prefix } }))
        }
      } else {
        outcome = { ok: true, disabled: true }
        if (saved.github.active !== null) {
          saved = await saveConfig(normalizeConfig({ ...saved, github: { ...saved.github, active: null } }))
        }
      }
      const legacy = await clearMirror(env)
      return { ok: Boolean(outcome?.ok), applied: outcome, legacy, github: await githubOf(saved.github) }
    },

    /** 指定某个镜像立刻生效（面板行上的「用这个」）。 */
    async 'github.apply'(args) {
      const { config } = await loadConfig()
      const outcome = await applyMirror(config.github, env, {
        mirrorId: typeof args?.mirrorId === 'string' && args.mirrorId !== '' ? args.mirrorId : undefined,
        autoTest: args?.autoTest === true,
      })
      if (!outcome.ok) return { ...outcome, github: await githubOf(config.github) }
      const saved = await saveConfig(
        normalizeConfig({
          ...config,
          github: {
            ...config.github,
            enabled: true,
            active: outcome.prefix,
            lastTestedAt: outcome.tested ? new Date().toISOString() : config.github.lastTestedAt,
          },
        }),
      )
      return { ...outcome, github: await githubOf(saved.github) }
    },

    async 'shims.regenerate'() {
      const { config } = await loadConfig()
      const written = await writeShims(config, env)
      return written
    },

    async 'run.install'(args) {
      const { config } = await loadConfig()
      const spec = String(args?.spec ?? '').trim()
      if (spec === '') return { ok: false, error: '缺少包名' }
      const requested = String(args?.managerId ?? '').trim()
      const detected = await detectCached(config)
      // 指定了就用指定的；没指定（或指定的没装）就按优先级挑第一个「已安装且启用」的
      const explicit = config.managers.find((item) => item.id === requested && item.enabled)
      const manager =
        (explicit && detected.managers.find((row) => row.id === explicit.id)?.found ? explicit : null) ??
        config.priority
          .map((id) => config.managers.find((item) => item.id === id && item.enabled))
          .find((item) => item && detected.managers.find((row) => row.id === item.id)?.found)
      if (!manager) return { ok: false, error: '没有可用的包管理器（检查启停状态与本机安装情况）' }
      const outcome = await runWithFallback(manager, config, spec, {
        env,
        cwd: typeof args?.cwd === 'string' && args.cwd ? args.cwd : process.cwd(),
        global: Boolean(args?.global),
        extraArgs: Array.isArray(args?.extraArgs) ? args.extraArgs.map(String) : [],
      })
      return { ...outcome, manager: manager.id }
    },

    async 'command.preview'(args) {
      const { config } = await loadConfig()
      const spec = String(args?.spec ?? '<包名>')
      const managerId = String(args?.managerId ?? config.priority[0] ?? 'pnpm')
      const manager = config.managers.find((item) => item.id === managerId) ?? config.managers[0]
      const registries = orderedRegistries(config)
      return {
        manager: manager.id,
        registries: registries.map((registry) => ({
          id: registry.id,
          name: registry.name,
          url: registry.url,
          argv: buildInstallArgv(manager, spec, registry, { extraArgs: [] }),
        })),
      }
    },

    async 'logs.tail'(args) {
      return await tailLog(Number(args?.lines ?? 100))
    },

    async 'open.configDir'() {
      // 只是回路径，别在宿主里弹资源管理器（那是 Client 的事）
      return { dir: configDir() }
    },
  }
}

function routeFetch(handlers) {
  return async (request) => {
    let payload
    try {
      payload = await request.json()
    } catch {
      return Response.json({ ok: false, error: '请求体不是 JSON' }, { status: 400 })
    }
    const method = typeof payload?.method === 'string' ? payload.method : ''
    const handler = handlers[method]
    if (!handler) {
      return Response.json({ ok: false, error: `未知方法：${method || '(空)'}` }, { status: 404 })
    }
    try {
      const value = await handler(payload?.args ?? {})
      return Response.json({ ok: true, value: value === undefined ? null : value })
    } catch (error) {
      return Response.json(
        { ok: false, error: String(error?.message ?? error), stack: String(error?.stack ?? '') },
        { status: 500 },
      )
    }
  }
}

export function apply(ctx, config) {
  const handlers = createHandlers(ctx)

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: ROUTE_PATH,
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: routeFetch(handlers),
    })
    return () => {
      Promise.resolve(dispose()).catch(() => {})
    }
  }, 'pkg-manager: route')

  // 启动时补齐两侧状态：
  // ① 接管开着就补一次 shim + 改写（profile 升级后 shim 路径可能失效）
  // ② GitHub 加速只清理旧版本写进 gitconfig 的遗留块（现在改为子进程环境变量注入，不碰文件）
  ctx.effect(() => {
    let cancelled = false
    void (async () => {
      const { config: current } = await loadConfig()
      if (cancelled) return
      if (current.intercept.pluginManager) {
        try {
          await writeShims(current, process.env)
          await applyPluginManagerIntercept(ctx, current, true, process.env)
          await syncPluginManagerRegistries(ctx, current, true)
        } catch {
          // 启动阶段失败不阻塞插件加载，面板里能看到状态
        }
      }
      try {
        if (!cancelled) await clearMirror(process.env)
      } catch {
        // 同上：失败留给面板提示，不影响插件加载
      }
    })()
    return () => {
      cancelled = true
    }
  }, 'pkg-manager: bootstrap')

  void config
}
