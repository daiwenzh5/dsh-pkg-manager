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
import { orderedRegistries } from './runner.js'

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

function cmdShim(commandName, node, launcher) {
  const envLines = Object.entries(node.env).map(([key, value]) => `set "${key}=${value}"`)
  return [
    '@echo off',
    'setlocal',
    ...envLines,
    `"${node.command}" "${launcher}" ${commandName} %*`,
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n')
}

function powershellShim(commandName, node, launcher) {
  const envLines = Object.entries(node.env).map(([key, value]) => `$env:${key} = '${value}'`)
  return [
    `$ErrorActionPreference = 'Stop'`,
    ...envLines,
    `& "${node.command}" "${launcher}" ${commandName} @args`,
    'exit $LASTEXITCODE',
    '',
  ].join('\r\n')
}

function posixShim(commandName, node, launcher) {
  const envPrefix = Object.entries(node.env)
    .map(([key, value]) => `${key}="${value}" `)
    .join('')
  return ['#!/bin/sh', `exec ${envPrefix}"${node.command}" "${launcher}" ${commandName} "$@"`, ''].join(
    '\n',
  )
}

/**
 * shim 壳子与真正脚本之间的「中转层」。
 *
 * 为什么不把 dispatch.js 的路径直接写进 .cmd / .ps1：
 * cmd.exe 按系统代码页（中文机器是 936）解析批处理，Windows PowerShell 5.1 按 ANSI 解析 .ps1，
 * 我们写进去的是 UTF-8 路径，中文目录被读成乱码（`个人` → `涓汉`），
 * 表现为 `Cannot find module 'C:\...\涓汉\dsh-pkg-manager\bin\dispatch.js'`。
 * 所以壳子里只保留 ASCII（node 路径、本启动器路径、包管理器 id），真实路径存进 JSON，
 * 由这个启动器按 UTF-8 读出来再 import —— JSON 是 Node 解析的，不经过 cmd / PowerShell。
 */
function launcherSource() {
  return [
    '// dsh-pkg-manager · shim 启动器（自动生成，勿手改）',
    '//',
    '// .cmd / .ps1 壳子里不能出现非 ASCII 路径（cmd 按 936、PowerShell 5.1 按 ANSI 解析，中文会变乱码），',
    '// 因此真实路径放在同目录的 dispatch-target.json，这里读出来再跑。',
    "import { readFileSync } from 'node:fs'",
    "import path from 'node:path'",
    "import { fileURLToPath, pathToFileURL } from 'node:url'",
    '',
    'const here = path.dirname(fileURLToPath(import.meta.url))',
    "const targetFile = path.join(here, 'dispatch-target.json')",
    '',
    'let dispatchPath',
    'try {',
    "  dispatchPath = JSON.parse(readFileSync(targetFile, 'utf8')).dispatch",
    '} catch (error) {',
    '  console.error(`[dsh-pkg-manager] 读不到 ${targetFile}：${error?.message ?? error}`)',
    '  console.error(\'[dsh-pkg-manager] 在「设置 → 插件 → 包管理器 → 拦截」点一次「立即生成」重建 shim\')',
    '  process.exit(1)',
    '}',
    '',
    'const [managerId, ...rest] = process.argv.slice(2)',
    'if (!managerId) {',
    "  console.error('[dsh-pkg-manager] 缺少包管理器 id，这个启动器只应由 shim 调用')",
    '  process.exit(64)',
    '}',
    '',
    '// dispatch.js 读 process.argv：把入口位置摆成“node dispatch.js <id> <args...>”再加载它',
    'process.argv = [process.argv[0], dispatchPath, managerId, ...rest]',
    'await import(pathToFileURL(dispatchPath).href)',
    '',
  ].join('\n')
}

/** 壳子里出现的路径必须是纯 ASCII，否则 cmd / PowerShell 的编码转换一定会坏。 */
function isAsciiPath(value) {
  return /^[\x20-\x7e]*$/.test(value)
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

  const launcher = path.join(dir, 'launch.mjs')
  const targetFile = path.join(dir, 'dispatch-target.json')

  if (!isAsciiPath(launcher) || !isAsciiPath(node.command)) {
    return {
      ok: false,
      dir,
      files: [],
      error: `shim 目录或 node 路径含非 ASCII 字符（${launcher} / ${node.command}），cmd 与 PowerShell 解析时会乱码，请把 DSH_HOME 或 node 装到纯英文路径下`,
    }
  }

  await writeFile(launcher, launcherSource(), 'utf8')
  await writeFile(
    targetFile,
    `${JSON.stringify({ dispatch: dispatchScript(), generatedAt: new Date().toISOString() }, null, 2)}\n`,
    'utf8',
  )

  const wanted = new Set(config.managers.filter((item) => item.enabled).map((item) => item.id))
  const files = [launcher, targetFile]
  for (const manager of config.managers) {
    const targets = isWindows
      ? [path.join(dir, `${manager.id}.cmd`), path.join(dir, `${manager.id}.ps1`)]
      : [path.join(dir, manager.id)]
    if (!wanted.has(manager.id)) {
      for (const target of targets) await rm(target, { force: true })
      continue
    }
    if (isWindows) {
      await writeFile(targets[0], cmdShim(manager.id, node, launcher), 'utf8')
      await writeFile(targets[1], powershellShim(manager.id, node, launcher), 'utf8')
      files.push(targets[0], targets[1])
    } else {
      await writeFile(targets[0], posixShim(manager.id, node, launcher), { encoding: 'utf8', mode: 0o755 })
      files.push(targets[0])
    }
  }
  return { ok: true, dir, files, error: null, node, launcher, targetFile }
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

/** 读插件安装器当前的安装源配置（「添加插件」弹窗里那个下拉写的就是它）。 */
export function readPluginManagerRegistries(ctx) {
  const editor = service(ctx, 'configEditor')
  if (!editor) return null
  const entry = findPluginManagerEntry(editor)
  if (!entry) return null
  const layers = editor.configuration().find((item) => item.entry === entry)
  const merged = { ...(layers?.inherited ?? {}), ...(layers?.override ?? {}) }
  return {
    registry: typeof merged.registry === 'string' && merged.registry !== '' ? merged.registry : null,
    fallbackRegistries: Array.isArray(merged.fallbackRegistries) ? merged.fallbackRegistries.map(String) : [],
  }
}

/**
 * 把「添加插件」弹窗里的安装源同步成本插件的镜像源顺序。
 *
 * 不同步会怎样：弹窗里显示「默认安装源 registry.npmjs.org」，但 pnpm 走的是我们的 shim、
 * 实际第一个试的是 npmmirror —— 界面说的和做的不一样。
 * 开启接管时把 registry/fallbackRegistries 写成我们的列表；关闭时只清理「确实是我们写的」的那些。
 */
export async function syncPluginManagerRegistries(ctx, config, enabled) {
  const editor = service(ctx, 'configEditor')
  if (!editor) return { ok: false, error: '当前宿主没有 configEditor 服务' }
  const entry = findPluginManagerEntry(editor)
  if (!entry) return { ok: false, error: `没有找到插件安装器（${PLUGIN_MANAGER_NAME}）的配置条目` }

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
