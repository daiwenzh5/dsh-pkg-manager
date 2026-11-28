// 校验「打进来的 --registry 不再被吞掉」：分参 + 源顺序两件事。
//
// 背景：DSH「添加插件」弹窗里的「安装源」下拉，写进 pnpm 命令的就是 `--registry <url>`。
// 以前 dispatch 把这个参数丢掉，界面说「默认安装源」，实际仍先试 npmmirror —— 说一套做一套。
import { partition, registriesFor } from '../bin/dispatch.js'

let failed = 0
const check = (name, actual, expected) => {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (!ok) {
    failed += 1
    console.error(`✗ ${name}\n  期望 ${JSON.stringify(expected)}\n  实际 ${JSON.stringify(actual)}`)
  } else {
    console.log(`✓ ${name}`)
  }
}

// ── 分参
check('内联 --registry=', partition(['chalk', '--registry=https://a.example/']), {
  packages: ['chalk'],
  options: [],
  registryOverride: 'https://a.example/',
})
check('分开写的 --registry <url> 与其余选项', partition(['chalk', '--registry', 'https://b.example/', '--save-dev']), {
  packages: ['chalk'],
  options: ['--save-dev'],
  registryOverride: 'https://b.example/',
})
check('没有 --registry 时保持 null', partition(['chalk', '--save-dev']), {
  packages: ['chalk'],
  options: ['--save-dev'],
  registryOverride: null,
})
check('--registry 在末尾没跟值时忽略', partition(['chalk', '--registry']), {
  packages: ['chalk'],
  options: [],
  registryOverride: null,
})
check('--registry 后面跟的字符串按地址处理（与 npm 本身一致）', partition(['chalk', '--registry', 'is-odd']), {
  packages: ['chalk'],
  options: [],
  registryOverride: 'is-odd',
})

// ── 源顺序
const configured = [
  { id: 'npmmirror', name: 'npmmirror 淘宝源', url: 'https://registry.npmmirror.com/' },
  { id: 'npmjs', name: 'npm 官方源', url: 'https://registry.npmjs.org/' },
]
check('未指定源时原样使用配置顺序', registriesFor(configured, null), configured)
check('指定 npmjs 时它排最前且不重复', registriesFor(configured, 'https://registry.npmjs.org/'), [
  { id: 'override', name: '调用方指定 https://registry.npmjs.org/', url: 'https://registry.npmjs.org/' },
  { id: 'npmmirror', name: 'npmmirror 淘宝源', url: 'https://registry.npmmirror.com/' },
])
check('指定一个不在列表里的源时插到最前、其余全保留', registriesFor(configured, 'https://custom.example/'), [
  { id: 'override', name: '调用方指定 https://custom.example/', url: 'https://custom.example/' },
  ...configured,
])

if (failed > 0) {
  console.error(`\n${failed} 项断言失败`)
  process.exit(1)
}
console.log('\n全部通过：--registry 会被尊重，且排在回退链最前。')
