// dsh-pkg-manager · 配置存储
//
// 设计口径：配置是「用户数据」而不是插件 Config —— 插件 Config 随 patch 层升级会保留但需要
// 重启才生效，而镜像源排序/启停要即时生效，所以落在 $DSH_HOME/pkg-manager/config.json。
// 读侧永远对默认值做一次归一化：文件缺失、字段缺失、旧版本残留都退化为可用状态。
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { githubDefaults, normalizeGithub } from './github.js'

export const CONFIG_VERSION = 1

/** 包管理器默认表：优先级 nub > bun > pnpm > yarn > npm（本地都存在时按此顺序选第一个可用的）。 */
export const DEFAULT_MANAGERS = [
  {
    id: 'nub',
    name: 'nub',
    command: 'nub',
    enabled: true,
    // 缓存目录/清理方式按包管理器逐个声明，未声明的留空表示「暂不支持」
    cacheQuery: null,
    cacheClean: null,
    install: {
      // 已知安装方式才填；空字符串表示面板里禁用「下载安装」
      command: '',
      note: '未内置安装命令。nub 请按其官方文档安装后在面板里点「重新探测」；也可在高级设置里自行填写安装命令。',
    },
    // 升级检测的来源：npm 上的 `nub` 是另一个库（Uniqueness functions），不能拿来比版本
    versionSource: null,
    upgrade: {
      command: [],
      note: 'nub 没有可用的版本来源与升级命令，请按其官方发布页手动更新。',
    },
  },
  {
    id: 'bun',
    name: 'bun',
    command: 'bun',
    enabled: true,
    cacheQuery: ['pm', 'cache'],
    cacheClean: ['pm', 'cache', 'rm'],
    install: {
      command: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm bun.sh/install.ps1 | iex"',
      note: '官方安装脚本（Windows）。安装后需要重开终端或刷新 PATH。',
    },
    versionSource: { package: 'bun' },
    upgrade: { command: ['bun', 'upgrade'], note: 'bun upgrade' },
  },
  {
    id: 'pnpm',
    name: 'pnpm',
    command: 'pnpm',
    enabled: true,
    cacheQuery: ['store', 'path'],
    cacheClean: ['store', 'prune'],
    install: {
      command: 'npm i -g pnpm',
      note: '用 npm 全局安装（需要 npm 可用）。',
    },
    versionSource: { package: 'pnpm' },
    upgrade: { command: ['pnpm', 'self-update'], note: 'pnpm self-update' },
  },
  {
    id: 'yarn',
    name: 'yarn',
    command: 'yarn',
    enabled: true,
    // yarn 4（Berry）没有 `cache dir`，只有 config get cacheFolder；yarn 1 的 `cache dir` 走不到这条分支。
    cacheQuery: ['config', 'get', 'cacheFolder'],
    cacheClean: ['cache', 'clean'],
    install: {
      command: 'npm i -g yarn',
      note: '用 npm 全局安装（需要 npm 可用）。',
    },
    // Yarn 4 的分发包是 @yarnpkg/cli-dist；npm 上的 `yarn` 只到 1.22.x，不能拿来判断 4.x
    versionSource: { package: '@yarnpkg/cli-dist' },
    upgrade: {
      command: [],
      note: 'Yarn 4 由 corepack 管理：项目里跑 corepack use yarn@latest，或 npm i -g yarn 覆盖全局。',
    },
  },
  {
    id: 'npm',
    name: 'npm',
    command: 'npm',
    enabled: true,
    cacheQuery: ['config', 'get', 'cache'],
    cacheClean: ['cache', 'clean', '--force'],
    install: {
      command: '',
      note: 'npm 随 Node.js 提供，通常无需单独安装。',
    },
    versionSource: { package: 'npm' },
    upgrade: { command: ['npm', 'install', '-g', 'npm@latest'], note: 'npm install -g npm@latest' },
  },
]

/** 镜像源默认表：order 小的先试。 */
export const DEFAULT_REGISTRIES = [
  { id: 'npmmirror', name: 'npmmirror 淘宝源', url: 'https://registry.npmmirror.com/', enabled: true, order: 10 },
  { id: 'npmjs', name: 'npm 官方源', url: 'https://registry.npmjs.org/', enabled: true, order: 20 },
  { id: 'tencent', name: '腾讯云镜像', url: 'https://mirrors.cloud.tencent.com/npm/', enabled: false, order: 30 },
  { id: 'huawei', name: '华为云镜像', url: 'https://mirrors.huaweicloud.com/repository/npm/', enabled: false, order: 40 },
]

export const DEFAULT_CONFIG = {
  version: CONFIG_VERSION,
  /** 探测时判断「同一包管理器」的顺序：本地都存在时按此顺序取第一个。 */
  priority: ['nub', 'bun', 'pnpm', 'yarn', 'npm'],
  managers: DEFAULT_MANAGERS,
  registries: DEFAULT_REGISTRIES,
  fallback: {
    /** 失败后是否自动按顺序换下一个镜像源。 */
    enabled: true,
    /** 0 表示试完全部启用的源。 */
    maxAttempts: 0,
    /** 单次尝试的超时（毫秒）。 */
    perAttemptTimeoutMs: 180000,
  },
  intercept: {
    /** 接管 DSH「安装插件」按钮背后执行的命令（改 plugin-manager 的 pnpmCommand 指向本插件 shim）。 */
    pluginManager: false,
    /** 给 agent 终端注入 PATH shim，让裸 `pnpm`/`npm` 等命令走本插件分发器。 */
    pathShim: false,
    /**
     * 安装时按 `priority`（nub>bun>pnpm>yarn>npm）挑管理器，而不是照着调用方喊的名字走。
     * 关掉就退回「谁调用的就用谁」。
     */
    preferManager: true,
  },
  cache: {
    /** 目录体积统计的软超时：超时只回已统计到的部分并标记 partial。 */
    statsTimeoutMs: 20000,
  },
  /** GitHub 仓库安装的加速（git insteadOf 改写，见 lib/github.js）。 */
  github: githubDefaults(),
  updatedAt: null,
}

export function dshHome() {
  return process.env.DSH_HOME && process.env.DSH_HOME.trim() !== ''
    ? process.env.DSH_HOME
    : path.join(homedir(), '.dsh')
}

export function configDir() {
  return path.join(dshHome(), 'pkg-manager')
}

export function configFile() {
  return path.join(configDir(), 'config.json')
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function asString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function asBoolean(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function asNumber(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeRegistry(raw, index) {
  const id = asString(raw?.id).trim() || `registry-${index + 1}`
  const url = asString(raw?.url).trim()
  return {
    id,
    name: asString(raw?.name).trim() || id,
    url: url.endsWith('/') || url === '' ? url : `${url}/`,
    enabled: asBoolean(raw?.enabled, true),
    order: asNumber(raw?.order, (index + 1) * 10),
  }
}

function normalizeManager(raw, index, fallback) {
  const id = asString(raw?.id).trim() || fallback?.id || `manager-${index + 1}`
  const known = DEFAULT_MANAGERS.find((m) => m.id === id) ?? fallback ?? null
  return {
    id,
    name: asString(raw?.name).trim() || known?.name || id,
    command: asString(raw?.command).trim() || known?.command || id,
    enabled: asBoolean(raw?.enabled, known?.enabled ?? true),
    cacheQuery: Array.isArray(raw?.cacheQuery) ? raw.cacheQuery.map(String) : (known?.cacheQuery ?? null),
    cacheClean: Array.isArray(raw?.cacheClean) ? raw.cacheClean.map(String) : (known?.cacheClean ?? null),
    install: {
      command: asString(raw?.install?.command, known?.install?.command ?? ''),
      note: asString(raw?.install?.note, known?.install?.note ?? ''),
    },
    // 版本来源：null 表示「没有权威来源，别猜」（nub 就是这种情况）
    versionSource:
      raw?.versionSource === null
        ? null
        : {
            package: asString(raw?.versionSource?.package, known?.versionSource?.package ?? '').trim(),
          },
    upgrade: {
      command: Array.isArray(raw?.upgrade?.command)
        ? raw.upgrade.command.map(String).filter((item) => item !== '')
        : (known?.upgrade?.command ?? []),
      note: asString(raw?.upgrade?.note, known?.upgrade?.note ?? ''),
    },
  }
}

function sortByOrder(list) {
  return [...list].sort((a, b) => a.order - b.order || String(a.id).localeCompare(String(b.id)))
}

/** 把磁盘上的任意内容归一化成当前版本的完整配置。 */
export function normalizeConfig(raw) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const managersRaw = Array.isArray(source.managers) && source.managers.length > 0 ? source.managers : DEFAULT_MANAGERS
  const managers = managersRaw.map((m, i) => normalizeManager(m, i, DEFAULT_MANAGERS[i]))
  // 默认表里有、文件里没有的包管理器补回来（例如升级后新增的 nub），保证面板始终能看到全部条目
  for (const preset of DEFAULT_MANAGERS) {
    if (!managers.some((m) => m.id === preset.id)) managers.push(normalizeManager(preset, managers.length, preset))
  }
  const registriesRaw =
    Array.isArray(source.registries) && source.registries.length > 0 ? source.registries : DEFAULT_REGISTRIES
  const registries = sortByOrder(registriesRaw.map(normalizeRegistry)).map((r, i) => ({ ...r, order: (i + 1) * 10 }))
  const priorityRaw = Array.isArray(source.priority) ? source.priority.map(String) : DEFAULT_CONFIG.priority
  const priority = priorityRaw.filter((id) => managers.some((m) => m.id === id))
  for (const m of managers) if (!priority.includes(m.id)) priority.push(m.id)
  return {
    version: CONFIG_VERSION,
    priority,
    managers,
    registries,
    fallback: {
      enabled: asBoolean(source.fallback?.enabled, DEFAULT_CONFIG.fallback.enabled),
      maxAttempts: Math.max(0, asNumber(source.fallback?.maxAttempts, DEFAULT_CONFIG.fallback.maxAttempts)),
      perAttemptTimeoutMs: Math.max(
        1000,
        asNumber(source.fallback?.perAttemptTimeoutMs, DEFAULT_CONFIG.fallback.perAttemptTimeoutMs),
      ),
    },
    intercept: {
      pluginManager: asBoolean(source.intercept?.pluginManager, DEFAULT_CONFIG.intercept.pluginManager),
      pathShim: asBoolean(source.intercept?.pathShim, DEFAULT_CONFIG.intercept.pathShim),
      preferManager: asBoolean(source.intercept?.preferManager, DEFAULT_CONFIG.intercept.preferManager),
    },
    cache: {
      statsTimeoutMs: Math.max(500, asNumber(source.cache?.statsTimeoutMs, DEFAULT_CONFIG.cache.statsTimeoutMs)),
    },
    github: normalizeGithub(source.github),
    updatedAt: asString(source.updatedAt, '') || null,
  }
}

export async function loadConfig() {
  try {
    const text = await readFile(configFile(), 'utf8')
    return { config: normalizeConfig(JSON.parse(text)), existed: true, error: null }
  } catch (error) {
    if (error && error.code === 'ENOENT') return { config: normalizeConfig(null), existed: false, error: null }
    return { config: normalizeConfig(null), existed: false, error: String(error?.message ?? error) }
  }
}

let writeChain = Promise.resolve()

/** 原子写：先写临时文件再 rename，避免半截 JSON 把面板打挂。 */
export async function saveConfig(config) {
  const next = { ...normalizeConfig(config), updatedAt: new Date().toISOString() }
  writeChain = writeChain.then(async () => {
    await mkdir(configDir(), { recursive: true })
    const tmp = `${configFile()}.tmp`
    await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    await rename(tmp, configFile())
  })
  await writeChain
  return next
}

export function deepClone(value) {
  return clone(value)
}
