<template>
  <div class="local-update">
    <p>在线更新仓库：<el-link type="primary" @click="openRepository">{{ source.repositoryUrl }}</el-link></p>
    <p>运行环境：Electron {{ source.electron }} · {{ source.arch }}</p>
    <el-divider content-position="left">本地更新</el-divider>
    <p>先保存工程与脚本，并停止仿真和 Agent 任务。</p>
    <el-button :disabled="busy" @click="install('portable')">选择 Portable 更新包目录</el-button>
    <el-button :disabled="busy" @click="install('installer')">选择本地安装程序 (.exe)</el-button>
    <p>Portable 包须包含 ecubus-update.json、app.asar 和配套资源；校验运行环境和 SHA-256 后安装，自动备份原资源。</p>
    <el-alert v-if="message" :title="message" type="error" :closable="false" />
    <el-divider content-position="left">在线更新</el-divider>
  </div>
</template>
<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useAgentStore } from '@r/stores/agent'
import { useProjectStore } from '@r/stores/project'
import { useRuntimeStore } from '@r/stores/runtime'
const source = ref({ repositoryUrl: 'https://github.com/JettyanWong/EcuBus-Pro', electron: '', arch: '' })
const busy = ref(false), message = ref('')
const ipc = window.electron.ipcRenderer
function openRepository() { ipc.send('ipc-open-link', source.value.repositoryUrl) }
async function install(mode: string) {
  const a = useAgentStore(), p = useProjectStore(), r = useRuntimeStore()
  message.value = ''
  if (r.globalStart || Object.values(a.sessions).some(s => s.busy) || a.commandQueue.pending.length) { message.value = '请先停止仿真、Agent 任务和待处理队列'; return }
  if (p.projectDirty || Object.values(a.sessions).some(s => s.loaded && s.text !== s.original)) { message.value = '请先保存工程和未保存的脚本'; return }
  busy.value = true
  try { await ipc.invoke('ipc-local-update', mode) } catch (err: any) { message.value = err.message } finally { busy.value = false }
}
onMounted(async () => { try { source.value = await ipc.invoke('ipc-update-source') } catch (err: any) { message.value = err.message } })
</script>
<style scoped>
.local-update { padding: 16px 20px; font-size: 14px; line-height: 1.7; }
</style>
