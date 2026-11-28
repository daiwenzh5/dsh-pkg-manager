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
import { runWithFallback, orderedRegistries, hasInstallTemplate } from '../lib/runner.js'
import { runCapture } from '../lib/exec.js'
import { activePrefix, mirrorEnv } from '../lib/github.js'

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

/**
 * 把「包名 + 选项」分开，并单独拎出调用方显式指定的 registry。
 *
 * 为什么不能直接丢掉 --registry：「添加插件」弹窗里那个「安装源」下拉写的就是
 * `--registry <url>`，以前这里把它吞了，导致界面说「默认安装源 registry.npmjs.org」、
 * 实际仍先试 npmmirror。现在显式指定的一律排到最前面，其余源仍作回退。
 */
function partition(args) {
  const packages = []
  const options = []
  let registryOverride = null
  for (let i = 0; i < args.length; i += 1) {
    const item = args[i]
    const inline = /^--?registry=(.+)$/i.exec(item)
    if (inline) {
      registryOverride = inline[1].trim() || null
      continue
    }
    if (/^--?registry$/i.test(item)) {
      const value = args[i + 1]
      if (value && !value.startsWith('-')) {
        registryOverride = value.trim() || null
        i += 1
      }
      continue
    }
    if (item.startsWith('-')) options.push(item)
    else packages.push(item)
  }
  return { packages, options, registryOverride }
}

/**
 * 组装本轮要尝试的镜像源：调用方显式点名的源排最前（去重），其余按配置顺序继续回退。
 */
function registriesFor(configured, registryOverride) {
  if (!registryOverride) return configured
  return [
    { id: 'override', name: `调用方指定 ${registryOverride}`, url: registryOverride },
    ...configured.filter((item) => item.url !== registryOverride),
  ]
}

/**
 * 判断这次要装的是不是一个 git 地址（GitHub / 任意 git 仓库），而不是 npm 包名。
 *
 * GitHub 安装走的是 `pnpm add github:owner/repo`，pnpm 内部再调 git clone，
 * 所以加速只能靠 git 的 url 改写；npm 包名则完全不受影响。
 */
function isGitSpec(spec) {
  const value = String(spec ?? '').trim()
  if (value === '') return false
  return (
    /^(?:github|gitlab|bitbucket|gist):/i.test(value) ||
    /^git\+/i.test(value) ||
    /^git@/i.test(value) ||
    /^ssh:\/\//i.test(value) ||
    /^https?:\/\//i.test(value)
  )
}

/**
 * 只为「本次安装 git 地址」准备环境变量：临时注入 `url.<mirror>.insteadOf`。
 *
 * 刻意不写 `~/.gitconfig`：那是全局的，会连用户自己 `git push` 的地址一起改写。
 * 这里用的是 git 的 `GIT_CONFIG_*` 环境变量，只影响本次 pnpm 及其 git 子进程。
 */
function gitAcceleratedEnv(config, packages, env) {
  const hasGit = packages.some(isGitSpec)
  if (!hasGit) return { env, prefix: null }
  const prefix = activePrefix(config?.github ?? config)
  if (!prefix) return { env, prefix: null }
  return { env: mirrorEnv(prefix, env), prefix }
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

/** 只试着挑这一个 id，不做优先级回退（安装时要把「换成谁」这件事说清楚）。 */
async function pickOne(config, id, env) {
  const manager = config.managers.find((item) => item.id === id && item.enabled)
  if (!manager) return null
  const location = await whichCommand(manager.command, env)
  return location ? { manager, location } : null
}

/**
 * 安装时该让谁干活。
 *
 * 背景：DSH 的插件安装器写死了喊 `pnpm`，shim 收到的也是 `pnpm`。如果老老实实按
 * 调用方喊的名字走，配置里的 `nub > bun > pnpm > yarn > npm` 就永远只在「没点名」时生效，
 * 「优先用 nub」形同虚设。所以这里按 priority 链重新挑：挑第一个「启用 + 有安装模板」的，
 * 拿不到就退回调用方点名的那个。`intercept.preferManager=false` 时完全退回旧行为。
 */
function chooseInstallManager(config, requested) {
  if (config?.intercept?.preferManager === false) return requested
  const chain = [...new Set([...(config.priority ?? []), requested].filter(Boolean))]
  for (const id of chain) {
    const manager = config.managers.find((item) => item.id === id && item.enabled)
    if (manager && hasInstallTemplate(id)) return id
  }
  return requested
}

/** 按 priority 链挑一个「真的能跑」的管理器来执行安装。 */
async function pickInstallManager(config, requested, env) {
  const chain = [...new Set([chooseInstallManager(config, requested), ...(config.priority ?? []), requested].filter(Boolean))]
  for (const id of chain) {
    if (!hasInstallTemplate(id)) continue
    const hit = await pickOne(config, id, env)
    if (hit) return hit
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
  const { packages, options, registryOverride } = partition(after)
  if (packages.length === 0) {
    const result = await runCapture([location, ...rest], { env, timeoutMs: 600000 })
    process.stdout.write(result.stdout ? `${result.stdout}\n` : '')
    process.stderr.write(result.stderr ? `${result.stderr}\n` : '')
    process.exit(result.code ?? 1)
  }

  // 真正干活的管理器：默认按 priority 链挑（见 chooseInstallManager 的注释）
  const installPick = config.intercept?.preferManager === false ? null : await pickInstallManager(config, manager.id, env)
  const installManager = installPick?.manager ?? manager
  const installLocation = installPick?.location ?? location
  if (installManager.id !== manager.id) {
    process.stderr.write(
      `[dsh-pkg-manager] 按优先级用 ${installManager.id} 执行安装（调用方请求的是 ${manager.id}）\n`,
    )
  }

  const configured = orderedRegistries(config)
  const registries = registriesFor(configured, registryOverride)
  if (registries.length === 0) {
    process.stderr.write('[dsh-pkg-manager] 没有启用的镜像源，无法安装。\n')
    process.exit(1)
  }

  process.stderr.write(
    `[dsh-pkg-manager] ${installManager.id} ${verb} ${packages.join(' ')} · 镜像源顺序 ${registries
      .map((item) => item.name)
      .join(' → ')}${config.fallback.enabled ? '' : '（回退已关闭）'}\n`,
  )

  // 换管理器会换锁文件：pnpm 工作区里用 nub 装，会多出一个 nub.lock，和 pnpm-lock.yaml 各记各的
  if (installManager.id !== manager.id) {
    const { existsSync } = await import('node:fs')
    const pnpmLock = path.join(process.cwd(), 'pnpm-lock.yaml')
    const pnpmWorkspace = path.join(process.cwd(), 'pnpm-workspace.yaml')
    if (existsSync(pnpmLock) || existsSync(pnpmWorkspace)) {
      process.stderr.write(
        `[dsh-pkg-manager] 注意：当前目录是 pnpm 工作区，改用 ${installManager.id} 安装会生成它自己的锁文件，` +
          `不会写进 pnpm-lock.yaml。要避免的话，在面板里关掉「安装时按优先级挑包管理器」。\n`,
      )
    }
  }

  const accelerated = gitAcceleratedEnv(config, packages, env)
  if (accelerated.prefix) {
    process.stderr.write(`[dsh-pkg-manager] GitHub 加速只对本次调用生效：${accelerated.prefix}\n`)
  }

  const outcome = await runWithFallback(installManager, config, packages.join(' '), {
    env: accelerated.env,
    extraArgs: options,
    registries,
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

/** 只有真的被当作脚本跑（shim → launch.mjs → 本文件）时才执行；被测试 import 时只导出纯函数。 */
const invokedAsScript = typeof process.argv[1] === 'string' && /dispatch\.m?js$/i.test(process.argv[1])
if (invokedAsScript) {
  main().catch((error) => {
    process.stderr.write(`[dsh-pkg-manager] 分发器异常：${error?.stack ?? error}\n`)
    process.exit(1)
  })
}

export { partition, registriesFor, isGitSpec, gitAcceleratedEnv, chooseInstallManager }