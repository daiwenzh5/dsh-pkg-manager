// dsh-pkg-manager · Client 半边
//
// 一个设置页（设置 → 插件 → 包管理器），四块内容：包管理器 / 镜像源 / 缓存 / 拦截。
// 所有「碰机器」的操作都通过 Host 路由 POST /api/pkg-manager 转发，这里只画界面。
window.__ModuleLoader__.load({
  id: 'dsh-pkg-manager',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useMemo } = React

    const API = '/api/pkg-manager'

    async function call(method, args) {
      const response = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, args: args ?? {} }),
      })
      let payload = null
      try {
        payload = await response.json()
      } catch {
        throw new Error(`Host 返回了非 JSON 响应（HTTP ${response.status}）`)
      }
      if (!payload || payload.ok !== true) throw new Error(payload?.error || `调用 ${method} 失败`)
      return payload.value
    }

    const CSS = `
.dpm-root { display: flex; flex-direction: column; gap: 16px; padding: 4px 2px 24px; color: var(--dsw-alias-label-primary); font-size: 13px; }
.dpm-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.dpm-title { font-size: 16px; font-weight: 600; margin: 0; }
.dpm-sub { color: var(--dsw-alias-label-secondary); font-size: 12px; margin-top: 4px; line-height: 1.6; }
.dpm-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dpm-tab { appearance: none; border: 0; background: transparent; color: var(--dsw-alias-label-secondary); font-size: 13px; padding: 8px 12px; cursor: pointer; border-bottom: 2px solid transparent; }
.dpm-tab[data-active="true"] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); font-weight: 600; }
.dpm-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); overflow: hidden; }
.dpm-card-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dpm-card-title { font-weight: 600; font-size: 13px; }
.dpm-card-body { padding: 4px 0; }
.dpm-row { display: flex; align-items: center; gap: 12px; padding: 10px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dpm-row:last-child { border-bottom: 0; }
.dpm-col { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.dpm-name { font-weight: 600; }
.dpm-mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; color: var(--dsw-alias-label-secondary); word-break: break-all; }
.dpm-badge { display: inline-flex; align-items: center; gap: 4px; font-size: 11px; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.dpm-badge[data-tone="ok"] { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
.dpm-badge[data-tone="bad"] { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.dpm-badge[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); border-color: var(--dsw-alias-state-warn-primary); }
.dpm-badge[data-tone="brand"] { color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.dpm-aside { display: flex; align-items: center; gap: 8px; flex-shrink: 0; margin-left: auto; }
.dpm-hint { font-size: 11px; line-height: 1; white-space: nowrap; color: var(--dsw-alias-label-caption); }
.dpm-hint-warn { color: var(--dsw-alias-state-warn-primary); }
.dpm-card-head .dpm-note { flex: 1; min-width: 0; }
.dpm-btn { appearance: none; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 4px 10px; font-size: 12px; cursor: pointer; white-space: nowrap; }
.dpm-btn:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.dpm-btn:disabled { opacity: .45; cursor: not-allowed; }
.dpm-btn[data-kind="primary"] { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-bg-base); }
.dpm-btn[data-kind="danger"] { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.dpm-btn[data-kind="icon"] { padding: 3px 7px; }
.dpm-input { appearance: none; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 5px 8px; font-size: 12px; min-width: 0; flex: 1; font-family: inherit; }
.dpm-input:focus { outline: none; border-color: var(--dsw-alias-brand-primary); }
.dpm-switch { position: relative; width: 34px; height: 19px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l3); background: var(--dsw-alias-bg-layer-3); cursor: pointer; flex-shrink: 0; padding: 0; transition: background .15s, border-color .15s; }
.dpm-switch[data-on="true"] { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.dpm-switch::after { content: ""; position: absolute; top: 2px; left: 2px; width: 13px; height: 13px; border-radius: 50%; background: var(--dsw-alias-label-secondary); transition: transform .15s, background .15s; }
.dpm-switch[data-on="true"]::after { transform: translateX(17px); background: var(--dsw-alias-bg-base); }
.dpm-notice { border-radius: 8px; padding: 8px 12px; font-size: 12px; line-height: 1.6; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.dpm-notice[data-tone="ok"] { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
.dpm-notice[data-tone="bad"] { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dpm-note { color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 1.6; }
.dpm-empty { padding: 18px 14px; color: var(--dsw-alias-label-secondary); font-size: 12px; text-align: center; }
.dpm-log { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 11px; line-height: 1.7; background: var(--dsw-alias-bg-layer-2); border-radius: 8px; padding: 10px 12px; max-height: 220px; overflow: auto; white-space: pre-wrap; word-break: break-all; }
.dpm-stat { display: flex; gap: 20px; padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.dpm-stat-item { display: flex; flex-direction: column; gap: 2px; }
.dpm-stat-value { font-size: 18px; font-weight: 600; }
.dpm-inline { display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0; }
.dpm-row[draggable="true"] { cursor: grab; }
.dpm-row[data-dragging="true"] { opacity: .45; }
.dpm-row[data-drop="true"] { box-shadow: inset 0 2px 0 0 var(--dsw-alias-brand-primary); }
.dpm-grip { display: inline-flex; align-items: center; color: var(--dsw-alias-label-tertiary); flex-shrink: 0; }
.dpm-icon-btn { appearance: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border-radius: 7px; border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; flex-shrink: 0; }
.dpm-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-3); color: var(--dsw-alias-label-primary); }
.dpm-icon-btn[data-kind="danger"]:hover:not(:disabled) { background: transparent; color: var(--dsw-alias-state-error-primary); }
.dpm-icon-btn:disabled { opacity: .4; cursor: not-allowed; }
`

    function Switch(props) {
      return h('button', {
        type: 'button',
        className: 'dpm-switch',
        'data-on': props.value ? 'true' : 'false',
        disabled: props.disabled,
        'aria-label': props.label || '开关',
        onClick: () => props.onChange(!props.value),
      })
    }

    function Badge(props) {
      return h('span', { className: 'dpm-badge', 'data-tone': props.tone || '' }, props.children)
    }

    const ICON_PATHS = {
      trash: 'M4 7h16M9 7V5h6v2M6 7l1 12h10l1-12M10 11v5M14 11v5',
      bolt: 'M13 3 5 13h5l-1 8 8-10h-5l1-8Z',
      grip: 'M9 7h6M9 12h6M9 17h6',
    }

    /** 自带图标（不用宿主的 primitives 包，客户端拿不到）。 */
    function Icon(props) {
      const size = props.size ?? 14
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
          focusable: 'false',
        },
        h('path', { d: ICON_PATHS[props.name] || ICON_PATHS.grip }),
      )
    }

    function formatBytes(bytes) {
      if (bytes === null || bytes === undefined) return '—'
      const units = ['B', 'KB', 'MB', 'GB', 'TB']
      let value = bytes
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
      }
      return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
    }

    function ManagerPanel() {
      const [state, setState] = useState(null)
      const [tab, setTab] = useState('managers')
      const [busy, setBusy] = useState('')
      const [notice, setNotice] = useState(null)
      const [cache, setCache] = useState(null)
      const [logs, setLogs] = useState([])
      const [tests, setTests] = useState({})
      const [latest, setLatest] = useState({})
      const [latestBusy, setLatestBusy] = useState('')
      const [draft, setDraft] = useState({ name: '', url: '' })
      const [ghDraft, setGhDraft] = useState({ name: '', prefix: '' })
      const [drag, setDrag] = useState(null)
      const [dropAt, setDropAt] = useState('')
      const [error, setError] = useState(null)

      const config = state?.config ?? null
      const detectedById = useMemo(() => {
        const map = new Map()
        for (const row of state?.detected?.managers ?? []) map.set(row.id, row)
        return map
      }, [state])

      const load = useCallback(async () => {
        try {
          const next = await call('config.get')
          setState(next)
          setError(null)
        } catch (problem) {
          setError(String(problem?.message ?? problem))
        }
      }, [])

      useEffect(() => {
        void load()
      }, [load])

      const run = useCallback(async (key, task) => {
        setBusy(key)
        try {
          await task()
        } catch (problem) {
          setNotice({ tone: 'bad', text: String(problem?.message ?? problem) })
        } finally {
          setBusy('')
        }
      }, [])

      const persist = useCallback(
        async (mutator, successText) => {
          if (!config) return
          const next = JSON.parse(JSON.stringify(config))
          mutator(next)
          const saved = await call('config.save', { config: next })
          setState(saved)
          if (successText) setNotice({ tone: 'ok', text: successText })
        },
        [config],
      )

      const patchManager = (id, change) =>
        run('manager', async () => {
          await persist((next) => {
            const item = next.managers.find((row) => row.id === id)
            if (item) change(item)
          })
        })

      const patchRegistry = (id, change) =>
        run('registry', async () => {
          await persist((next) => {
            const item = next.registries.find((row) => row.id === id)
            if (item) change(item)
          })
        })


      /** 把 fromId 拖到 toId 的位置，重排后把 order 归一成 10、20、30… */
      const reorderRegistry = (fromId, toId) =>
        run('registry', async () => {
          await persist((next) => {
            const list = [...next.registries].sort((a, b) => a.order - b.order)
            const from = list.findIndex((row) => row.id === fromId)
            const to = list.findIndex((row) => row.id === toId)
            if (from < 0 || to < 0 || from === to) return
            const [item] = list.splice(from, 1)
            list.splice(to, 0, item)
            list.forEach((row, position) => {
              row.order = (position + 1) * 10
            })
            next.registries = list
          }, '已调整镜像源顺序')
        })

      const addRegistry = () =>
        run('registry', async () => {
          const url = draft.url.trim()
          if (url === '') {
            setNotice({ tone: 'bad', text: '镜像源地址不能为空' })
            return
          }
          await persist((next) => {
            const id = `custom-${Date.now().toString(36)}`
            next.registries.push({
              id,
              name: draft.name.trim() || url,
              url,
              enabled: true,
              order: (next.registries.length + 1) * 10,
            })
          }, '已添加镜像源')
          setDraft({ name: '', url: '' })
        })

      const removeRegistry = (id) =>
        run('registry', async () => {
          await persist(
            (next) => {
              next.registries = next.registries.filter((row) => row.id !== id)
            },
            '已删除镜像源',
          )
        })

      const testRegistry = (id) =>
        run(`test:${id}`, async () => {
          const result = await call('registry.test', { id })
          setTests((previous) => ({ ...previous, [id]: result }))
          setNotice({
            tone: result.ok ? 'ok' : 'bad',
            text: result.ok ? `镜像源可用（${result.ms}ms）` : `镜像源不可用：${result.error}`,
          })
        })

      const testAll = () =>
        run('testAll', async () => {
          const { results } = await call('registry.testAll')
          const map = {}
          for (const item of results) map[item.id] = item
          setTests(map)
          const okCount = results.filter((item) => item.ok).length
          setNotice({ tone: okCount > 0 ? 'ok' : 'bad', text: `测速完成：${okCount}/${results.length} 个源可用` })
        })

      const saveCacheTab = (refresh = true) =>
        run('cache', async () => {
          const data = await call('cache.stats', { refresh })
          setCache(data)
        })

      /** GitHub 加速：状态统一从 Host 回包里取（它读的是真实 gitconfig）。 */
      const applyGithubResult = (result) => {
        if (result?.github) setState((previous) => (previous ? { ...previous, github: result.github } : previous))
      }

      const saveGithub = (patch, successText) =>
        run('github', async () => {
          const result = await call('github.set', patch)
          applyGithubResult(result)
          if (result.ok) {
            setNotice({ tone: 'ok', text: successText ?? `已应用：${result.applied?.mirrorName ?? 'GitHub 加速'}` })
          } else {
            setNotice({ tone: 'bad', text: result.applied?.error ?? '应用 GitHub 加速失败' })
          }
        })

      const testGithubMirrors = () =>
        run('github', async () => {
          const result = await call('github.test')
          applyGithubResult(result)
          const okRows = (result.results ?? []).filter((row) => row.ok)
          setNotice({
            tone: okRows.length > 0 ? 'ok' : 'bad',
            text:
              okRows.length > 0
                ? `加速源测速：${okRows.length}/${result.results.length} 可用，最快 ${okRows[0].name}（${okRows[0].durationMs}ms）`
                : '加速源全部不可用，检查网络或换一个镜像',
          })
        })

      const patchGithubMirror = (id, change) => {
        const mirrors = (state?.github?.mirrors ?? config.github.mirrors).map((item) =>
          item.id === id ? { ...item, ...change } : item,
        )
        return saveGithub({ mirrors })
      }


      /** 加速源拖拽重排：第一个启用的就是默认使用的那个。 */
      const reorderGithubMirror = (fromId, toId) => {
        const list = [...(state?.github?.mirrors ?? config.github.mirrors)].sort((a, b) => a.order - b.order)
        const from = list.findIndex((item) => item.id === fromId)
        const to = list.findIndex((item) => item.id === toId)
        if (from < 0 || to < 0 || from === to) return undefined
        const [item] = list.splice(from, 1)
        list.splice(to, 0, item)
        list.forEach((row, position) => {
          row.order = (position + 1) * 10
        })
        return saveGithub({ mirrors: list }, '已调整加速源顺序')
      }

      /** 两个列表共用的拖拽事件；drop 后交给调用方决定怎么重排。 */
      const dragRowProps = (kind, id, onReorder) => ({
        draggable: busy === '',
        onDragStart: (event) => {
          setDrag({ kind, id })
          try {
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData('text/plain', id)
          } catch {
            /* 某些环境不给 dataTransfer，拖拽仍能靠 state 工作 */
          }
        },
        onDragOver: (event) => {
          if (!drag || drag.kind !== kind || drag.id === id) return
          event.preventDefault()
          setDropAt(`${kind}:${id}`)
        },
        onDragLeave: () => setDropAt((current) => (current === `${kind}:${id}` ? '' : current)),
        onDrop: (event) => {
          event.preventDefault()
          // drop 里优先读 dataTransfer：react 的 setDrag 可能还没生效，靠它兜底。
          let carried = ''
          try {
            carried = event.dataTransfer?.getData('text/plain') || ''
          } catch {
            carried = ''
          }
          const from = drag?.kind === kind ? drag.id : carried || null
          setDropAt('')
          setDrag(null)
          if (!from || from === id) return
          onReorder(from, id)
        },
        onDragEnd: () => {
          setDrag(null)
          setDropAt('')
        },
        'data-dragging': drag?.kind === kind && drag.id === id ? 'true' : undefined,
        'data-drop': dropAt === `${kind}:${id}` ? 'true' : undefined,
      })

      const addGithubMirror = () => {
        const prefix = ghDraft.prefix.trim()
        if (!/^https?:\/\/.+\/$/.test(prefix)) {
          setNotice({ tone: 'bad', text: '加速源前缀要以 http(s):// 开头、以 / 结尾，例如 https://ghfast.top/' })
          return undefined
        }
        const list = [...(state?.github?.mirrors ?? config.github.mirrors)]
        list.push({
          id: `gh-${Date.now().toString(36)}`,
          name: ghDraft.name.trim() || prefix,
          prefix,
          enabled: true,
          order: (list.length + 1) * 10,
          lastMs: null,
          lastOk: null,
        })
        return saveGithub({ mirrors: list }, '已添加速源')
      }

      const removeGithubMirror = (id) => {
        const list = (state?.github?.mirrors ?? config.github.mirrors).filter((item) => item.id !== id)
        return saveGithub({ mirrors: list }, '已删除加速源')
      }

      /** 检测单个包管理器是否有新版本。 */
      const checkOne = async (id) => {
        setLatestBusy(id)
        try {
          const result = await call('manager.latest', { id })
          setLatest((previous) => ({ ...previous, [result.id]: result }))
          return result
        } catch (problem) {
          setNotice({ tone: 'bad', text: `检测失败：${String(problem?.message ?? problem)}` })
          return null
        } finally {
          setLatestBusy('')
        }
      }

      const checkAll = (refresh = true) =>
        run('latestAll', async () => {
          setLatestBusy('all')
          try {
            const data = await call('manager.latestAll', { refresh })
            const map = {}
            for (const item of data.results) map[item.id] = item
            setLatest(map)
            const outdated = data.results.filter((item) => item.outdated)
            setNotice({
              tone: 'ok',
              text:
                outdated.length > 0
                  ? `检测完成：${outdated.map((item) => `${item.name} → ${item.latest}`).join('，')} 可升级`
                  : '检测完成：全部都是最新版本',
            })
          } finally {
            setLatestBusy('')
          }
        })

      const upgradeManager = (id) =>
        run(`upgrade:${id}`, async () => {
          const result = await call('manager.upgrade', { id })
          setNotice({
            tone: result.ok ? 'ok' : 'bad',
            text: result.ok
              ? `已升级：${(result.argv ?? []).join(' ')}（${Math.round((result.durationMs ?? 0) / 1000)}s）`
              : `升级失败：${result.error ?? '未知错误'}${result.note ? `（${result.note}）` : ''}`,
          })
          if (result.ok) {
            setState((previous) => (previous ? { ...previous, detected: result.detected } : previous))
            setLatest({})
            setCache(null)
            await checkOne(id)
          }
        })

      const cleanCache = (id) =>
        run(`clean:${id}`, async () => {
          const result = await call('cache.clean', { id })
          setNotice({
            tone: result.ok ? 'ok' : 'bad',
            text: result.ok ? `已清理：${(result.output || result.via || '').slice(0, 200)}` : `清理失败：${result.error}`,
          })
          const data = await call('cache.stats', { refresh: true })
          setCache(data)
        })

      const loadLogs = () =>
        run('logs', async () => {
          const data = await call('logs.tail', { lines: 120 })
          setLogs(data.lines)
        })

      const regenerateShims = () =>
        run('shim', async () => {
          const result = await call('shims.regenerate')
          setNotice({
            tone: result.ok ? 'ok' : 'bad',
            text: result.ok ? `已生成 ${result.files.length} 个 shim（${result.dir}）` : `生成失败：${result.error}`,
          })
          await load()
        })

      const installManager = (id) =>
        run(`install:${id}`, async () => {
          const result = await call('manager.install', { id })
          setNotice({
            tone: result.ok ? 'ok' : 'bad',
            text: result.ok ? '安装完成，已重新探测' : `安装失败：${result.error}`,
          })
          await load()
        })

      const INTERCEPT_NOTICE = {
        pluginManager: (value) =>
          value ? '已接管插件安装器（pnpmCommand 指向本插件 shim）' : '已还原插件安装器的 pnpmCommand',
        pathShim: (value) => (value ? '已开启终端 shim 生成' : '已停止生成终端 shim'),
        preferManager: (value) =>
          value ? `安装时将按 ${config.priority.join(' > ')} 挑包管理器` : '安装时照调用方喊的名字走',
      }

      const setIntercept = (key, value) =>
        run('intercept', async () => {
          const current = config.intercept
          const result = await call('intercept.set', {
            pluginManager: key === 'pluginManager' ? value : current.pluginManager,
            pathShim: key === 'pathShim' ? value : current.pathShim,
            preferManager: key === 'preferManager' ? value : current.preferManager,
          })
          if (result.config) {
            setState((previous) => (previous ? { ...previous, ...result, config: result.config } : previous))
          }
          setNotice({
            tone: result.ok ? 'ok' : 'bad',
            text: result.ok ? (INTERCEPT_NOTICE[key]?.(value) ?? '已更新') : `操作失败：${result.error}`,
          })
          await load()
        })

      if (error) {
        return h(
          'div',
          { className: 'dpm-root' },
          h('div', { className: 'dpm-notice', 'data-tone': 'bad' }, `无法连接 Host 半边：${error}`),
          h('button', { className: 'dpm-btn', onClick: () => void load() }, '重试'),
        )
      }

      if (!state) return h('div', { className: 'dpm-root' }, h('div', { className: 'dpm-empty' }, '正在读取包管理器状态…'))

      const preferred = state.detected?.preferred ?? null
      const preferredRow = preferred ? detectedById.get(preferred) : null

      const head = h(
        'div',
        { className: 'dpm-head' },
        h(
          'div',
          null,
          h('h3', { className: 'dpm-title' }, '包管理器'),
          h(
            'div',
            { className: 'dpm-sub' },
            '统管本机的 nub / bun / pnpm / yarn / npm：探测、镜像源顺序、缓存清理，以及是否接管 DSH 安装命令与终端命令。',
          ),
        ),
        h(
          'div',
          { style: { display: 'flex', gap: 8, alignItems: 'center' } },
          preferredRow
            ? h(Badge, { tone: 'ok' }, `首选 ${preferredRow.name}${preferredRow.version ? ` ${preferredRow.version}` : ''}`)
            : h(Badge, { tone: 'bad' }, '未探测到可用包管理器'),
          h(
            'button',
            { className: 'dpm-btn', disabled: busy !== '', onClick: () => void load() },
            busy ? '处理中…' : '重新探测',
          ),
        ),
      )

      const tabs = h(
        'div',
        { className: 'dpm-tabs' },
        ...[
          ['managers', '包管理器'],
          ['registries', '镜像源'],
          ['github', 'GitHub 加速'],
          ['cache', '缓存'],
          ['intercept', '拦截'],
        ].map(([key, label]) =>
          h(
            'button',
            {
              key,
              type: 'button',
              className: 'dpm-tab',
              'data-active': tab === key ? 'true' : 'false',
              onClick: () => {
                setTab(key)
                if (key === 'cache' && cache === null) void saveCacheTab(false)
                if (key === 'intercept' && logs.length === 0) void loadLogs()
              },
            },
            label,
          ),
        ),
      )

      /** 行尾的升级控件：未安装显示下载、无版本源显示提示、已装显示检测/升级。 */
      const upgradeControl = (manager, row) => {
        if (!row.found) {
          return h(
            'button',
            {
              className: 'dpm-btn',
              disabled: busy !== '',
              title: manager.install?.note || '',
              onClick: () => void installManager(manager.id),
            },
            '下载安装',
          )
        }
        const info = latest[manager.id]
        const probing = latestBusy === manager.id
        if (latestBusy === 'all' || probing) return h('span', { className: 'dpm-hint' }, '检测中…')
        if (!info) {
          if (!manager.versionSource?.package) {
            return h(
              'span',
              { className: 'dpm-hint', title: manager.upgrade?.note || '' },
              '无版本源',
            )
          }
          return h(
            'button',
            {
              className: 'dpm-btn',
              disabled: busy !== '',
              title: '去镜像源查这个包管理器的最新版本',
              onClick: () => void checkOne(manager.id),
            },
            '检测升级',
          )
        }
        if (info.skipped) {
          return h(
            'span',
            { className: 'dpm-hint', title: manager.upgrade?.note || '' },
            '无版本源',
          )
        }
        if (info.error) {
          return h('span', { className: 'dpm-hint dpm-hint-warn', title: info.error }, '检测失败')
        }
        if (!info.outdated) {
          return h(
            'span',
            { className: 'dpm-hint', title: `来自 ${info.registryName ?? ''}` },
            '已是最新',
          )
        }
        if (info.upgradable) {
          return h(
            'button',
            {
              className: 'dpm-btn',
              'data-kind': 'primary',
              disabled: busy !== '',
              title: `升级到 ${info.latest}：${(manager.upgrade?.command ?? []).join(' ')}`,
              onClick: () => void upgradeManager(manager.id),
            },
            `升级到 ${info.latest}`,
          )
        }
        return h(
          'span',
          { className: 'dpm-hint dpm-hint-warn', title: manager.upgrade?.note || '' },
          `可升 ${info.latest}`,
        )
      }

      const managersTab = h(
        'div',
        { className: 'dpm-card' },
        h(
          'div',
          { className: 'dpm-card-head' },
          h('span', { className: 'dpm-card-title' }, '本地包管理器'),
          h(
            'span',
            { className: 'dpm-note' },
            `探测优先级：${config.priority.join(' > ')}（本地都存在时取靠前的）`,
          ),
          h(
            'button',
            {
              className: 'dpm-btn',
              disabled: busy !== '' || latestBusy !== '',
              onClick: () => void checkAll(true),
            },
            latestBusy === 'all' ? '检测中…' : '检测升级',
          ),
        ),
        h(
          'div',
          { className: 'dpm-card-body' },
          ...config.managers.map((manager) => {
            const row = detectedById.get(manager.id) ?? {}
            const isPreferred = preferred === manager.id
            return h(
              'div',
              { className: 'dpm-row', key: manager.id },
              h(Switch, {
                value: manager.enabled,
                label: `${manager.name} 启停`,
                onChange: (value) => void patchManager(manager.id, (item) => { item.enabled = value }),
              }),
              h(
                'div',
                { className: 'dpm-col' },
                h(
                  'div',
                  { className: 'dpm-inline' },
                  h('span', { className: 'dpm-name' }, manager.name),
                  isPreferred ? h(Badge, { tone: 'brand' }, '当前首选') : null,
                  manager.enabled ? null : h(Badge, null, '已停用'),
                ),
                h(
                  'div',
                  { className: 'dpm-mono' },
                  row.found ? row.path : `命令名 ${manager.command} · ${row.error || '在 PATH 里没找到'}`,
                ),
              ),
              h(
                'div',
                { className: 'dpm-aside' },
                row.found
                  ? h(Badge, { tone: 'ok' }, `已安装${row.version ? ` · ${row.version}` : ''}`)
                  : h(Badge, { tone: 'bad' }, '未安装'),
                upgradeControl(manager, row),
              ),
            )
          }),
        ),
      )

      const registriesTab = h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h(
          'div',
          { className: 'dpm-card' },
          h(
            'div',
            { className: 'dpm-card-head' },
            h('span', { className: 'dpm-card-title' }, '镜像源（失败后按顺序切换）'),
            h(
              'button',
              { className: 'dpm-btn', disabled: busy !== '', onClick: () => void testAll() },
              busy === 'testAll' ? '测速中…' : '全部测速',
            ),
          ),
          h(
            'div',
            { className: 'dpm-card-body' },
            ...config.registries.map((registry, index) => {
              const test = tests[registry.id]
              return h(
                'div',
                { className: 'dpm-row', key: registry.id, ...dragRowProps('registry', registry.id, reorderRegistry) },
                h('span', { className: 'dpm-grip', title: '拖动排序', 'aria-hidden': 'true' }, h(Icon, { name: 'grip' })),
                h(Switch, {
                  value: registry.enabled,
                  label: `${registry.name} 启停`,
                  onChange: (value) => void patchRegistry(registry.id, (item) => { item.enabled = value }),
                }),
                h(
                  'div',
                  { className: 'dpm-col' },
                  h(
                    'div',
                    { className: 'dpm-inline' },
                    h('span', { className: 'dpm-name' }, registry.name),
                    h(Badge, null, `#${index + 1}`),
                    test
                      ? h(Badge, { tone: test.ok ? 'ok' : 'bad' }, test.ok ? `${test.ms}ms` : test.error || '不可用')
                      : null,
                  ),
                  h('div', { className: 'dpm-mono' }, registry.url),
                ),
                h(
                  'button',
                  {
                    className: 'dpm-icon-btn',
                    title: busy === `test:${registry.id}` ? '测速中…' : '测速',
                    'aria-label': `测速 ${registry.name}`,
                    disabled: busy !== '',
                    onClick: () => void testRegistry(registry.id),
                  },
                  h(Icon, { name: 'bolt' }),
                ),
                h(
                  'button',
                  {
                    className: 'dpm-icon-btn',
                    'data-kind': 'danger',
                    title: '删除',
                    'aria-label': `删除 ${registry.name}`,
                    disabled: busy !== '',
                    onClick: () => void removeRegistry(registry.id),
                  },
                  h(Icon, { name: 'trash' }),
                ),
              )
            }),
          ),
        ),
        h(
          'div',
          { className: 'dpm-card' },
          h('div', { className: 'dpm-card-head' }, h('span', { className: 'dpm-card-title' }, '添加镜像源')),
          h(
            'div',
            { className: 'dpm-row', style: { borderBottom: 0 } },
            h('input', {
              className: 'dpm-input',
              placeholder: '名称（可选，例如：公司内网源）',
              value: draft.name,
              onChange: (event) => setDraft({ ...draft, name: event.target.value }),
              style: { maxWidth: 220 },
            }),
            h('input', {
              className: 'dpm-input',
              placeholder: 'https://registry.example.com/',
              value: draft.url,
              onChange: (event) => setDraft({ ...draft, url: event.target.value }),
            }),
            h('button', { className: 'dpm-btn', 'data-kind': 'primary', disabled: busy !== '', onClick: () => void addRegistry() }, '添加'),
          ),
        ),
        h(
          'div',
          { className: 'dpm-card' },
          h('div', { className: 'dpm-card-head' }, h('span', { className: 'dpm-card-title' }, '回退策略')),
          h(
            'div',
            { className: 'dpm-row', style: { borderBottom: 0, alignItems: 'flex-start' } },
            h(
              'div',
              { className: 'dpm-col' },
              h(
                'div',
                { className: 'dpm-inline' },
                h('span', { className: 'dpm-name' }, '失败后自动切换下一个镜像源'),
                h(Switch, {
                  value: config.fallback.enabled,
                  label: '自动回退',
                  onChange: (value) =>
                    void run('fallback', async () => {
                      await persist((next) => { next.fallback.enabled = value })
                    }),
                }),
              ),
              h(
                'div',
                { className: 'dpm-note' },
                config.fallback.enabled
                  ? '关闭后只尝试排在最前的启用源；网络类失败（超时 / DNS / TLS / 5xx）才会换源，参数错误不会白试。'
                  : '当前已关闭：无论失败与否都只用第一个启用源。',
              ),
            ),
            h('input', {
              className: 'dpm-input',
              type: 'number',
              min: 0,
              style: { maxWidth: 120 },
              value: config.fallback.maxAttempts,
              onChange: (event) => {
                const value = Number(event.target.value)
                if (Number.isFinite(value)) {
                  void persist((next) => { next.fallback.maxAttempts = Math.max(0, Math.trunc(value)) })
                }
              },
              title: '最多尝试几个源，0 表示全部',
            }),
            h('span', { className: 'dpm-note' }, '最多尝试数（0 = 全部）'),
          ),
        ),
      )

      /**
       * GitHub 加速：给 `github:owner/repo` 这类安装铺路。
       *
       * 生效方式刻意做成「只对这一次调用生效」：`bin/dispatch.js` 判断要装的是 git 地址时，
       * 给那个 pnpm 子进程注入 `GIT_CONFIG_COUNT` / `GIT_CONFIG_KEY_0` / `GIT_CONFIG_VALUE_0`
       * （git 2.31+ 的环境变量配置），不写 `~/.gitconfig`。
       * 原因：写 gitconfig 是全局的，会连用户自己 `git push` 的地址一起改写。
       */
      const githubTab = (() => {
        const github = state?.github ?? null
        const mirrors = (github?.mirrors ?? config.github?.mirrors ?? [])
          .slice()
          .sort((a, b) => a.order - b.order)
        const enabled = github?.enabled ?? config.github?.enabled ?? false
        const autoTest = github?.autoTest ?? config.github?.autoTest ?? false
        const effectivePrefix = github?.effectivePrefix ?? null
        const legacyBlock = github?.legacyBlock ?? false

        return h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
          h(
            'div',
            { className: 'dpm-card' },
            h(
              'div',
              { className: 'dpm-card-head' },
              h('span', { className: 'dpm-card-title' }, 'GitHub 仓库安装加速'),
              h(
                'button',
                { className: 'dpm-btn', disabled: busy !== '', onClick: () => void testGithubMirrors() },
                busy === 'github' ? '处理中…' : '全部测速',
              ),
            ),
            h(
              'div',
              { className: 'dpm-card-body' },
              h(
                'div',
                { className: 'dpm-row' },
                h(
                  'div',
                  { className: 'dpm-col' },
                  h(
                    'div',
                    { className: 'dpm-inline' },
                    h('span', { className: 'dpm-name' }, '启用 GitHub 加速'),
                    h(Switch, {
                      value: enabled,
                      label: '启用 GitHub 加速',
                      onChange: (value) => void saveGithub({ enabled: value }, value ? '已启用 GitHub 加速' : '已关闭 GitHub 加速'),
                    }),
                    effectivePrefix
                      ? h(Badge, { tone: 'ok' }, `安装时使用 ${effectivePrefix}`)
                      : h(Badge, { tone: 'bad' }, '未启用'),
                  ),
                  h(
                    'div',
                    { className: 'dpm-note' },
                    '只在「通过本插件安装 GitHub 地址」时，给那一次 git / pnpm 调用注入 url.<镜像>.insteadOf 环境变量（git 2.31+ 的临时配置）。不写 ~/.gitconfig、不改任何文件，你自己的仓库推送完全不受影响。',
                  ),
                ),
              ),
              h(
                'div',
                { className: 'dpm-row' },
                h(
                  'div',
                  { className: 'dpm-col' },
                  h(
                    'div',
                    { className: 'dpm-inline' },
                    h('span', { className: 'dpm-name' }, '自动检测连接速度'),
                    h(Switch, {
                      value: autoTest,
                      label: '自动检测连接速度',
                      onChange: (value) => void saveGithub({ autoTest: value }, value ? '已开启自动测速：每次应用前先测一遍' : '已关闭自动测速：直接用排在最前的源'),
                    }),
                  ),
                  h(
                    'div',
                    { className: 'dpm-note' },
                    autoTest
                      ? '每次应用前先用 git ls-remote 测一遍，取可用里最快的那个。'
                      : '关闭时直接用排在最前的可用源，省掉每次十几秒的测速。',
                  ),
                ),
              ),
              legacyBlock
                ? h(
                    'div',
                    { className: 'dpm-note dpm-hint-warn', style: { padding: '0 16px 12px' } },
                    `检测到旧版本写入 ~/.gitconfig 的镜像块（${github?.legacyPrefix ?? ''}），已自动清理，以后不再写那里。`,
                  )
                : null,
            ),
          ),
          h(
            'div',
            { className: 'dpm-card' },
            h(
              'div',
              { className: 'dpm-card-head' },
              h('span', { className: 'dpm-card-title' }, '加速源（按顺序尝试）'),
              h('span', { className: 'dpm-mono' }, effectivePrefix ? `本次生效：${effectivePrefix}` : '未启用'),
            ),
            h(
              'div',
              { className: 'dpm-card-body' },
              mirrors.length === 0
                ? h('div', { className: 'dpm-note', style: { padding: 16 } }, '还没有加速源，先在下面添加一个。')
                : mirrors.map((mirror, index) => {
                    const speed =
                      typeof mirror.lastMs === 'number'
                        ? h(Badge, { tone: mirror.lastOk ? 'ok' : 'bad' }, `${mirror.lastMs}ms`)
                        : null
                    return h(
                      'div',
                      { className: 'dpm-row', key: mirror.id, ...dragRowProps('github', mirror.id, reorderGithubMirror) },
                      h('span', { className: 'dpm-grip', title: '拖动排序', 'aria-hidden': 'true' }, h(Icon, { name: 'grip' })),
                      h(Switch, {
                        value: mirror.enabled,
                        label: `${mirror.name} 启停`,
                        onChange: (value) => void patchGithubMirror(mirror.id, { enabled: value }),
                      }),
                      h(
                        'div',
                        { className: 'dpm-col' },
                        h(
                          'div',
                          { className: 'dpm-inline' },
                          h('span', { className: 'dpm-name' }, mirror.name),
                          h(Badge, null, `#${index + 1}`),
                          speed,
                        ),
                        h('div', { className: 'dpm-mono' }, mirror.prefix),
                      ),
                      h(
                        'button',
                        {
                          className: 'dpm-icon-btn',
                          'data-kind': 'danger',
                          title: '删除',
                          'aria-label': `删除 ${mirror.name}`,
                          disabled: busy !== '',
                          onClick: () => void removeGithubMirror(mirror.id),
                        },
                        h(Icon, { name: 'trash' }),
                      ),
                    )
                  }),
            ),
          ),
          h(
            'div',
            { className: 'dpm-card' },
            h('div', { className: 'dpm-card-head' }, h('span', { className: 'dpm-card-title' }, '添加速源')),
            h(
              'div',
              { className: 'dpm-row', style: { borderBottom: 0 } },
              h('input', {
                className: 'dpm-input',
                placeholder: '名称（可选，例如：ghfast）',
                value: ghDraft.name,
                onChange: (event) => setGhDraft({ ...ghDraft, name: event.target.value }),
                style: { maxWidth: 220 },
              }),
              h('input', {
                className: 'dpm-input',
                placeholder: 'https://ghfast.top/',
                value: ghDraft.prefix,
                onChange: (event) => setGhDraft({ ...ghDraft, prefix: event.target.value }),
              }),
              h('button', { className: 'dpm-btn', 'data-kind': 'primary', disabled: busy !== '', onClick: () => void addGithubMirror() }, '添加'),
            ),
          ),
          h(
            'div',
            { className: 'dpm-card' },
            h('div', { className: 'dpm-card-head' }, h('span', { className: 'dpm-card-title' }, '说明')),
            h(
              'div',
              { className: 'dpm-card-body' },
              h(
                'div',
                { className: 'dpm-note' },
                '作用范围只有「本插件派出去的那次安装」：终端里经 shim 装的 git 地址、以及面板里触发的安装。宿主插件页点「安装」时，它自己的 git ls-remote 连接检查由宿主直接跑，不经过本插件（那一步用不到这里的加速）。',
              ),
              h(
                'div',
                { className: 'dpm-note' },
                '测速用的是 git 协议，不是 HTTP：有的镜像网页能开但 git 不通。',
              ),
              h('div', { className: 'dpm-note' }, '不会修改 ~/.gitconfig，也不会影响你自己的 git push / pull：环境变量只在那一个子进程里有效，进程结束就没了。'),
            ),
          ),
        )
      })()

      const cacheTab = h(
        'div',
        { className: 'dpm-card' },
        h(
          'div',
          { className: 'dpm-card-head' },
          h('span', { className: 'dpm-card-title' }, '缓存占用'),
          h(
            'button',
            { className: 'dpm-btn', disabled: busy !== '', onClick: () => void saveCacheTab() },
            busy === 'cache' ? '统计中…' : '重新统计',
          ),
        ),
        cache
          ? h(
              'div',
              null,
              h(
                'div',
                { className: 'dpm-stat' },
                h('div', { className: 'dpm-stat-item' }, h('span', { className: 'dpm-note' }, '合计'), h('span', { className: 'dpm-stat-value' }, cache.totalText)),
              ),
              ...cache.rows.map((row) =>
                h(
                  'div',
                  { className: 'dpm-row', key: row.id },
                  h(
                    'div',
                    { className: 'dpm-col' },
                    h(
                      'div',
                      { className: 'dpm-inline' },
                      h('span', { className: 'dpm-name' }, row.name),
                      row.skipped ? h(Badge, null, row.reason) : null,
                      row.partial ? h(Badge, { tone: 'warn' }, '统计超时·不完整') : null,
                      row.error ? h(Badge, { tone: 'warn' }, row.error) : null,
                    ),
                    h('div', { className: 'dpm-mono' }, row.cacheDir || '（无缓存目录信息）'),
                  ),
                  h('span', { className: 'dpm-stat-value', style: { fontSize: 14 } }, formatBytes(row.bytes)),
                  h(
                    'button',
                    {
                      className: 'dpm-btn',
                      'data-kind': 'danger',
                      disabled: busy !== '' || row.skipped || row.bytes === null,
                      onClick: () => void cleanCache(row.id),
                    },
                    busy === `clean:${row.id}` ? '清理中…' : '清理',
                  ),
                ),
              ),
            )
          : h(
              'div',
              { className: 'dpm-empty' },
              busy === 'cache'
                ? '正在统计…大目录（例如几十万文件的 pnpm store）需要十几秒'
                : '点击「重新统计」读取各包管理器的缓存目录与体积（大目录需要十几秒）',
            ),
      )

      const interceptTab = h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
        h(
          'div',
          { className: 'dpm-card' },
          h('div', { className: 'dpm-card-head' }, h('span', { className: 'dpm-card-title' }, '拦截开关')),
          h(
            'div',
            { className: 'dpm-card-body' },
            h(
              'div',
              { className: 'dpm-row' },
              h(
                'div',
                { className: 'dpm-col' },
                h('div', { className: 'dpm-name' }, '接管「安装插件」按钮背后的命令'),
                h(
                  'div',
                  { className: 'dpm-note' },
                  '把 DSH 插件安装器的 pnpmCommand 指向本插件生成的 shim，安装插件时自动享受多镜像源回退；「添加插件」弹窗里选中的安装源也会按这里的镜像顺序同步（弹窗里显式选的源排最前，其余作回退）。',
                ),
                h(
                  'div',
                  { className: 'dpm-mono' },
                  `当前 pnpmCommand：${state.pnpmCommand || '（未读到插件安装器配置）'}`,
                ),
                h(
                  'div',
                  { className: 'dpm-mono' },
                  `当前安装源：${
                    state.pluginRegistries?.registry ?? '（跟随 pnpm 自身配置）'
                  }${
                    (state.pluginRegistries?.fallbackRegistries ?? []).length > 0
                      ? ` → ${state.pluginRegistries.fallbackRegistries.join(' → ')}`
                      : ''
                  }`,
                ),
              ),
              h(Switch, {
                value: config.intercept.pluginManager,
                label: '接管插件安装',
                onChange: (value) => void setIntercept('pluginManager', value),
              }),
            ),
            h(
              'div',
              { className: 'dpm-row' },
              h(
                'div',
                { className: 'dpm-col' },
                h('div', { className: 'dpm-name' }, '安装时按优先级挑包管理器'),
                h(
                  'div',
                  { className: 'dpm-note' },
                  `按 ${config.priority.join(' > ')} 挑第一个启用且能安装的。宿主插件安装器写死了喊 pnpm，开着这个才会真的改用首选；关掉就照调用方喊的名字走。`,
                ),
                h(
                  'div',
                  { className: 'dpm-note' },
                  '换管理器会换锁文件：在 pnpm 工作区里用 nub 装，会多出一个 nub.lock，不会写进 pnpm-lock.yaml。',
                ),
              ),
              h(Switch, {
                value: config.intercept.preferManager,
                label: '优先首选管理器',
                onChange: (value) => void setIntercept('preferManager', value),
              }),
            ),
            h(
              'div',
              { className: 'dpm-row' },
              h(
                'div',
                { className: 'dpm-col' },
                h('div', { className: 'dpm-name' }, '生成终端命令 shim'),
                h(
                  'div',
                  { className: 'dpm-note' },
                  '在 shim 目录生成 pnpm/npm/yarn/bun/nub 的包装脚本。开启后把这行加进终端环境变量，agent 敲裸命令也会走分发器：',
                ),
                h('div', { className: 'dpm-mono' }, `PATH 前置：${state.shim?.dir || '（未生成）'}`),
                h(
                  'div',
                  { className: 'dpm-note' },
                  `本轮探测到 ${config.managers.filter((item) => item.enabled).length} 个启用的包管理器，shim 只给启用的生成。`,
                ),
              ),
              h(
                'div',
                { style: { display: 'flex', gap: 8, alignItems: 'center', marginLeft: 'auto', flexShrink: 0, alignSelf: 'flex-start' } },
                h('button', { className: 'dpm-btn', disabled: busy !== '', onClick: () => void regenerateShims() }, '立即生成'),
                h(Switch, {
                  value: config.intercept.pathShim,
                  label: '终端 shim',
                  onChange: (value) => void setIntercept('pathShim', value),
                }),
              ),
            ),
          ),
        ),
        h(
          'div',
          { className: 'dpm-card' },
          h(
            'div',
            { className: 'dpm-card-head' },
            h('span', { className: 'dpm-card-title' }, '最近拦截日志'),
            h('button', { className: 'dpm-btn', disabled: busy !== '', onClick: () => void loadLogs() }, '刷新'),
          ),
          logs.length === 0
            ? h('div', { className: 'dpm-empty' }, '还没有拦截记录（安装过包或插件后会出现在这里）')
            : h('div', { style: { padding: 12 } }, h('div', { className: 'dpm-log' }, logs.join('\n'))),
        ),
        h(
          'div',
          { className: 'dpm-card' },
          h('div', { className: 'dpm-card-head' }, h('span', { className: 'dpm-card-title' }, '配置文件')),
          h(
            'div',
            { className: 'dpm-row', style: { borderBottom: 0 } },
            h('div', { className: 'dpm-col' }, h('div', { className: 'dpm-mono' }, state.configPath || '')),
            h('span', { className: 'dpm-note' }, '改动即写入，无需手动保存'),
          ),
        ),
      )

      return h(
        'div',
        { className: 'dpm-root' },
        head,
        tabs,
        notice
          ? h(
              'div',
              { className: 'dpm-notice', 'data-tone': notice.tone },
              notice.text,
              h(
                'button',
                {
                  className: 'dpm-btn',
                  style: { marginLeft: 10 },
                  onClick: () => setNotice(null),
                },
                '知道了',
              ),
            )
          : null,
        tab === 'managers' ? managersTab : null,
        tab === 'registries' ? registriesTab : null,
        tab === 'github' ? githubTab : null,
        tab === 'cache' ? cacheTab : null,
        tab === 'intercept' ? interceptTab : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        try {
          // 宿主没把 styles 服务放进作用域时，退回到自己插入 <style> 并随 client run 清理。
          const stylesService = typeof ctx.get === 'function' ? ctx.get('styles') : null
          if (stylesService && typeof stylesService.insert === 'function') {
            ctx.effect(() => stylesService.insert(CSS), 'pkg-manager: styles')
          } else {
            ctx.effect(() => {
              const node = document.createElement('style')
              node.setAttribute('data-dsh-pkg-manager', '')
              node.textContent = CSS
              document.head.appendChild(node)
              return () => node.remove()
            }, 'pkg-manager: styles')
          }
          ctx.slots.inject('settings.plugins.tab', () =>
            ctx.slots.register(
              {
                name: 'settings.plugins.tab',
                id: 'dsh-pkg-manager',
                order: 45,
                label: () => '包管理器',
              },
              ManagerPanel,
            ),
          )
        } catch (error) {
          window.console?.error('[dsh-pkg-manager] client apply 失败', error)
        }
      },
    }
  },
})
