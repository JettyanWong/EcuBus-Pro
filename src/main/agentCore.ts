import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'

export type AgentProtocol = 'openai' | 'anthropic' | 'responses'
export interface AgentProfile {
  id: string
  name: string
  protocol: AgentProtocol
  baseUrl: string
  model: string
  apiVersion?: string
  apiKey?: string
  hasKey?: boolean
  clearKey?: boolean
}
export interface AgentMessage {
  role: 'user' | 'assistant'
  content: string
}

export function requestSpec(
  profile: AgentProfile,
  system: string,
  messages: AgentMessage[]
): { url: string; headers: Record<string, string>; body: any } {
  const url = new URL(profile.baseUrl.replace(/\/+$/, '') + '/')
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error('服务地址必须是 HTTP(S) API 根地址，不能包含凭据、参数或片段')
  }
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
    throw new Error('远程服务请使用 HTTPS；HTTP 仅用于本机服务')
  }
  if (!profile.model.trim()) throw new Error('请在设置中填写模型 ID')
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (profile.protocol === 'anthropic') {
    if (profile.apiKey) headers['x-api-key'] = profile.apiKey
    headers['anthropic-version'] = profile.apiVersion || '2023-06-01'
    return {
      url: new URL('messages', url).href,
      headers,
      body: { model: profile.model, system, messages, max_tokens: 8192, stream: false }
    }
  }
  if (profile.apiKey) headers.Authorization = `Bearer ${profile.apiKey}`
  if (profile.protocol === 'responses')
    return {
      url: new URL('responses', url).href,
      headers,
      body: {
        model: profile.model,
        instructions: system,
        input: messages,
        stream: false,
        store: false
      }
    }
  return {
    url: new URL('chat/completions', url).href,
    headers,
    body: {
      model: profile.model,
      messages: [{ role: 'system', content: system }, ...messages],
      stream: false
    }
  }
}

export function responseText(protocol: AgentProtocol, value: any): string {
  if (protocol === 'responses') {
    if (value.status !== 'completed') throw new Error('模型响应未完成，请检查服务返回状态')
    const text = value.output
      ?.filter((item: any) => item.type === 'message')
      .flatMap((item: any) => item.content || [])
      .filter((c: any) => c.type === 'output_text')
      .map((c: any) => c.text)
      .join('\n')
    if (!text?.trim()) throw new Error('服务未返回文本')
    return text
  }
  if (protocol === 'anthropic') {
    if (value.stop_reason === 'max_tokens') throw new Error('模型输出被截断，请缩小修改范围后重试')
    const text = value.content
      ?.filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('\n')
    if (typeof text !== 'string' || !text.trim()) throw new Error('服务未返回文本')
    return text
  }
  if (value.choices?.[0]?.finish_reason === 'length')
    throw new Error('模型输出被截断，请缩小修改范围后重试')
  const text = value.choices?.[0]?.message?.content
  if (typeof text !== 'string' || !text.trim()) throw new Error('服务未返回文本')
  return text
}

export function parseProposal(text: string): { reply: string; script?: string } {
  try {
    const raw = text
      .trim()
      .replace(/^```(?:json)?\s*\n?/, '')
      .replace(/\n?```$/, '')
    const value = JSON.parse(raw)
    if (typeof value.reply === 'string') {
      return {
        reply: value.reply,
        ...(typeof value.script === 'string' && value.script.trim() ? { script: value.script } : {})
      }
    }
  } catch {
    /* Unstructured answers remain readable; never guess executable code. */
  }
  return { reply: text }
}

export async function readScript(root: string, script: string) {
  if (!root || !script) throw new Error('该模块尚未配置脚本，请先在模块设置中选择脚本')
  const target = await fs.realpath(path.resolve(root, script))
  if (!/\.[cm]?[jt]s$/i.test(target)) throw new Error('仅支持 TypeScript / JavaScript 脚本')
  if ((await fs.stat(target)).size > 512 * 1024)
    throw new Error('脚本超过 512 KB，请使用外部编辑器')
  return { path: target, content: await fs.readFile(target, 'utf8') }
}

const writing = new Set<string>()
export async function writeScript(root: string, script: string, expected: string, content: string) {
  const target = (await fs.realpath(path.resolve(root, script))).toLowerCase()
  if (writing.has(target)) throw new Error('脚本正在保存，请稍后重试')
  writing.add(target)
  try {
    return await writeScriptLocked(root, script, expected, content)
  } finally {
    writing.delete(target)
  }
}
async function writeScriptLocked(root: string, script: string, expected: string, content: string) {
  const current = await readScript(root, script)
  if (current.content !== expected)
    throw new Error('脚本已被外部修改，未写入。请重新加载并检查差异')
  if (!content.trim() || Buffer.byteLength(content) > 512 * 1024)
    throw new Error('脚本为空或超过 512 KB，未写入')
  if (expected.startsWith('\uFEFF') && !content.startsWith('\uFEFF')) content = '\uFEFF' + content
  const backup = `${current.path}.agent-${Date.now()}-${randomUUID()}.bak`
  const temp = `${current.path}.agent-${randomUUID()}.tmp`
  try {
    await fs.writeFile(backup, current.content, { flag: 'wx' })
    await fs.writeFile(temp, content, { flag: 'wx', mode: (await fs.stat(current.path)).mode })
    if ((await fs.readFile(current.path, 'utf8')) !== expected)
      throw new Error('写入前检测到外部修改，未覆盖脚本')
    await fs.rename(temp, current.path)
    return { path: current.path, content, backup }
  } finally {
    await fs.unlink(temp).catch(() => {})
  }
}
