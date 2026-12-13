import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  userData: '',
  servers: [] as any[]
}))
vi.mock('../../src/main/managedCloud', () => ({
  managedCloudProfile: vi.fn(async () => ({
    id: 'cloud',
    name: 'Managed cloud',
    protocol: 'responses',
    baseUrl: 'https://models.example.test/v1',
    model: 'managed-model',
    apiKey: 'managed-token'
  })),
  managedSubscription: vi.fn(),
  managedQuota: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: () => mock.userData, once: vi.fn() },
  ipcMain: { handle: (name: string, handler: any) => mock.handlers.set(name, handler) }
}))
vi.mock('../../src/main/codexServer', () => ({
  resolveCodexExecutable: async () => 'codex.exe',
  CodexServer: class {
    onEvent = (_event: any) => {}
    onExit = (_error: Error) => {}
    start = vi.fn(async () => ({}))
    dispose = vi.fn()
    respond = vi.fn()
    reject = vi.fn()
    request = vi.fn(async (method: string) => {
      if (method === 'thread/start') return { thread: { id: 'thread-qa' } }
      if (method === 'turn/start') return { turn: { id: 'turn-qa' } }
      return {}
    })
    constructor(
      public executable: string,
      public args: string[],
      public env: any
    ) {
      mock.servers.push(this)
    }
  }
}))
const sender = (id: number) => ({ id, isDestroyed: () => false, send: vi.fn(), once: vi.fn() })
const invoke = (s: any, name: string, ...args: any[]) =>
  mock.handlers.get(name)!({ sender: s }, ...args)
beforeAll(async () => {
  mock.userData = await fs.mkdtemp(path.join(os.tmpdir(), 'codex-ipc-'))
  await import('../../src/main/ipc/codexAgent')
})
afterAll(async () => {
  await fs.rm(mock.userData, { recursive: true, force: true })
})
describe('Codex IPC task ownership and lifecycle', () => {
  it('uses a managed cloud LLM with the local Codex executable', async () => {
    const s = sender(107)
    await invoke(s, 'ipc-codex-config-save', {
      engine: 'codex',
      executable: '',
      model: '',
      modelSource: 'cloud'
    })
    const status = await invoke(s, 'ipc-codex-status')
    expect(status.modelSource).toBe('cloud')
    expect(status.models[0].model).toBe('managed-model')
    const server = mock.servers.at(-1)
    expect(server.executable).toBe('codex.exe')
    expect(server.args[0]).toBe('app-server')
    expect(server.args.join(' ')).toContain('https://models.example.test/v1')
    expect(server.args.join(' ')).not.toContain('managed-token')
    expect(server.env.ECUBUS_CODEX_API_KEY).toBe('managed-token')
    expect(server.request).not.toHaveBeenCalledWith('account/read', expect.anything())
  })

  it('migrates the old remote harness without exposing SSH configuration', async () => {
    await fs.writeFile(
      path.join(mock.userData, 'codex-agent.json'),
      JSON.stringify({
        engine: 'cloud',
        model: 'old-model',
        cloud: { host: 'old-host', identityFile: 'private-path' }
      })
    )
    const settings = await invoke(sender(108), 'ipc-codex-config-get')
    expect(settings).toMatchObject({ engine: 'codex', modelSource: 'cloud', model: '' })
    expect(settings.cloud).toBeUndefined()
  })

  it('keeps the cloud model connection independent of the local harness', async () => {
    const s = sender(109)
    for (const engine of ['legacy', 'codex']) {
      await invoke(s, 'ipc-codex-config-save', {
        engine,
        executable: '',
        model: '',
        modelSource: 'cloud'
      })
      expect(await invoke(s, 'ipc-codex-config-get')).toMatchObject({
        engine,
        modelSource: 'cloud'
      })
    }
    await expect(
      invoke(s, 'ipc-codex-config-save', {
        engine: 'cloud',
        executable: '',
        model: '',
        modelSource: 'cloud'
      })
    ).rejects.toThrow()
  })

  it('loads a selected custom profile without using local account discovery', async () => {
    await fs.writeFile(
      path.join(mock.userData, 'ai-agent.json'),
      JSON.stringify({
        activeId: 'p',
        profiles: [
          {
            id: 'p',
            name: 'Custom',
            protocol: 'responses',
            baseUrl: 'http://localhost:1234/v1',
            model: 'custom-model'
          }
        ]
      })
    )
    const s = sender(106)
    await invoke(s, 'ipc-codex-config-save', {
      engine: 'codex',
      executable: '',
      model: '',
      modelSource: 'custom',
      profileId: 'p'
    })
    const status = await invoke(s, 'ipc-codex-status')
    expect(status.modelSource).toBe('custom')
    expect(status.models[0].model).toBe('custom-model')
    const server = mock.servers.at(-1)
    expect(server.args).toContain('model_provider="ecubus_custom"')
    expect(server.request).not.toHaveBeenCalledWith('account/read', expect.anything())
    await invoke(s, 'ipc-codex-config-save', {
      engine: 'codex',
      executable: '',
      model: '',
      modelSource: 'local'
    })
  })
  it('closes a stalled connection when interruption never completes', async () => {
    const s = sender(105)
    const run = invoke(s, 'ipc-codex-run', {
      id: 'stalled-cancel',
      cwd: mock.userData,
      text: '读取状态',
      state: {}
    })
    const rejected = expect(run).rejects.toThrow('任务已停止')
    await vi.waitFor(() => expect(s.send).toHaveBeenCalled())
    const server = mock.servers.at(-1)
    vi.useFakeTimers()
    try {
      await invoke(s, 'ipc-codex-cancel', 'stalled-cancel')
      await vi.advanceTimersByTimeAsync(5000)
      await rejected
      expect(server.dispose).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
  it('defaults to Codex and waits for turn/completed instead of assistant prose', async () => {
    const s = sender(101)
    expect((await invoke(s, 'ipc-codex-config-get')).engine).toBe('codex')
    let ended = false
    const run = invoke(s, 'ipc-codex-run', {
      id: 'one',
      cwd: mock.userData,
      text: '新增节点',
      state: {}
    }).then((r: any) => {
      ended = true
      return r
    })
    await vi.waitFor(() =>
      expect(s.send).toHaveBeenCalledWith(
        'ipc-codex-event',
        expect.objectContaining({ method: 'ecubus/thread' })
      )
    )
    const server = mock.servers.at(-1)
    server.onEvent({
      method: 'item/completed',
      params: { threadId: 'thread-qa', item: { type: 'agentMessage', text: '接下来新增节点' } }
    })
    await Promise.resolve()
    expect(ended).toBe(false)
    server.onEvent({
      method: 'turn/completed',
      params: { threadId: 'thread-qa', turn: { id: 'turn-qa', status: 'completed' } }
    })
    expect((await run).status).toBe('completed')
    expect(server.request).toHaveBeenCalledWith(
      'thread/start',
      expect.objectContaining({
        dynamicTools: expect.arrayContaining([expect.objectContaining({ name: 'ecubus_node_add' })])
      })
    )
  })
  it('routes tool results only to the owning window/task, once', async () => {
    const s = sender(102)
    const run = invoke(s, 'ipc-codex-run', {
      id: 'tools',
      cwd: mock.userData,
      text: '读取状态',
      state: {}
    })
    await vi.waitFor(() => expect(s.send).toHaveBeenCalled())
    const server = mock.servers.at(-1)
    server.onEvent({
      id: 55,
      method: 'item/tool/call',
      params: {
        threadId: 'thread-qa',
        turnId: 'turn-qa',
        callId: 'c1',
        tool: 'ecubus_app_state',
        arguments: {}
      }
    })
    expect(
      await invoke(sender(999), 'ipc-codex-tool-result', {
        taskId: 'tools',
        id: 55,
        success: true,
        result: {}
      })
    ).toEqual({ accepted: false })
    expect(
      await invoke(s, 'ipc-codex-tool-result', {
        taskId: 'wrong',
        id: 55,
        success: true,
        result: {}
      })
    ).toEqual({ accepted: false })
    expect(
      await invoke(s, 'ipc-codex-tool-result', {
        taskId: 'tools',
        id: 55,
        success: true,
        result: { running: false }
      })
    ).toEqual({ accepted: true })
    expect(
      await invoke(s, 'ipc-codex-tool-result', {
        taskId: 'tools',
        id: 55,
        success: true,
        result: {}
      })
    ).toEqual({ accepted: false })
    server.onEvent({
      method: 'turn/completed',
      params: { threadId: 'thread-qa', turn: { id: 'turn-qa', status: 'completed' } }
    })
    await run
  })
  it('interrupts the correct native turn and propagates failure', async () => {
    const s = sender(103)
    const run = invoke(s, 'ipc-codex-run', {
      id: 'cancel',
      cwd: mock.userData,
      text: '读取状态',
      state: {}
    })
    const rejected = expect(run).rejects.toThrow('已停止')
    await vi.waitFor(() => expect(s.send).toHaveBeenCalled())
    const server = mock.servers.at(-1)
    server.onEvent({
      method: 'turn/started',
      params: { threadId: 'thread-qa', turn: { id: 'turn-qa' } }
    })
    await invoke(s, 'ipc-codex-cancel', 'cancel')
    expect(server.request).toHaveBeenCalledWith('turn/interrupt', {
      threadId: 'thread-qa',
      turnId: 'turn-qa'
    })
    server.onEvent({
      method: 'turn/completed',
      params: { threadId: 'thread-qa', turn: { id: 'turn-qa', status: 'interrupted' } }
    })
    await rejected
  })
  it('resumes an existing thread and exposes process failure without API fallback', async () => {
    const s = sender(104)
    const run = invoke(s, 'ipc-codex-run', {
      id: 'resume',
      threadId: 'saved-thread',
      cwd: mock.userData,
      text: '继续',
      state: {}
    })
    const rejected = expect(run).rejects.toThrow('process exited')
    await vi.waitFor(() => expect(s.send).toHaveBeenCalled())
    const server = mock.servers.at(-1)
    expect(server.request).toHaveBeenCalledWith(
      'thread/resume',
      expect.objectContaining({ threadId: 'saved-thread' })
    )
    expect(server.request.mock.calls.some((r: any[]) => r[0] === 'thread/start')).toBe(false)
    server.onExit(new Error('process exited'))
    await rejected
  })
})
