import { describe, expect, it } from 'vitest'
import {
  bounds,
  runtimeRange,
  timeTicks,
  nearestEvent,
  plannedWindows,
  referencedIssues,
  segments,
  tickBuckets,
  timedEvents
} from '../../src/renderer/src/views/uds/network/recordTimeline'

describe('structured record timeline evidence projection', () => {
  it('keeps readable intermediate ticks and the precise actual endpoint', () => {
    expect(timeTicks(0, 1500.0206)).toEqual([0, 250, 500, 750, 1000, 1250, 1500.0206])
    const ticks = timeTicks(812.4, 912.9)
    expect(ticks[0]).toBe(812.4)
    expect(ticks.at(-1)).toBe(912.9)
    expect(ticks.every((t, i) => !i || t > ticks[i - 1])).toBe(true)
  })
  it('uses the actual CTRL end, ignoring pre-ARM uptime and late log receipts', () => {
    const events = [
      { source: 'CTRL', event: 'SCENE_LOADED', event_index: 1, t_common: 590728764.344 },
      { source: 'RX_M1', event: 'SYNC_SAMPLE', event_index: 1, t_common: 590728764.344 },
      { source: 'CTRL', event: 'ARM', event_index: 2, t_common: -400 },
      { source: 'CTRL', event: 'MEASUREMENT_START', event_index: 3, t_common: 0.4 },
      { source: 'CTRL', event: 'MEASUREMENT_END', event_index: 4, t_common: 1512.25 },
      { source: 'REC', event: 'COMPLETE', event_index: 1, t_common: 4512 }
    ]
    expect(runtimeRange(events, { config: { duration_ms: 1500 } })).toEqual({
      end: 1512.25,
      label: '实际结束'
    })
    events[4].event = 'STOP_ABORT'
    events[4].t_common = 740
    expect(runtimeRange(events, {})).toEqual({ end: 740, label: '实际中止' })
  })
  it('uses post-START controller receipt time for a running archive, never pre-START sync time', () => {
    const events = [
      { source: 'CTRL', event: 'ARM', event_index: 2, t_common: -400, t0: 10000 },
      { source: 'CTRL', event: 'MEASUREMENT_START', event_index: 3, t_common: 1, t_local: 10001 },
      { source: 'RX_M1', event: 'SYNC_SAMPLE', event_index: 1, t_recorded: 590728764 },
      { source: 'RX_M1', event: 'START', event_index: 5, t_recorded: 2 },
      { source: 'RX_M1', event: 'CHECK_RESULT', event_index: 6, t_recorded: 720 }
    ]
    expect(runtimeRange(events, { config: { duration_ms: 1500 } })).toEqual({
      end: 720,
      label: '已记录至（未见结束事件）'
    })
  })
  it('labels a configured duration as a plan when runtime evidence is absent', () => {
    expect(
      runtimeRange([{ source: 'CTRL', event: 'SCENE_LOADED', t_common: 590728764 }], {
        config: { duration_ms: 1500 }
      })
    ).toEqual({ end: 1500, label: '计划时长（缺少运行起止证据）' })
    expect(runtimeRange([], {})).toEqual({ end: 1, label: '运行时长未知' })
  })
  it('only maps checker errors with an actual source/index reference and finite time', () => {
    const events = [
      { source: 'RX_M1', event_index: 3, t_common: 20 },
      { source: 'RX_M0', event_index: 3, t_common: 10 },
      { source: 'TX', event_index: 4, t_common: null }
    ]
    const verdict = {
      errors: [
        { source: 'RX_M1', event_index: 3 },
        { source: 'TX', event_index: 4 },
        { source: 'RX_M0', cycle: 3 },
        { source: 'RX_M1', event_index: 99 }
      ]
    }
    expect(referencedIssues(events, verdict)).toEqual([events[0]])
    expect(referencedIssues(events, null)).toEqual([])
  })
  it('never hides a failed TX return behind another event in the same pixel bucket', () => {
    const a = [
      { t_common: 1, event: 'TX_RETURN', ok: true },
      { t_common: 1, event: 'TX_RETURN', ok: false },
      { t_common: 1, event: 'TX_SUPPRESSED' }
    ]
    const rendered = tickBuckets(a, 0, 100).map((b) => b.event)
    expect(rendered).toHaveLength(3)
    expect(rendered).toContain(a[2])
    expect(rendered.at(-1)).toBe(a[1])
  })
  it('keeps negative common time, excludes missing/invalid time without coercing null to zero', () => {
    const a = [{ t_common: null }, { t_common: 3 }, { t_common: -4 }, { t_common: NaN }]
    expect(timedEvents(a).map((e) => e.t_common)).toEqual([-4, 3])
    expect(bounds(a)).toEqual([-4, 3])
    expect(bounds([])).toEqual([0, 1])
  })
  it('preserves latch until recorded reset, terminates unknown values and stops at last source evidence', () => {
    const a = [
      { source: 'RX_M1', t_common: 10, state_after: 1 },
      { source: 'RX_M1', t_common: 20, state_after: 3 },
      { source: 'RX_M1', t_common: 30, state_after: 3 },
      { source: 'RX_M0', t_common: 32, state_after: 1 },
      { source: 'RX_M1', t_common: 40, state_after: null },
      { source: 'RX_M1', t_common: 50, state_after: 0 },
      { source: 'RX_M1', t_common: 55, state_after: 1 },
      { source: 'RX_M1', t_common: 60, state_after: 1 },
      { source: 'CTRL', t_common: 100 }
    ]
    expect(
      segments(a, 'RX_M1', 'state_after').map(({ start, end, value }) => [start, end, value])
    ).toEqual([
      [10, 20, 1],
      [20, 40, 3],
      [50, 55, 0],
      [55, 60, 1]
    ])
  })
  it('keeps zero output as evidence and never bridges a null output interval', () => {
    const a = [0, null, 100, 100].map((value, i) => ({
      source: 'RX_M0',
      t_common: i,
      appliedValue: value
    }))
    expect(
      segments(a, 'RX_M0', 'appliedValue').map(({ start, end, value }) => [start, end, value])
    ).toEqual([
      [0, 1, 0],
      [2, 3, 100]
    ])
  })
  it('derives suppression plan from archived cycle timing rather than a fixed 10 ms', () => {
    const m = {
      scenario: {
        suppress_cycles: [
          [2, 4],
          [null, 7],
          [5, 2]
        ]
      }
    }
    const a = [
      { source: 'TX', t_plan: 5, tx_cycle: 0 },
      { source: 'TX', t_plan: 45, tx_cycle: 2 }
    ]
    expect(plannedWindows(a, m)).toEqual([[45, 85]])
    expect(plannedWindows([], m)).toEqual([])
  })
  it('coalesces dense ticks without changing raw events and still locates the nearest actual event', () => {
    const a = Array.from({ length: 10000 }, (_, i) => ({ t_common: i / 100, event_index: i }))
    const buckets = tickBuckets(a, 0, 100, 100)
    expect(buckets.length).toBeLessThanOrEqual(101)
    expect(buckets.reduce((n, b) => n + b.count, 0)).toBe(10000)
    expect(a.length).toBe(10000)
    expect(nearestEvent(a, 51.123)?.event_index).toBe(5112)
  })
})
