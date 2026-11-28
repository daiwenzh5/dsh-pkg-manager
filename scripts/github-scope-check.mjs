/**
 * 验证 GitHub 加速的作用范围：只对「本插件派出去的那次调用」生效，不碰用户 gitconfig。
 *
 * 这是 m02215 那次纠正之后的核心约束，所以单独一个脚本盯着：
 * ① env 注入出来的配置能被 git 读到；② 不注入时 git 完全看不到；
 * ③ 用户仓库的 origin / push 地址没有被改写；④ dispatch 只对 git 地址才注入。
 *
 * 跑法：node scripts/github-scope-check.mjs
 * 需要网络的部分加 --net（会真去 ls-remote 一次镜像）。
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'

import { activePrefix, mirrorEnv, githubDefaults, normalizeGithub } from '../lib/github.js'
import { isGitSpec, gitAcceleratedEnv } from '../bin/dispatch.js'

const run = promisify(execFile)
const results = []

function check(name, ok, detail = '') {
  results.push({ name, ok: Boolean(ok), detail })
}

async function gitConfigGet(key, env) {
  try {
    const { stdout } = await run('git', ['config', '--get', key], { env })
    return stdout.trim()
  } catch {
    return ''
  }
}

const PREFIX = 'https://ghfast.top/'
const KEY = `url.${PREFIX}https://github.com/.insteadOf`

// ① 注入的键名与值正确，且不会挤掉调用方已有的 GIT_CONFIG_*
const baseEnv = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: 'probe' }
const injected = mirrorEnv(PREFIX, baseEnv)
check('env 追加而不是覆盖已有 GIT_CONFIG_*', injected.GIT_CONFIG_COUNT === '2', `count=${injected.GIT_CONFIG_COUNT}`)
check('env 键名正确', injected.GIT_CONFIG_KEY_1 === KEY, injected.GIT_CONFIG_KEY_1 ?? '(缺失)')
check('env 值指向 github.com', injected.GIT_CONFIG_VALUE_1 === 'https://github.com/', injected.GIT_CONFIG_VALUE_1 ?? '(缺失)')
check('保留调用方原有配置', injected.GIT_CONFIG_KEY_0 === 'user.name')

// ② 注入后 git 能读到，不注入时读不到（= 没有写任何文件）
check('注入后 git config 能读到改写规则', (await gitConfigGet(KEY, injected)) === 'https://github.com/')
check('未注入时 git 看不到该规则（未写文件）', (await gitConfigGet(KEY, process.env)) === '')

// ③ 用户自己的仓库地址没有被改写
const workdir = process.cwd()
const originUrl = (await run('git', ['remote', 'get-url', 'origin'], { cwd: workdir })).stdout.trim()
const pushUrl = (await run('git', ['remote', 'get-url', '--push', 'origin'], { cwd: workdir })).stdout.trim()
check('origin 仍是直连 github', originUrl === 'https://github.com/daiwenzh5/dsh-pkg-manager.git', originUrl)
check('push 地址仍是直连 github', pushUrl === 'https://github.com/daiwenzh5/dsh-pkg-manager.git', pushUrl)

// ④ 只有 git 地址才注入
const githubState = { ...githubDefaults(), active: PREFIX }
const config = { github: githubState }
check('npm 包名不注入', gitAcceleratedEnv(config, ['is-odd'], process.env).prefix === null)
check('github: 简写注入', gitAcceleratedEnv(config, ['github:octocat/Hello-World'], process.env).prefix === PREFIX)
check('git+https 注入', gitAcceleratedEnv(config, ['git+https://github.com/octocat/Hello-World.git'], process.env).prefix === PREFIX)
check('https 仓库地址注入', gitAcceleratedEnv(config, ['https://github.com/octocat/Hello-World.git'], process.env).prefix === PREFIX)
check('关闭加速时不注入', gitAcceleratedEnv({ github: { ...githubState, enabled: false } }, ['github:a/b'], process.env).prefix === null)
check('isGitSpec 不把版本号当 git', isGitSpec('react@18.2.0') === false)

// ⑤ activePrefix：第一个启用的源就是默认（顺序即优先级）；旧版的 active 字段不再参与；停用返回 null
check('activePrefix 取第一个启用源', activePrefix({ ...githubDefaults(), active: PREFIX }) === PREFIX)
check(
  'activePrefix 忽略旧版的 active（第二个源不会因为 active 变成默认）',
  activePrefix({ ...githubDefaults(), active: 'https://gh-proxy.com/' }) === 'https://ghfast.top/',
)
check('activePrefix 默认取第一个', activePrefix(githubDefaults()) === 'https://ghfast.top/')
check('activePrefix 关闭时为 null', activePrefix({ ...githubDefaults(), enabled: false }) === null)
const disabled = normalizeGithub({
  ...githubDefaults(),
  mirrors: githubDefaults().mirrors.map((item) => ({ ...item, enabled: false })),
})
check('全部停用时为 null', activePrefix(disabled) === null)

// ⑥ 需要网络：用注入的 env 走镜像真的能 ls-remote
if (process.argv.includes('--net')) {
  const started = Date.now()
  try {
    const { stdout } = await run(
      'git',
      ['-c', 'credential.helper=', 'ls-remote', '--exit-code', '--', `${PREFIX}https://github.com/octocat/Hello-World.git`, 'HEAD'],
      { env: injected, timeout: 30000 },
    )
    check('镜像 git 协议可用（ls-remote）', stdout.includes('HEAD'), `${Date.now() - started}ms`)
  } catch (error) {
    check('镜像 git 协议可用（ls-remote）', false, `${Date.now() - started}ms ${String(error?.message ?? error).slice(0, 120)}`)
  }
}

const failed = results.filter((row) => !row.ok)
for (const row of results) {
  console.log(`${row.ok ? 'PASS' : 'FAIL'}  ${row.name}${row.detail ? `  — ${row.detail}` : ''}`)
}
console.log(`\n${results.length - failed.length}/${results.length} 通过${failed.length ? `，${failed.length} 项失败` : ''}`)
process.exit(failed.length === 0 ? 0 : 1)
