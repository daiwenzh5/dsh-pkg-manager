import { loadConfig } from '../lib/config.js'
import { detectAll } from '../lib/detect.js'
import { checkLatest, compareVersions } from '../lib/latest.js'

const { config } = await loadConfig()
const detected = await detectAll(config, process.env)

console.log('compareVersions 11.20.0 vs 12.2.3 =>', compareVersions('11.20.0', '12.2.3'))
console.log('compareVersions 4.19.0 vs 4.19.0 =>', compareVersions('4.19.0', '4.19.0'))
console.log('compareVersions 1.4.5 vs 1.4.10 =>', compareVersions('1.4.5', '1.4.10'))

for (const manager of config.managers) {
  const row = detected.managers.find((item) => item.id === manager.id)
  const started = Date.now()
  const result = await checkLatest(manager, row, config, { timeoutMs: 6000 })
  console.log(
    `${manager.id}: current=${result.current} latest=${result.latest} outdated=${result.outdated} upgradable=${result.upgradable} ms=${Date.now() - started} ${result.error ?? `via ${result.registryName}`}`,
  )
}
