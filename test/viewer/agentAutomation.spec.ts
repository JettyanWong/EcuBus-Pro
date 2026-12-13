import { describe, it, expect, vi, afterEach } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import os from 'os'
import { parseAgentTurn } from '../../src/main/agentAutomation'
import {
  readAgentFile,
  writeAgentFile,
  listAgentFiles,
  agentResults
} from '../../src/main/agentFiles'
import { runAgentLoop } from '../../src/renderer/src/views/uds/agentLoop'
const dirs: string[] = []
afterEach(async () =>
  Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
)
async function directory() {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-automation-'))
  dirs.push(d)
  return d
}
describe('Software Agent actions and evidence', () => {
  it('validates action names, shapes and duplicate IDs before execution', () => {
    expect(
      parseAgentTurn('{"reply":"read","actions":[{"id":"1","name":"results","args":{}}]}')
        .actions[0].name
    ).toBe('results')
    expect(() =>
      parseAgentTurn('{"reply":"x","actions":[{"id":"1","name":"shell","args":{}}]}')
    ).toThrow('未执行')
    expect(() => parseAgentTurn('{"reply":"x","actions":{}}')).toThrow('格式')
    expect(parseAgentTurn('plain explanation').actions).toEqual([])
  })
  it('reads file revisions, creates files and refuses stale overwrites', async () => {
    const root = await directory()
    await writeAgentFile(root, {
      path: 'scripts/node.ts',
      content: 'export const value = 1',
      expectedHash: null
    })
    const read = await readAgentFile(root, { path: 'scripts/node.ts' })
    const result = await writeAgentFile(root, {
      path: 'scripts/node.ts',
      content: 'export const value = 2',
      expectedHash: read.sha256
    })
    expect(await fs.readFile(result.backup!, 'utf8')).toBe(read.text)
    await expect(
      writeAgentFile(root, { path: 'scripts/node.ts', content: 'stale', expectedHash: read.sha256 })
    ).rejects.toThrow('版本')
    await expect(readAgentFile(root, { path: '../outside.txt' })).rejects.toThrow('工程内')
    expect((await listAgentFiles(root, { path: 'scripts' })).entries[0].name).toContain('node.ts')
  })
  it('separates verdict/completion and reports malformed or partial event evidence', async () => {
    const root = await directory(),
      runId = '2026-12-06T00-00-00Z_probe'
    await fs.mkdir(path.join(root, 'runs', runId), { recursive: true })
    await fs.writeFile(
      path.join(root, 'runs', runId, 'verdict.json'),
      JSON.stringify({ requirements: '符合' })
    )
    await fs.writeFile(
      path.join(root, 'runs', runId, 'events.jsonl'),
      JSON.stringify({ run_id: runId, source: 'TX', event: 'TX_PLAN' }) + '\npartial'
    )
    const result = await agentResults(root, { source: 'TX', eventType: 'TX_PLAN' })
    expect(result.available).toBe(true)
    expect(result.events?.length).toBe(1)
    expect(result.malformedOrPartial).toBe(1)
    expect(result.completion).toHaveProperty('error')
  })
  it('feeds actual tool results back to the model before its final answer', async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({
        reply: '读取结果',
        actions: [{ id: '1', name: 'results', args: {} }]
      })
      .mockResolvedValueOnce({ reply: '运行有效，但证据未收尾', actions: [] })
    const execute = vi.fn().mockResolvedValue({ verdict: '有效', completion: null })
    const messages: string[] = []
    await runAgentLoop({
      history: [{ role: 'user', content: '查看结果' }],
      signal: new AbortController().signal,
      ask,
      execute,
      onMessage: (t) => messages.push(t),
      onAction: () => {},
      onPhase: () => {},
      audit: async () => {}
    })
    expect(ask.mock.calls[1][0].at(-1).content).toContain('"completion":null')
    expect(messages.at(-1)).toContain('未收尾')
    expect(execute).toHaveBeenCalledTimes(1)
  })
  it('does not run dependent commands after a failed prerequisite', async () => {
    const ask = vi
      .fn()
      .mockResolvedValueOnce({
        reply: '构建后运行',
        actions: [
          { id: '1', name: 'build', args: {} },
          { id: '2', name: 'run', args: {} }
        ]
      })
      .mockResolvedValueOnce({ reply: '检查构建错误', actions: [] })
    const execute = vi.fn().mockRejectedValue(new Error('构建失败'))
    await runAgentLoop({
      history: [],
      signal: new AbortController().signal,
      ask,
      execute,
      onMessage: () => {},
      onAction: () => {},
      onPhase: () => {},
      audit: async () => {}
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(ask.mock.calls[1][0].at(-1).content).toContain('构建失败')
  })
  it('cancels pending software operations and stops future steps', async () => {
    const controller = new AbortController(),
      records: any[] = []
    const work = runAgentLoop({
      history: [],
      signal: controller.signal,
      ask: async () => ({
        reply: '等待',
        actions: [{ id: '1', name: 'wait', args: { ms: 9999 } }]
      }),
      execute: () => new Promise(() => {}),
      onMessage: () => {},
      onAction: (r) => records.push({ ...r }),
      onPhase: () => {},
      audit: async () => {}
    })
    await new Promise((r) => setTimeout(r, 10))
    controller.abort()
    await expect(work).rejects.toThrow('已停止')
    expect(records.at(-1).status).toBe('cancelled')
  })
  it('reports unknown outcomes on timeouts instead of retrying mutations', async () => {
    const execute = vi.fn(() => new Promise(() => {}))
    await expect(
      runAgentLoop({
        history: [],
        signal: new AbortController().signal,
        ask: async () => ({ reply: '运行', actions: [{ id: '1', name: 'run', args: {} }] }),
        execute,
        onMessage: () => {},
        onAction: () => {},
        onPhase: () => {},
        audit: async () => {},
        actionTimeout: 10
      })
    ).rejects.toThrow('结果未知')
    expect(execute).toHaveBeenCalledTimes(1)
  })
})
