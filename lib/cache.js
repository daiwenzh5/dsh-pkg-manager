// dsh-pkg-manager · 缓存统计与清理
//
// 缓存目录从包管理器自己嘴里问（`pnpm store path` / `npm config get cache` / `bun pm cache` …），
// 不硬编码路径 —— 用户可能改过 store-dir 或 cache 配置。
import { stat, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { runCapture } from './exec.js'

/** 问一个包管理器「你的缓存在哪」。没有声明 cacheQuery 的直接回 null。 */
export async function resolveCacheDir(manager, location, options = {}) {
  const { env = process.env, timeoutMs = 15000 } = options
  if (!Array.isArray(manager.cacheQuery) || manager.cacheQuery.length === 0) {
    return { dir: null, via: null, error: null }
  }
  if (!location) return { dir: null, via: null, error: '未找到该包管理器，无法定位缓存目录' }
  const result = await runCapture([location, ...manager.cacheQuery], { env, timeoutMs })
  const line = (result.stdout || result.stderr || '')
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item !== '')
    .pop()
  if (result.code !== 0 || !line) {
    return { dir: null, via: manager.cacheQuery.join(' '), error: result.error ?? line ?? '命令没有输出缓存目录' }
  }
  return { dir: line, via: manager.cacheQuery.join(' '), error: null }
}

/**
 * 递归统计目录体积。
 *
 * 两段式：先逐层 readdir 收集文件路径（目录少、系统调用少），再对文件并发 stat 拿体积。
 * 不用 `readdir(recursive:true)` —— 各 Node 版本对它的实现不一致（同一目录 22 与 24 会给出
 * 不同的条目数），逐层遍历的结果才是稳的。
 * 带 deadline：超时把已数到的部分回出去（partial=true），免得几十万文件的 store 把面板卡死。
 */
export async function dirSize(dir, options = {}) {
  const { timeoutMs = 20000, concurrency = 32 } = options
  const deadline = Date.now() + timeoutMs
  const files = []
  let partial = false
  const stack = [dir]

  while (stack.length > 0) {
    if (Date.now() > deadline) {
      partial = true
      break
    }
    const current = stack.pop()
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.isFile() || entry.isSymbolicLink()) files.push(full)
    }
  }

  let bytes = 0
  let count = 0
  let cursor = 0

  const worker = async () => {
    while (cursor < files.length) {
      if (Date.now() > deadline) {
        partial = true
        return
      }
      const full = files[cursor]
      cursor += 1
      try {
        const info = await stat(full)
        bytes += info.size
        count += 1
      } catch {
        // 被占用/无权限/中途被删的文件跳过，不影响整体
      }
    }
  }

  const workers = Math.max(1, Math.min(concurrency, files.length))
  await Promise.all(Array.from({ length: workers }, worker))
  return { dir, bytes, files: count, partial }
}

/** 统计一个包管理器的缓存。 */
export async function cacheStatsOf(manager, detected, config) {
  const timeoutMs = config?.cache?.statsTimeoutMs ?? 4000
  const location = detected?.path ?? null
  const resolved = await resolveCacheDir(manager, location)
  const base = {
    id: manager.id,
    name: manager.name,
    path: location,
    cacheDir: resolved.dir,
    query: resolved.via,
    error: resolved.error,
  }
  if (!resolved.dir) return { ...base, bytes: null, files: null, partial: false }
  if (!existsSync(resolved.dir)) {
    return { ...base, bytes: 0, files: 0, partial: false, error: '缓存目录不存在（已视为空）' }
  }
  const size = await dirSize(resolved.dir, { timeoutMs })
  return { ...base, bytes: size.bytes, files: size.files, partial: size.partial }
}

/** 统计全部包管理器缓存（并行：各管理器互不依赖，串行只会让面板等更久）。 */
export async function cacheStatsAll(config, detectedManagers) {
  const byId = new Map((detectedManagers ?? []).map((item) => [item.id, item]))
  const jobs = config.managers.map(async (manager) => {
    if (!manager.enabled) {
      return { id: manager.id, name: manager.name, skipped: true, reason: '已停用' }
    }
    return await cacheStatsOf(manager, byId.get(manager.id), config)
  })
  return await Promise.all(jobs)
}

/**
 * 清理缓存：优先用包管理器自带的 prune 命令（它知道怎么安全清理），
 * 命令不存在时按 cacheDir 兜底删除（dangerous=true，面板里需要二次确认）。
 */
export async function cleanCache(manager, detected, options = {}) {
  const { env = process.env, allowDirRemoval = false, timeoutMs = 180000 } = options
  if (!detected?.path) return { ok: false, code: null, output: '', error: '未找到该包管理器' }
  if (Array.isArray(manager.cacheClean) && manager.cacheClean.length > 0) {
    const result = await runCapture([detected.path, ...manager.cacheClean], { env, timeoutMs })
    return {
      ok: result.code === 0,
      code: result.code,
      output: [result.stdout, result.stderr].filter(Boolean).join('\n'),
      error: result.code === 0 ? null : result.error ?? `退出码 ${result.code}`,
      via: manager.cacheClean.join(' '),
    }
  }
  if (!allowDirRemoval) {
    return { ok: false, code: null, output: '', error: '该包管理器没有内置清理命令', via: null }
  }
  const resolved = await resolveCacheDir(manager, detected.path, { env })
  if (!resolved.dir) return { ok: false, code: null, output: '', error: '无法定位缓存目录', via: null }
  try {
    await rm(resolved.dir, { recursive: true, force: true })
    return { ok: true, code: 0, output: `已删除 ${resolved.dir}`, error: null, via: 'rm -rf' }
  } catch (error) {
    return { ok: false, code: null, output: '', error: String(error?.message ?? error), via: 'rm -rf' }
  }
}

export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}
