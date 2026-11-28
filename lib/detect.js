// dsh-pkg-manager · 本地包管理器探测
//
// 只做两件事：在真实 PATH 里找可执行文件（不执行任何东西），找到后再问一句 --version。
// 探测结果不落盘：每次「重新探测」都重新算，免得用户换了版本、删了工具后看到过期状态。
import { access, constants } from 'node:fs/promises'
import path from 'node:path'
import { runProbe } from './exec.js'

const isWindows = process.platform === 'win32'

/** Windows 上可执行的候选扩展名，按优先级排列（.exe 优先，其次 .cmd/.bat，.ps1 最后）。 */
const WIN_EXTS = ['.exe', '.cmd', '.bat', '.ps1', '.com']
const POSIX_EXTS = ['', '.sh']

function pathEntries(env) {
  const key = isWindows ? 'Path' : 'PATH'
  const raw = env[key] ?? env.PATH ?? env.Path ?? ''
  return String(raw)
    .split(path.delimiter)
    .map((entry) => entry.trim().replace(/^"|"$/g, ''))
    .filter((entry) => entry !== '')
}

async function isExecutableFile(candidate) {
  try {
    await access(candidate, constants.F_OK)
    return true
  } catch {
    return false
  }
}

/** 在 PATH 中按候选名找出第一个真实存在的可执行文件。 */
export async function whichCommand(command, env = process.env) {
  const name = String(command ?? '').trim()
  if (name === '') return null
  // 显式路径：直接验证
  if (name.includes('/') || name.includes('\\') || /^[A-Za-z]:/.test(name)) {
    return (await isExecutableFile(name)) ? name : null
  }
  const exts = isWindows ? WIN_EXTS : POSIX_EXTS
  for (const dir of pathEntries(env)) {
    for (const ext of exts) {
      // Windows 下不区分大小写，但 PATH 里写的大小写没法猜，所以两种都试
      const candidates = isWindows
        ? [path.join(dir, `${name}${ext}`), path.join(dir, `${name.toUpperCase()}${ext}`)]
        : [path.join(dir, ext === '' ? name : `${name}${ext}`)]
      for (const candidate of candidates) {
        if (await isExecutableFile(candidate)) return candidate
      }
    }
  }
  return null
}

/** 探测单个包管理器：位置、版本、可用性。 */
export async function detectManager(manager, env = process.env) {
  const location = await whichCommand(manager.command, env)
  if (location === null) {
    return {
      id: manager.id,
      name: manager.name,
      found: false,
      path: null,
      version: null,
      versionLine: null,
      error: null,
    }
  }
  const probe = await runProbe([location, '--version'], { env, timeoutMs: 20000 })
  return {
    id: manager.id,
    name: manager.name,
    found: true,
    path: location,
    version: probe.ok ? probe.line : null,
    versionLine: probe.line || null,
    error: probe.ok ? null : probe.result.error ?? `退出码 ${probe.result.code}`,
  }
}

/** 探测全部启用的包管理器，并按 priority 给出「首选」。 */
export async function detectAll(config, env = process.env) {
  const results = []
  for (const manager of config.managers) {
    results.push(await detectManager(manager, env))
  }
  const byId = new Map(results.map((r) => [r.id, r]))
  const picked = config.priority.map((id) => byId.get(id)).find((r) => r && r.found) ?? null
  return { managers: results, preferred: picked ? picked.id : null }
}

/** 本机是 Windows / POSIX，面板要用它决定显示哪套提示。 */
export function platformInfo() {
  return {
    platform: isWindows ? 'windows' : 'posix',
    node: process.version,
    pathEntries: pathEntries(process.env),
  }
}
