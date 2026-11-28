// dsh-pkg-manager · 镜像源逐个回退执行器
//
// 核心语义（对应需求 4/5）：镜像源按 order 排好序 → 依次尝试 → 一次失败（退出码非 0、超时、
// 或输出里出现网络类关键字）就换下一个，直到成功或试完。maxAttempts=0 表示试完所有启用的源。
import { runCapture } from './exec.js'

/** 各包管理器的「加装一个包」参数模板。registry 通过 --registry 与环境变量双保险传入。 */
const INSTALL_TEMPLATES = {
  pnpm: (spec) => ['add', spec],
  npm: (spec) => ['install', spec],
  bun: (spec) => ['add', spec],
  yarn: (spec) => ['add', spec],
  nub: (spec) => ['add', spec],
}

/** 各包管理器的「装到全局」参数模板。 */
const GLOBAL_TEMPLATES = {
  pnpm: (spec) => ['add', '-g', spec],
  npm: (spec) => ['install', '-g', spec],
  bun: (spec) => ['add', '-g', spec],
  yarn: (spec) => ['global', 'add', spec],
  nub: (spec) => ['add', '-g', spec],
}

/** 这个包管理器有没有「加装一个包」的模板（没有就不能拿它去装东西）。 */
export function hasInstallTemplate(id) {
  return Object.hasOwn(INSTALL_TEMPLATES, String(id ?? ''))
}

/** 哪些失败值得换源重试：网络/DNS/TLS/超时这类；参数错误、包不存在换了也没用。 */
const RETRYABLE_HINTS = [
  'etimedout',
  'econnreset',
  'econnrefused',
  'enotfound',
  'eai_again',
  'socket hang up',
  'network',
  'fetch failed',
  'timeout',
  'timed out',
  'tls',
  'certificate',
  'unexpected end of json',
  '404 not found',
  '502',
  '503',
  '504',
  'registry',
]

export function isRetryable(result) {
  if (result.timedOut) return true
  if (result.code === 0) return false
  const text = `${result.stdout}\n${result.stderr}`.toLowerCase()
  return RETRYABLE_HINTS.some((hint) => text.includes(hint))
}

export function buildInstallArgv(manager, spec, registry, options = {}) {
  const { global: asGlobal = false, extraArgs = [] } = options
  const template = (asGlobal ? GLOBAL_TEMPLATES : INSTALL_TEMPLATES)[manager.id] ?? INSTALL_TEMPLATES.npm
  const argv = [manager.command, ...template(spec), ...extraArgs]
  if (registry?.url) argv.push(`--registry=${registry.url}`)
  return argv
}

function envWithRegistry(registry, baseEnv) {
  const env = { ...baseEnv }
  if (registry?.url) {
    env.npm_config_registry = registry.url
    env.NPM_CONFIG_REGISTRY = registry.url
    // yarn 1 只认 yarn registry / .yarnrc，但环境变量对 pnpm/bun/nub/npm 都有效
    env.YARN_REGISTRY = registry.url
  }
  return env
}

/** 启用的镜像源，按 order 升序。 */
export function orderedRegistries(config) {
  return config.registries.filter((item) => item.enabled && item.url).sort((a, b) => a.order - b.order)
}

/**
 * 按镜像源顺序执行一次安装。
 * @returns {Promise<{ok:boolean, attempts:Array, successRegistry:object|null, command:string, error:string|null}>}
 */
export async function runWithFallback(manager, config, spec, options = {}) {
  const {
    cwd = process.cwd(),
    env = process.env,
    global: asGlobal = false,
    extraArgs = [],
    onAttempt = null,
    // 调用方显式指定的源（例如 `pnpm add x --registry=…`）由上层排到最前再传进来
    registries = null,
  } = options
  const all = Array.isArray(registries) && registries.length > 0 ? registries : orderedRegistries(config)
  const fallback = config.fallback ?? { enabled: true, maxAttempts: 0, perAttemptTimeoutMs: 180000 }
  // 关闭回退时只试第一个源；maxAttempts>0 时截断到该数量
  const limit = fallback.enabled
    ? fallback.maxAttempts > 0
      ? Math.min(fallback.maxAttempts, all.length)
      : all.length
    : Math.min(1, all.length)
  const targets = all.slice(0, Math.max(limit, 1))

  if (targets.length === 0) {
    return { ok: false, attempts: [], successRegistry: null, command: '', error: '没有启用的镜像源' }
  }

  const argv = buildInstallArgv(manager, spec, targets[0], { global: asGlobal, extraArgs })
  const attempts = []

  for (let index = 0; index < targets.length; index += 1) {
    const registry = targets[index]
    const attemptArgv = buildInstallArgv(manager, spec, registry, { global: asGlobal, extraArgs })
    const started = Date.now()
    const result = await runCapture(attemptArgv, {
      cwd,
      env: envWithRegistry(registry, env),
      timeoutMs: fallback.perAttemptTimeoutMs,
    })
    const record = {
      index: index + 1,
      registryId: registry.id,
      registryName: registry.name,
      registryUrl: registry.url,
      ok: result.code === 0 && !result.timedOut,
      code: result.code,
      timedOut: result.timedOut,
      durationMs: Date.now() - started,
      argv: attemptArgv,
      stdoutTail: result.stdout.slice(-2000),
      stderrTail: result.stderr.slice(-2000),
      retryable: isRetryable(result),
    }
    attempts.push(record)
    if (typeof onAttempt === 'function') onAttempt(record)

    if (record.ok) {
      return { ok: true, attempts, successRegistry: registry, command: attemptArgv.join(' '), error: null }
    }
    // 不可重试的失败（参数错误、包不存在等）直接放弃，换源也是同样结果
    if (!record.retryable) break
    // 关闭了回退：不再继续
    if (!fallback.enabled) break
  }

  const last = attempts[attempts.length - 1]
  return {
    ok: false,
    attempts,
    successRegistry: null,
    command: argv.join(' '),
    error: last ? `${last.registryName} 失败：${(last.stderrTail || last.stdoutTail || '无输出').slice(0, 400)}` : '未执行',
  }
}
