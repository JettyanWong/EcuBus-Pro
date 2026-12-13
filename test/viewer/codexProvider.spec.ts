import { describe, it, expect } from 'vitest'
import { codexLaunch } from '../../src/main/codexProvider'
import { requestSpec, responseText } from '../../src/main/agentCore'

const profile = {
  id: 'self',
  name: '自配网关',
  protocol: 'responses' as const,
  baseUrl: 'https://gateway.example/api/v1/',
  model: 'my-model',
  apiKey: 'private-key'
}
describe('Harness and model source are independent', () => {
  it('preserves local Codex configuration when local source is selected', () => {
    expect(codexLaunch().args).toEqual(['app-server', '--listen', 'stdio://'])
    expect(codexLaunch().env.ECUBUS_CODEX_API_KEY).toBeUndefined()
  })
  it('routes custom models to their provider without placing secrets in arguments', () => {
    const launch = codexLaunch(profile)
    expect(launch.args).toContain('model_provider="ecubus_custom"')
    expect(launch.args).toContain('model="my-model"')
    expect(launch.args).toContain(
      'model_providers.ecubus_custom.base_url="https://gateway.example/api/v1"'
    )
    expect(launch.args).toContain('model_providers.ecubus_custom.requires_openai_auth=false')
    expect(JSON.stringify(launch.args)).not.toContain(profile.apiKey)
    expect(launch.env.ECUBUS_CODEX_API_KEY).toBe(profile.apiKey)
    expect(process.env.ECUBUS_CODEX_API_KEY).not.toBe(profile.apiKey)
  })
  it('allows anonymous local endpoints and rejects incompatible or unsafe services', () => {
    expect(
      codexLaunch({ ...profile, apiKey: '', baseUrl: 'http://localhost:1234/v1' }).args.join(' ')
    ).not.toContain('env_key=')
    expect(() => codexLaunch({ ...profile, protocol: 'openai' })).toThrow('Responses')
    expect(() => codexLaunch({ ...profile, protocol: 'anthropic' })).toThrow('Responses')
    expect(() => codexLaunch({ ...profile, baseUrl: 'http://remote.example/v1' })).toThrow('HTTPS')
  })
  it('supports Responses profiles in the API engine and rejects incomplete outputs', () => {
    expect(requestSpec(profile, 'instruction', [{ role: 'user', content: 'hi' }]).url).toBe(
      'https://gateway.example/api/v1/responses'
    )
    expect(
      responseText('responses', {
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }]
      })
    ).toBe('OK')
    expect(() => responseText('responses', { status: 'incomplete' })).toThrow('未完成')
  })
})
