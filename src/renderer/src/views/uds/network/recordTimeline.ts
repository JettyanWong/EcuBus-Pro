/** Pure projections of archived events. No Trace timestamps or inferred causality. */
export type RecordEvent = Record<string, any>
export const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
export const stateNames = ['初始化', '正常', '降级', '锁存']
export const stateColors = ['#89939f', '#51a76d', '#d7aa42', '#e18b35']
export function timedEvents(events: RecordEvent[]) {
  return events
    .filter((e) => finite(e.t_common))
    .slice()
    .sort((a, b) => a.t_common - b.t_common)
}
export function bounds(events: RecordEvent[]): [number, number] {
  const a = timedEvents(events)
  if (!a.length) return [0, 1]
  return [a[0].t_common, Math.max(a[0].t_common + 1, a[a.length - 1].t_common)]
}

/** Only the controller lifecycle defines the run ruler. Pre-ARM clock samples may
 * contain host uptime in t_common and must never expand the experiment duration. */
export function runtimeRange(events: RecordEvent[], manifest: any) {
  const ctrl = events
    .filter((e) => e.source === 'CTRL')
    .slice()
    .sort((a, b) => a.event_index - b.event_index)
  const arm = ctrl.find((e) => e.event === 'ARM')
  const lifecycle = ctrl.filter(
    (e) => (!arm || e.event_index >= arm.event_index) && finite(e.t_common) && e.t_common >= 0
  )
  const end = lifecycle.find((e) => ['MEASUREMENT_END', 'STOP_ABORT'].includes(e.event))
  if (end)
    return {
      end: Math.max(1, end.t_common),
      label: end.event === 'STOP_ABORT' ? '实际中止' : '实际结束'
    }
  const started = lifecycle.some((e) => e.event === 'MEASUREMENT_START')
  if (started) {
    const t0 = finite(manifest?.t0) && manifest.t0 > 0 ? manifest.t0 : arm?.t0
    // CTRL and t_recorded share the controller monotonic clock. Skip all records
    // preceding each source's START; those can still carry pre-ARM timestamps.
    let latest = Math.max(...lifecycle.map((e) => e.t_common), 1)
    for (const e of lifecycle)
      if (finite(t0) && finite(e.t_local)) latest = Math.max(latest, e.t_local - t0)
    const starts = new Map<string, number>()
    for (const e of events)
      if (e.event === 'START' && finite(e.event_index))
        starts.set(e.source, Math.min(starts.get(e.source) ?? Infinity, e.event_index))
    for (const e of events)
      if (
        starts.has(e.source) &&
        e.event_index >= starts.get(e.source)! &&
        finite(e.t_recorded) &&
        e.t_recorded >= 0
      )
        latest = Math.max(latest, e.t_recorded)
    return { end: latest, label: '已记录至（未见结束事件）' }
  }
  const planned = manifest?.config?.duration_ms
  return finite(planned) && planned > 0
    ? { end: planned, label: '计划时长（缺少运行起止证据）' }
    : { end: 1, label: '运行时长未知' }
}

export function timeTicks(start: number, end: number, divisions = 6) {
  const raw = Math.max(0.001, end - start) / divisions
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10]
    .map((n) => n * magnitude)
    .reduce((best, n) => (Math.abs(n - raw) < Math.abs(best - raw) ? n : best))
  const ticks = [start]
  for (let t = Math.ceil(start / step) * step; t < end - step * 0.25; t += step)
    if (t > start + step * 0.25) ticks.push(Number(t.toPrecision(12)))
  ticks.push(end)
  return ticks
}
export function segments(events: RecordEvent[], source: string, field: string) {
  const a = timedEvents(events).filter((e) => e.source === source)
  const result: { start: number; end: number; value: number; event: RecordEvent }[] = []
  let current: (typeof result)[number] | undefined
  for (const e of a) {
    // A null snapshot terminates knowledge; never convert null to zero.
    if (!finite(e[field])) {
      if (current) current.end = e.t_common
      current = undefined
      continue
    }
    if (!current || current.value !== e[field]) {
      if (current) current.end = e.t_common
      current = { start: e.t_common, end: e.t_common, value: e[field], event: e }
      result.push(current)
    } else current.end = e.t_common
  }
  return result
}
/** Coalesce dense ticks into screen buckets, retaining all originals for lookup/export. */
export function tickBuckets(events: RecordEvent[], start: number, end: number, pixels = 800) {
  const buckets = new Map<string, { event: RecordEvent; count: number }>()
  for (const event of events) {
    if (event.t_common < start || event.t_common > end) continue
    const pixel = Math.floor(((event.t_common - start) / Math.max(end - start, 0.001)) * pixels)
    const key = `${pixel}:${event.event ?? ''}:${event.ok ?? ''}`
    const b = buckets.get(key)
    if (b) b.count++
    else buckets.set(key, { event, count: 1 })
  }
  const priority = (e: RecordEvent) => (e.ok === false ? 2 : e.event === 'TX_SUPPRESSED' ? 1 : 0)
  // Render failures last so a successful event at the same pixel cannot paint over them.
  return [...buckets.values()].sort((a, b) => priority(a.event) - priority(b.event))
}

export function referencedIssues(events: RecordEvent[], verdict: any) {
  const errors: RecordEvent[] = Array.isArray(verdict?.errors) ? verdict.errors : []
  const references = new Set(
    errors
      .filter((e) => e && typeof e.source === 'string' && finite(e.event_index))
      .map((e) => e.source + ':' + e.event_index)
  )
  return timedEvents(events).filter((e) => references.has(e.source + ':' + e.event_index))
}
export function nearestEvent(events: RecordEvent[], t: number) {
  return events.reduce<RecordEvent | null>(
    (best, e) => (!best || Math.abs(e.t_common - t) < Math.abs(best.t_common - t) ? e : best),
    null
  )
}

/** Derive cycle duration from archived TX plan fields; never assume a model period. */
export function plannedWindows(events: RecordEvent[], manifest: any): [number, number][] {
  const cycles = manifest?.scenario?.suppress_cycles
  if (!Array.isArray(cycles)) return []
  const samples = events.filter((e) => e.source === 'TX' && finite(e.t_plan) && finite(e.tx_cycle))
  const first = samples[0]
  const second = first && samples.find((e) => e.tx_cycle !== first.tx_cycle)
  const period =
    first && second
      ? (second.t_plan - first.t_plan) / (second.tx_cycle - first.tx_cycle)
      : manifest?.config?.tx_period_ms
  if (!finite(period) || period <= 0) return []
  const origin = first ? first.t_plan - first.tx_cycle * period : 0
  return cycles
    .filter((w: unknown) => Array.isArray(w) && w.length === 2 && w.every(finite) && w[1] > w[0])
    .map((w: number[]) => [origin + w[0] * period, origin + w[1] * period])
}
