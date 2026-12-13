import { describe, it, expect, afterEach } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import os from 'os'
import {
  requestSpec,
  parseProposal,
  responseText,
  readScript,
  writeScript
} from '../../src/main/agentCore'
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})
const profile = {
  id: 'a',
  name: 'test',
  protocol: 'openai' as const,
  baseUrl: 'https://gateway.example/v1',
  model: 'user-model',
  apiKey: 'test-key'
}
describe('Agent provider protocol and script writes', () => {
  it('preserves gateway prefix and constructs bearer chat request', () => {
    const spec = requestSpec(profile, 'system', [{ role: 'user', content: 'hello' }])
    expect(spec.url).toBe('https://gateway.example/v1/chat/completions')
    expect(spec.headers.Authorization).toBe('Bearer test-key')
    expect(spec.body.messages[0]).toEqual({ role: 'system', content: 'system' })
  })
  it('uses Anthropic system and content block response', () => {
    const spec = requestSpec({ ...profile, protocol: 'anthropic' }, 'system', [
      { role: 'user', content: 'hi' }
    ])
    expect(spec.url).toBe('https://gateway.example/v1/messages')
    expect(spec.headers['x-api-key']).toBe('test-key')
    expect(spec.body).toHaveProperty('system', 'system')
    expect(responseText('anthropic', { content: [{ type: 'text', text: 'answer' }] })).toBe(
      'answer'
    )
  })
  it('rejects remote HTTP and embedded credentials', () => {
    expect(() => requestSpec({ ...profile, baseUrl: 'http://remote.example/v1' }, '', [])).toThrow(
      'HTTPS'
    )
    expect(() =>
      requestSpec({ ...profile, baseUrl: 'https://user:password@example.com' }, '', [])
    ).toThrow('凭据')
    expect(requestSpec({ ...profile, baseUrl: 'http://127.0.0.1:1234/v1' }, '', []).url).toContain(
      '127.0.0.1'
    )
  })
  it('never interprets plain text or markdown code as a write instruction', () => {
    expect(parseProposal('```ts\nconst x = 1\n```')).toEqual({ reply: '```ts\nconst x = 1\n```' })
    expect(parseProposal('{"reply":"change","script":"const x = 2"}')).toEqual({
      reply: 'change',
      script: 'const x = 2'
    })
    expect(parseProposal('{"reply":"explain"}')).toEqual({ reply: 'explain' })
  })
  it('refuses truncated responses before they can become scripts', () => {
    expect(() =>
      responseText('openai', {
        choices: [{ finish_reason: 'length', message: { content: 'partial' } }]
      })
    ).toThrow('截断')
    expect(() => responseText('anthropic', { stop_reason: 'max_tokens' })).toThrow('截断')
  })
  it('saves with an exact recoverable backup and retains UTF8 BOM', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-agent-'))
    dirs.push(dir)
    await fs.writeFile(path.join(dir, 'node.ts'), '\uFEFFconst a = 1\r\n')
    const before = await readScript(dir, 'node.ts')
    const saved = await writeScript(dir, 'node.ts', before.content, 'const a = 2\r\n')
    expect(await fs.readFile(saved.backup, 'utf8')).toBe(before.content)
    expect(await fs.readFile(saved.path, 'utf8')).toBe('\uFEFFconst a = 2\r\n')
  })
  it('does not overwrite externally changed or missing scripts', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-agent-'))
    dirs.push(dir)
    await fs.writeFile(path.join(dir, 'node.ts'), 'external change')
    await expect(writeScript(dir, 'node.ts', 'old content', 'AI replacement')).rejects.toThrow(
      '外部修改'
    )
    expect(await fs.readFile(path.join(dir, 'node.ts'), 'utf8')).toBe('external change')
    await expect(readScript(dir, '')).rejects.toThrow('尚未配置')
  })
})
