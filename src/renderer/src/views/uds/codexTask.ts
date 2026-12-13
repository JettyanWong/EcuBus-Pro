import type { ScriptSession } from '@r/stores/agent'
import type { AgentAction } from '../../../../main/agentAutomation'
import type { ActionRecord } from './agentLoop'

export function transferCodexConversation(source: ScriptSession, target: ScriptSession) {
  // A project created by a tool changes the editor key. Keep its native thread attached
  // to the destination project while preserving each project's separate editor contents.
  target.messages = JSON.parse(JSON.stringify(source.messages))
  target.actionLog = JSON.parse(JSON.stringify(source.actionLog || []))
  target.codexThreadId = source.codexThreadId
  target.codexConfigKey = source.codexConfigKey
  target.taskStatus = source.taskStatus
  target.taskStartedAt = source.taskStartedAt
  target.taskFinishedAt = source.taskFinishedAt
  target.error = source.error
  source.codexThreadId = undefined
}

export async function runCodexTask(options: {
  id: string
  engine?: 'codex'
  session: ScriptSession
  text: string
  cwd: string
  state: unknown
  signal: AbortSignal
  execute: (action: AgentAction, signal: AbortSignal) => Promise<any>
}) {
  const ipc = window.electron.ipcRenderer,
    s = options.session
  const messages = new Map<string, number>()
  const seen = new Set<string | number>()
  const toolController = new AbortController()
  let queue = Promise.resolve()
  const updateText = (id: string, text: string, append = false) => {
    let index = messages.get(id)
    if (index === undefined) {
      index = s.messages.length
      messages.set(id, index)
      s.messages.push({ role: 'assistant', content: '' })
    }
    s.messages[index].content = append ? s.messages[index].content + text : text
  }
  const audit = (record: ActionRecord) =>
    ipc.invoke('ipc-agent-audit', {
      task: options.id,
      engine: options.engine || 'codex',
      ...JSON.parse(JSON.stringify(record))
    })
  const tool = async (event: any) => {
    const p = event.params
    const record: ActionRecord = {
      id: p.callId,
      name: p.tool.replace(/^ecubus_/, ''),
      args: p.arguments,
      at: new Date().toISOString(),
      status: 'running'
    }
    s.actionLog ||= []
    const index = s.actionLog.length
    s.actionLog.push(record)
    s.phase = `正在执行：${record.name}`
    try {
      if (toolController.signal.aborted) throw new Error('任务已停止，本项未执行')
      await audit(record)
      record.result = await options.execute(
        { id: record.id, name: record.name, args: record.args },
        toolController.signal
      )
      const result = record.result as any
      record.status =
        result?.ok === false || result?.started === false || result?.result?.ok === false
          ? 'error'
          : 'success'
      if (record.status === 'error') record.error = '软件操作未通过，请检查实际返回结果'
    } catch (e: any) {
      record.status = toolController.signal.aborted ? 'cancelled' : 'error'
      record.error = e.message || String(e)
    }
    s.actionLog[index] = { ...record }
    try {
      await audit(record)
    } catch {
      record.status = 'unknown'
      record.error = '执行后的操作日志写入失败，请检查实际状态'
      s.actionLog[index] = { ...record }
    }
    await ipc.invoke('ipc-codex-tool-result', {
      taskId: options.id,
      id: event.id,
      success: record.status === 'success',
      result: JSON.parse(JSON.stringify(record))
    })
    if (!options.signal.aborted) s.phase = 'Codex 正在检查工具结果并继续处理…'
  }
  const unsubscribe = ipc.on('ipc-codex-event', (_event, event) => {
    if (event.taskId !== options.id) return
    const p = event.params
    if (event.method === 'ecubus/thread') s.codexThreadId = p.threadId
    if (event.method === 'turn/started') s.phase = 'Codex 正在分析任务…'
    if (event.method === 'item/agentMessage/delta') updateText(p.itemId, p.delta, true)
    if (event.method === 'item/started') {
      if (p.item.type === 'reasoning') s.phase = 'Codex 正在分析任务…'
      if (['commandExecution', 'fileChange', 'mcpToolCall'].includes(p.item.type))
        s.phase = `Codex 正在处理：${p.item.type}`
    }
    if (event.method === 'item/completed' && p.item.type === 'agentMessage')
      updateText(p.item.id, p.item.text)
    if (event.method === 'ecubus/notice') s.messages.push({ role: 'assistant', content: p.text })
    if (event.method === 'item/tool/call' && !seen.has(event.id)) {
      seen.add(event.id)
      queue = queue
        .then(() => tool(event))
        .catch((e) => {
          s.error = e.message
          void ipc.invoke('ipc-codex-cancel', options.id)
        })
    }
  })
  const cancel = () => {
    toolController.abort()
    void ipc.invoke('ipc-codex-cancel', options.id)
  }
  options.signal.addEventListener('abort', cancel, { once: true })
  s.phase = '正在连接本机 Codex App Server…'
  try {
    if (options.signal.aborted) throw new Error('任务已停止')
    const result = await ipc.invoke('ipc-codex-run', {
      id: options.id,
      threadId: s.codexThreadId,
      cwd: options.cwd,
      text: options.text,
      state: JSON.parse(JSON.stringify(options.state)),
      history: JSON.parse(JSON.stringify(s.messages.slice(0, -1)))
    })
    await queue
    if (options.signal.aborted) throw new Error('任务已停止')
    return result
  } finally {
    toolController.abort()
    unsubscribe()
    options.signal.removeEventListener('abort', cancel)
  }
}
