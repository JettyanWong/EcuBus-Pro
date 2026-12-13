import { app, net } from 'electron'
import { promises as fs } from 'fs'
import path from 'path'
import os from 'os'
import { randomUUID } from 'crypto'
import type { AgentProfile } from './agentCore'
import type { CloudSubscription, CloudQuotaWindow } from './cloudAgent'

// This manifest is supplied by the software distributor, never by the settings UI.
export interface CloudServiceManifest {
  enrollUrl: string
  subscriptionUrl: string
  quotaUrl: string
}
export interface SoftwareIdentity {
  productId: 'ecubus-pro'
  productName: 'EcuBus-Pro'
  version: string
  platform: string
  arch: string
  osVersion: string
  installationId: string
}
export function softwareIdentity(version: string, installationId: string): SoftwareIdentity {
  return {
    productId: 'ecubus-pro',
    productName: 'EcuBus-Pro',
    version,
    platform: process.platform,
    arch: process.arch,
    osVersion: os.release(),
    installationId
  }
}
export function serviceUrl(value: unknown): string {
  const url = new URL(String(value))
  if (
    url.username ||
    url.password ||
    url.hash ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw new Error('云端服务地址无效')
  return url.href
}
let identityPromise: Promise<SoftwareIdentity> | undefined
function identity() {
  identityPromise ||= (async () => {
    const file = path.join(app.getPath('userData'), 'cloud-installation-id')
    await fs.mkdir(path.dirname(file), { recursive: true })
    try {
      await fs.writeFile(file, randomUUID(), { flag: 'wx', mode: 0o600 })
    } catch (error: any) {
      if (error.code !== 'EEXIST') throw error
    }
    const id = (await fs.readFile(file, 'utf8')).trim()
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new Error('软件安装标识损坏')
    return softwareIdentity(app.getVersion(), id)
  })()
  return identityPromise
}
async function manifest(): Promise<CloudServiceManifest> {
  try {
    const value = JSON.parse(
      await fs.readFile(path.join(process.resourcesPath, 'ecubus-cloud-service.json'), 'utf8')
    )
    return {
      enrollUrl: serviceUrl(value.enrollUrl),
      subscriptionUrl: serviceUrl(value.subscriptionUrl),
      quotaUrl: serviceUrl(value.quotaUrl)
    }
  } catch {
    throw new Error('此版本尚未开通软件云端服务，请联系软件提供方；无需配置云端连接')
  }
}
async function post(url: string, body: unknown, token?: string) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const response = await net.fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    })
    if (!response.ok) throw new Error(`云端服务返回 HTTP ${response.status}`)
    const text = await response.text()
    if (text.length > 65536) throw new Error('云端响应过大')
    return JSON.parse(text)
  } catch (error: any) {
    if (controller.signal.aborted) throw new Error('云端请求超时，请刷新状态确认结果')
    if (/^云端/.test(error.message || '')) throw error
    throw new Error('云端服务暂不可用，请稍后重试')
  } finally {
    clearTimeout(timer)
  }
}
async function session(harness: 'codex' | 'legacy') {
  if (!['codex', 'legacy'].includes(harness)) throw new Error('本机 Harness 无效')
  const service = await manifest()
  const client = { ...(await identity()), harness, connection: 'cloud' }
  // Enrollment must authenticate the installation on the service. The installation ID alone is not a credential.
  const value = await post(service.enrollUrl, { client })
  if (
    typeof value.accessToken !== 'string' ||
    !value.accessToken ||
    /[\r\n]/.test(value.accessToken)
  )
    throw new Error('云端服务尚未授权此软件，请联系软件提供方开通订阅')
  return { service, client, value, token: value.accessToken as string }
}
export function cloudModelProfile(value: any): AgentProfile {
  if (
    !['responses', 'openai', 'anthropic'].includes(value.protocol) ||
    typeof value.model !== 'string' ||
    !value.model.trim()
  )
    throw new Error('云端模型连接响应无效')
  return {
    id: 'ecubus-cloud',
    name: '软件云端订阅',
    protocol: value.protocol,
    model: value.model,
    baseUrl: serviceUrl(value.baseUrl),
    apiKey: value.accessToken
  }
}
export async function managedCloudProfile(harness: 'codex' | 'legacy') {
  const { value } = await session(harness)
  return cloudModelProfile(value)
}
export function subscriptionResponse(value: any): CloudSubscription {
  if (
    !value ||
    !['active', 'paused', 'revoked', 'expired'].includes(value.state) ||
    (value.expiresAt !== null && !Number.isFinite(value.expiresAt))
  )
    throw new Error('云端订阅响应无效')
  const request = value.request
  if (
    request != null &&
    (!['month', 'year'].includes(request.term) ||
      !['pending', 'approved', 'rejected'].includes(request.status) ||
      !Number.isFinite(request.requestedAt))
  )
    throw new Error('云端订阅申请响应无效')
  return {
    state: value.state,
    expiresAt: value.expiresAt,
    request:
      request == null
        ? null
        : { term: request.term, status: request.status, requestedAt: request.requestedAt }
  }
}
export async function managedSubscription(harness: 'codex' | 'legacy', term?: 'month' | 'year') {
  if (term !== undefined && !['month', 'year'].includes(term)) throw new Error('订阅期限无效')
  const { service, client, token } = await session(harness)
  // One mutation per explicit click; never automatically retry subscription applications.
  return subscriptionResponse(
    await post(
      service.subscriptionUrl,
      { client, ...(term ? { term, requestId: randomUUID() } : {}) },
      token
    )
  )
}
export async function managedQuota(harness: 'codex' | 'legacy') {
  const { service, client, token } = await session(harness)
  const value = await post(service.quotaUrl, { client }, token)
  if (!Array.isArray(value.windows) || value.windows.length > 20)
    throw new Error('云端额度响应无效')
  const windows: CloudQuotaWindow[] = value.windows.map((item: any) => {
    if (
      typeof item.label !== 'string' ||
      !item.label.trim() ||
      !Number.isFinite(item.remainingPercent) ||
      item.remainingPercent < 0 ||
      item.remainingPercent > 100 ||
      (item.resetsAt !== undefined && !Number.isFinite(item.resetsAt))
    )
      throw new Error('云端额度响应无效')
    return {
      label: item.label,
      remainingPercent: item.remainingPercent,
      ...(item.resetsAt === undefined ? {} : { resetsAt: item.resetsAt })
    }
  })
  return { checkedAt: Date.now(), windows }
}
