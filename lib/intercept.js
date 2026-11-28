// dsh-pkg-manager · 命令拦截
//
// 两条互相独立的通道，面板里分别开关：
// 1. 插件安装接管：把 DSH 插件安装器（@deepseek-ai/dsh-plugin-manager）Config 的 pnpmCommand
//    指到本插件生成的 pnpm shim（.cmd / 无扩展名脚本）。安装器调 `pnpm add ...` 时其实是
//    在我们的分发器里跑，于是能享受「多镜像源逐个回退」。
// 2. 终端 PATH shim：把 shim 目录注入 agent 终端环境变量，让 agent 直接敲 `pnpm add x` 也走分发器。
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { configDir } from './config.js'
import { whichCommand } from './detect.js'

const PLUGIN_MANAGER_NAME = '@deepseek-ai/dsh-plugin-manager'
const isWindows = process.platform === 'win32'

/**
 * 在 Loader 的 274 个 fiber 里认出插件安装器那一条。
 *
 * configEditor.entries() 给的是 cordis Loader 的 fiber 对象：没有 `name` 字段，
 * 认人是靠 `id`（形如 `include:plugin-manager`）和 `options.name`（包名）。
 * 这里按 id 优先、包名兜底，避免再把条目找丢。
 */
function findPluginManagerEntry(editor) {
  let rows = []
  try {
    rows = editor.entries() ?? []
  } catch {
    return null
  }
  const byId = (value) => rows.find((row) => row?.id === value)
  return (
    byId('include:plugin-manager') ??
    byId('plugin-manager') ??
    rows.find((row) => typeof row?.id === 'string' && row.id.endsWith(':plugin-manager')) ??
    rows.find(
      (row) =>
        row?.options?.name === PLUGIN_MANAGER_NAME ||
        row?.name === PLUGIN_MANAGER_NAME ||
        row?.options?.name === 'dsh-plugin-manager',
    ) ??
    null
  )
}

export function shimDir() {
  return path.join(configDir(), 'shim')
}

/** 本包根目录（index.js/client.js 所在处），用于给 shim 指路 dispatch.js。 */
export function packageRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

export function dispatchScript() {
  return path.join(packageRoot(), 'bin', 'dispatch.js')
}

/** 选一个能跑 CLI 的 node：优先系统 node（stdout/stdin 正常），退化到 DSH 自带运行时。 */
export async function resolveNodeForShim(env = process.env) {
  const system = await whichCommand('node', env)
  if (system) return { command: system, env: {} }
  const bundled = env.DSH_NODE_EXECUTABLE
  if (bundled && existsSync(bundled)) {
    // DSH 自带的是 GUI 子系统可执行文件，必须带 ELECTRON_RUN_AS_NODE 才当 node 用
    return { command: bundled, env: { ELECTRON_RUN_AS_NODE: '1' } }
  }
  return null
}

function cmdShim(commandName, node) {
  const envLines = Object.entries(node.env)
    .map(([key, value]) => `set "${key}=${value}"`)
    .join('\r\n')
  return [
    '@echo off',
    'setlocal',
    envLines,
    `"${node.command}" "${dispatchScript()}" ${commandName} %*`,
    'exit /b %ERRORLEVEL%',
    '',
  ]
    .filter((line) => line !== '')
    .join('\r\n')
}

function posixShim(commandName, node) {
  const envPrefix = Object.entries(node.env)
    .map(([key, value]) => `${key}="${value}" `)
    .join('')
  return [
    '#!/bin/sh',
    `exec ${envPrefix}"${node.command}" "${dispatchScript()}" ${commandName} "$@"`,
    '',
  ].join('\n')
}

/**
 * 生成/刷新全部 shim。只给「启用的包管理器」写 shim，停用的删掉，
 * 免得 PATH 里留着一个转不通的壳子。
 */
export async function writeShims(config, env = process.env) {
  const node = await resolveNodeForShim(env)
  const dir = shimDir()
  await mkdir(dir, { recursive: true })
  if (!node) return { ok: false, dir, files: [], error: '找不到可用的 node 运行时，无法生成 shim' }

  const wanted = new Set(config.managers.filter((item) => item.enabled).map((item) => item.id))
  const files = []
  for (const manager of config.managers) {
    const targets = isWindows
      ? [path.join(dir, `${manager.id}.cmd`), path.join(dir, `${manager.id}.ps1`)]
      : [path.join(dir, manager.id)]
    if (!wanted.has(manager.id)) {
      for (const target of targets) await rm(target, { force: true })
      continue
    }
    if (isWindows) {
      await writeFile(targets[0], cmdShim(manager.id, node), 'utf8')
      await writeFile(
        targets[1],
        cmdShim(manager.id, node).replace(/^@echo off\r?\n/, ''),
        'utf8',
      )
      files.push(targets[0], targets[1])
    } else {
      await writeFile(targets[0], posixShim(manager.id, node), { encoding: 'utf8', mode: 0o755 })
      files.push(targets[0])
    }
  }
  return { ok: true, dir, files, error: null, node }
}

/** 软取服务：拿不到就返回 null，不让插件整体 pending。 */
function service(ctx, name) {
  try {
    return ctx.get(name) ?? null
  } catch {
    return null
  }
}

/** 接管插件安装器：把它的 pnpmCommand 换成 shim 路径；关闭时还原成 'pnpm'。 */
export async function applyPluginManagerIntercept(ctx, config, enabled, env = process.env) {
  const editor = service(ctx, 'configEditor')
  if (!editor) return { ok: false, error: '当前宿主没有 configEditor 服务，无法改写插件安装器配置' }

  const entry = findPluginManagerEntry(editor)
  if (!entry) {
    return { ok: false, error: `没有找到插件安装器（${PLUGIN_MANAGER_NAME}）的配置条目（可能未安装插件安装器）` }
  }

  let target = 'pnpm'
  if (enabled) {
    const node = await resolveNodeForShim(env)
    if (!node) return { ok: false, error: '找不到可用的 node 运行时，无法生成 shim' }
    const written = await writeShims(config, env)
    if (!written.ok) return { ok: false, error: written.error }
    target = path.join(shimDir(), isWindows ? 'pnpm.cmd' : 'pnpm')
  }

  await editor.edit(entry, (current) => ({ ...current, pnpmCommand: target }))
  return { ok: true, pnpmCommand: target, error: null }
}

/** 查询插件安装器当前的 pnpmCommand（面板用来显示「接管是否生效」）。 */
export function readPluginManagerPnpmCommand(ctx) {
  const editor = service(ctx, 'configEditor')
  if (!editor) return null
  const entry = findPluginManagerEntry(editor)
  if (!entry) return null
  const layers = editor.configuration().find((item) => item.entry === entry)
  const value = layers?.override?.pnpmCommand ?? layers?.inherited?.pnpmCommand
  return typeof value === 'string' ? value : null
}
