// 回退演示：临时把一个不可达镜像源排到最前，验证 dispatch 会切换并最终成功。
// 跑完自动还原配置文件。
import { mkdir, writeFile, rm, readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { loadConfig, saveConfig, configFile } from '../lib/config.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const tmpDir = path.join(here, '.tmp-fallback')
const dispatch = path.join(here, '..', 'bin', 'dispatch.js')

const original = existsSync(configFile()) ? await readFile(configFile(), 'utf8') : null

await mkdir(tmpDir, { recursive: true })
await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ name: 'dsh-pkg-manager-fallback-demo', version: '0.0.0', private: true }, null, 2))

const { config } = await loadConfig()
const patched = JSON.parse(JSON.stringify(config))
patched.registries = [
  { id: 'dead', name: '故意不可达的源', url: 'https://registry.invalid.example/', enabled: true, order: 10 },
  ...config.registries.map((item, index) => ({ ...item, order: (index + 2) * 10 })),
]
patched.fallback = { ...config.fallback, enabled: true, maxAttempts: 2, perAttemptTimeoutMs: 20000 }
await saveConfig(patched)
console.log('已写入测试配置：第一个源故意不可达，最多尝试 2 个')

const child = spawn(process.execPath, [dispatch, 'pnpm', 'add', 'is-odd', '--save-dev'], {
  cwd: tmpDir,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env },
})
let out = ''
let err = ''
child.stdout.on('data', (c) => (out += c))
child.stderr.on('data', (c) => (err += c))
const code = await new Promise((resolve) => child.on('close', resolve))

console.log('exit =', code)
console.log('--- stderr（进度）---')
console.log(err.trim())
console.log('--- stdout（包管理器输出，末尾）---')
console.log(out.trim().split(/\r?\n/).slice(-8).join('\n'))

// 还原
if (original === null) await rm(configFile(), { force: true })
else await writeFile(configFile(), original, 'utf8')
await rm(tmpDir, { recursive: true, force: true })
console.log('\n已还原配置并清理临时目录')
