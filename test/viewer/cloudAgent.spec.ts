import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'

const mock = vi.hoisted(() => ({ root: '', fetch: vi.fn() }))
vi.mock('electron', () => ({
  app: { getPath: () => mock.root, getVersion: () => '0.8.69' },
  net: { fetch: mock.fetch }
}))
import {
  cloudModelProfile,
  managedCloudProfile,
  managedQuota,
  managedSubscription,
  serviceUrl,
  softwareIdentity,
  subscriptionResponse
} from '../../src/main/managedCloud'

let resources: string | undefined
beforeAll(async () => {
  mock.root = await fs.mkdtemp(path.join(os.tmpdir(), 'managed-cloud-'))
  resources = process.resourcesPath
  Object.defineProperty(process, 'resourcesPath', { value: mock.root, configurable: true })
  await fs.writeFile(
    path.join(mock.root, 'ecubus-cloud-service.json'),
    JSON.stringify({
      enrollUrl: 'https://cloud.example.test/enroll',
      subscriptionUrl: 'https://cloud.example.test/subscription',
      quotaUrl: 'https://cloud.example.test/quota'
    })
  )
})
afterAll(async () => {
  Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
  await fs.rm(mock.root, { recursive: true, force: true })
})
beforeEach(() => {
  mock.fetch.mockReset()
  mock.fetch.mockImplementation(async (url: string) => ({
    ok: true,
    text: async () =>
      JSON.stringify(
        url.endsWith('/enroll')
          ? {
              accessToken: 'test-token',
              protocol: 'responses',
              model: 'managed-model',
              baseUrl: 'https://llm.example.test/v1'
            }
          : url.endsWith('/quota')
            ? { windows: [{ label: '5 hours', remainingPercent: 90 }] }
            : { state: 'active', expiresAt: Date.now() + 86400000, request: null }
      )
  }))
})
describe('software-managed LLM service', () => {
  it('attaches software, installation and harness identity to the real request body', async () => {
    await managedSubscription('codex', 'year')
    const [url, request] = mock.fetch.mock.calls[1]
    expect(url).toBe('https://cloud.example.test/subscription')
    expect(request.headers.Authorization).toBe('Bearer test-token')
    const body = JSON.parse(request.body)
    expect(body.term).toBe('year')
    expect(body.requestId).toMatch(/^[a-f0-9-]{36}$/)
    expect(body.client).toMatchObject({
      productId: 'ecubus-pro',
      productName: 'EcuBus-Pro',
      version: '0.8.69',
      platform: process.platform,
      arch: process.arch,
      harness: 'codex',
      connection: 'cloud'
    })
    expect(body.client.installationId).toMatch(/^[a-f0-9-]{36}$/)
    expect(body.client.osVersion).toBeTruthy()
    expect(body.client).not.toHaveProperty('project')
    expect(mock.fetch).toHaveBeenCalledTimes(2)
  })
  it('keeps the installation identity across requests and harness changes', async () => {
    await managedSubscription('codex')
    const first = JSON.parse(mock.fetch.mock.calls[0][1].body).client
    await managedSubscription('legacy', 'month')
    const second = JSON.parse(mock.fetch.mock.calls[2][1].body).client
    expect(second.installationId).toBe(first.installationId)
    expect(second.harness).toBe('legacy')
  })
  it('returns a model profile for either local harness without remote execution', async () => {
    for (const harness of ['codex', 'legacy'] as const) {
      expect(await managedCloudProfile(harness)).toMatchObject({
        protocol: 'responses',
        model: 'managed-model',
        apiKey: 'test-token'
      })
    }
    expect(mock.fetch.mock.calls.every(([url]) => url.endsWith('/enroll'))).toBe(true)
  })
  it('rejects invalid terms before making requests', async () => {
    await expect(managedSubscription('codex', 'bad' as any)).rejects.toThrow()
    expect(mock.fetch).not.toHaveBeenCalled()
  })

  it('reports a missing software service without attempting SSH or model requests', async () => {
    const file = path.join(mock.root, 'ecubus-cloud-service.json')
    await fs.rename(file, `${file}.saved`)
    try {
      await expect(managedCloudProfile('codex')).rejects.toThrow('尚未开通软件云端服务')
      expect(mock.fetch).not.toHaveBeenCalled()
    } finally {
      await fs.rename(`${file}.saved`, file)
    }
  })
  it('does not retry a failed subscription mutation or expose provider bodies', async () => {
    mock.fetch.mockImplementationOnce(async () => ({
      ok: true,
      text: async () => JSON.stringify({ accessToken: 'test-token' })
    }))
    mock.fetch.mockImplementationOnce(async () => ({
      ok: false,
      status: 503,
      text: async () => 'secret details'
    }))
    await expect(managedSubscription('codex', 'month')).rejects.toThrow('HTTP 503')
    expect(mock.fetch).toHaveBeenCalledTimes(2)
  })
  it('does not silently use another model on enrollment failure', async () => {
    mock.fetch.mockResolvedValue({ ok: true, text: async () => '{}' })
    await expect(managedCloudProfile('codex')).rejects.toThrow('尚未授权')
  })
  it('rejects unsafe service URLs and malformed model profiles', () => {
    for (const url of [
      'http://remote.test/v1',
      'https://user:password@remote.test',
      'file:///tmp/service'
    ])
      expect(() => serviceUrl(url)).toThrow()
    expect(() =>
      cloudModelProfile({ protocol: 'responses', model: '', baseUrl: 'https://llm.test' })
    ).toThrow()
  })
  it('validates subscription and quota responses', async () => {
    expect(() => subscriptionResponse({ state: 'active', expiresAt: 'tomorrow' })).toThrow()
    expect(() =>
      subscriptionResponse({
        state: 'active',
        expiresAt: null,
        request: { term: 'year', status: 'done', requestedAt: 1 }
      })
    ).toThrow()
    expect((await managedQuota('legacy')).windows[0].remainingPercent).toBe(90)
  })
  it('contains no account name or project path in software metadata', () => {
    expect(Object.keys(softwareIdentity('1.0.0', 'id')).sort()).toEqual([
      'arch',
      'installationId',
      'osVersion',
      'platform',
      'productId',
      'productName',
      'version'
    ])
  })
})
