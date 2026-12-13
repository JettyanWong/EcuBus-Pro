<template>
  <aside
    v-show="agent.visible"
    class="agent-sidebar"
    :style="{ width: panelWidth + 'px', top: top + 'px' }"
    aria-label="AI Agent 对话栏"
  >
    <div
      class="resize-handle"
      role="separator"
      aria-label="调整 Agent 栏宽度"
      tabindex="0"
      @pointerdown="resize"
      @keydown.left.prevent="agent.width += 20"
      @keydown.right.prevent="agent.width = Math.max(300, agent.width - 20)"
    />
    <header>
      <strong>✦ AI Agent</strong><span class="spacer" /><el-button
        size="small"
        :disabled="!!session?.busy || agent.commandQueue.pending.length > 0"
        @click="newChat"
        >新对话</el-button
      ><el-button size="small" title="收起 AI Agent" @click="agent.visible = false">收起</el-button>
    </header>
    <section
      class="task-status"
      :class="statusKind"
      role="status"
      aria-live="polite"
      :aria-busy="!!session?.busy"
    >
      <div class="status-heading">
        <span class="status-dot" :class="{ spinning: session?.busy }" aria-hidden="true" />
        <strong>{{ statusTitle }}</strong
        ><span class="spacer" />
        <span v-if="elapsed" class="elapsed">{{ elapsed }}</span>
      </div>
      <p>{{ statusDetail }}</p>
    </section>
    <el-button class="model-button" text @click="agent.settingsVisible = true"
      >{{ modelLabel || '配置模型' }} · 设置 ⚙</el-button
    >
    <section class="association">
      <div class="association-heading">
        <small>当前关联</small>
        <el-button v-if="node" size="small" plain @click="agent.selectProject()"
          >关联整个工程</el-button
        >
        <el-tag v-else type="primary">整个工程</el-tag>
      </div>
      <div v-if="node">
        <el-tag>{{ node.name }}</el-tag>
        <el-tag v-if="node.script" type="info" :title="node.script">{{
          basename(node.script)
        }}</el-tag>
      </div>
      <p v-else>当前关联整个工程；点击模块卡片可聚焦该模块。</p>
      <el-tag type="success">工程操作已启用</el-tag>
      <p v-if="node && !node.script">该模块尚未配置脚本，请在模块设置中选择脚本。</p>
    </section>
    <div class="conversation-shell">
      <div
        ref="conversation"
        class="conversation"
        aria-live="polite"
        tabindex="0"
        aria-label="Agent 对话内容"
      >
        <div class="conversation-content">
          <p v-if="!session?.messages.length" class="empty">
            可以让我创建 Network、管理节点、修改参数和脚本、运行或停止工程、查看结果并总结。
          </p>
          <article v-for="(message, i) in session?.messages || []" :key="i" :class="message.role">
            <strong>{{ message.role === 'user' ? '你' : 'AI Agent' }}</strong>
            <pre>{{ message.content }}</pre>
          </article>
          <div v-if="session?.proposal !== undefined" class="proposal">
            <strong>{{ basename(session.script) }}</strong>
            <p>修改建议 · 尚未应用 · 尚未运行验证</p>
            <el-button size="small" @click="showDifference">查看差异</el-button>
            <el-button size="small" type="primary" :disabled="!canApply" @click="apply"
              >应用修改</el-button
            >
            <el-button size="small" @click="discardProposal">放弃</el-button>
          </div>
          <el-alert
            v-if="session?.error || error"
            :title="session?.error || error"
            type="error"
            :closable="false"
          />
        </div>
      </div>
      <QuestionNavigation :container="conversation" :context="session" />
    </div>
    <section class="composer">
      <small>可操作当前工程、脚本与运行结果</small>
      <el-input
        v-model="prompt"
        type="textarea"
        :rows="4"
        placeholder="描述要执行的任务或要查看的结果…（Ctrl+Enter 发送）"
        @keydown.ctrl.enter.prevent="send"
      />
      <section
        v-if="agent.commandQueue.pending.length"
        class="command-queue"
        aria-label="待处理命令"
      >
        <div class="queue-header">
          <strong
            >{{ agent.commandQueue.paused ? '队列已暂停' : '待处理' }} ·
            {{ agent.commandQueue.pending.length }} 条</strong
          >
          <el-button
            v-if="agent.commandQueue.paused && !session?.busy"
            size="small"
            @click="resumeQueue"
            >继续队列</el-button
          >
          <el-button size="small" text @click="agent.commandQueue.pending = []">清空</el-button>
        </div>
        <ol>
          <li v-for="job in agent.commandQueue.pending" :key="job.id">
            <span :title="job.content">{{ job.module }} · {{ job.content }}</span>
            <el-button size="small" text @click="removeQueued(job.id)">移除</el-button>
          </li>
        </ol>
      </section>
      <div class="composer-actions">
        <el-button size="small" :disabled="!scriptSession" @click="addReference"
          >添加参考资料</el-button
        ><span class="spacer" /><el-button v-if="session?.busy" size="small" @click="cancel"
          >停止任务</el-button
        ><el-button
          size="small"
          type="primary"
          :disabled="!scriptSession || !prompt.trim()"
          @click="send"
          >{{
            agent.commandQueue.draining || agent.commandQueue.paused ? '加入队列' : '发送'
          }}</el-button
        >
      </div>
      <small v-if="reference"
        >已添加：{{ reference.name }}
        <el-button link size="small" @click="reference = null">移除</el-button></small
      >
    </section>
  </aside>
  <section
    v-if="agent.scriptVisible"
    class="script-dock"
    :style="{ width: workspaceWidth + 'px', height: scriptHeight + 'px', bottom: bottom + 'px' }"
    aria-label="模块脚本查看"
  >
    <header>
      <strong
        >&lt;/&gt; {{ node?.name || '模块' }} ·
        {{ node?.script ? basename(node.script) : '未配置脚本' }}</strong
      ><span v-if="scriptSession?.loaded && scriptSession.text !== scriptSession.original"
        >● 未保存</span
      ><span class="spacer" /><el-button
        size="small"
        :disabled="!scriptSession || scriptSession.busy || saving"
        @click="reload"
        >重新加载</el-button
      ><el-button
        size="small"
        :disabled="
          !scriptSession?.loaded ||
          globalStart ||
          saving ||
          scriptSession?.text === scriptSession?.original
        "
        @click="save"
        >保存脚本</el-button
      ><el-button size="small" @click="agent.scriptVisible = false">关闭</el-button>
    </header>
    <div v-if="scriptSession?.loaded" class="script-body">
      <div class="script-info">
        <span :title="scriptSession.script">{{ scriptSession.script }}</span
        ><span v-if="globalStart">仿真运行中，停止后可保存</span
        ><span v-else>TypeScript / JavaScript · 保存后需重新运行验证</span
        ><el-switch
          v-if="scriptSession.proposal !== undefined"
          v-model="scriptSession.showDiff"
          active-text="查看差异"
        />
      </div>
      <div v-if="scriptSession.showDiff && scriptSession.proposal !== undefined" class="diff-panes">
        <div>
          <small>− 当前脚本</small>
          <pre><span v-for="(line, i) in diffOld" :key="i" :class="{ removed: line.changed }">{{ String(i + 1).padStart(4) }}  {{ line.text }}{{ '\n' }}</span></pre>
        </div>
        <div>
          <small>+ 修改建议（尚未写入）</small>
          <pre><span v-for="(line, i) in diffNew" :key="i" :class="{ added: line.changed }">{{ String(i + 1).padStart(4) }}  {{ line.text }}{{ '\n' }}</span></pre>
        </div>
      </div>
      <textarea
        v-else
        v-model="scriptSession.text"
        spellcheck="false"
        aria-label="脚本代码编辑器"
        :readonly="globalStart || saving"
        @keydown.tab.prevent="insertTab"
      />
    </div>
    <el-empty
      v-else
      :description="
        scriptSession?.error || (node?.script ? '正在读取脚本…' : '请在模块设置中配置脚本后再打开')
      "
      :image-size="45"
    />
  </section>
  <el-dialog
    v-model="agent.settingsVisible"
    title="设置 · AI Agent"
    width="720px"
    append-to-body
    destroy-on-close
  >
    <AgentSettings @saved="loadModel" />
  </el-dialog>
</template>

<script setup lang="ts">
import { computed, inject, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useAgentStore } from '@r/stores/agent'
import { useDataStore } from '@r/stores/data'
import { useProjectStore } from '@r/stores/project'
import { useGlobalStart } from '@r/stores/runtime'
import AgentSettings from '../home/agentSettings.vue'
import QuestionNavigation from './questionNavigation.vue'
import { createAgentActions } from './agentActions'
import { runAgentLoop } from './agentLoop'
import { runCodexTask, transferCodexConversation } from './codexTask'
import { drainCommands, type AgentCommand } from './agentQueue'
import type { Layout } from './layout'
import type { UDSView } from './network/udsView'
const props = defineProps<{
  top: number
  workspaceWidth: number
  panelWidth: number
  scriptHeight: number
  bottom: number
}>()
const agent = useAgentStore()
const db = useDataStore()
const project = useProjectStore()
const globalStart = useGlobalStart()
const ipc = window.electron.ipcRenderer
const node = computed(() => db.nodes[agent.nodeId])
const key = computed(() =>
  JSON.stringify([
    project.projectInfo.path,
    project.projectInfo.name,
    agent.nodeId,
    node.value?.script
  ])
)
const activeTaskKey = ref('')
const scriptSession = computed(() => agent.sessions[key.value])
const session = computed(() => agent.sessions[activeTaskKey.value || key.value])
const appActions = createAgentActions(inject<Layout>('layout'), inject<UDSView>('udsView'))
let taskController: AbortController | undefined
const clockNow = ref(Date.now())
let statusTimer: ReturnType<typeof setInterval> | undefined
const statusKind = computed(
  () => session.value?.taskStatus || (session.value?.busy ? 'working' : 'idle')
)
const statusTitle = computed(() => {
  if (session.value?.busy) return session.value.taskStatus === 'stopping' ? '正在停止' : '正在工作'
  return {
    completed: '本次处理已结束',
    cancelled: '任务已停止',
    failed: '处理失败',
    working: '等待指令',
    stopping: '等待指令',
    idle: '等待指令'
  }[statusKind.value]
})
const statusDetail = computed(() => {
  const s = session.value
  if (s?.busy)
    return s.taskStatus === 'stopping' ? '正在取消当前请求，请稍候…' : s.phase || '正在准备任务…'
  if (s?.taskStatus === 'failed') return '等待指令 · 请查看下方错误信息后重试'
  if (s?.proposal !== undefined) return '等待你检查修改建议，或发送下一条指令'
  return '等待你的下一条指令'
})
const elapsed = computed(() => {
  const s = session.value
  if (!s?.taskStartedAt) return ''
  const seconds = Math.max(
    0,
    Math.floor(
      ((s.busy ? clockNow.value : s.taskFinishedAt || s.taskStartedAt) - s.taskStartedAt) / 1000
    )
  )
  return `用时 ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})
const prompt = ref('')
const error = ref('')
const saving = ref(false)
const modelLabel = ref('')
const engine = ref<'codex' | 'legacy'>('codex')
const codexConfigKey = ref('')
const conversation = ref<HTMLElement>()
const reference = ref<{ name: string; content: string } | null>(null)
const basename = (value: string) => value.split(/[\\/]/).pop() || value
const canApply = computed(
  () =>
    !!scriptSession.value?.loaded &&
    !scriptSession.value.busy &&
    !globalStart.value &&
    !saving.value &&
    scriptSession.value.proposal !== undefined &&
    scriptSession.value.text === scriptSession.value.proposalBase
)

function changedLines(oldText: string, newText: string) {
  const a = oldText.split('\n'),
    b = newText.split('\n')
  let start = 0,
    end = 0
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++
  while (
    end < Math.min(a.length, b.length) - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++
  return {
    a: a.map((text, i) => ({ text, changed: i >= start && i < a.length - end })),
    b: b.map((text, i) => ({ text, changed: i >= start && i < b.length - end }))
  }
}
const diff = computed(() =>
  changedLines(scriptSession.value?.proposalBase || '', scriptSession.value?.proposal || '')
)
const diffOld = computed(() => diff.value.a)
const diffNew = computed(() => diff.value.b)
function showDifference() {
  agent.scriptVisible = true
  if (scriptSession.value) scriptSession.value.showDiff = true
}
function discardProposal() {
  if (!scriptSession.value) return
  scriptSession.value.proposal = undefined
  scriptSession.value.showDiff = false
}
async function loadScript(force = false) {
  const id = key.value
  if (agent.sessions[id]?.loaded && !force) return
  const existing = agent.sessions[id]
  agent.sessions[id] = existing || {
    root: project.projectInfo.path,
    script: node.value?.script || '',
    node: node.value?.name || '整个工程',
    original: '',
    text: '',
    loaded: false,
    error: '',
    busy: false,
    requestId: '',
    messages: [],
    showDiff: false
  }
  const s = agent.sessions[id]
  if (!s.script || !s.root) return
  s.error = ''
  try {
    const result = await ipc.invoke('ipc-agent-read-script', s.root, s.script)
    s.original = result.content
    s.text = result.content
    s.loaded = true
    s.proposal = undefined
    s.showDiff = false
  } catch (e: any) {
    s.loaded = false
    s.error = e.message
  }
}
watch(
  key,
  () => {
    if (!session.value?.busy) activeTaskKey.value = ''
    reference.value = null
    error.value = ''
    void loadScript()
  },
  { immediate: true }
)
async function loadModel() {
  try {
    const codex = await ipc.invoke('ipc-codex-config-get')
    engine.value = codex.engine
    codexConfigKey.value = JSON.stringify(codex)
    if (codex.modelSource === 'cloud') {
      modelLabel.value = `${engine.value === 'codex' ? 'Codex' : '内置'} Harness · 软件云端订阅`
      return
    }
    if (engine.value === 'codex') {
      if (codex.modelSource === 'custom') {
        const config = await ipc.invoke('ipc-agent-settings-get')
        const profile = config.profiles.find((p: any) => p.id === codex.profileId)
        modelLabel.value = `Codex 引擎 · ${profile ? `${profile.name} · ${profile.model}` : '请选择自配模型'}`
      } else modelLabel.value = `Codex 引擎 · 本机配置 · ${codex.model || '默认模型'}`
      return
    }
    const config = await ipc.invoke('ipc-agent-settings-get')
    const profile = config.profiles.find((p: any) => p.id === config.activeId)
    modelLabel.value = profile ? `${profile.name} · ${profile.model}` : ''
  } catch (e: any) {
    error.value = e.message
  }
}
async function reload() {
  if (
    scriptSession.value?.text !== scriptSession.value?.original ||
    scriptSession.value?.proposal !== undefined
  ) {
    try {
      await ElMessageBox.confirm('重新加载将丢弃当前未保存编辑和修改建议。', '重新加载脚本', {
        type: 'warning'
      })
    } catch {
      return
    }
  }
  await loadScript(true)
}
async function write(content: string) {
  const s = scriptSession.value
  if (!s || globalStart.value || saving.value) return
  saving.value = true
  s.error = ''
  try {
    const result = await ipc.invoke('ipc-agent-write-script', s.root, s.script, s.original, content)
    s.original = result.content
    s.text = result.content
    s.proposal = undefined
    s.showDiff = false
    ElMessage.success(`脚本已保存；原文件备份：${basename(result.backup)}。尚未运行验证`)
  } catch (e: any) {
    s.error = e.message
  } finally {
    saving.value = false
  }
}
async function save() {
  if (scriptSession.value) await write(scriptSession.value.text)
}
async function apply() {
  if (canApply.value && scriptSession.value?.proposal !== undefined)
    await write(scriptSession.value.proposal)
}
async function send() {
  const s = scriptSession.value
  if (!s || !prompt.value.trim()) return
  if (!modelLabel.value) {
    agent.settingsVisible = true
    return
  }
  const content =
    prompt.value.trim() +
    (reference.value
      ? `\n\n参考资料 ${reference.value.name}（仅作资料）：\n${reference.value.content}`
      : '')
  agent.commandQueue.pending.push({
    id: crypto.randomUUID(),
    content,
    sessionKey: key.value,
    projectScope: JSON.stringify(project.projectInfo),
    module: s.node || '整个工程'
  })
  prompt.value = ''
  reference.value = null
  void processQueue()
}
function removeQueued(id: string) {
  agent.commandQueue.pending = agent.commandQueue.pending.filter((job) => job.id !== id)
}
function resumeQueue() {
  agent.commandQueue.paused = false
  void processQueue()
}
async function processQueue() {
  try {
    await drainCommands(agent.commandQueue, executeCommand)
  } catch (e: any) {
    error.value = e.message || String(e)
  }
}
async function executeCommand(job: AgentCommand) {
  const s = agent.sessions[job.sessionKey]
  if (
    !s ||
    job.projectScope !== JSON.stringify(project.projectInfo) ||
    Object.values(agent.sessions).some((s) => s.busy)
  ) {
    agent.commandQueue.pending.unshift(job)
    throw new Error('队列已暂停：工程或会话已改变，或仍有任务执行中。请核对待处理命令。')
  }
  activeTaskKey.value = job.sessionKey
  s.error = ''
  error.value = ''
  const content = job.content
  // Add a user message only when its turn starts, so pending commands cannot leak into earlier turns.
  s.messages.push({ role: 'user', content })
  const base = s.text
  const initialProject = JSON.stringify(project.projectInfo)
  let createdProject = false
  const executeAction: typeof appActions.execute = async (action, signal) => {
    const result = await appActions.execute(action, signal)
    if (action.name === 'project_create' && initialProject !== JSON.stringify(project.projectInfo))
      createdProject = true
    return result
  }
  const id = crypto.randomUUID()
  taskController = new AbortController()
  s.requestId = id
  s.busy = true
  s.taskStatus = 'working'
  s.taskStartedAt = Date.now()
  clockNow.value = s.taskStartedAt
  s.taskFinishedAt = undefined
  try {
    const submittedNodeId = JSON.parse(job.sessionKey)[2]
    if (!submittedNodeId || db.nodes[submittedNodeId]) agent.nodeId = submittedNodeId
    if (engine.value === 'codex') {
      if (s.codexConfigKey !== codexConfigKey.value) {
        s.codexThreadId = undefined
        s.codexConfigKey = codexConfigKey.value
      }
      await runCodexTask({
        id,
        engine: engine.value,
        session: s,
        text: content,
        cwd: project.projectInfo.path,
        state: {
          ...(await appActions.state()),
          editor: {
            path: s.script || '',
            content: s.text?.slice(0, 64000),
            unsaved: s.text !== s.original
          }
        },
        signal: taskController.signal,
        execute: executeAction
      })
      s.taskStatus = 'completed'
      return
    }
    const result = await runAgentLoop({
      history: JSON.parse(JSON.stringify(s.messages)),
      signal: taskController.signal,
      ask: async (history, round) => {
        s.requestId = `${id}-${round}`
        const state = await appActions.state()
        if (taskController?.signal.aborted) throw new Error('任务已停止')
        s.phase = '正在等待模型回复…'
        return ipc.invoke('ipc-agent-step', {
          id: s.requestId,
          state: {
            ...state,
            recentActions: s.actionLog?.slice(-12).map((r) => ({
              name: r.name,
              status: r.status,
              error: r.error,
              result: JSON.stringify(r.result)?.slice(0, 8000)
            })),
            editor: {
              path: s.script || '',
              content: s.text?.slice(0, 64000) || '',
              unsaved: s.text !== s.original
            }
          },
          messages: history
        })
      },
      execute: executeAction,
      onMessage: (text) => s.messages.push({ role: 'assistant', content: text }),
      onAction: (record) => {
        s.actionLog ||= []
        const index = s.actionLog.findIndex((r) => r.id === record.id && r.at === record.at)
        if (index < 0) s.actionLog.push(record)
        else s.actionLog[index] = record
      },
      onPhase: (phase) => {
        s.phase = phase
      },
      audit: (record) =>
        ipc.invoke('ipc-agent-audit', { task: id, ...JSON.parse(JSON.stringify(record)) })
    })
    if (s.script && result.script !== undefined && result.script !== base) {
      s.proposal = result.script
      s.proposalBase = base
      s.showDiff = true
      if (session.value === s) agent.scriptVisible = true
    }
    s.taskStatus = 'completed'
  } catch (e: any) {
    agent.commandQueue.paused = true
    s.taskStatus = taskController?.signal.aborted ? 'cancelled' : 'failed'
    s.error = s.taskStatus === 'cancelled' ? '' : e.message
  } finally {
    s.taskFinishedAt = Date.now()
    s.busy = false
    s.requestId = ''
    s.phase = ''
    if (initialProject !== JSON.stringify(project.projectInfo)) {
      await loadScript()
      const target = scriptSession.value
      if (target && target !== s) {
        transferCodexConversation(s, target)
        if (createdProject) {
          for (const pending of agent.commandQueue.pending) {
            if (pending.projectScope === initialProject && pending.sessionKey === job.sessionKey) {
              pending.projectScope = JSON.stringify(project.projectInfo)
              pending.sessionKey = key.value
            }
          }
        } else agent.commandQueue.paused = true
        activeTaskKey.value = key.value
      }
    }
    taskController = undefined
    await nextTick()
    conversation.value?.scrollTo(0, conversation.value.scrollHeight)
  }
}
function cancel() {
  agent.commandQueue.paused = true
  if (session.value?.busy) session.value.taskStatus = 'stopping'
  taskController?.abort()
  if (session.value?.requestId) void ipc.invoke('ipc-agent-cancel', session.value.requestId)
}
async function newChat() {
  if (!session.value || session.value.busy || agent.commandQueue.pending.length) return
  if (session.value.messages.length || session.value.proposal !== undefined) {
    try {
      await ElMessageBox.confirm('清空当前对话、操作记录及未应用建议？脚本编辑内容保留。', '新对话')
    } catch {
      return
    }
  }
  session.value.messages = []
  session.value.actionLog = []
  session.value.codexThreadId = undefined
  session.value.proposal = undefined
  session.value.showDiff = false
  session.value.error = ''
  session.value.taskStatus = undefined
  session.value.taskStartedAt = undefined
  session.value.taskFinishedAt = undefined
  reference.value = null
}
async function addReference() {
  try {
    const result = await ipc.invoke('ipc-show-open-dialog', {
      properties: ['openFile'],
      filters: [{ name: '文本资料', extensions: ['ts', 'js', 'json', 'md', 'txt', 'jsonl'] }]
    })
    if (!result.filePaths?.[0]) return
    const stat = await ipc.invoke('ipc-fs-stat', result.filePaths[0])
    if (stat.size > 64 * 1024) throw new Error('参考资料超过 64 KB，请选择较小文件或摘取相关内容')
    const text = await ipc.invoke('ipc-fs-readFile', result.filePaths[0])
    reference.value = {
      name: basename(result.filePaths[0]),
      content: typeof text === 'string' ? text : new TextDecoder().decode(text)
    }
  } catch (e: any) {
    error.value = e.message
  }
}
function insertTab(event: KeyboardEvent) {
  const target = event.target as HTMLTextAreaElement
  if (target.readOnly || !session.value) return
  const start = target.selectionStart,
    end = target.selectionEnd
  session.value.text = session.value.text.slice(0, start) + '  ' + session.value.text.slice(end)
  void nextTick(() => {
    target.selectionStart = target.selectionEnd = start + 2
  })
}
let cleanupResize: (() => void) | undefined
function resize(event: PointerEvent) {
  event.preventDefault()
  cleanupResize?.()
  const move = (e: PointerEvent) => {
    agent.width = Math.max(300, Math.min(650, window.innerWidth - e.clientX))
  }
  const end = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', end)
    window.store.set('ai.agent.width', agent.width)
    cleanupResize = undefined
  }
  cleanupResize = end
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', end, { once: true })
}
onMounted(() => {
  statusTimer = setInterval(() => {
    clockNow.value = Date.now()
  }, 1000)
  void loadModel()
  window.addEventListener('agent-settings-saved', loadModel)
})
onUnmounted(() => {
  agent.commandQueue.paused = true
  clearInterval(statusTimer)
  taskController?.abort()
  cleanupResize?.()
  window.removeEventListener('agent-settings-saved', loadModel)
  for (const s of Object.values(agent.sessions))
    if (s.busy) {
      void ipc.invoke('ipc-agent-cancel', s.requestId)
      void ipc.invoke('ipc-codex-cancel', s.requestId)
    }
})
</script>

<style scoped>
.command-queue {
  border: 1px solid var(--el-border-color);
  border-radius: 6px;
  padding: 8px;
  max-height: 180px;
  overflow: auto;
}
.queue-header,
.command-queue li {
  display: flex;
  align-items: center;
  gap: 6px;
}
.command-queue ol {
  padding-left: 20px;
  margin: 6px 0;
}
.command-queue li {
  display: list-item;
}
.command-queue li span {
  display: inline-block;
  max-width: calc(100% - 64px);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: middle;
}
.task-status {
  flex-shrink: 0;
  margin: 8px 12px;
  padding: 10px 12px;
  border: 1px solid var(--el-border-color);
  border-radius: 7px;
  background: var(--el-fill-color-light);
}
.status-heading {
  display: flex;
  align-items: center;
  gap: 8px;
}
.task-status p {
  margin: 7px 0 0;
  line-height: 1.5;
  overflow-wrap: anywhere;
  color: var(--el-text-color-secondary);
}
.elapsed {
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  white-space: nowrap;
}
.status-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--el-text-color-secondary);
  flex-shrink: 0;
}
.completed .status-dot {
  background: var(--el-color-success);
}
.failed .status-dot {
  background: var(--el-color-danger);
}
.cancelled .status-dot,
.stopping .status-dot {
  background: var(--el-color-warning);
}
.status-dot.spinning {
  width: 12px;
  height: 12px;
  box-sizing: border-box;
  border: 2px solid var(--el-border-color);
  border-top-color: var(--el-color-primary);
  background: transparent;
  animation: agent-spin 1s linear infinite;
}
@keyframes agent-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .status-dot.spinning {
    animation: none;
    border-color: var(--el-color-primary);
  }
}
.agent-sidebar {
  position: fixed;
  right: 0;
  bottom: 0;
  z-index: 1500;
  box-sizing: border-box;
  border-left: 1px solid var(--el-border-color);
  background: var(--el-bg-color);
  color: var(--el-text-color-primary);
  display: flex;
  flex-direction: column;
  font-size: 14.4px;
  --el-font-size-base: 16.8px;
  --el-font-size-small: 15.6px;
  --el-font-size-extra-small: 14.4px;
  --el-font-size-medium: 19.2px;
  --el-font-size-large: 21.6px;
  --el-font-size-extra-large: 24px;
}
.agent-sidebar small,
.agent-sidebar :deep(.el-button),
.agent-sidebar :deep(.el-tag),
.agent-sidebar :deep(.el-alert__title) {
  font-size: 14.4px;
}
.agent-sidebar :deep(.el-textarea__inner) {
  font-size: 16.8px;
  line-height: 1.6;
}
.agent-sidebar :deep(.el-button--small) {
  min-height: 30px;
  height: auto;
  padding: 6px 8px;
}
.agent-sidebar :deep(.el-tag) {
  height: auto;
  min-height: 29px;
}
header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 10px;
  background: var(--el-color-primary-light-9);
  min-height: 27px;
}
header strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.spacer {
  flex: 1;
}
.resize-handle {
  position: absolute;
  left: -4px;
  top: 0;
  bottom: 0;
  width: 7px;
  cursor: ew-resize;
}
.resize-handle:hover {
  background: var(--el-color-primary);
  opacity: 0.5;
}
.model-button {
  flex-shrink: 0;
  justify-content: flex-start;
  margin: 5px;
  max-width: calc(100% - 10px);
  overflow: hidden;
}
.association {
  flex: 0 2 auto;
  min-height: 30px;
  max-height: 160px;
  overflow: auto;
  box-sizing: border-box;
  padding: 10px;
  border-bottom: 1px solid var(--el-border-color);
}
.association small {
  display: block;
  margin-bottom: 7px;
  color: var(--el-text-color-secondary);
}
.association-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 7px;
}
.association-heading small {
  margin-bottom: 0;
}
.association p,
.empty {
  color: var(--el-text-color-secondary);
  line-height: 1.7;
}
.association .el-tag {
  max-width: 75%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.conversation-shell {
  position: relative;
  flex: 1 0 140px;
  min-height: 140px;
}
.conversation {
  height: 100%;
  box-sizing: border-box;
  overflow: auto;
  padding: 12px;
  min-height: 0;
}
.conversation-content {
  padding-right: 48px;
}
article {
  padding: 12px 14px;
  box-sizing: border-box;
  width: fit-content;
  max-width: 92%;
  min-width: 0;
  border: 1px solid var(--el-border-color);
  border-radius: 7px;
  margin-bottom: 12px;
}
article.user {
  margin-left: auto;
  margin-right: 0;
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-5);
  border-radius: 12px 12px 3px 12px;
}
article.assistant {
  margin-left: 0;
  margin-right: auto;
  background: var(--el-fill-color-light);
  border-radius: 12px 12px 12px 3px;
}
article pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font: inherit;
  line-height: 1.7;
}
.proposal {
  padding: 12px;
  border: 1px solid var(--el-color-primary);
  border-radius: 7px;
}
.proposal p {
  color: var(--el-text-color-secondary);
}
.proposal .el-button {
  margin: 3px;
}
.composer {
  flex: 0 2 auto;
  min-height: 95px;
  max-height: 45%;
  overflow: auto;
  box-sizing: border-box;
  border-top: 1px solid var(--el-border-color);
  padding: 10px;
}
.composer small {
  color: var(--el-text-color-secondary);
  display: block;
  margin-bottom: 7px;
}
.composer-actions {
  display: flex;
  margin-top: 8px;
}
.script-dock {
  position: fixed;
  left: 0;
  z-index: 1400;
  box-sizing: border-box;
  background: var(--el-bg-color);
  border-top: 2px solid #9b70e8;
  color: var(--el-text-color-primary);
  display: flex;
  flex-direction: column;
}
.script-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.script-info {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 3px 10px;
  color: var(--el-text-color-secondary);
  font-size: 11px;
}
.script-info > span:first-child {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 45%;
}
textarea {
  flex: 1;
  min-height: 0;
  resize: none;
  background: var(--el-fill-color-blank);
  color: var(--el-text-color-primary);
  border: 0;
  padding: 10px 16px;
  font:
    13px/1.65 Consolas,
    monospace;
  tab-size: 2;
  outline: none;
  white-space: pre;
  overflow: auto;
}
.diff-panes {
  flex: 1;
  display: flex;
  min-height: 0;
}
.diff-panes > div {
  width: 50%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--el-border-color);
}
.diff-panes small {
  padding: 3px 10px;
}
.diff-panes pre {
  margin: 0;
  overflow: auto;
  flex: 1;
  font:
    12px/1.6 Consolas,
    monospace;
}
.diff-panes pre span {
  display: inline-block;
  min-width: 100%;
}
.removed {
  background: rgba(235, 80, 80, 0.18);
}
.added {
  background: rgba(70, 190, 105, 0.18);
}
</style>
