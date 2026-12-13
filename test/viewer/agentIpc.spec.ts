import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
const mock = vi.hoisted(() => ({
  handlers: new Map<string, (...args: any[]) => any>(),
  userData: '',
  fetch: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath: () => mock.userData },
  ipcMain: { handle: (name: string, cb: (...args: any[]) => any) => mock.handlers.set(name, cb) },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from('encrypted:' + s),
    decryptString: (b: Buffer) => b.toString().replace('encrypted:', '')
  },
  net: { fetch: mock.fetch }
}))
const invoke = (name: string, ...args: any[]) =>
  mock.handlers.get(name)!({ sender: { id: 7 } }, ...args)
beforeAll(async () => {
  mock.userData = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-ipc-'))
  await import('../../src/main/ipc/agent')
})
afterAll(async () => fs.rm(mock.userData, { recursive: true, force: true }))
describe('AI IPC end to end with a controlled provider', () => {
  it('allows project-wide actions without requiring a selected script', async () => {
    await invoke('ipc-agent-settings-save', {
      activeId: 'step',
      profiles: [
        {
          id: 'step',
          name: 'local',
          protocol: 'openai',
          baseUrl: 'http://127.0.0.1:1234/v1',
          model: 'test'
        }
      ]
    })
    mock.fetch.mockResolvedValueOnce({
      ok: true,
      text: async () =>
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: '查看真实结果',
                  actions: [{ id: 'r', name: 'results', args: {} }]
                })
              }
            }
          ]
        })
    })
    const result = await invoke('ipc-agent-step', {
      id: 'project-step',
      state: { project: { name: 'example.ecb' }, runtime: { running: false } },
      messages: [{ role: 'user', content: '读取刚才运行结果' }]
    })
    expect(result.actions[0].name).toBe('results')
    const sent = JSON.parse(mock.fetch.mock.calls.at(-1)![1].body)
    expect(sent.messages[0].content).toContain('example.ecb')
    expect(sent.messages[0].content).toContain('execute')
    expect(sent.messages[0].content).not.toContain('你不能执行命令、运行仿真或直接写文件')
  })
  it('redacts secrets and preserves them on blank edits', async () => {
    const p = {
      id: 'p',
      name: 'local',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'test',
      apiKey: 'test-secret'
    }
    const saved = await invoke('ipc-agent-settings-save', { activeId: 'p', profiles: [p] })
    expect(saved.profiles[0].hasKey).toBe(true)
    expect(JSON.stringify(saved)).not.toContain('test-secret')
    await invoke('ipc-agent-settings-save', {
      activeId: 'p',
      profiles: [{ ...saved.profiles[0], apiKey: '' }]
    })
    expect((await invoke('ipc-agent-settings-get')).profiles[0].hasKey).toBe(true)
  })
  it('generates a proposal without modifying any file', async () => {
    mock.fetch.mockResolvedValueOnce({
      ok: true,
      text: async () =>
        JSON.stringify({
          choices: [
            { message: { content: JSON.stringify({ reply: '建议', script: 'const a = 2' }) } }
          ]
        })
    })
    const result = await invoke('ipc-agent-chat', {
      id: 'chat1',
      node: 'RX_M1',
      script: 'rx.ts',
      content: 'const a = 1',
      messages: [{ role: 'user', content: '修改' }]
    })
    expect(result).toEqual({ reply: '建议', script: 'const a = 2' })
    const [, spec] = mock.fetch.mock.calls.at(-1)!
    expect(JSON.parse(spec.body).messages[0].content).toContain('const a = 1')
    expect(spec.headers.Authorization).toBe('Bearer test-secret')
  })
  it('does not leak provider errors or secrets', async () => {
    mock.fetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      text: async () => 'secret response'
    })
    await expect(invoke('ipc-agent-test', 'p')).rejects.toThrow('HTTP 401')
  })
  it('cancels the actual pending network request', async () => {
    let started!: () => void
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    mock.fetch.mockImplementationOnce(
      (_url, options) =>
        new Promise((_resolve, reject) => {
          options.signal.addEventListener('abort', () => reject(new Error('aborted')))
          started()
        })
    )
    const work = invoke('ipc-agent-chat', {
      id: 'cancel-me',
      node: 'TX',
      script: 'tx.ts',
      content: 'old',
      messages: [{ role: 'user', content: 'edit' }]
    })
    await ready
    await invoke('ipc-agent-cancel', 'cancel-me')
    await expect(work).rejects.toThrow('停止或超时')
  })
})
