import { describe, it, expect } from 'vitest'
import path from 'path'
import { CodexServer, resolveCodexExecutable } from '../../src/main/codexServer'
import { codexTools } from '../../src/main/codexTools'

const create = () =>
  new CodexServer(process.execPath, [path.resolve('test/viewer/fixtures/codex-server.cjs')])
describe('Codex stdio transport', () => {
  it('handles framing, bidirectional tools and the authoritative completion event', async () => {
    const server = create()
    try {
      expect((await server.start()).userAgent).toBe('test-codex')
      const observed: string[] = []
      const completed = new Promise<void>((resolve) => {
        server.onEvent = (event) => {
          observed.push(event.method)
          if (event.method === 'item/tool/call')
            server.respond(event.id!, {
              success: true,
              contentItems: [{ type: 'inputText', text: '{"running":false}' }]
            })
          if (event.method === 'turn/completed') resolve()
        }
      })
      const thread = await server.request('thread/start', { dynamicTools: codexTools })
      await server.request('turn/start', { threadId: thread.thread.id })
      await completed
      expect(observed).toContain('item/tool/call')
      expect(observed).toContain('item/agentMessage/delta')
      expect(observed.at(-1)).toBe('turn/completed')
    } finally {
      server.dispose()
    }
  })
  it('rejects protocol errors, timeouts and pending calls when the child exits', async () => {
    const server = create()
    try {
      await server.start()
      await expect(server.request('reject-test', {})).rejects.toThrow('bad params')
      await expect(server.request('hang-test', {}, 20)).rejects.toThrow('超时')
      await expect(server.request('crash-test', {})).rejects.toThrow(/退出|输出已关闭/)
    } finally {
      server.dispose()
    }
  })
  it('does not launch a shell shim or a nonexistent executable', async () => {
    await expect(resolveCodexExecutable(path.resolve('nonexistent-codex.exe'))).rejects.toThrow(
      '未找到'
    )
    await expect(resolveCodexExecutable(path.resolve('codex.cmd'))).rejects.toThrow('未找到')
  })
  it('registers formal schemas for every EcuBus tool', () => {
    expect(codexTools).toHaveLength(18)
    expect(new Set(codexTools.map((t) => t.name)).size).toBe(18)
    expect(codexTools.find((t) => t.name === 'ecubus_write_file')!.inputSchema.required).toContain(
      'expectedHash'
    )
  })
})
