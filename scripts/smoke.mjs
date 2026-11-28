// 冒烟测试：不依赖 DSH 宿主，直接跑 Host 半边的库函数。
// 用法：node scripts/smoke.mjs
import { loadConfig, normalizeConfig, DEFAULT_CONFIG } from '../lib/config.js'
import { detectAll } from '../lib/detect.js'
import { cacheStatsOf, dirSize, formatBytes } from '../lib/cache.js'
import { orderedRegistries, buildInstallArgv } from '../lib/runner.js'
import { fileURLToPath } from 'node:url'

const line = (title) => console.log(`\n=== ${title} ===`)

line('配置文件加载')
const loaded = await loadConfig()
console.log('existed:', loaded.existed, 'error:', loaded.error)
console.log('managers:', loaded.config.managers.map((m) => m.id).join(', '))
console.log('priority:', loaded.config.priority.join(' > '))
console.log('registries:', loaded.config.registries.map((r) => `${r.order}:${r.id}${r.enabled ? '' : '(off)'}`).join(' '))

line('归一化：脏数据不该炸')
const messy = normalizeConfig({
  managers: [{ id: 'pnpm', enabled: false }],
  registries: [{ id: 'x', url: 'https://a.example' }, { id: 'y', url: 'https://b.example', order: 1 }],
  priority: ['nope', 'pnpm'],
  fallback: { maxAttempts: -5 },
})
console.log('managers 补齐到:', messy.managers.length, messy.managers.map((m) => m.id).join(','))
console.log('registries 顺序:', messy.registries.map((r) => `${r.order}:${r.id}`).join(' '))
console.log('priority 过滤后:', messy.priority.join(' > '))
console.log('maxAttempts 钳到:', messy.fallback.maxAttempts)

line('包管理器探测')
const detected = await detectAll(loaded.config)
for (const row of detected.managers) {
  console.log(`${row.id}\tfound=${row.found}\tversion=${row.version ?? '-'}\tpath=${row.path ?? '-'}${row.error ? `\terror=${row.error}` : ''}`)
}
console.log('preferred:', detected.preferred)

line('镜像源顺序与命令行')
console.log(orderedRegistries(loaded.config).map((r) => r.id).join(' -> '))
const pnpm = loaded.config.managers.find((m) => m.id === 'pnpm')
for (const registry of orderedRegistries(loaded.config)) {
  console.log(buildInstallArgv(pnpm, 'chalk@5', registry).join(' '))
}
console.log('带选项:', buildInstallArgv(pnpm, 'chalk', orderedRegistries(loaded.config)[0], { extraArgs: ['--save-dev'] }).join(' '))

line('缓存统计（只测 npm，超时 1500ms）')
const npmRow = detected.managers.find((r) => r.id === 'npm')
if (npmRow?.found) {
  const stat = await cacheStatsOf({ ...loaded.config.managers.find((m) => m.id === 'npm') }, npmRow, { cache: { statsTimeoutMs: 1500 } })
  console.log(stat.cacheDir, formatBytes(stat.bytes), `files=${stat.files}`, `partial=${stat.partial}`, stat.error ?? '')
} else {
  console.log('npm 未探测到，跳过')
}

line('目录体积（对项目自身，应瞬间完成）')
const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const size = await dirSize(projectRoot, { timeoutMs: 2000 })
console.log(formatBytes(size.bytes), `files=${size.files}`, `partial=${size.partial}`)

line('默认配置自洽')
console.log('DEFAULT_CONFIG 里 managers 数量:', DEFAULT_CONFIG.managers.length)
