// 验证 shim：重新生成，然后用 cmd 与 Windows PowerShell 5.1 各跑一次，
// 确认中文目录不再被解析成乱码（`个人` → `涓汉`）。
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { loadConfig } from '../lib/config.js'
import { writeShims, shimDir } from '../lib/intercept.js'

const { config } = await loadConfig()
const written = await writeShims(config, process.env)
console.log('writeShims:', written.ok, written.error ?? '')
console.log('shim 目录:', written.dir)
console.log('文件:', written.files.map((file) => path.basename(file)).join(', '))

const run = (label, file, args) => {
  try {
    const output = execFileSync(file, args, { encoding: 'utf8', timeout: 120000, stdio: ['ignore', 'pipe', 'pipe'] })
    console.log(`${label}:`, output.trim().split('\n').slice(-2).join(' | '))
  } catch (error) {
    console.log(`${label}: 失败 code=${error.status}`)
    const detail = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim()
    if (detail) console.log(detail.split('\n').slice(-6).join('\n'))
  }
}

const pnpmCmd = path.join(shimDir(), 'pnpm.cmd')
const pnpmPs1 = path.join(shimDir(), 'pnpm.ps1')

// 注意：node 26 不能直接 execFile 一个 .cmd（EINVAL，CVE-2024-27980 后的行为），
// 要走 cmd.exe —— 插件安装器实际也是这么起的，正好模拟真实调用。
const runViaCmd = (label, args) => {
  // 路径本身没有空格，不加引号：经过 node → cmd.exe 时引号会被转义成 `\"` 导致认不出来
  const command = `${pnpmCmd} ${args.join(' ')}`
  run(label, 'cmd.exe', ['/d', '/s', '/c', command])
}

runViaCmd('cmd pnpm --version', ['--version'])
runViaCmd('cmd pnpm view chalk version', ['view', 'chalk', 'version'])
run('ps1 pnpm --version', 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', pnpmPs1, '--version'])
run('ps1 pnpm view chalk version', 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', pnpmPs1, 'view', 'chalk', 'version'])
