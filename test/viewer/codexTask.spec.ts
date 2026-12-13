import { afterEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import { runCodexTask, transferCodexConversation } from '../../src/renderer/src/views/uds/codexTask'
import type { ScriptSession } from '../../src/renderer/src/stores/agent'

afterEach(() => vi.unstubAllGlobals())
function setup() {
  let listener: (...args: any[]) => void = () => {}
  let finish: (value: any) => void = () => {}
  const off = vi.fn()
  const invoke = vi.fn(async (name: string, value: any) => {
    // Electron IPC rejects Vue proxies, including nested history entries.
    structuredClone(value)
    if (name === 'ipc-codex-run')
      return new Promise((resolve) => {
        finish = resolve
      })
    return { accepted: true }
  })
  vi.stubGlobal('window', {
    electron: {
      ipcRenderer: {
        invoke,
        on: (_name: string, fn: any) => {
          listener = fn
          return off
        }
      }
    }
  })
  const session = reactive<ScriptSession>({
    root: '',
    script: '',
    node: '',
    original: '',
    text: '',
    loaded: false,
    error: '',
    busy: true,
    requestId: 'task',
    messages: [
      { role: 'user', content: '上一轮' },
      { role: 'assistant', content: '上一轮结果' },
      { role: 'user', content: '继续' }
    ],
    showDiff: false,
    codexThreadId: 'saved-thread'
  })
  return {
    session,
    invoke,
    off,
    emit: (method: string, params: any, id?: number) =>
      listener({}, { taskId: 'task', method, params, id }),
    finish: () => finish({ threadId: 'saved-thread', status: 'completed' })
  }
}
describe('Codex renderer bridge', () => {
  it('retains the native thread when a tool creates a project, without moving editor contents', () => {
    const qa = setup()
    const destination = { ...qa.session, text: 'destination script', messages: [] } as ScriptSession
    transferCodexConversation(qa.session, destination)
    expect(destination.codexThreadId).toBe('saved-thread')
    expect(qa.session.codexThreadId).toBeUndefined()
    expect(destination.text).toBe('destination script')
    expect(destination.messages).toHaveLength(3)
    expect(destination.messages).not.toBe(qa.session.messages)
  })
  it('serializes reactive history and merges deltas with authoritative final text', async () => {
    const qa = setup(),
      controller = new AbortController()
    const run = runCodexTask({
      id: 'task',
      session: qa.session,
      text: '继续',
      cwd: '',
      state: reactive({ running: false }),
      signal: controller.signal,
      execute: vi.fn()
    })
    const input = qa.invoke.mock.calls.find((c) => c[0] === 'ipc-codex-run')![1]
    expect(input.threadId).toBe('saved-thread')
    expect(input.history).toHaveLength(2)
    qa.emit('item/agentMessage/delta', { itemId: 'm1', delta: '正在' })
    qa.emit('item/agentMessage/delta', { itemId: 'm1', delta: '读取' })
    qa.emit('item/completed', { item: { type: 'agentMessage', id: 'm1', text: '读取完成' } })
    qa.finish()
    await run
    expect(qa.session.messages).toHaveLength(4)
    expect(qa.session.messages.at(-1)!.content).toBe('读取完成')
    expect(qa.off).toHaveBeenCalledOnce()
  })
  it('executes each tool request once and returns actual evidence', async () => {
    const qa = setup(),
      execute = vi.fn(async () => ({ running: false, nodes: ['actual-node'] }))
    const run = runCodexTask({
      id: 'task',
      session: qa.session,
      text: '读取',
      cwd: '',
      state: {},
      signal: new AbortController().signal,
      execute
    })
    const call = { tool: 'ecubus_app_state', arguments: { detail: true }, callId: 'c1' }
    qa.emit('item/tool/call', call, 4)
    qa.emit('item/tool/call', call, 4)
    await vi.waitFor(() =>
      expect(qa.invoke).toHaveBeenCalledWith(
        'ipc-codex-tool-result',
        expect.objectContaining({
          success: true,
          result: expect.objectContaining({ result: { running: false, nodes: ['actual-node'] } })
        })
      )
    )
    qa.finish()
    await run
    expect(execute).toHaveBeenCalledOnce()
    expect(qa.session.actionLog).toHaveLength(1)
  })
  it('aborts active software tools and interrupts the matching Codex task', async () => {
    const qa = setup(),
      controller = new AbortController()
    const execute = vi.fn(
      (_action: any, signal: AbortSignal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener('abort', () => reject(new Error('已停止')))
        )
    )
    const run = runCodexTask({
      id: 'task',
      session: qa.session,
      text: '等待',
      cwd: '',
      state: {},
      signal: controller.signal,
      execute
    })
    const rejected = expect(run).rejects.toThrow('已停止')
    qa.emit('item/tool/call', { tool: 'ecubus_wait', arguments: { ms: 10000 }, callId: 'c2' }, 5)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    controller.abort()
    await vi.waitFor(() => expect(qa.session.actionLog?.[0].status).toBe('cancelled'))
    expect(qa.invoke).toHaveBeenCalledWith('ipc-codex-cancel', 'task')
    qa.finish()
    await rejected
  })
})
