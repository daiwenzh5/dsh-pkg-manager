// dsh-pkg-manager · GitHub 加速
//
// GitHub 仓库安装（`github:user/repo`、`git+https://…`）不走 registry：插件安装器先跑
// `git ls-remote -- <repo> HEAD` 做连接检查（上限 githubConnectionTimeoutMs，默认 5 秒），
// 再交给 pnpm 做 `git clone`。两条链路都是 git 命令，所以都能被 git 的
// `url.<镜像前缀>.insteadOf https://github.com/` 改写 —— 一处配置覆盖全程。
//
// 本模块只做一件事：在用户的全局 gitconfig 里维护一个带标记的配置块。
// 写前备份、关掉即整块删除，不碰用户已有的其它配置。
import { readFile, readdir, writeFile, mkdir, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runCapture } from './exec.js'

export const MARKER_BEGIN = '# >>> dsh-pkg-manager github mirror >>>'
export const MARKER_END = '# <<< dsh-pkg-manager github mirror <<<'

/** 测速用的仓库：公开、体积为零、历史悠久，各镜像都认。 */
export const PROBE_REPO = 'https://github.com/octocat/Hello-World.git'

export const GITHUB_ORIGIN = 'https://github.com/'

export function githubDefaults() {
  return {
    // 默认开启：本机直连 github.com 的 git 访问会 300 秒超时，而连接检查只等 5 秒，
    // 不开加速的话 github: 安装必然失败。
    enabled: true,
    // 自动检测连接速度：开启后写配置前先逐个测速，选最快的那个；关闭则按列表顺序取第一个可用的。
    autoTest: false,
    active: null,
    lastTestedAt: null,
    mirrors: [
      { id: 'ghfast', name: 'ghfast.top', prefix: 'https://ghfast.top/', enabled: true, order: 10 },
      { id: 'ghproxy', name: 'gh-proxy.com', prefix: 'https://gh-proxy.com/', enabled: true, order: 20 },
      { id: 'ghproxynet', name: 'ghproxy.net', prefix: 'https://ghproxy.net/', enabled: true, order: 30 },
    ],
  }
}

/** 把外部配置补成完整形态（旧配置文件里没有 github 段也能用）。 */
export function normalizeGithub(raw) {
  const base = githubDefaults()
  const value = raw && typeof raw === 'object' ? raw : {}
  const mirrors = Array.isArray(value.mirrors) && value.mirrors.length > 0 ? value.mirrors : base.mirrors
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : base.enabled,
    autoTest: typeof value.autoTest === 'boolean' ? value.autoTest : base.autoTest,
    active: typeof value.active === 'string' && value.active !== '' ? value.active : null,
    lastTestedAt: typeof value.lastTestedAt === 'string' ? value.lastTestedAt : null,
    mirrors: mirrors
      .filter((item) => item && typeof item.prefix === 'string' && item.prefix.startsWith('http'))
      .map((item, index) => ({
        id: typeof item.id === 'string' && item.id !== '' ? item.id : `mirror-${index + 1}`,
        name: typeof item.name === 'string' && item.name !== '' ? item.name : item.prefix,
        prefix: item.prefix.endsWith('/') ? item.prefix : `${item.prefix}/`,
        enabled: item.enabled !== false,
        order: Number.isFinite(item.order) ? Number(item.order) : (index + 1) * 10,
        lastMs: Number.isFinite(item.lastMs) ? Number(item.lastMs) : null,
        lastOk: typeof item.lastOk === 'boolean' ? item.lastOk : null,
      }))
      .sort((a, b) => a.order - b.order),
  }
}

/** 已启用镜像，按 order 排好。 */
export function enabledMirrors(github) {
  return normalizeGithub(github).mirrors.filter((item) => item.enabled)
}

/** 全局 gitconfig 的位置：遵循 GIT_CONFIG_GLOBAL，否则 ~/.gitconfig。 */
export function gitconfigPath(env = process.env) {
  const override = env.GIT_CONFIG_GLOBAL
  if (typeof override === 'string' && override.trim() !== '') return override.trim()
  return path.join(os.homedir(), '.gitconfig')
}

export function backupDir(env = process.env) {
  const home =
    typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '' ? env.DSH_HOME.trim() : path.join(os.homedir(), '.dsh')
  return path.join(home, 'pkg-manager', 'backup')
}

async function readText(file) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return ''
    throw error
  }
}

/** 把带标记的块从配置文本里摘掉（连同它前后多余的空行）。 */
export function stripBlock(text) {
  const start = text.indexOf(MARKER_BEGIN)
  if (start === -1) return { text, removed: false }
  const endMarker = text.indexOf(MARKER_END, start)
  if (endMarker === -1) {
    // 只有开头标记：从标记处截到末尾，避免残留半截配置
    return { text: text.slice(0, start).replace(/\s+$/, '') + '\n', removed: true }
  }
  const tail = text.slice(endMarker + MARKER_END.length).replace(/^\r?\n/, '')
  const head = text.slice(0, start).replace(/\s+$/, '')
  const merged = head === '' ? tail : `${head}\n${tail}`
  return { text: merged.replace(/^\r?\n/, ''), removed: true }
}

/**
 * 生成我们的配置块。
 *
 * 第二段是必需的：`insteadOf` 对 fetch 与 push 同时生效，而加速镜像只提供下载，
 * 不加这一段的话 `git push` 会被改写成 `https://ghfast.top/https://github.com/...`，
 * 报 `Invalid username or token`。`pushInsteadOf` 的优先级高于 `insteadOf`，
 * 把 github.com 的 push 恒等指回 github.com，就能「只加速下载、不影响推送」。
 */
export function renderBlock(prefix) {
  return [
    MARKER_BEGIN,
    `[url "${prefix}${GITHUB_ORIGIN}"]`,
    `\tinsteadOf = ${GITHUB_ORIGIN}`,
    `[url "${GITHUB_ORIGIN}"]`,
    `\tpushInsteadOf = ${GITHUB_ORIGIN}`,
    MARKER_END,
    '',
  ].join('\n')
}

/** 读出当前块里写的镜像前缀（没有块就是 null）。 */
export function currentPrefix(text) {
  if (!text.includes(MARKER_BEGIN)) return null
  const start = text.indexOf(MARKER_BEGIN)
  const end = text.indexOf(MARKER_END, start)
  const chunk = end === -1 ? text.slice(start) : text.slice(start, end)
  const match = /\[url\s+"([^"]+)"\]/.exec(chunk)
  if (!match) return null
  const value = match[1]
  return value.endsWith(GITHUB_ORIGIN) ? value.slice(0, -GITHUB_ORIGIN.length) : value
}

/** 用户自己（非本插件）配过的 github.com insteadOf —— 有的话要提示冲突。 */
export function foreignInsteadOf(text) {
  const stripped = stripBlock(text).text
  const rows = []
  let section = null
  for (const line of stripped.split(/\r?\n/)) {
    const header = /\[url\s+"([^"]+)"\]/.exec(line)
    if (header) {
      section = header[1]
      continue
    }
    if (/^\[/.test(line)) {
      section = null
      continue
    }
    const entry = /^\s*insteadOf\s*=\s*(.+?)\s*$/.exec(line)
    if (entry && section && entry[1].replace(/\/$/, '') === GITHUB_ORIGIN.replace(/\/$/, '')) {
      rows.push(section)
    }
  }
  return rows
}

/**
 * 备份 gitconfig，但同一个内容只备份一次。
 *
 * 面板上每换一次源都会调一次写入，如果每次都留一份备份，几十次操作就会堆一堆重复文件。
 * 这里按内容去重：目录里已有内容完全相同的备份，直接复用它。
 */
async function backupGitconfig(file, env) {
  if (!existsSync(file)) return null
  const dir = backupDir(env)
  await mkdir(dir, { recursive: true })
  const current = await readText(file)
  let names = []
  try {
    names = await readdir(dir)
  } catch {
    names = []
  }
  for (const name of names.sort().reverse()) {
    const candidate = path.join(dir, name)
    if (!name.endsWith('.bak')) continue
    try {
      if ((await readFile(candidate, 'utf8')) === current) return candidate
    } catch {
      // 读不动就跳过
    }
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const target = path.join(dir, `gitconfig-${stamp}.bak`)
  await copyFile(file, target)
  return target
}

/** 把镜像前缀写进 gitconfig（先备份，再整体替换我们的块）。 */
export async function writeMirror(prefix, env = process.env) {
  if (typeof prefix !== 'string' || !prefix.startsWith('http') || !prefix.endsWith('/')) {
    return { ok: false, error: `镜像前缀不合法：${prefix}（要以 http(s):// 开头且以 / 结尾）` }
  }
  const file = gitconfigPath(env)
  const before = await readText(file)
  const backup = await backupGitconfig(file, env)
  const stripped = stripBlock(before).text
  const head = stripped.trim() === '' ? '' : `${stripped.replace(/\s+$/, '')}\n\n`
  const next = `${head}${renderBlock(prefix)}`
  await writeFile(file, next, 'utf8')
  return { ok: true, file, backup, prefix }
}

/** 整块删除，恢复到我们写入之前的样子。 */
export async function clearMirror(env = process.env) {
  const file = gitconfigPath(env)
  const before = await readText(file)
  if (!before.includes(MARKER_BEGIN)) return { ok: true, file, removed: false, backup: null }
  const backup = await backupGitconfig(file, env)
  const next = stripBlock(before).text
  await writeFile(file, next.trim() === '' ? '' : next.replace(/\s+$/, '') + '\n', 'utf8')
  return { ok: true, file, removed: true, backup }
}

/**
 * 测一个镜像能不能真的跑 git 协议。
 *
 * 必须用 `git ls-remote` 而不是 HTTP HEAD：有的镜像 HTTP 能通但 git 协议不通，
 * 而插件安装器要的正是 git 协议。
 */
export async function testMirror(mirror, env = process.env, timeoutMs = 20000) {
  const url = `${mirror.prefix}${PROBE_REPO}`
  const started = Date.now()
  const result = await runCapture(['git', '-c', 'credential.helper=', 'ls-remote', '--exit-code', '--', url, 'HEAD'], {
    env,
    timeoutMs,
  })
  const durationMs = result.durationMs ?? Date.now() - started
  const line = (result.stdout ?? '').split('\n').find((item) => item.trim() !== '') ?? ''
  return {
    id: mirror.id,
    name: mirror.name,
    prefix: mirror.prefix,
    ok: result.code === 0,
    timedOut: Boolean(result.timedOut),
    durationMs,
    head: line.split('\t')[0] ?? null,
    error: result.code === 0 ? null : ((result.stderr ?? '').trim().split('\n').pop() ?? '失败').slice(0, 200),
  }
}

/** 逐个测速（串行：并发会让国内镜像互相拖慢，测出来的数反而没有参考价值）。 */
export async function testMirrors(github, env = process.env) {
  const results = []
  for (const mirror of enabledMirrors(github)) {
    results.push(await testMirror(mirror, env))
  }
  return results.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1
    return a.durationMs - b.durationMs
  })
}

/**
 * 把镜像改写成「只对某个子进程生效」的环境变量。
 *
 * 为什么不用 gitconfig：`url.<mirror>.insteadOf` 写进 `~/.gitconfig` 是**全局**的，
 * 连用户自己 `git push` 的地址都会被改写（实测报 `Invalid username or token`）。
 * 用户明确要求只在「用 GitHub 安装插件」时临时生效，所以这里改用 git 2.31+ 的
 * 环境变量配置：`GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`，
 * 只对调用它的那个进程及其子进程（pnpm → git clone）生效，不碰任何文件。
 */
export function mirrorEnv(prefix, baseEnv = process.env) {
  const env = { ...baseEnv }
  if (typeof prefix !== 'string' || prefix === '') return env
  const count = Number(env.GIT_CONFIG_COUNT ?? 0) || 0
  env[`GIT_CONFIG_KEY_${count}`] = `url.${prefix}${GITHUB_ORIGIN}.insteadOf`
  env[`GIT_CONFIG_VALUE_${count}`] = GITHUB_ORIGIN
  env.GIT_CONFIG_COUNT = String(count + 1)
  return env
}

/** 当前该用哪个前缀：手动指定的 active 优先，否则取启用列表里排第一个的。 */
export function activePrefix(github) {
  const state = normalizeGithub(github)
  if (!state.enabled) return null
  const mirrors = enabledMirrors(state)
  if (mirrors.length === 0) return null
  const active = state.active ? mirrors.find((item) => item.prefix === state.active) : null
  return (active ?? mirrors[0]).prefix
}

/**
 * 选一个镜像，返回「该怎么用」——不写任何文件。
 *
 * 选法：启用列表按 order 排；`autoTest` 打开时先测速、取可用里最快的，都不可用则退回 order 第一个。
 * 返回里的 `env` 是注入了镜像配置的环境变量副本，交给真正要跑 git 的子进程。
 */
export async function applyMirror(github, env = process.env, options = {}) {
  const state = normalizeGithub(github)
  const mirrors = enabledMirrors(state)
  if (mirrors.length === 0) {
    return { ok: false, error: '没有启用的 GitHub 加速源' }
  }

  let chosen = null
  let tests = []
  const wantTest = options.autoTest ?? state.autoTest
  if (wantTest || options.mirrorId) {
    if (options.mirrorId) {
      chosen = mirrors.find((item) => item.id === options.mirrorId) ?? null
      if (!chosen) return { ok: false, error: `找不到加速源：${options.mirrorId}` }
    } else {
      tests = await testMirrors(state, env)
      const fastest = tests.find((item) => item.ok)
      chosen = fastest ? (mirrors.find((item) => item.id === fastest.id) ?? null) : null
    }
  }
  if (!chosen) chosen = mirrors[0]

  return {
    ok: true,
    prefix: chosen.prefix,
    mirrorId: chosen.id,
    mirrorName: chosen.name,
    tested: wantTest,
    tests,
    chosenBy: wantTest ? 'speed' : options.mirrorId ? 'manual' : 'order',
    /** 给调用方直接塞进子进程 env，作用范围只有那一次 git/pnpm 调用。 */
    env: mirrorEnv(chosen.prefix, env),
    key: `url.${chosen.prefix}${GITHUB_ORIGIN}.insteadOf`,
  }
}

/** 面板/接口用的状态快照。 */
export async function githubStatus(github, env = process.env) {
  const state = normalizeGithub(github)
  const file = gitconfigPath(env)
  const text = await readText(file)
  const legacy = currentPrefix(text)
  return {
    ...state,
    /** 当前会用于「本插件执行的 GitHub 安装」的前缀（不改任何文件）。 */
    effectivePrefix: activePrefix(state),
    gitconfigPath: file,
    fileExists: existsSync(file),
    /** 旧版本写入 `~/.gitconfig` 的镜像块；发现就当遗留清理，不再写。 */
    legacyPrefix: legacy,
    legacyBlock: legacy !== null,
    foreignInsteadOf: foreignInsteadOf(text),
    enabledMirrors: enabledMirrors(state).map((item) => ({ id: item.id, name: item.name, prefix: item.prefix })),
  }
}
