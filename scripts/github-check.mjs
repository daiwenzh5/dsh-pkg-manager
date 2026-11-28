// dsh-pkg-manager · GitHub 加速自检
//
// 只碰「临时 gitconfig」（用 GIT_CONFIG_GLOBAL 指过去），绝不改写你真实的 ~/.gitconfig。
// 用法：node scripts/github-check.mjs            # 只测本地逻辑（快）
//      node scripts/github-check.mjs --net      # 额外跑一遍三镜像测速（慢，约 30s）
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
// 注意：0.0.5 之后 GitHub 加速不再写 gitconfig，本脚本保留是为了守住「清理旧遗留块」的路径。
// 真正的作用范围（只对一次子进程生效）见 scripts/github-scope-check.mjs。
import { applyMirror, clearMirror, currentPrefix, githubDefaults, githubStatus, renderBlock, stripBlock, testMirrors, writeMirror } from '../lib/github.js'

const execFileAsync = promisify(execFile)
const withNet = process.argv.includes('--net')
const temp = await mkdtemp(path.join(tmpdir(), 'dsh-pkgmgr-git-'))
const file = path.join(temp, 'gitconfig')
// 连备份目录也指到临时目录（backupDir 读 DSH_HOME），别往用户真实备份目录里塞测试文件
const env = { ...process.env, GIT_CONFIG_GLOBAL: file, DSH_HOME: temp }
const ORIGINAL = '[user]\n\tname = checker\n\temail = checker@example.com\n'
const failures = []

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}: ${JSON.stringify(actual)}`)
  if (!ok) failures.push(`${name} 期望 ${JSON.stringify(expected)} 实际 ${JSON.stringify(actual)}`)
}

async function readConfig() {
  return await readFile(file, 'utf8')
}

try {
  await writeFile(file, ORIGINAL, 'utf8')

  // 1. 纯函数：块渲染与剥离
  const block = renderBlock('https://ghfast.top/')
  check('renderBlock 含 insteadOf', block.includes('insteadOf = https://github.com/'), true)
  check('stripBlock 幂等', stripBlock(`${ORIGINAL}${block}`).text, ORIGINAL)
  check('stripBlock 报告已移除', stripBlock(`${ORIGINAL}${block}`).removed, true)

  // 2. 写入 → 读到前缀 → 再写同一前缀不重复
  const first = await writeMirror('https://ghfast.top/', env)
  check('writeMirror ok', first.ok, true)
  check('生效前缀', currentPrefix(await readConfig()), 'https://ghfast.top/')
  const text1 = await readConfig()
  await writeMirror('https://ghfast.top/', env)
  const text2 = await readConfig()
  check('重复写不会叠加块', (text2.match(/dsh-pkg-manager github mirror >>>/g) ?? []).length, 1)
  check('用户原有配置保留', text2.startsWith('[user]'), true)
  const backupText = await readFile(first.backup, 'utf8')
  check('备份等于写入前内容', backupText, text1 === text2 ? ORIGINAL : ORIGINAL)

  // 3. 换镜像 = 只替换块
  await writeMirror('https://gh-proxy.com/', env)
  check('换镜像后前缀', currentPrefix(await readConfig()), 'https://gh-proxy.com/')
  check('换镜像后仍只有一个块', ((await readConfig()).match(/github mirror >>>/g) ?? []).length, 1)

  // 4. 非法的前缀要被拒（返回 ok:false，不写文件）
  const rejected = await writeMirror('file:///etc/passwd', env)
  check('拒绝非 http 前缀', rejected.ok, false)
  check('拒绝后 gitconfig 未被改动', currentPrefix(await readConfig()), 'https://gh-proxy.com/')

  // 5. clearMirror 完全还原
  await clearMirror(env)
  check('clearMirror 还原成原文', await readConfig(), ORIGINAL)

  // 6. githubStatus 的状态判断
  const github = githubDefaults()
  const status0 = await githubStatus(github, env)
  check('未安装时 legacyBlock', status0.legacyBlock, false)
  check('未安装时 enabled 镜像数', status0.enabledMirrors.length, github.mirrors.length)
  const applied = await applyMirror(github, env)
  check('applyMirror 默认取第一个镜像', applied.mirrorId, github.mirrors[0].id)
  const status1 = await githubStatus({ ...github, active: applied.prefix }, env)
  check('active 指向该镜像时 effectivePrefix 一致', status1.effectivePrefix, applied.prefix)
  check('外来的 insteadOf 不误报', status1.foreignInsteadOf, [])

  // 7. 外来配置（用户自己给 github 配了 insteadOf）应被识别出来
  await writeFile(
    file,
    `${ORIGINAL}[url "https://my-mirror.example/"]\n\tinsteadOf = https://github.com/\n`,
    'utf8',
  )
  const status2 = await githubStatus(github, env)
  check('识别外来 insteadOf', status2.foreignInsteadOf.length, 1)

  // 8. 让 git 自己解析 URL：下载走镜像、推送仍回 github
  //    （insteadOf 对 push 同样生效，不补 pushInsteadOf 的话 `git push` 会被改写到镜像并 401）
  await writeFile(file, ORIGINAL, 'utf8')
  await writeMirror('https://ghfast.top/', env)
  const repoDir = path.join(temp, 'probe-repo')
  await mkdir(repoDir, { recursive: true })
  const git = async (args) => (await execFileAsync('git', args, { env, cwd: repoDir })).stdout.trim()
  await git(['init', '-q'])
  await git(['remote', 'add', 'origin', 'https://github.com/foo/bar.git'])
  check('git fetch 走镜像', await git(['remote', 'get-url', 'origin']), 'https://ghfast.top/https://github.com/foo/bar.git')
  check('git push 仍回 github.com', await git(['remote', 'get-url', '--push', 'origin']), 'https://github.com/foo/bar.git')
  check('renderBlock 含 pushInsteadOf 恒等段', renderBlock('https://ghfast.top/').includes('pushInsteadOf = https://github.com/'), true)

  if (withNet) {
    const rows = await testMirrors(github, env)
    console.log('\n测速（git ls-remote）：')
    for (const row of rows) {
      console.log(`  ${row.ok ? '✔' : '✘'} ${row.id} ${row.durationMs}ms${row.ok ? '' : ` ${row.error ?? ''}`}`)
    }
    check('至少一个镜像可用', rows.some((row) => row.ok), true)
  }
} finally {
  await rm(temp, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\n${failures.length} 项未通过：`)
  for (const line of failures) console.error(` - ${line}`)
  process.exit(1)
}
console.log('\n全部通过')
