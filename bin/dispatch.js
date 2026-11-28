#!/usr/bin/env node
// dsh-pkg-manager · 命令分发器
//
// 这是 shim 背后真正干活的东西。调用形态：dispatch.js <managerId> [用户原本敲的参数...]
// 例如 shim `pnpm.cmd` 收到 `pnpm add chalk --save-dev`，会变成
// `node dispatch.js pnpm add chalk --save-dev`。
//
// 行为：安装类命令（add/install/i）走「多镜像源逐个回退」；查询类命令（view/info）原样透传，
// 保证 stdout 只有包管理器自己的输出（插件安装器要解析 JSON，加一行日志就会炸）。
import { appendFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { loadConfig, configDir } from '../lib/config.js'
import { whichCommand } from '../lib/detect.js'
import { runWithFallback, orderedRegistries } from '../lib/runner.js'
import { runCapture } from '../lib/exec.js'

const INSTALL_VERBS = new Set(['add', 'install', 'i', 'ci', 'a'])
const PASSTHROUGH_VERBS = new Set(['view', 'info', 'show', 'outdated', 'list', 'ls', 'why', 'explain'])

function splitArgs(argv) {
  const verb = argv.find((item) => !item.startsWith('-')) ?? ''
  const index = argv.indexOf(verb)
  return {
    verb,
    before: index === -1 ? argv : argv.slice(0, index),
    after: index === -1 ? [] : argv.slice(index + 1),
  }
}

/** 把「包名 + 选项」分开：选项保留，registry 覆盖掉（要用我们自己的镜像源）。 */
function partition(args) {
  const packages = []
  const options = []
  for (let i = 0; i < args.length; i += 1) {
    const item = args[i]
    if (item.startsWith('--registry') || item.startsWith('-registry')) {
      // 丢掉调用方自带的 registry，改用本插件配置的顺序
      if (!item.includes('=')) i += 1
      continue
    }
    if (item.startsWith('-')) options.push(item)
    else packages.push(item)
  }
  return { packages, options }
}

async function log(line) {
  try {
    const dir = path.join(configDir(), 'logs')
    await mkdir(dir, { recursive: true })
    const stamp = new Date().toISOString()
    await appendFile(path.join(dir, 'dispatch.log'), `${stamp} ${line}\n`, 'utf8')
  } catch {
    // 日志失败不影响命令
  }
}

/** 按「调用方指定的管理器优先，其次配置优先级」挑第一个真实存在的。 */
async function pickManager(config, requested, env, allowed = null) {
  const order = [requested, ...config.priority].filter(Boolean)
  const seen = new Set()
  for (const id of order) {
    if (seen.has(id)) continue
    if (allowed && !allowed.includes(id)) continue
    seen.add(id)
    const manager = config.managers.find((item) => item.id === id && item.enabled)
    if (!manager) continue
    const location = await whichCommand(manager.command, env)
    if (location) return { manager, location }
  }
  return null
}

async function main() {
  const [requested, ...rest] = process.argv.slice(2)
  const config = (await loadConfig()).config
  const env = process.env

  // 调用方必须点明是哪个包管理器：shim 的壳子名就是它。写错的 id 一律拒绝，
  // 绝不悄悄换一个「别的包管理器」去装东西（那会往错误的目录里塞依赖）。
  if (!requested || !config.managers.some((item) => item.id === requested)) {
    process.stderr.write(
      `[dsh-pkg-manager] 未知的包管理器标识：${requested ?? '(空)'}。可用：${config.managers
        .map((item) => item.id)
        .join(' / ')}\n`,
    )
    process.exit(64)
  }

  const picked = await pickManager(config, requested, env)

  if (!picked) {
    process.stderr.write(
      `[dsh-pkg-manager] 找不到可用的包管理器（请求 ${requested}）。请在 DSH 设置 → 插件 → 包管理器里检查启停状态。\n`,
    )
    process.exit(127)
  }

  const { manager, location } = picked
  const { verb, before, after } = splitArgs(rest)

  // 查询类：原样透传，不走回退（换源查版本没意义，而且会打出多余输出）
  // 注意：插件安装器用 `pnpm view <pkg> --json` 拿版本列表，stdout 必须干净。
  if (PASSTHROUGH_VERBS.has(verb)) {
    // 只允许 view 语义明确兼容的管理器接这个活（bun/yarn 的 view 语义不同，不参与）
    const viewCapable = await pickManager(config, requested, env, ['pnpm', 'npm', 'nub'])
    if (viewCapable) {
      const result = await runCapture([viewCapable.location, ...before, verb, ...after], {
        env,
        timeoutMs: 120000,
      })
      process.stdout.write(result.stdout ? `${result.stdout}\n` : '')
      if (result.code !== 0) process.stderr.write(result.stderr ? `${result.stderr}\n` : '')
      await log(`${requested} ${verb} (透传 ${viewCapable.manager.id}) code=${result.code}`)
      process.exit(result.code ?? 1)
    }
  }

  if (!INSTALL_VERBS.has(verb)) {
    // 其他命令（run/build/test/exec/dlx…）同样原样透传，只是把 cwd 与交互留给子进程
    const result = await runCapture([location, ...rest], { env, timeoutMs: 600000 })
    process.stdout.write(result.stdout ? `${result.stdout}\n` : '')
    process.stderr.write(result.stderr ? `${result.stderr}\n` : '')
    await log(`${requested} ${rest.join(' ')} (透传 ${manager.id}) code=${result.code}`)
    process.exit(result.code ?? 1)
  }

  // 安装类：走多镜像源逐个回退
  const { packages, options } = partition(after)
  if (packages.length === 0) {
    const result = await runCapture([location, ...rest], { env, timeoutMs: 600000 })
    process.stdout.write(result.stdout ? `${result.stdout}\n` : '')
    process.stderr.write(result.stderr ? `${result.stderr}\n` : '')
    process.exit(result.code ?? 1)
  }

  const registries = orderedRegistries(config)
  if (registries.length === 0) {
    process.stderr.write('[dsh-pkg-manager] 没有启用的镜像源，无法安装。\n')
    process.exit(1)
  }

  process.stderr.write(
    `[dsh-pkg-manager] ${manager.id} ${verb} ${packages.join(' ')} · 镜像源顺序 ${registries
      .map((item) => item.name)
      .join(' → ')}${config.fallback.enabled ? '' : '（回退已关闭）'}\n`,
  )

  const outcome = await runWithFallback(manager, config, packages.join(' '), {
    env,
    extraArgs: options,
    onAttempt: (record) => {
      // 进度只写 stderr：stdout 留给包管理器
      process.stderr.write(
        `[dsh-pkg-manager] ${record.registryName} ${record.ok ? '成功' : '失败'}（${record.durationMs}ms${
          record.timedOut ? '，超时' : ''
        }）\n`,
      )
    },
  })

  const last = outcome.attempts[outcome.attempts.length - 1]
  if (outcome.ok) {
    process.stdout.write(last?.stdoutTail ?? '')
    process.stdout.write('\n')
    await log(`${requested} ${verb} ${packages.join(' ')} OK via ${outcome.successRegistry?.name}`)
    process.exit(0)
  }

  if (last?.stdoutTail) process.stdout.write(`${last.stdoutTail}\n`)
  if (last?.stderrTail) process.stderr.write(`${last.stderrTail}\n`)
  await log(`${requested} ${verb} ${packages.join(' ')} FAILED all registries`)
  process.stderr.write(`[dsh-pkg-manager] 全部镜像源都失败了：${outcome.error}\n`)
  process.exit(1)
}

main().catch((error) => {
  process.stderr.write(`[dsh-pkg-manager] 分发器异常：${error?.stack ?? error}\n`)
  process.exit(1)
})
