import { app, safeStorage } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import type { AgentProfile } from './agentCore'

export interface SavedProfile extends Omit<AgentProfile, 'apiKey'> {
  secret?: string
}
export interface Settings {
  activeId: string
  profiles: SavedProfile[]
}
export const configFile = () => path.join(app.getPath('userData'), 'ai-agent.json')
export async function readSettings(): Promise<Settings> {
  try {
    return JSON.parse(await fs.readFile(configFile(), 'utf8'))
  } catch (error: any) {
    if (error.code === 'ENOENT') return { activeId: '', profiles: [] }
    throw new Error('AI 设置读取失败，请检查配置文件')
  }
}
export async function profileFor(id?: string) {
  const settings = await readSettings()
  const p = settings.profiles.find((p) => p.id === (id || settings.activeId))
  if (!p) throw new Error('请先在设置 → AI Agent 中添加并选择模型')
  return {
    ...p,
    apiKey: p.secret ? safeStorage.decryptString(Buffer.from(p.secret, 'base64')) : ''
  }
}
