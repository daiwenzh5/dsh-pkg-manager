// 「安装时按优先级挑管理器」的选择逻辑自检。
// 只跑纯函数，不碰真实包管理器；端到端验证见 README 里的 shim 说明。
import { chooseInstallManager } from '../bin/dispatch.js'
import { DEFAULT_CONFIG, normalizeConfig, deepClone } from '../lib/config.js'

let failed = 0
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) failed += 1
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(actual)}`)
}

const withConfig = (mutate) => {
  const config = normalizeConfig(deepClone(DEFAULT_CONFIG))
  mutate(config)
  return config
}

const disable = (config, ...ids) => {
  for (const id of ids) {
    const manager = config.managers.find((item) => item.id === id)
    if (manager) manager.enabled = false
  }
}

console.log('=== 默认配置（preferManager=true，priority=nub>bun>pnpm>yarn>npm）===')
check('宿主喊 pnpm → 用 nub', chooseInstallManager(withConfig(() => {}), 'pnpm'), 'nub')
check('宿主喊 npm → 仍是 nub', chooseInstallManager(withConfig(() => {}), 'npm'), 'nub')
check('宿主喊 bun → 仍是 nub', chooseInstallManager(withConfig(() => {}), 'bun'), 'nub')

console.log('\n=== 关掉开关就退回旧行为 ===')
check(
  'preferManager=false 时照调用方走',
  chooseInstallManager(withConfig((c) => (c.intercept.preferManager = false)), 'pnpm'),
  'pnpm',
)

console.log('\n=== 依次回退 ===')
check('nub 停用 → bun', chooseInstallManager(withConfig((c) => disable(c, 'nub')), 'pnpm'), 'bun')
check(
  'nub/bun 停用 → pnpm',
  chooseInstallManager(withConfig((c) => disable(c, 'nub', 'bun')), 'pnpm'),
  'pnpm',
)
check(
  'nub/bun/pnpm 停用 → yarn',
  chooseInstallManager(withConfig((c) => disable(c, 'nub', 'bun', 'pnpm')), 'npm'),
  'yarn',
)

console.log('\n=== priority 顺序说了算 ===')
check(
  'priority 改成 pnpm 优先',
  chooseInstallManager(withConfig((c) => (c.priority = ['pnpm', 'nub'])), 'npm'),
  'pnpm',
)

console.log('\n=== 没有安装模板的条目不会被选中 ===')
check(
  'priority 里塞了不存在/无模板的 id 时跳过',
  chooseInstallManager(withConfig((c) => (c.priority = ['pipx', 'nub'])), 'pnpm'),
  'nub',
)

console.log('')
if (failed > 0) {
  console.log(`${failed} 项失败`)
  process.exit(1)
}
console.log('全部通过：安装时按 nub>bun>pnpm>yarn>npm 挑第一个启用且有安装模板的管理器。')
