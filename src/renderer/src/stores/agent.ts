import { defineStore } from 'pinia'
import type { ActionRecord } from '@r/views/uds/agentLoop'
import type { AgentCommand, CommandQueue } from '@r/views/uds/agentQueue'

export interface ScriptSession {
  root: string
  script: string
  node: string
  original: string
  text: string
  loaded: boolean
  error: string
  busy: boolean
  requestId: string
  messages: { role: 'user' | 'assistant'; content: string }[]
  proposal?: string
  proposalBase?: string
  showDiff: boolean
  actionLog?: ActionRecord[]
  phase?: string
  codexThreadId?: string
  codexConfigKey?: string
  taskStatus?: 'working' | 'stopping' | 'completed' | 'cancelled' | 'failed'
  taskStartedAt?: number
  taskFinishedAt?: number
}
export const useAgentStore = defineStore('aiAgent', {
  state: () => ({
    visible: true,
    scriptVisible: false,
    nodeId: '',
    settingsVisible: false,
    commandQueue: { pending: [], draining: false, paused: false } as CommandQueue<AgentCommand>,
    width: Number(window.store.get('ai.agent.width')) || 380,
    sessions: {} as Record<string, ScriptSession>
  }),
  actions: {
    selectProject() {
      this.nodeId = ''
      this.visible = true
      this.scriptVisible = false
    },
    selectModule(nodeId: string) {
      this.nodeId = nodeId
      this.visible = true
    },
    openScript(nodeId: string) {
      this.selectModule(nodeId)
      this.scriptVisible = true
    }
  }
})
