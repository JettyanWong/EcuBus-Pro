import { describe, it, expect } from 'vitest'
import { drainCommands, type CommandQueue } from '../../src/renderer/src/views/uds/agentQueue'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const state = (): CommandQueue<number> => ({ pending: [1], paused: false, draining: false })
describe('Agent command FIFO', () => {
  it('accepts submissions during execution and never runs two commands concurrently', async () => {
    const q = state(),
      gate = deferred(),
      calls: number[] = []
    let active = 0,
      maximum = 0
    const run = async (n: number) => {
      active++
      maximum = Math.max(active, maximum)
      calls.push(n)
      if (n === 1) await gate.promise
      active--
    }
    const first = drainCommands(q, run)
    q.pending.push(2, 3)
    await drainCommands(q, run)
    expect(calls).toEqual([1])
    expect(q.pending).toEqual([2, 3])
    gate.resolve()
    await first
    expect(calls).toEqual([1, 2, 3])
    expect(maximum).toBe(1)
    expect(q.draining).toBe(false)
  })
  it('pauses after the active command and preserves pending order until resumed', async () => {
    const q = state(),
      gate = deferred(),
      calls: number[] = []
    const run = async (n: number) => {
      calls.push(n)
      if (n === 1) await gate.promise
    }
    const running = drainCommands(q, run)
    q.pending.push(2, 3)
    q.paused = true
    gate.resolve()
    await running
    expect(calls).toEqual([1])
    await drainCommands(q, run)
    expect(calls).toEqual([1])
    q.paused = false
    await drainCommands(q, run)
    expect(calls).toEqual([1, 2, 3])
  })
  it('pauses on errors instead of running later commands without review', async () => {
    const q = state()
    q.pending.push(2)
    await expect(
      drainCommands(q, async () => {
        throw Error('failed')
      })
    ).rejects.toThrow('failed')
    expect(q.paused).toBe(true)
    expect(q.draining).toBe(false)
    expect(q.pending).toEqual([2])
  })
  it('honors removal and clearing while the active turn is still running', async () => {
    const q = state(),
      gate = deferred(),
      calls: number[] = []
    const running = drainCommands(q, async (n) => {
      calls.push(n)
      if (n === 1) await gate.promise
    })
    q.pending.push(2, 3)
    q.pending = q.pending.filter((n) => n !== 2)
    q.pending = []
    q.pending.push(4)
    gate.resolve()
    await running
    expect(calls).toEqual([1, 4])
  })
})
