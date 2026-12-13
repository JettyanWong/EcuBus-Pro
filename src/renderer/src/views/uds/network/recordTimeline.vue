<template>
  <div class="timeline">
    <div class="controls">
      <el-button size="small" :disabled="!navigation.length" @click="step(-1)">上一事件</el-button>
      <el-button size="small" :disabled="!navigation.length" @click="step(1)">下一事件</el-button>
      <el-input
        v-model="lookup"
        size="small"
        placeholder="关注模块的事件编号"
        style="width: 165px"
        @keyup.enter="locate"
      />
      <el-button size="small" @click="locate">定位</el-button>
      <el-button size="small" @click="fit">适应全程</el-button>
      <el-button size="small" @click="experimentRange">实验区间</el-button>
      <el-button size="small" @click="zoom(0.5)">放大</el-button>
      <el-button size="small" @click="zoom(2)">缩小</el-button>
      <el-checkbox v-model="services" size="small">时钟 / 记录事件</el-checkbox>
      <el-select v-model="canId" size="small" style="width: 200px" aria-label="发送与观察帧筛选">
        <el-option label="发送/观察：全部 CAN ID" :value="-1" />
        <el-option
          v-for="id in availableIds"
          :key="id"
          :label="'发送/观察：0x' + id.toString(16).toUpperCase()"
          :value="id"
        />
      </el-select>
    </div>
    <div v-if="notice" role="status" class="note">{{ notice }}</div>
    <div class="check-summary">
      <span :class="{ deviation: errorCount > 0 }"
        >核查偏差 {{ errorCount }} 项 · 有时间引用 {{ issues.length }} 个事件</span
      >
      <el-button v-if="issues.length" size="small" @click="nextIssue">下一个核查证据</el-button>
      <el-button size="small" @click="$emit('verdict')">核查与完整性详情</el-button>
      <span class="note">{{
        verdict ? '判定范围为全轮；偏差须结合执行有效性解读' : '尚未核查，不能判断通过'
      }}</span>
    </div>
    <div class="workspace">
      <div class="plot-area">
        <div v-if="!ordered.length" class="empty">
          暂无可绘制的共同时间事件，请选择有记录的轮次。
        </div>
        <svg
          v-else
          :viewBox="`0 0 1080 ${chartBottom + 50}`"
          role="img"
          aria-label="多模块共同时间轴，点击泳道定位最近事件"
        >
          <defs>
            <clipPath :id="clipId">
              <rect x="148" y="38" width="912" :height="chartBottom - 38" />
            </clipPath>
          </defs>
          <g v-for="tick in ticks" :key="tick">
            <line :x1="x(tick)" y1="38" :x2="x(tick)" :y2="chartBottom" class="grid" />
            <text
              :x="x(tick)"
              y="24"
              :text-anchor="tick === view[1] ? 'end' : tick === view[0] ? 'start' : 'middle'"
            >
              {{ format(tick) }}
            </text>
          </g>
          <text x="10" y="24">共同时间 ms</text>
          <g v-for="(lane, i) in lanes" :key="lane.id" :class="{ focused: focus === lane.source }">
            <rect x="0" :y="40 + i * 43" width="1080" height="42" class="lane-bg" />
            <g :clip-path="`url(#${clipId})`">
              <g v-for="(window, j) in planned" :key="'w' + j">
                <rect
                  :x="x(window[0])"
                  :y="40 + i * 43"
                  :width="Math.max(0, x(window[1]) - x(window[0]))"
                  height="42"
                  class="injection"
                />
                <text v-if="i === 0" :x="x(window[0]) + 3" :y="65">计划抑制</text>
              </g>
              <template v-if="lane.field">
                <text v-if="!lane.segments.length" x="155" :y="65 + i * 43" class="unknown">
                  未记录：未知
                </text>
                <g
                  v-for="(s, j) in lane.segments"
                  :key="j"
                  class="event"
                  @click.stop="pick(s.event)"
                >
                  <template v-if="lane.field === 'state_after'">
                    <rect
                      :x="x(s.start)"
                      :y="47 + i * 43"
                      :width="Math.max(2, x(s.end) - x(s.start))"
                      height="28"
                      :fill="stateColors[s.value] ?? '#89939f'"
                    />
                    <text
                      v-if="x(s.end) - x(s.start) > 55"
                      :x="Math.max(150, x(s.start)) + 5"
                      :y="66 + i * 43"
                      class="state-label"
                    >
                      {{ stateNames[s.value] ?? '未知状态' }}
                    </text>
                  </template>
                  <template v-else>
                    <line
                      :x1="x(s.start)"
                      :x2="x(s.end)"
                      :y1="outputY(s.value, i)"
                      :y2="outputY(s.value, i)"
                      :stroke="lane.field === 'requestedValue' ? '#60b8ee' : '#8bc777'"
                      stroke-width="2"
                      :stroke-dasharray="lane.field === 'requestedValue' ? '5 3' : undefined"
                    />
                    <line
                      v-if="j && lane.segments[j - 1].end === s.start"
                      :x1="x(s.start)"
                      :x2="x(s.start)"
                      :y1="outputY(lane.segments[j - 1].value, i)"
                      :y2="outputY(s.value, i)"
                      stroke="currentColor"
                    />
                  </template>
                  <title>
                    {{ lane.label }} · {{ format(s.start) }}–{{ format(s.end) }} ms ·
                    {{ s.value }} · #{{ s.event.event_index }}
                  </title>
                </g>
              </template>
              <g
                v-for="(b, j) in lane.buckets"
                v-else
                :key="j"
                class="event"
                @click.stop="pick(b.event)"
              >
                <line
                  :x1="x(b.event.t_common)"
                  :x2="x(b.event.t_common)"
                  :y1="50 + i * 43"
                  :y2="72 + i * 43"
                  :stroke="tickColor(b.event, lane.color)"
                  stroke-width="2"
                />
                <title>
                  {{ b.event.source }} / {{ b.event.event }} #{{ b.event.event_index }} ·
                  {{ format(b.event.t_common) }} ms · 此像素 {{ b.count }} 条
                </title>
              </g>
            </g>
            <rect
              x="148"
              :y="40 + i * 43"
              width="912"
              height="42"
              fill="transparent"
              class="hit"
              @click="selectAt($event, lane)"
            />
            <g
              class="lane-label"
              role="button"
              tabindex="0"
              :aria-label="`切换到 ${lane.source}`"
              :aria-pressed="focus === lane.source"
              @click.stop="focusLane(lane)"
              @keydown.enter.prevent="focusLane(lane)"
              @keydown.space.prevent="focusLane(lane)"
            >
              <rect x="0" :y="40 + i * 43" width="148" height="42" class="lane-label-bg" />
              <text x="10" :y="65 + i * 43">{{ lane.label }}</text>
              <title>切换到 {{ lane.source }}</title>
            </g>
            <g v-if="!lane.field || lane.field === 'state_after'" :clip-path="`url(#${clipId})`">
              <circle
                v-for="issue in issueTicks.filter((b) => b.event.source === lane.source)"
                :key="issue.event.event_index"
                :cx="x(issue.event.t_common)"
                :cy="61 + i * 43"
                r="5"
                fill="#e65e63"
                class="event"
                @click.stop="pick(issue.event)"
              >
                <title>
                  核查偏差引用 · {{ issue.event.source }} #{{ issue.event.event_index }} ·
                  点击查看原始事件
                </title>
              </circle>
            </g>
          </g>
          <g
            v-if="
              selected &&
              finite(selected.t_common) &&
              selected.t_common >= view[0] &&
              selected.t_common <= view[1]
            "
            class="cursor"
          >
            <line :x1="x(selected.t_common)" :x2="x(selected.t_common)" y1="36" :y2="chartBottom" />
            <text :x="Math.min(980, Math.max(150, x(selected.t_common)))" :y="chartBottom + 22">
              {{ format(selected.t_common) }} ms
            </text>
          </g>
        </svg>
        <div class="runtime-label">
          <span
            >本轮运行时间 · 统一启动 t0 = 0 ms · {{ runtime.label }}
            {{ format(runtime.end) }} ms</span
          >
          <span>当前视窗 {{ format(view[0]) }}–{{ format(view[1]) }} ms</span>
        </div>
        <div class="navigator">
          <span>0 ms</span>
          <el-slider
            v-model="percent"
            range
            :min="0"
            :max="100"
            :step="Math.min(0.1, 100 / (full[1] - full[0]))"
            :format-tooltip="rangeLabel"
            :marks="navigatorMarks"
            aria-label="时间范围"
          />
          <span>{{ format(full[1]) }} ms</span>
        </div>
        <div v-if="outsideCount" class="note">
          {{ outsideCount }} 条准备阶段或运行区间外记录未纳入运行标尺；原始字段保留。
          <el-button size="small" text @click="$emit('raw')">查看原始记录</el-button>
        </div>
        <div class="legend">
          <span v-for="(name, i) in stateNames" :key="name"
            ><i :style="{ background: stateColors[i] }" />{{ name }}</span
          ><span><i style="background: #60b8ee" />请求输出（虚线）</span
          ><span><i style="background: #8bc777" />实际输出</span
          ><span>输出范围 {{ outputBounds[0] }}–{{ outputBounds[1] }}</span>
          <span>TX：蓝=调用，绿=返回成功，黄=抑制，红=返回失败</span>
        </div>
        <p class="note">
          状态/输出按记录快照保持至下次快照；空值中断，不延伸至来源最后证据之后。色带不表示连续采样已获证明。
        </p>
      </div>
      <aside>
        <h4>选中事件</h4>
        <template v-if="selected">
          <strong>{{ selected.source }} / {{ selected.event }} #{{ selected.event_index }}</strong>
          <section v-if="selectedErrors.length" class="error-evidence">
            <h4>核查偏差 · {{ selectedErrors.length }} 项</h4>
            <div v-for="(issue, i) in selectedErrors.slice(0, 8)" :key="i" class="neighbor">
              <b>{{ issue.field ?? issue.message ?? '核查器偏差引用' }}</b>
              <span
                >期望：{{ 'expected' in issue ? JSON.stringify(issue.expected) : '未提供' }}</span
              >
              <span>实际：{{ 'actual' in issue ? JSON.stringify(issue.actual) : '未提供' }}</span>
            </div>
            <el-button size="small" @click="$emit('verdict')"
              >查看完整核查（含执行有效性）</el-button
            >
          </section>
          <dl>
            <dt>共同时间</dt>
            <dd>{{ format(selected.t_common) }} ms</dd>
            <dt>时间不确定度</dt>
            <dd>
              {{
                finite(selected.time_uncertainty)
                  ? format(selected.time_uncertainty) + ' ms'
                  : '未记录'
              }}
            </dd>
            <dt>状态变化</dt>
            <dd>
              {{ stateLabel(selected.state_before) }} → {{ stateLabel(selected.state_after) }}
            </dd>
            <dt>原因</dt>
            <dd>{{ selected.reason ?? '未记录' }}</dd>
            <dt>请求 / 实际输出</dt>
            <dd>
              {{ selected.requestedValue ?? '未记录' }} / {{ selected.appliedValue ?? '未记录' }}
            </dd>
          </dl>
          <h4>邻近记录 · 非因果结论</h4>
          <p class="note">
            同轮共同时间前后 20 ms，TX/观察沿用 CAN ID
            筛选。仅列时间邻近记录，不认定同帧或故障原因。
          </p>
          <div v-for="item in neighbors" :key="item.source" class="neighbor">
            <b>{{ item.source }}</b>
            <button v-for="e in item.events" :key="e.event_index" @click="pick(e)">
              {{ e.event }} #{{ e.event_index }} · {{ format(e.t_common) }} ms
            </button>
            <span v-if="!item.events.length" class="note"
              >此窗口未找到记录（不能据此判定缺帧）</span
            >
          </div>
          <el-button size="small" @click="$emit('raw')">展开完整 JSON</el-button>
          <el-button size="small" @click="$emit('verdict')">查看核查依据</el-button>
        </template>
        <p v-else class="note">
          点击泳道或输入事件编号，查看原始证据。预期保护动作与需求失败以本轮核查为准。
        </p>
      </aside>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, getCurrentInstance, ref, watch } from 'vue'
import {
  runtimeRange,
  timeTicks,
  finite,
  nearestEvent,
  referencedIssues,
  plannedWindows,
  segments,
  stateColors,
  stateNames,
  tickBuckets,
  timedEvents,
  type RecordEvent
} from './recordTimeline'
const props = defineProps<{
  events: RecordEvent[]
  focus: string
  selected: RecordEvent | null
  manifest: any
  verdict: any
  runId: string
}>()
const emit = defineEmits<{
  select: [event: RecordEvent]
  focus: [source: string]
  raw: []
  verdict: []
}>()
const clipId = 'records-plot-' + getCurrentInstance()!.uid
const services = ref(false)
const canId = ref(0x100)
const availableIds = computed(() =>
  [...new Set(props.events.map((e) => e.can_id).filter(finite))].sort((a, b) => a - b)
)
function tickColor(e: RecordEvent, fallback: string) {
  if (e.event === 'TX_SUPPRESSED') return '#d7aa42'
  if (e.event === 'TX_RETURN')
    return e.ok === false ? '#e65e63' : e.ok === true ? '#8bc777' : '#89939f'
  return fallback
}
const chartBottom = computed(() => 40 + (services.value ? 11 : 9) * 43)
const lookup = ref('')
const notice = ref('')
const percent = ref<[number, number]>([0, 100])
const ordered = computed(() => timedEvents(props.events))
const runtime = computed(() => runtimeRange(props.events, props.manifest))
const full = computed<[number, number]>(() => [0, runtime.value.end])
const outsideCount = computed(
  () => ordered.value.filter((e) => e.t_common < 0 || e.t_common > runtime.value.end).length
)
const navigatorMarks = computed(() =>
  Object.fromEntries(
    timeTicks(0, runtime.value.end)
      .slice(1, -1)
      .map((t) => [(t / runtime.value.end) * 100, format(t) + ' ms'])
  )
)
const issues = computed(() => referencedIssues(props.events, props.verdict))
const errorCount = computed(() =>
  Array.isArray(props.verdict?.errors) ? props.verdict.errors.length : 0
)
const selectedErrors = computed<RecordEvent[]>(() =>
  Array.isArray(props.verdict?.errors)
    ? props.verdict.errors.filter(
        (e: RecordEvent) =>
          e && e.source === props.selected?.source && e.event_index === props.selected?.event_index
      )
    : []
)
const issueTicks = computed(() => tickBuckets(issues.value, ...view.value))
function nextIssue() {
  const next =
    issues.value.find(
      (e) => !finite(props.selected?.t_common) || e.t_common > props.selected!.t_common
    ) ?? issues.value[0]
  if (next) pick(next)
}
const view = computed<[number, number]>(() => {
  const [a, b] = full.value
  const start = a + ((b - a) * percent.value[0]) / 100
  return [start, Math.max(start + 0.001, a + ((b - a) * percent.value[1]) / 100)]
})
const format = (v: unknown) => (finite(v) ? Number(v.toFixed(3)).toString() : '未记录')
const stateLabel = (v: unknown) => (finite(v) ? (stateNames[v] ?? String(v)) : '未记录')
const x = (t: number) => 148 + ((t - view.value[0]) / (view.value[1] - view.value[0])) * 912
// Scenario suppression cycles are a plan, never presented as observed transmission gaps.
const planned = computed(() => plannedWindows(props.events, props.manifest))
const ticks = computed(() => timeTicks(...view.value))
const outputBounds = computed(() => {
  let lo = 0,
    hi = 1
  for (const e of ordered.value)
    for (const key of ['requestedValue', 'appliedValue'])
      if (finite(e[key])) {
        lo = Math.min(lo, e[key])
        hi = Math.max(hi, e[key])
      }
  return [lo, hi]
})
function outputY(v: number, lane: number) {
  return (
    75 +
    lane * 43 -
    ((v - outputBounds.value[0]) / (outputBounds.value[1] - outputBounds.value[0])) * 26
  )
}
const definitions = [
  {
    id: 'ctrl',
    source: 'CTRL',
    label: 'CTRL · 实际事件',
    field: '',
    color: '#d7aa42',
    accepts: (_e: RecordEvent) => true
  },
  {
    id: 'tx',
    source: 'TX',
    label: 'TX · 调用/返回/抑制',
    field: '',
    color: '#60b8ee',
    accepts: (e: RecordEvent) => ['TX_CALL', 'TX_RETURN', 'TX_SUPPRESSED'].includes(e.event)
  },
  {
    id: 'obs',
    source: 'REC_OBS',
    label: 'REC_OBS · 总线观察',
    field: '',
    color: '#8bc777',
    accepts: (e: RecordEvent) => e.event === 'BUS_FRAME'
  },
  ...['RX_M0', 'RX_M1'].map((source) => ({
    id: source,
    source,
    label: source + ' · 状态',
    field: 'state_after',
    color: '',
    accepts: (_e: RecordEvent) => true
  })),
  ...['RX_M0', 'RX_M1'].flatMap((source) =>
    ['requestedValue', 'appliedValue'].map((field) => ({
      id: source + field,
      source,
      label: source + (field === 'requestedValue' ? ' · 请求输出' : ' · 实际输出'),
      field,
      color: '',
      accepts: (_e: RecordEvent) => true
    }))
  ),
  ...['CLOCK', 'REC'].map((source) => ({
    id: source,
    source,
    label: source + ' · 事件',
    field: '',
    color: '#a3a9bd',
    accepts: (_e: RecordEvent) => true
  }))
]
const lanes = computed(() =>
  definitions
    .filter((d) => services.value || !['CLOCK', 'REC'].includes(d.source))
    .map((d) => {
      const events = ordered.value.filter(
        (e) =>
          e.source === d.source &&
          d.accepts(e) &&
          (!['TX', 'REC_OBS'].includes(d.source) || canId.value === -1 || e.can_id === canId.value)
      )
      return {
        ...d,
        events,
        segments: d.field ? segments(events, d.source, d.field) : [],
        buckets: tickBuckets(events, ...view.value)
      }
    })
)
type Lane = (typeof lanes.value)[number]
const navigation = computed(() =>
  ordered.value.filter(
    (e) =>
      (props.focus === 'ALL' || e.source === props.focus) &&
      !['CHECK_INPUT', 'CHECK_RESULT', 'TX_PLAN', 'SYNC_SAMPLE'].includes(e.event)
  )
)
const neighbors = computed(() =>
  ['CTRL', 'TX', 'REC_OBS', 'RX_M0', 'RX_M1']
    .filter((s) => s !== props.selected?.source)
    .map((source) => ({
      source,
      events: ordered.value
        .filter(
          (e) =>
            e.source === source &&
            (!['TX', 'REC_OBS'].includes(source) ||
              canId.value === -1 ||
              e.can_id === canId.value) &&
            finite(props.selected?.t_common) &&
            Math.abs(e.t_common - props.selected!.t_common) <= 20 &&
            !['CHECK_INPUT', 'CHECK_RESULT', 'TX_PLAN', 'SYNC_SAMPLE'].includes(e.event)
        )
        .sort(
          (a, b) =>
            Math.abs(a.t_common - props.selected!.t_common) -
            Math.abs(b.t_common - props.selected!.t_common)
        )
        .slice(0, 2)
    }))
)
function pick(e: RecordEvent, keepView = false) {
  emit('select', e)
  notice.value = ''
  if (e.t_common < full.value[0] || e.t_common > full.value[1]) {
    notice.value = '所选事件位于本轮运行区间外，原始时间保留；运行标尺不随该记录扩张。'
    return
  }
  if (!keepView && (e.t_common < view.value[0] || e.t_common > view.value[1])) {
    const width = percent.value[1] - percent.value[0]
    const center = ((e.t_common - full.value[0]) / (full.value[1] - full.value[0])) * 100
    const a = Math.max(0, Math.min(100 - width, center - width / 2))
    percent.value = [a, a + width]
  }
}
function focusLane(lane: Lane) {
  emit('focus', lane.source)
}
function selectAt(event: MouseEvent, lane: Lane) {
  const rect = (event.currentTarget as SVGRectElement).getBoundingClientRect()
  const t =
    view.value[0] + ((event.clientX - rect.left) / rect.width) * (view.value[1] - view.value[0])
  if (lane.field) {
    const segment = lane.segments.findLast((s) => s.start <= t && s.end >= t)
    if (segment) pick(segment.event, true)
    else notice.value = '该位置没有状态/输出快照证据。'
    return
  }
  const e = nearestEvent(
    lane.events.filter((e) => e.t_common >= view.value[0] && e.t_common <= view.value[1]),
    t
  )
  if (e) pick(e)
  else notice.value = '此泳道在当前时间范围没有可定位的事件。'
}
function step(direction: number) {
  const a = navigation.value
  const index = a.findIndex(
    (e) => e.source === props.selected?.source && e.event_index === props.selected?.event_index
  )
  const e =
    a[
      index < 0
        ? direction > 0
          ? 0
          : a.length - 1
        : Math.max(0, Math.min(a.length - 1, index + direction))
    ]
  if (e) pick(e)
}
function locate() {
  if (props.focus === 'ALL') {
    notice.value = '事件编号只在来源内唯一，请先选择关注模块。'
    return
  }
  const e = ordered.value.find(
    (e) => e.source === props.focus && String(e.event_index) === lookup.value.trim()
  )
  if (e) pick(e)
  else notice.value = '当前关注模块中未找到此编号（或没有共同时间）。'
}
function fit() {
  percent.value = [0, 100]
}
function experimentRange() {
  fit()
}
function zoom(factor: number) {
  const width = Math.min(
    100,
    Math.max(100 / (full.value[1] - full.value[0]), (percent.value[1] - percent.value[0]) * factor)
  )
  const t = props.selected?.t_common
  const center =
    finite(t) && t >= view.value[0] && t <= view.value[1]
      ? ((t - full.value[0]) / (full.value[1] - full.value[0])) * 100
      : (percent.value[0] + percent.value[1]) / 2
  const a = Math.max(0, Math.min(100 - width, center - width / 2))
  percent.value = [a, a + width]
}
const rangeLabel = (v: number) =>
  format(full.value[0] + ((full.value[1] - full.value[0]) * v) / 100) + ' ms'
watch(
  () => props.runId,
  () => {
    fit()
    notice.value = ''
    lookup.value = ''
  }
)
let rangeRun: string | undefined
let initialRange = true
watch(
  [() => props.runId, () => props.events],
  () => {
    if (rangeRun !== props.runId) {
      rangeRun = props.runId
      initialRange = true
    }
    if (initialRange && ordered.value.length) {
      experimentRange()
      initialRange = false
    }
  },
  { immediate: true }
)
</script>

<style scoped>
.timeline {
  flex: 1 0 auto;
  min-height: 470px;
}
.controls,
.legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.check-summary {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 8px;
  font-size: 12px;
}
.deviation {
  color: var(--el-color-danger);
}
.error-evidence {
  border-left: 3px solid var(--el-color-danger);
  padding-left: 8px;
  margin-top: 12px;
  overflow-wrap: anywhere;
}
.workspace {
  display: grid;
  grid-template-columns: minmax(500px, 1fr) 260px;
  gap: 12px;
  margin-top: 10px;
}
.plot-area {
  min-width: 0;
}
svg {
  width: 100%;
  min-width: 500px;
  color: var(--el-text-color-primary);
}
svg text {
  fill: currentColor;
  font:
    12px 'Segoe UI',
    'Microsoft YaHei',
    sans-serif;
}
.grid {
  stroke: var(--el-border-color);
  stroke-dasharray: 2 4;
}
.lane-bg {
  fill: transparent;
  stroke: var(--el-border-color-lighter);
}
.focused .lane-bg {
  fill: var(--el-color-primary-light-9);
}
.lane-label {
  cursor: pointer;
  outline: none;
}
.lane-label-bg {
  fill: transparent;
}
.lane-label:hover .lane-label-bg,
.lane-label:focus-visible .lane-label-bg {
  fill: var(--el-fill-color);
}
.focused .lane-label-bg {
  fill: var(--el-color-primary-light-8);
}
.injection {
  fill: #c59c2b;
  opacity: 0.18;
}
.unknown {
  fill: var(--el-text-color-placeholder);
  font-size: 10px;
}
.state-label {
  fill: #111;
}
.hit,
.event {
  cursor: crosshair;
}
.cursor {
  pointer-events: none;
  color: #1bbac5;
}
.cursor line {
  stroke: currentColor;
  stroke-width: 2;
}
aside {
  border-left: 1px solid var(--el-border-color);
  padding: 0 12px;
  overflow: auto;
  max-height: 660px;
  font-size: 12px;
}
h4 {
  margin: 8px 0 12px;
}
dl {
  display: grid;
  grid-template-columns: 85px 1fr;
  gap: 8px;
}
dt {
  color: var(--el-text-color-secondary);
}
dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.neighbor {
  display: grid;
  gap: 5px;
  border-top: 1px solid var(--el-border-color);
  padding: 8px 0;
}
.neighbor button {
  color: var(--el-color-primary);
  background: transparent;
  border: 0;
  text-align: left;
  font: inherit;
  cursor: pointer;
}
.navigator {
  display: flex;
  gap: 20px;
  align-items: center;
  padding: 0 12px;
  font-size: 11px;
}
.runtime-label {
  display: flex;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  font-size: 12px;
  margin: 12px 0 0;
}
.navigator {
  margin-bottom: 26px;
}
.navigator .el-slider {
  flex: 1;
}
.legend {
  font-size: 11px;
}
.legend span {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}
.legend i {
  width: 12px;
  height: 10px;
  display: inline-block;
}
.note,
.empty {
  color: var(--el-text-color-secondary);
  font-size: 11px;
  line-height: 1.6;
}
.empty {
  padding: 80px 20px;
}
@media (max-width: 1000px) {
  .workspace {
    grid-template-columns: minmax(500px, 1fr);
  }
  aside {
    border-left: 0;
    border-top: 1px solid var(--el-border-color);
    max-height: 260px;
  }
}
</style>
