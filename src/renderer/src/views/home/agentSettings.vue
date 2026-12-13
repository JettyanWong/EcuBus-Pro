<template>
  <section class="agent-settings">
    <h3>AI Agent · 连接与 Harness</h3>
    <el-form label-position="top" :disabled="busy">
      <el-form-item label="Agent 引擎（Harness）">
        <el-select v-model="codex.engine">
          <el-option label="Codex App Server（推荐）" value="codex" />
          <el-option label="内置 Harness" value="legacy" />
        </el-select>
      </el-form-item>
      <el-form-item label="连接（LLM）">
        <el-radio-group v-model="codex.modelSource" @change="connectionChanged">
          <el-radio-button value="local" :disabled="codex.engine !== 'codex'"
            >本机 Codex 连接</el-radio-button
          >
          <el-radio-button value="cloud">软件云端订阅</el-radio-button>
          <el-radio-button value="custom">自行配置模型</el-radio-button>
        </el-radio-group>
      </el-form-item>
      <p>连接提供模型推理；Harness 在本机管理任务、调用工具并操作 EcuBus-Pro。</p>
      <el-alert
        v-if="codex.engine !== 'codex' && codex.modelSource === 'local'"
        title="本机 Codex 登录仅支持 Codex Harness。请选择云端订阅或自配模型连接。"
        type="warning"
        :closable="false"
      />
      <template v-if="codex.engine === 'codex'">
        <el-form-item label="Codex 可执行文件（留空自动查找）">
          <el-input v-model="codex.executable" placeholder="留空自动查找，或填写 Codex 的绝对路径" />
        </el-form-item>
        <el-form-item v-if="codex.modelSource === 'local'" label="模型（留空使用本机默认值）">
          <el-select
            v-model="codex.model"
            filterable
            allow-create
            clearable
            placeholder="使用本机 Codex 配置"
          >
            <el-option
              v-for="m in models"
              :key="m.model"
              :label="m.name || m.model"
              :value="m.model"
            />
          </el-select>
        </el-form-item>
      </template>
    </el-form>
    <template v-if="codex.modelSource === 'cloud'">
      <p>云端订阅由软件提供，无需填写服务器、SSH 或模型凭据。所选 Harness 仍在本机运行。</p>
      <div class="cloud-card">
        <h4>软件云端订阅</h4>
        <p v-if="subscription">
          {{ subscriptionState }} ·
          {{
            subscription.expiresAt === null
              ? '长期有效'
              : `到期时间 ${formatTime(subscription.expiresAt)}`
          }}
          <template v-if="subscription.expiresAt !== null && subscription.state === 'active'">
            · 剩余 {{ remainingDays }} 天
          </template>
        </p>
        <p v-if="subscription?.request">
          {{ subscription.request.term === 'month' ? '1 个月' : '1 年' }} ·
          {{ requestState }}
        </p>
        <div class="config-row">
          <el-select v-model="term" :disabled="!subscriptionEligible || cloudBusy">
            <el-option label="1 个月" value="month" />
            <el-option label="1 年" value="year" />
          </el-select>
          <el-button
            :disabled="!subscriptionEligible || cloudBusy"
            :loading="cloudBusy"
            @click="requestSubscription"
            >申请订阅</el-button
          >
          <el-button :disabled="cloudBusy" :loading="cloudBusy" @click="refreshSubscription"
            >刷新状态</el-button
          >
        </div>
        <el-alert v-if="cloudError" :title="cloudError" type="error" :closable="false" />
      </div>
      <div class="cloud-card">
        <h4>订阅额度</h4>
        <el-button :disabled="cloudBusy" :loading="cloudBusy" @click="queryQuota"
          >查询订阅额度</el-button
        >
        <p v-for="window in quota?.windows || []" :key="`${window.label}-${window.resetsAt || 0}`">
          {{ window.label }} · 剩余 {{ window.remainingPercent.toFixed(1) }}%
          <template v-if="window.resetsAt"> · 重置时间 {{ formatTime(window.resetsAt) }}</template>
        </p>
        <p v-if="quota">查询时间 {{ formatTime(quota.checkedAt) }}</p>
      </div>
    </template>
    <el-alert v-if="error" :title="error" type="error" :closable="false" />
    <template v-if="codex.modelSource === 'custom'">
      <h4>自行配置的模型服务</h4>
      <div class="config-row">
        <el-select v-model="activeId" placeholder="选择模型配置" :disabled="busy">
          <el-option v-for="p in profiles" :key="p.id" :label="p.name" :value="p.id" />
        </el-select>
        <el-button :disabled="busy" @click="add">添加提供方</el-button>
        <el-button :disabled="!current || busy" type="danger" plain @click="remove">删除</el-button>
      </div>
      <el-form v-if="current" label-position="top" :disabled="busy">
        <el-form-item label="配置名称"
          ><el-input v-model="current.name" placeholder="例如：公司网关 / 本机模型"
        /></el-form-item>
        <el-form-item label="接口协议">
          <el-select v-model="current.protocol" @change="protocolChanged">
            <el-option label="OpenAI 兼容 · Responses（Codex）" value="responses" />
            <el-option label="OpenAI 兼容 · Chat Completions" value="openai" />
            <el-option label="Anthropic · Messages" value="anthropic" />
          </el-select>
        </el-form-item>
        <el-form-item label="API 根地址（包含 /v1 等前缀）"
          ><el-input v-model="current.baseUrl" placeholder="https://服务地址/v1"
        /></el-form-item>
        <el-form-item label="模型 ID"
          ><el-input v-model="current.model" placeholder="填写服务商提供的准确模型 ID"
        /></el-form-item>
        <el-form-item v-if="current.protocol === 'anthropic'" label="Anthropic API 版本"
          ><el-input v-model="current.apiVersion" placeholder="2023-06-01"
        /></el-form-item>
        <el-form-item label="API Key">
          <el-input
            v-model="current.apiKey"
            type="password"
            show-password
            autocomplete="off"
            :placeholder="current.hasKey ? '已保存；留空保持原凭据' : '本机无鉴权服务可留空'"
          />
          <el-checkbox v-if="current.hasKey" v-model="current.clearKey">清除已保存凭据</el-checkbox>
        </el-form-item>
      </el-form>
      <el-alert
        v-if="codex.engine === 'codex' && current && current.protocol !== 'responses'"
        title="此配置协议不兼容 Codex。请使用提供 Responses 接口的服务，或选择内置 Harness。"
        type="warning"
        :closable="false"
      />
    </template>
    <div class="config-row">
      <el-button type="primary" :loading="busy" @click="save">保存并使用</el-button>
      <el-button :disabled="busy" @click="test">保存并测试连接</el-button>
    </div>
    <p v-if="status" role="status">{{ status }}</p>
    <p>
      发送消息时会把当前工程状态、关联脚本、对话及任务需要的运行结果发送到所选服务。Agent
      可按需求操作软件，过程会记录。凭据由系统加密保存在本机，不写入工程。
    </p>
  </section>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { AgentProfile } from '../../../../main/agentCore'
import type { CloudQuotaWindow, CloudSubscription } from '../../../../main/cloudAgent'
const emit = defineEmits<{ saved: [] }>()
const profiles = ref<AgentProfile[]>([])
const codex = ref({
  engine: 'codex' as 'codex' | 'legacy',
  executable: '',
  model: '',
  modelSource: 'local' as 'local' | 'custom' | 'cloud',
  profileId: ''
})
const models = ref<{ model: string; name: string }[]>([])
const activeId = ref('')
const busy = ref(false)
const cloudBusy = ref(false)
const error = ref('')
const cloudError = ref('')
const status = ref('')
const term = ref<'month' | 'year'>('month')
const subscription = ref<CloudSubscription>()
const quota = ref<{ checkedAt: number; windows: CloudQuotaWindow[] }>()
const current = computed(() => profiles.value.find((p) => p.id === activeId.value))
const remainingDays = computed(() =>
  subscription.value?.expiresAt === null || subscription.value?.expiresAt === undefined
    ? 0
    : Math.max(0, Math.ceil((subscription.value.expiresAt - Date.now()) / 86400000))
)
const subscriptionState = computed(
  () =>
    ({
      active: '授权有效',
      paused: '授权已暂停',
      revoked: '授权已撤销',
      expired: '授权已到期'
    })[subscription.value?.state || 'active']
)
const requestState = computed(
  () =>
    ({
      pending: '待审核',
      approved: '申请已批准',
      rejected: '申请已拒绝'
    })[subscription.value?.request?.status || 'pending']
)
const subscriptionEligible = computed(
  () =>
    !!subscription.value &&
    subscription.value.expiresAt !== null &&
    ['active', 'expired'].includes(subscription.value.state) &&
    subscription.value.request?.status !== 'pending'
)
const ipc = window.electron.ipcRenderer
function formatTime(value: number) {
  return new Date(value).toLocaleString()
}
async function load() {
  try {
    const loaded = await ipc.invoke('ipc-codex-config-get')
    codex.value = {
      ...codex.value,
      ...loaded
    }
    const value = await ipc.invoke('ipc-agent-settings-get')
    profiles.value = value.profiles
    activeId.value = codex.value.modelSource === 'custom' ? codex.value.profileId : value.activeId
  } catch (e: any) {
    error.value = e.message
  }
}
function connectionChanged() {
  subscription.value = undefined
  quota.value = undefined
  cloudError.value = ''
  if (codex.value.modelSource === 'cloud') void readSubscription()
}
async function readSubscription() {
  cloudBusy.value = true
  cloudError.value = ''
  try {
    subscription.value = await ipc.invoke(
      'ipc-cloud-agent-subscription',
      undefined,
      codex.value.engine
    )
  } catch (e: any) {
    cloudError.value = e.message
  } finally {
    cloudBusy.value = false
  }
}
async function refreshSubscription() {
  cloudBusy.value = true
  cloudError.value = ''
  try {
    subscription.value = await ipc.invoke(
      'ipc-cloud-agent-subscription',
      undefined,
      codex.value.engine
    )
  } catch (e: any) {
    cloudError.value = e.message
  } finally {
    cloudBusy.value = false
  }
}
async function requestSubscription() {
  cloudBusy.value = true
  cloudError.value = ''
  try {
    subscription.value = await ipc.invoke(
      'ipc-cloud-agent-subscription',
      term.value,
      codex.value.engine
    )
  } catch (e: any) {
    cloudError.value = e.message
  } finally {
    cloudBusy.value = false
  }
}
async function queryQuota() {
  cloudBusy.value = true
  cloudError.value = ''
  try {
    quota.value = await ipc.invoke('ipc-cloud-agent-quota', codex.value.engine)
  } catch (e: any) {
    cloudError.value = e.message
  } finally {
    cloudBusy.value = false
  }
}
function add() {
  const id = crypto.randomUUID()
  profiles.value.push({
    id,
    name: `提供方 ${profiles.value.length + 1}`,
    protocol: codex.value.engine === 'codex' ? 'responses' : 'openai',
    baseUrl: 'https://api.openai.com/v1',
    model: '',
    apiKey: ''
  })
  activeId.value = id
}
function remove() {
  profiles.value = profiles.value.filter((p) => p.id !== activeId.value)
  activeId.value = profiles.value[0]?.id || ''
}
function protocolChanged() {
  if (!current.value) return
  if (
    current.value.protocol === 'anthropic' &&
    current.value.baseUrl === 'https://api.openai.com/v1'
  )
    current.value.baseUrl = 'https://api.anthropic.com/v1'
  if (
    current.value.protocol === 'openai' &&
    current.value.baseUrl === 'https://api.anthropic.com/v1'
  )
    current.value.baseUrl = 'https://api.openai.com/v1'
}
async function persist() {
  const custom = codex.value.modelSource === 'custom'
  if (custom) {
    if (!current.value) throw new Error('请添加并选择模型配置')
    if (codex.value.engine === 'codex' && current.value.protocol !== 'responses')
      throw new Error('Codex 需要 Responses 协议，请选择兼容服务')
    const result = await ipc.invoke(
      'ipc-agent-settings-save',
      JSON.parse(JSON.stringify({ activeId: activeId.value, profiles: profiles.value }))
    )
    profiles.value = result.profiles
  }
  codex.value.profileId = activeId.value
  await ipc.invoke('ipc-codex-config-save', JSON.parse(JSON.stringify(codex.value)))
  emit('saved')
  window.dispatchEvent(new Event('agent-settings-saved'))
}
async function save() {
  busy.value = true
  error.value = ''
  status.value = ''
  try {
    await persist()
    status.value = '已保存，后续消息使用此配置'
  } catch (e: any) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}
async function test() {
  busy.value = true
  error.value = ''
  status.value = '正在测试连接…'
  try {
    await persist()
    if (codex.value.engine === 'codex') {
      const value = await ipc.invoke('ipc-codex-status')
      models.value = value.models
      status.value =
        value.modelSource === 'cloud'
          ? '本机 Codex Harness 已加载软件云端模型连接；请发送消息验证推理与工具调用。'
          : value.requiresAuth
            ? `App Server 已连接。请在终端运行 "${value.executable}" login 完成登录，再测试连接。`
            : value.modelSource === 'custom'
              ? 'Codex 已加载自行配置的模型。此项只验证引擎连接；请发送消息验证服务、凭据和工具调用。'
              : `Codex App Server 已连接 · ${value.accountType || '本机提供方配置'} · ${value.models.length} 个目录模型（访问权限以实际任务为准）`
    } else status.value = await ipc.invoke('ipc-agent-test', activeId.value)
  } catch (e: any) {
    error.value = e.message
    status.value = ''
  } finally {
    busy.value = false
  }
}
onMounted(async () => {
  await load()
  if (codex.value.modelSource === 'cloud') await readSubscription()
})
</script>
<style scoped>
.agent-settings {
  padding: 16px;
  max-width: 760px;
  overflow: auto;
  box-sizing: border-box;
}
.agent-settings p {
  color: var(--el-text-color-secondary);
  line-height: 1.6;
  font-size: 14.4px;
}
.config-row {
  display: flex;
  gap: 8px;
  margin: 16px 0;
  flex-wrap: wrap;
}
.el-select {
  min-width: 240px;
}
.cloud-card {
  margin: 16px 0;
  padding: 14px;
  border: 1px solid var(--el-border-color);
  border-radius: 8px;
  background: var(--el-fill-color-blank);
}
.cloud-card h4 {
  margin: 0 0 8px;
}
.cloud-summary {
  color: var(--el-text-color-primary) !important;
}
.cloud-details {
  margin-top: 8px;
}
.cloud-details summary {
  cursor: pointer;
  color: var(--el-color-primary);
}
.cloud-details .el-form {
  margin-top: 12px;
}
</style>
