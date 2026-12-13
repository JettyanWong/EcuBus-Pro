import type { AgentProfile } from './agentCore'
import { requestSpec } from './agentCore'

export function codexLaunch(profile?: AgentProfile) {
  const args = ['app-server', '--listen', 'stdio://']
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.ECUBUS_CODEX_API_KEY
  if (!profile) return { args, env }
  if (profile.protocol !== 'responses')
    throw new Error('Codex 引擎需要 Responses 协议；请选择兼容配置，或切换原有 API 引擎')
  requestSpec(profile, '', []) // Shared URL/model validation; never embed credentials in arguments.
  const values: Record<string, string | boolean | number> = {
    model_provider: 'ecubus_custom',
    model: profile.model,
    'model_providers.ecubus_custom.name': profile.name,
    'model_providers.ecubus_custom.base_url': profile.baseUrl.replace(/\/+$/, ''),
    'model_providers.ecubus_custom.wire_api': 'responses',
    'model_providers.ecubus_custom.requires_openai_auth': false,
    'model_providers.ecubus_custom.supports_websockets': false,
    'model_providers.ecubus_custom.request_max_retries': 0
  }
  if (profile.apiKey) {
    env.ECUBUS_CODEX_API_KEY = profile.apiKey
    values['model_providers.ecubus_custom.env_key'] = 'ECUBUS_CODEX_API_KEY'
  }
  for (const [key, value] of Object.entries(values))
    args.push('-c', `${key}=${JSON.stringify(value)}`)
  return { args, env }
}
