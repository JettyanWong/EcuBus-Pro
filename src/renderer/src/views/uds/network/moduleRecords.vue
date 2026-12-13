<template>
  <div class="records" :style="{ height: height + 'px' }">
    <div class="toolbar">
      <strong>{{ source === 'ALL' ? '全部模块' : source }} · 联动时间轴</strong>
      <el-button
        size="small"
        class="all-modules"
        :class="{ active: source === 'ALL' }"
        :aria-pressed="source === 'ALL'"
        @click="source = 'ALL'"
      >
        全部模块
      </el-button>
      <el-button
        size="small"
        class="refresh-button"
        aria-label="刷新"
        :aria-busy="busy"
        @click="refresh"
      >
        <el-icon v-if="busy" class="is-loading">
          <Loading />
        </el-icon>
        <span v-else>刷新</span>
      </el-button>
      <el-checkbox v-model="follow" size="small">跟随最新轮次</el-checkbox>
    </div>
    <div class="toolbar">
      <el-select
        v-model="runId"
        size="small"
        filterable
        style="flex: 1"
        placeholder="选择实验轮次"
        @change="selectRun"
      >
        <el-option v-for="r in runs" :key="r" :label="r" :value="r" />
      </el-select>
      <el-select
        v-model="eventType"
        size="small"
        style="width: 160px"
        placeholder="全部事件"
        @change="page = 1"
      >
        <el-option label="全部事件" value="" />
        <el-option v-for="e in eventTypes" :key="e" :label="e" :value="e" />
      </el-select>
      <el-button size="small" :disabled="!filtered.length" @click="exportRecords"
        >导出筛选记录</el-button
      >
    </div>
    <div class="status">
      场景 {{ manifest?.scenario?.name ?? verdict?.scenario ?? '—' }} ·
      {{ completion ? '已收尾（完整性见详情）' : '未收尾 / 状态未知' }} · 执行：{{
        verdict?.execution_status ?? '待核查'
      }}
      · 需求：{{ verdict?.requirements ?? '待核查' }} · {{ source }} {{ sourceEvents.length }} 条 /
      筛选 {{ filtered.length }} 条
      <span v-if="updated"> · 更新于 {{ updated }}</span>
    </div>
    <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon />
    <el-alert v-if="warnings" :title="warnings" type="warning" :closable="false" />
    <div class="view-tabs">
      <el-radio-group v-model="viewTab" size="small">
        <el-radio-button value="graph">图形诊断</el-radio-button>
        <el-radio-button value="raw">原始事件</el-radio-button>
        <el-radio-button value="verdict">本轮核查 / 收尾</el-radio-button>
        <el-radio-button value="manifest">本轮参数</el-radio-button>
      </el-radio-group>
      <span class="hint">来源筛选仅影响原始事件；图形保留跨模块上下文</span>
    </div>
    <RecordTimeline
      v-if="viewTab === 'graph'"
      :events="events"
      :focus="source"
      :selected="selected"
      :manifest="manifest"
      :verdict="verdict"
      :run-id="runId"
      @select="showEvent"
      @focus="source = $event"
      @raw="openRaw"
      @verdict="viewTab = 'verdict'"
    />
    <pre v-else-if="viewTab === 'verdict'" class="report">{{
      JSON.stringify({ verdict, completion }, null, 2)
    }}</pre>
    <pre v-else-if="viewTab === 'manifest'" class="report">{{
      JSON.stringify(manifest, null, 2)
    }}</pre>
    <template v-else>
      <el-table
        :data="visibleEvents"
        :height="Math.max(130, height - 350)"
        size="small"
        border
        highlight-current-row
        class="event-table"
        @current-change="showEvent"
      >
        <el-table-column prop="event_index" label="编号" width="70" />
        <el-table-column label="共同时间 ms" width="125"
          ><template #default="{ row }">{{ time(row.t_common) }}</template></el-table-column
        >
        <el-table-column prop="event" label="事件" min-width="155" />
        <el-table-column prop="seq" label="序号" width="75" />
        <el-table-column label="状态" width="105"
          ><template #default="{ row }">{{ state(row.state_after) }}</template></el-table-column
        >
        <el-table-column prop="recovery_count" label="恢复计数" width="85" />
        <el-table-column prop="appliedValue" label="功能输出" width="85" />
        <el-table-column label="数据 / 原因" min-width="160"
          ><template #default="{ row }">{{
            row.payload ?? row.reason ?? '—'
          }}</template></el-table-column
        >
      </el-table>
      <el-pagination
        v-model:current-page="page"
        small
        layout="total, prev, pager, next"
        :page-size="100"
        :total="filtered.length"
      />
      <details class="raw-details" open>
        <summary>
          完整事件字段 · {{ selected?.source ?? '未选择' }} #{{ selected?.event_index ?? '—' }}
        </summary>
        <pre>{{
          selected ? JSON.stringify(selected, null, 2) : '点击一条事件查看全部原始字段。'
        }}</pre>
      </details>
    </template>
    <div class="hint">
      只读归档 · 每 2 秒刷新 · 共同时间不等同 Trace 时间 · 核查结果范围为全轮 · 关闭窗口不停止记录
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import RecordTimeline from './recordTimeline.vue'
import { Loading } from '@element-plus/icons-vue'
import { useProjectStore } from '@r/stores/project'
import { useDataStore } from '@r/stores/data'

const props = defineProps<{ height: number; nodeId?: string }>()
const project = useProjectStore()
const data = useDataStore()
const source = ref('')
function nodeSource() {
  const n = props.nodeId ? data.nodes[props.nodeId] : undefined
  const script = n?.script?.replace(/\\/g, '/').split('/').pop()?.toLowerCase()
  return (
    (
      {
        'tx.ts': 'TX',
        'rx_m0.ts': 'RX_M0',
        'rx_m1.ts': 'RX_M1',
        'observer.ts': 'REC_OBS'
      } as Record<string, string>
    )[script ?? ''] ??
    n?.name ??
    ''
  )
}
watch(
  () => props.nodeId,
  () => {
    const nextSource = nodeSource()
    if (nextSource) source.value = nextSource
  },
  { immediate: true }
)
const runs = ref<string[]>([])
const runId = ref('')
const follow = ref(true)
const eventType = ref('')
const events = shallowRef<Record<string, any>[]>([])
const selected = shallowRef<Record<string, any> | null>(null)
const manifest = shallowRef<any>(null)
const verdict = shallowRef<any>(null)
const completion = shallowRef<any>(null)
const busy = ref(false)
const error = ref('')
const warnings = ref('')
const updated = ref('')
const page = ref(1)
const viewTab = ref('graph')
function openRaw() {
  viewTab.value = 'raw'
  if (selected.value) {
    source.value = selected.value.source
    eventType.value = ''
    page.value = Math.max(
      1,
      Math.ceil(
        (filtered.value.findIndex(
          (e) =>
            e.event_index === selected.value?.event_index && e.source === selected.value?.source
        ) +
          1) /
          100
      )
    )
  }
}
const sourceEvents = computed(() =>
  events.value.filter((e) => source.value === 'ALL' || e.source === source.value)
)
const eventTypes = computed(() =>
  [...new Set(sourceEvents.value.map((e) => String(e.event)))].sort()
)
const filtered = computed(() =>
  sourceEvents.value.filter((e) => !eventType.value || e.event === eventType.value)
)
const visibleEvents = computed(() => filtered.value.slice((page.value - 1) * 100, page.value * 100))
const invoke = (channel: string, ...args: any[]) =>
  window.electron.ipcRenderer.invoke(channel, ...args)
const time = (v: unknown) => (typeof v === 'number' ? v.toFixed(3) : '—')
const state = (v: unknown) =>
  typeof v === 'number' ? (['INIT', 'NORMAL', 'DEGRADED', 'LATCHED'][v] ?? String(v)) : '—'
let disposed = false
let generation = 0
let timer: ReturnType<typeof setInterval>
function clearRecords() {
  events.value = []
  selected.value = null
  manifest.value = verdict.value = completion.value = null
  page.value = 1
  updated.value = ''
  warnings.value = ''
}
function selectRun() {
  follow.value = false
  generation++
  clearRecords()
  void refresh()
}
function showEvent(row: Record<string, any> | null) {
  if (row) selected.value = row
}
function replaceSelection(row: Record<string, any> | null) {
  selected.value = row
}
async function readJson(dir: string, file: string) {
  const filePath = window.path.join(dir, file)
  if (!(await invoke('ipc-fs-exist', filePath))) return null
  return JSON.parse((await invoke('ipc-fs-readFile', filePath, 'utf-8')).replace(/^\uFEFF/, ''))
}
async function refresh() {
  if (busy.value || disposed) return
  busy.value = true
  const token = generation
  const projectPath = project.projectInfo.path
  try {
    if (!projectPath) throw new Error('请先保存工程。')
    const dir = window.path.join(projectPath, 'runs')
    if (!(await invoke('ipc-fs-exist', dir)))
      throw new Error('本工程尚无 runs 记录目录。运行实验后再刷新。')
    const entries = (await invoke('ipc-fs-readdir', dir)) as { name: string }[]
    const names = entries
      .map((e) => e.name)
      .filter((n) => /^\d{4}-\d{2}-\d{2}T/.test(n))
      .sort()
      .reverse()
    if (token !== generation || disposed) return
    runs.value = names
    const target = follow.value ? names[0] : runId.value || names[0]
    if (!target) throw new Error('暂无实验轮次。')
    if (target !== runId.value) {
      clearRecords()
      runId.value = target
    }
    const runDir = window.path.join(dir, target)
    const file = window.path.join(runDir, 'events.jsonl')
    const stat = await invoke('ipc-fs-stat', file)
    if (stat.size > 32 * 1024 * 1024)
      throw new Error('本轮记录超过 32 MiB，当前查看器暂不载入，请使用文件工具查看。')
    const text = String(await invoke('ipc-fs-readFile', file, 'utf-8')).replace(/^\uFEFF/, '')
    const [m, v, c] = await Promise.all([
      readJson(runDir, 'manifest.json'),
      readJson(runDir, 'verdict.json'),
      readJson(runDir, 'completion.json')
    ])
    const lines = text.split('\n')
    const partial = !text.endsWith('\n') && !!lines[lines.length - 1].trim()
    if (partial && !c) lines.pop()
    const parsed: Record<string, any>[] = []
    let malformed = 0
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const e = JSON.parse(line)
        if (e.run_id !== target) {
          malformed++
          continue
        }
        parsed.push(e)
      } catch {
        malformed++
      }
    }
    if (
      token !== generation ||
      disposed ||
      runId.value !== target ||
      project.projectInfo.path !== projectPath
    )
      return
    events.value = parsed
    if (selected.value) {
      const old = selected.value
      replaceSelection(
        parsed.find((e) => e.source === old.source && e.event_index === old.event_index) ?? null
      )
    }
    manifest.value = m
    verdict.value = v
    completion.value = c
    warnings.value = [
      malformed ? `${malformed} 条记录损坏或轮次不匹配，证据不完整。` : '',
      partial && !c ? '末尾一条尚未写完，等待下一次刷新。' : ''
    ]
      .filter(Boolean)
      .join(' ')
    error.value = ''
    updated.value = new Date().toLocaleTimeString()
    page.value = Math.min(page.value, Math.max(1, Math.ceil(filtered.value.length / 100)))
  } catch (e) {
    if (token === generation && !disposed)
      error.value = `读取失败，当前数据可能已过期：${String(e)}`
  } finally {
    busy.value = false
  }
}
function exportRecords() {
  const blob = new Blob([filtered.value.map((e) => JSON.stringify(e)).join('\n') + '\n'], {
    type: 'application/x-ndjson'
  })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${runId.value}_${source.value}.jsonl`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
watch(
  source,
  () => {
    eventType.value = ''
    page.value = 1
  },
  { flush: 'sync' }
)
watch(
  () => project.projectInfo.path,
  () => {
    generation++
    runId.value = ''
    clearRecords()
    void refresh()
  }
)
onMounted(() => {
  void refresh()
  timer = setInterval(() => void refresh(), 2000)
})
onUnmounted(() => {
  disposed = true
  generation++
  clearInterval(timer)
})
</script>

<style scoped>
.refresh-button {
  width: 76px;
  flex: 0 0 76px;
}
.all-modules.active {
  color: var(--el-color-primary);
  border-color: var(--el-color-primary);
}
.records {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  box-sizing: border-box;
  overflow: auto;
  color: var(--el-text-color-primary);
}
.toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.status,
.hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}
.event-table {
  flex: 1;
  min-height: 140px;
}
.raw-details {
  height: 175px;
  min-height: 150px;
  overflow: auto;
  flex-shrink: 0;
}
.view-tabs {
  display: flex;
  gap: 12px;
  align-items: center;
  flex-wrap: wrap;
}
.report {
  flex: 1;
  min-height: 300px;
  overflow: auto;
  padding: 12px;
}
.raw-details pre {
  max-height: 230px;
  overflow: auto;
}
pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  margin: 0;
  font:
    12px/1.5 Consolas,
    monospace;
  user-select: text;
}
</style>
