export interface AgentCommand {
  id: string
  content: string
  sessionKey: string
  projectScope: string
  module: string
}
export interface CommandQueue<T> {
  pending: T[]
  draining: boolean
  paused: boolean
}

// Claim the drain synchronously so rapid clicks cannot start concurrent turns.
export async function drainCommands<T>(queue: CommandQueue<T>, execute: (job: T) => Promise<void>) {
  if (queue.draining || queue.paused) return
  queue.draining = true
  try {
    while (queue.pending.length && !queue.paused) {
      await execute(queue.pending.shift()!)
    }
  } catch (error) {
    queue.paused = true
    throw error
  } finally {
    queue.draining = false
  }
}
