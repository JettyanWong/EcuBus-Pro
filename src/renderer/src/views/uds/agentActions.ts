import { nextTick } from 'vue'
import { cloneDeep } from 'lodash'
import { useDataStore } from '@r/stores/data'
import { useProjectStore } from '@r/stores/project'
import { useRuntimeStore } from '@r/stores/runtime'
import { useAgentStore } from '@r/stores/agent'
import type { Layout } from './layout'
import type { UDSView } from './network/udsView'
import type { AgentAction } from '../../../../main/agentAutomation'

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value))
function mergePatch(target: any, patch: any): any {
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('无效字段')
    if (value && typeof value === 'object' && !Array.isArray(value))
      target[key] = mergePatch(
        target[key] && typeof target[key] === 'object' ? target[key] : {},
        value
      )
    else target[key] = value
  }
  return target
}
export function createAgentActions(layout?: Layout, udsView?: UDSView) {
  const data = useDataStore(),
    project = useProjectStore(),
    runtime = useRuntimeStore(),
    agent = useAgentStore()
  const ipc = (channel: string, ...args: any[]) =>
    window.electron.ipcRenderer.invoke(channel, ...plain(args))
  const root = () => project.projectInfo.path
  let interfaceHelp: unknown
  const files = (operation: string, args: any) => ipc('ipc-agent-files', root(), operation, args)
  const backup = () =>
    ipc('ipc-agent-backup', {
      info: project.projectInfo,
      project: project.project,
      data: data.getData(),
      at: new Date().toISOString()
    })
  const stopped = () => {
    if (runtime.globalStart) throw new Error('工程正在运行，请先调用 stop，再修改配置或脚本')
  }
  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new Error('操作已停止'))
        return
      }
      const done = () => {
        signal?.removeEventListener('abort', abort)
        resolve()
      }
      const timer = setTimeout(done, Math.max(0, Math.min(10000, Number(ms) || 0)))
      const abort = () => {
        clearTimeout(timer)
        reject(new Error('操作已停止'))
      }
      signal?.addEventListener('abort', abort, { once: true })
    })
  async function state(detail = false) {
    if (!interfaceHelp)
      interfaceHelp = await ipc('ipc-agent-interface-help').catch(() => ({ channels: [] }))
    let runs: unknown = null
    if (root()) {
      try {
        const listing = await files('list', { path: 'runs', limit: 1000 })
        runs = listing.entries
          .filter((e: any) => e.directory)
          .map((e: any) => e.name)
          .sort()
          .reverse()
          .slice(0, 20)
      } catch {
        runs = { available: false }
      }
    }
    return plain({
      project: { open: project.open, info: project.projectInfo, dirty: project.projectDirty },
      runtime: {
        running: runtime.globalStart,
        session: runtime.signalSession,
        startedSession: runtime.startedSession,
        startTime: window.startTime,
        testStates: runtime.testStates
      },
      selected: { id: agent.nodeId, node: data.nodes[agent.nodeId] || null },
      devices: data.devices,
      nodes: data.nodes,
      collections: Object.fromEntries(
        Object.entries(data.getData()).map(([key, value]) => [key, Object.keys(value || {}).length])
      ),
      windows: project.project.wins,
      windowTypes: layout ? Object.keys(layout.validLayout) : [],
      softwareInterfaces: interfaceHelp,
      runs,
      uiText: Array.from(document.querySelectorAll('.content, .footer'))
        .map((el) => el.textContent)
        .join('\n')
        .slice(-16000),
      ...(detail ? { data: data.getData(), layout: project.project } : {})
    })
  }
  async function writeFile(args: any) {
    if (/\.[cm]?[jt]s$/i.test(args.path)) stopped()
    const target = (
      window.path.isAbsolute(args.path) ? args.path : window.path.join(root(), args.path)
    )
      .replace(/\\/g, '/')
      .toLowerCase()
    const editors = Object.values(agent.sessions).filter(
      (s) =>
        s.script &&
        (window.path.isAbsolute(s.script) ? s.script : window.path.join(s.root, s.script))
          .replace(/\\/g, '/')
          .toLowerCase() === target
    )
    if (editors.some((s) => s.loaded && s.text !== s.original))
      throw new Error('该文件有用户未保存编辑，请先处理编辑器内容，未覆盖')
    const result = await files('write', args)
    for (const s of editors) {
      s.text = args.content
      s.original = args.content
      s.loaded = true
      s.proposal = undefined
      s.showDiff = false
    }
    return result
  }
  async function build(scripts?: string[]) {
    if (!root() || !project.projectInfo.name) throw new Error('请先创建或保存有路径的工程')
    const targets = scripts || [
      ...new Set(
        Object.values(data.nodes)
          .filter((n) => !n.disabled && !n.isTest && n.script)
          .map((n) => n.script!)
      )
    ]
    const results: any[] = []
    for (const script of targets) {
      const diagnostics = await ipc(
        'ipc-build-project',
        root(),
        project.projectInfo.name,
        cloneDeep(data.getData()),
        script,
        false
      )
      const errors = Array.isArray(diagnostics) ? diagnostics : []
      results.push({ script, ok: errors.length === 0, diagnostics })
    }
    return { ok: results.every((r) => r.ok), scripts: results }
  }
  async function execute(action: AgentAction, signal: AbortSignal): Promise<any> {
    if (signal.aborted) throw new Error('操作已停止')
    const a = action.args || {}
    if (action.name === 'app_state') return state(!!a.detail)
    if (action.name === 'list_files') return files('list', a)
    if (action.name === 'read_file') return files('read', a)
    if (action.name === 'write_file') return writeFile(a)
    if (action.name === 'results') return files('results', a)
    if (action.name === 'runtime_logs') return ipc('ipc-agent-runtime-logs', a.limit)
    if (action.name === 'wait') {
      await wait(a.ms, signal)
      return { waitedMs: Math.min(10000, Number(a.ms) || 0), running: runtime.globalStart }
    }
    if (action.name === 'build') {
      stopped()
      return build(a.scripts)
    }
    if (action.name === 'stop') {
      await ipc('ipc-global-stop')
      runtime.globalStart = false
      return { running: false, stoppedAt: new Date().toISOString() }
    }
    if (action.name === 'run') {
      if (runtime.globalStart)
        return { running: true, alreadyRunning: true, session: runtime.signalSession }
      const built = await build(a.scripts)
      if (!built.ok) return { started: false, build: built }
      if (signal.aborted) throw new Error('操作已停止，未启动')
      const session = crypto.randomUUID()
      runtime.signalSession = session
      window.dataParseWorker.postMessage({
        method: 'initDataBase',
        signalSession: session,
        data: cloneDeep(data.database)
      })
      runtime.globalStart = true
      try {
        const result = await ipc(
          'ipc-global-start',
          cloneDeep(project.projectInfo),
          cloneDeep(data.getData()),
          session
        )
        runtime.startedSession = session
        window.startTime = Date.now()
        return {
          started: true,
          running: runtime.globalStart,
          session,
          result,
          note: '启动接口已返回；实验是否收尾与需求是否符合请继续读取实际结果'
        }
      } catch (error) {
        runtime.globalStart = false
        throw error
      }
    }
    if (action.name === 'project_create') {
      stopped()
      if (
        !a.directory ||
        !window.path.isAbsolute(a.directory) ||
        !/^[^\\/:*?"<>|]+\.ecb$/i.test(a.name || '')
      )
        throw new Error('请提供工程绝对目录及 .ecb 文件名')
      const before = await backup()
      const file = window.path.join(a.directory, a.name)
      if (await ipc('ipc-fs-exist', file)) throw new Error('目标工程已存在，请打开它或换一个文件名')
      await ipc('ipc-fs-mkdir', a.directory)
      data.$reset()
      project.project = { wins: {} }
      project.projectInfo = { path: a.directory, name: a.name }
      project.open = true
      project.projectDirty = true
      agent.nodeId = ''
      agent.scriptVisible = false
      await project.router.push('/uds')
      await nextTick()
      await files('write', {
        path: a.name,
        content: JSON.stringify({ project: project.project, data: data.getData() }, null, 2),
        expectedHash: null
      })
      project.projectDirty = false
      return { ...before, file, created: true }
    }
    if (action.name === 'project_save') {
      if (!root() || !project.projectInfo.name)
        throw new Error('工程没有保存路径，请先 project_create')
      const content = JSON.stringify({ project: project.project, data: data.getData() }, null, 2)
      const existing = await files('read', { path: project.projectInfo.name, limit: 1 }).catch(
        () => null
      )
      const result = await files('write', {
        path: project.projectInfo.name,
        content,
        expectedHash: existing?.sha256 || null
      })
      project.projectDirty = false
      return result
    }
    if (action.name === 'network_create') {
      stopped()
      if ((a.type && a.type !== 'can') || (a.vendor && a.vendor !== 'simulate'))
        throw new Error('其他类型请先 app_state detail 检查结构，再用 data_update/execute 配置')
      const before = await backup(),
        id = crypto.randomUUID()
      const name = a.name || `SIMULATE_${Object.keys(data.devices).length}`
      if (Object.values(data.devices).some((d) => d.canDevice?.name === name))
        throw new Error('设备名已存在')
      data.devices[id] = {
        type: 'can',
        canDevice: {
          id,
          name,
          handle: 0,
          vendor: 'simulate',
          canfd: false,
          database: '',
          bitrate: { sjw: 1, timeSeg1: 13, timeSeg2: 2, preScaler: 10, freq: 500000, clock: '80' }
        }
      } as any
      project.projectDirty = true
      await layout?.addWin('network', 'network')
      await nextTick()
      return { ...before, id, device: plain(data.devices[id]) }
    }
    if (['node_add', 'node_update', 'node_delete', 'data_update'].includes(action.name)) {
      stopped()
      const before = await backup()
      let result: any
      if (action.name === 'node_add') {
        if (!a.name?.trim() || Object.values(data.nodes).some((n) => n.name === a.name))
          throw new Error('节点名称为空或重复')
        const id = crypto.randomUUID(),
          channel = a.channel || []
        if (!Array.isArray(channel) || channel.some((id: string) => !data.devices[id]))
          throw new Error('节点通道引用了不存在的设备')
        data.nodes[id] = { id, name: a.name, script: a.script || '', channel, isTest: !!a.isTest }
        result = { id, node: plain(data.nodes[id]) }
      } else if (action.name === 'node_update') {
        if (
          !Object.prototype.hasOwnProperty.call(data.nodes, a.id) ||
          !a.patch ||
          (a.patch.id && a.patch.id !== a.id)
        )
          throw new Error('节点或修改参数无效')
        if (
          a.patch.name &&
          Object.values(data.nodes).some((n) => n.id !== a.id && n.name === a.patch.name)
        )
          throw new Error('节点名称重复')
        if (
          a.patch.channel &&
          (!Array.isArray(a.patch.channel) ||
            a.patch.channel.some((id: string) => !data.devices[id]))
        )
          throw new Error('节点通道无效')
        mergePatch(data.nodes[a.id], a.patch)
        result = plain(data.nodes[a.id])
        udsView?.ceilMap.get(a.id)?.changeName(data.nodes[a.id].name)
      } else if (action.name === 'node_delete') {
        if (!Object.prototype.hasOwnProperty.call(data.nodes, a.id)) throw new Error('节点不存在')
        await ipc('ipc-delete-node', root(), project.projectInfo.name, plain(data.nodes[a.id]))
        delete data.nodes[a.id]
        udsView?.removeElement(a.id)
        if (agent.nodeId === a.id) agent.nodeId = ''
        result = { deleted: a.id, scriptFileRetained: true }
      } else {
        const collections = [
          'devices',
          'ia',
          'tester',
          'xcp',
          'database',
          'graphs',
          'guages',
          'vars',
          'datas',
          'panels',
          'logs',
          'traces',
          'replays',
          'subFunction'
        ]
        if (
          !collections.includes(a.collection) ||
          typeof a.id !== 'string' ||
          ['__proto__', 'constructor', 'prototype'].includes(a.id)
        )
          throw new Error('配置集合或 ID 无效')
        const collection = (data as any)[a.collection]
        if (a.remove) {
          if (!(a.id in collection)) throw new Error('配置对象不存在')
          delete collection[a.id]
          if (a.collection === 'devices') {
            for (const n of Object.values(data.nodes))
              n.channel = n.channel.filter((id) => id !== a.id)
            for (const i of Object.values(data.ia))
              i.devices = i.devices.filter((id) => id !== a.id)
          }
        } else {
          if (!a.patch) throw new Error('缺少 patch')
          collection[a.id] = mergePatch(collection[a.id] || {}, a.patch)
        }
        result = { collection: a.collection, id: a.id, value: collection[a.id] || null }
      }
      project.projectDirty = true
      await nextTick()
      return { ...before, result }
    }
    if (action.name === 'execute') {
      if (typeof a.code !== 'string' || a.code.length > 100000) throw new Error('软件操作代码无效')
      const before = await backup()
      const assertActive = () => {
        if (signal.aborted) throw new Error('操作已停止')
      }
      const app = {
        data,
        project,
        runtime,
        layout,
        udsView,
        nextTick,
        state,
        ipc: (channel: string, ...args: any[]) => {
          assertActive()
          return ipc(channel, ...args)
        },
        send: (channel: string, ...args: any[]) => {
          assertActive()
          window.electron.ipcRenderer.send(channel, ...plain(args))
          return { sent: channel, note: '已发送事件，需继续读取状态确认结果' }
        },
        help: (channel: string) => ipc('ipc-agent-interface-help', channel),
        fs: {
          list: (args: any) => files('list', args),
          read: (args: any) => files('read', args),
          write: (args: any) => {
            assertActive()
            return writeFile(args)
          }
        },
        wait: (ms: number) => wait(ms, signal),
        ui: {
          text: () => document.body.innerText.slice(-64000),
          click: (selector: string) => {
            assertActive()
            const el = document.querySelector<HTMLElement>(selector)
            if (!el) throw new Error('界面元素不存在')
            el.click()
            return { clicked: selector }
          },
          setValue: (selector: string, value: string) => {
            assertActive()
            const el = document.querySelector<HTMLInputElement>(selector)
            if (!el) throw new Error('界面输入不存在')
            el.value = value
            el.dispatchEvent(new Event('input', { bubbles: true }))
            el.dispatchEvent(new Event('change', { bubbles: true }))
            return { updated: selector }
          }
        }
      }
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
      const result = await new AsyncFunction('app', a.code)(app)
      await nextTick()
      return { ...before, result: result === undefined ? null : plain(result) }
    }
    throw new Error(`未知软件操作：${action.name}`)
  }
  return { state, execute }
}
