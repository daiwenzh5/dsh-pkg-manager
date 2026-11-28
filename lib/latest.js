// dsh-pkg-manager · 版本查询与升级判定
//
// 口径：只在「有权威版本源」的包管理器上做升级检测。包管理器自己发布的 npm 包是唯一可靠来源，
// 走用户配好的镜像源逐个问 `/latest`，顺手也验证了镜像源是否真能出包。
// 查不到就说查不到，不猜（例如 nub：npm 上的 `nub` 是另一个库，不能拿来比）。
import { orderedRegistries } from './runner.js'

/** 把 `1.2.3` / `v1.2.3` / `1.2.3-rc.1` 拆成可比较的段。 */
export function parseVersion(text) {
  const raw = String(text ?? '')
    .trim()
    .replace(/^v/i, '')
  const match = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?/.exec(raw)
  if (!match) return null
  return {
    major: Number(match[1] ?? 0),
    minor: Number(match[2] ?? 0),
    patch: Number(match[3] ?? 0),
    pre: match[4] ?? '',
  }
}

/** a<b 返回负数，相等返回 0，a>b 返回正数。预发布版排在正式版之前。 */
export function compareVersions(a, b) {
  const left = parseVersion(a)
  const right = parseVersion(b)
  if (!left || !right) return 0
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] - right[key]
  }
  if (left.pre === right.pre) return 0
  if (left.pre === '') return 1
  if (right.pre === '') return -1
  return left.pre.localeCompare(right.pre)
}

/** 问一个镜像源要某个包的最新版本。 */
async function askRegistry(registry, packageName, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const started = Date.now()
  try {
    const base = registry.url.endsWith('/') ? registry.url : `${registry.url}/`
    const response = await fetch(`${base}${encodeURIComponent(packageName)}/latest`, {
      signal: controller.signal,
      headers: { accept: 'application/json' },
    })
    if (!response.ok) {
      return { ok: false, ms: Date.now() - started, error: `HTTP ${response.status}` }
    }
    const data = await response.json()
    const version = typeof data?.version === 'string' ? data.version.trim() : ''
    if (version === '') return { ok: false, ms: Date.now() - started, error: '响应里没有 version' }
    return { ok: true, ms: Date.now() - started, version }
  } catch (error) {
    const timedOut = error?.name === 'AbortError'
    return { ok: false, ms: Date.now() - started, error: timedOut ? `超时（${timeoutMs}ms）` : String(error?.message ?? error) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 按镜像源顺序问最新版本，第一个答上来的就用。
 * 返回 { version, registryId, registryName, attempts[] } 或 { error, attempts[] }。
 */
export async function fetchLatestVersion(packageName, config, options = {}) {
  const { timeoutMs = 8000, maxAttempts = 3 } = options
  const registries = orderedRegistries(config).filter((item) => item.enabled)
  if (registries.length === 0) return { error: '没有启用的镜像源', attempts: [] }
  const attempts = []
  for (const registry of registries.slice(0, Math.max(1, maxAttempts))) {
    const result = await askRegistry(registry, packageName, timeoutMs)
    attempts.push({
      registryId: registry.id,
      registryName: registry.name,
      ok: result.ok,
      ms: result.ms,
      error: result.error ?? null,
    })
    if (result.ok) {
      return {
        version: result.version,
        registryId: registry.id,
        registryName: registry.name,
        attempts,
      }
    }
  }
  return { error: attempts[attempts.length - 1]?.error ?? '查询失败', attempts }
}

/**
 * 判定一个包管理器是否可升级。
 * 入参 manager 是归一化后的配置项，detected 是探测结果（含 currentVersion）。
 */
export async function checkLatest(manager, detected, config, options = {}) {
  const base = {
    id: manager.id,
    name: manager.name,
    current: detected?.version ?? null,
    latest: null,
    outdated: false,
    registryId: null,
    registryName: null,
    upgradable: Array.isArray(manager.upgrade?.command) && manager.upgrade.command.length > 0,
    upgradeHint: manager.upgrade?.note ?? '',
    checkedAt: new Date().toISOString(),
    error: null,
    skipped: false,
    reason: '',
  }
  if (!detected?.found) {
    return { ...base, error: '未安装' }
  }
  const packageName = manager.versionSource?.package ?? ''
  if (packageName === '') {
    // 没有版本源不是失败，是「这一项天生不检测」：面板显示成灰字提示，不报错
    return { ...base, skipped: true, reason: '没有可用的版本来源' }
  }
  const result = await fetchLatestVersion(packageName, config, options)
  if (result.error) {
    return { ...base, error: `查询失败：${result.error}` }
  }
  const outdated = Boolean(base.current) && compareVersions(base.current, result.version) < 0
  return {
    ...base,
    latest: result.version,
    outdated,
    registryId: result.registryId,
    registryName: result.registryName,
  }
}
