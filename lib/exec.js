// dsh-pkg-manager · 子进程执行
//
// 为什么不用 ctx.subprocess：那个服务跑在「受管理的执行世界」里，PATH 是按宿主清洗过的，
// 而本插件要做的事情恰恰是「看清楚用户机器上真实有哪些包管理器」，必须用真实 PATH。
// 这里只用最小面积的 node:child_process，输出走缓冲收集（上限 64KB，超出截断）。
import { spawn } from 'node:child_process'

const isWindows = process.platform === 'win32'
const MAX_BUFFER = 64 * 1024

/** cmd.exe 里有特殊含义、一旦出现就可能被注入的字符 —— 出现即拒绝执行。 */
const UNSAFE_WIN_CHARS = /["&|<>^%\r\n]/

function winToken(token) {
  const value = String(token)
  if (value === '') return '""'
  if (UNSAFE_WIN_CHARS.test(value)) throw new Error(`参数包含不安全字符，已拒绝执行：${value}`)
  return /\s/.test(value) ? `"${value}"` : value
}

/**
 * 把 argv 归一成「可以直接 spawn 的形状」。
 *
 * Windows 上的两个硬限制（node v26 实测）：
 * - 直接 spawn 一个 `.cmd` 会抛 EINVAL（CVE-2024-27980 之后的修复）；
 * - 手拼命令行再配 `windowsVerbatimArguments` 同样被拒，且 node 会把内层引号转义成字面 `\"`。
 * 所以统一走 `shell: true`（由 node 自己拼 `cmd.exe /d /s /c "…"`），并对每个 token 做安全校验：
 * 含 `" & | < > ^ %` 或换行的参数直接拒执行，避免拼进 shell 后被当作控制符。
 */
export function toSpawnSpec(argv) {
  if (!Array.isArray(argv) || argv.length === 0) throw new Error('argv 不能为空')
  const [command, ...rest] = argv
  if (!isWindows) return { command, args: rest, shell: false }
  const lower = String(command).toLowerCase()
  const tokens = lower.endsWith('.ps1')
    ? ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', command, ...rest]
    : [command, ...rest]
  return { command: tokens.map(winToken).join(' '), args: [], shell: true }
}

function emptyResult(argv, started, error) {
  return {
    argv,
    code: null,
    signal: null,
    stdout: '',
    stderr: '',
    timedOut: false,
    durationMs: Date.now() - started,
    error: String(error?.message ?? error),
    truncated: false,
  }
}

/** 挂上输出收集、超时与退出处理。 */
function collect(child, argv, started, timeoutMs) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let truncated = false
    let settled = false
    let timedOut = false
    let timer = null

    const append = (target, chunk) => {
      const next = target + chunk
      if (next.length > MAX_BUFFER) {
        truncated = true
        return next.slice(0, MAX_BUFFER)
      }
      return next
    }

    child.stdout?.on('data', (chunk) => {
      stdout = append(stdout, String(chunk))
    })
    child.stderr?.on('data', (chunk) => {
      stderr = append(stderr, String(chunk))
    })

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        try {
          child.kill('SIGKILL')
        } catch {
          // 已退出
        }
      }, timeoutMs)
      timer.unref?.()
    }

    const finish = (code, signal, error) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({
        argv,
        code,
        signal,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        timedOut,
        durationMs: Date.now() - started,
        error: error === undefined ? null : error,
        truncated,
      })
    }

    child.on('error', (error) => finish(null, null, String(error?.message ?? error)))
    child.on('close', (code, signal) => finish(code, signal, null))
  })
}

/**
 * 执行并收集输出。永不抛错：失败信息都进返回值，调用方按 code/error 判断。
 * @returns {Promise<{argv: string[], code: number|null, signal: string|null, stdout: string, stderr: string,
 *   timedOut: boolean, durationMs: number, error: string|null, truncated: boolean}>}
 */
export function runCapture(argv, options = {}) {
  const { cwd = process.cwd(), timeoutMs = 60000, env = process.env, input = null } = options
  const started = Date.now()
  let spec
  let child
  try {
    spec = toSpawnSpec(argv)
    child = spawn(spec.command, spec.args, {
      cwd,
      env,
      shell: spec.shell === true,
      windowsHide: true,
      stdio: [input === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    })
  } catch (error) {
    return Promise.resolve(emptyResult(argv, started, error))
  }
  if (input !== null && child.stdin) {
    child.stdin.on('error', () => {})
    child.stdin.end(input)
  }
  return collect(child, argv, started, timeoutMs)
}

/** 只跑命令并回「成不成 + 首行输出」，用于 --version 这类探测。 */
export async function runProbe(argv, options = {}) {
  const result = await runCapture(argv, { timeoutMs: 15000, ...options })
  const text = (result.stdout || result.stderr || '').split(/\r?\n/).find((line) => line.trim() !== '') ?? ''
  return { ok: result.code === 0 && !result.timedOut, line: text.trim(), result }
}

/**
 * 执行一条整串 shell 命令（安装脚本这类没法拆成 argv 的场景）。
 * 这里不套 winToken —— 整串是插件/用户显式写的命令，含 `|` 是正常的（如 `irm ... | iex`）。
 */
export function runShell(command, options = {}) {
  const { cwd = process.cwd(), timeoutMs = 600000, env = process.env } = options
  const started = Date.now()
  const text = String(command ?? '').trim()
  if (text === '') return Promise.resolve(emptyResult([text], started, new Error('命令为空')))
  let child
  try {
    child = spawn(text, [], { cwd, env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    return Promise.resolve(emptyResult([text], started, error))
  }
  return collect(child, [text], started, timeoutMs)
}
