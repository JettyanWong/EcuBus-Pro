import { autoUpdater, CancellationToken } from 'electron-updater'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import axios from 'axios'
import { promises as nodeFs } from 'fs'
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fs: typeof nodeFs = require('original-fs').promises
import path from 'path'
import { spawn } from 'child_process'
import { updateRepository, validateLocalUpdate } from './updatePackage'
import { localUpdateHelper } from './localUpdateHelper'

const repositoryUrl = `https://github.com/${updateRepository.owner}/${updateRepository.repo}`
autoUpdater.autoDownload = false
autoUpdater.setFeedURL({ provider: 'github', ...updateRepository })
let token: CancellationToken | undefined
const send = (channel: string, value: unknown) => (global.mainWindow ?? BrowserWindow.getAllWindows()[0])?.webContents.send(channel, value)
const error = (err: Error) => send('ipc-update-error', { message: err.message })
async function assertReady() {
  const window = global.mainWindow ?? BrowserWindow.getAllWindows()[0]
  if (!window) throw Error('未找到主窗口')
  const reason = await window.webContents.executeJavaScript(`(() => {
    const app = document.querySelector('#app')?.__vue_app__;
    const pi = Object.getOwnPropertySymbols(app?._context.provides || {}).map(k => app._context.provides[k]).find(x => x?._s instanceof Map);
    if (!pi) return '无法核对当前工作状态';
    const a = pi._s.get('aiAgent'), p = pi._s.get('project'), r = pi._s.get('useRuntimeStore');
    if (r?.globalStart || Object.values(a?.sessions || {}).some(s => s.busy) || a?.commandQueue?.pending.length) return '请先停止仿真、Agent任务和待处理队列';
    if (p?.projectDirty || Object.values(a?.sessions || {}).some(s => s.loaded && s.text !== s.original)) return '请先保存工程和脚本';
    return '';
  })()`)
  if (reason) throw Error(reason)
}
for (const channel of ['ipc-check-update', 'ipc-start-update', 'ipc-stop-update', 'ipc-install-update']) ipcMain.removeAllListeners(channel)
for (const channel of ['ipc-update-releases-note', 'ipc-update-source', 'ipc-local-update']) ipcMain.removeHandler(channel)
for (const name of ['update-available', 'update-not-available', 'error', 'download-progress', 'update-downloaded'] as const) autoUpdater.removeAllListeners(name)
autoUpdater.on('update-available', info => send('ipc-update-available', info))
autoUpdater.on('update-not-available', info => send('ipc-update-not-available', info))
autoUpdater.on('error', error)
autoUpdater.on('download-progress', info => send('ipc-update-download-progress', info))
autoUpdater.on('update-downloaded', info => send('ipc-update-downloaded', info))
ipcMain.handle('ipc-update-source', () => ({ repositoryUrl, electron: process.versions.electron, arch: process.arch }))
ipcMain.on('ipc-check-update', () => { autoUpdater.checkForUpdates().catch(error) })
ipcMain.on('ipc-start-update', () => { token = new CancellationToken(); autoUpdater.downloadUpdate(token).catch(error) })
ipcMain.on('ipc-stop-update', () => token?.cancel())
ipcMain.on('ipc-install-update', () => { assertReady().then(() => autoUpdater.quitAndInstall(false, true)).catch(error) })
ipcMain.handle('ipc-update-releases-note', async () => {
  try {
    const { data } = await axios.get(`https://api.github.com/repos/${updateRepository.owner}/${updateRepository.repo}/releases/latest`, { timeout: 15000 })
    return String(data.body || '此版本暂无发布说明。')
  } catch (err: any) {
    if (err.response?.status === 404) return '仓库尚未发布 Release。在线更新需要安装程序和 latest.yml；也可使用本地更新。'
    throw err
  }
})
let preparing = false
ipcMain.handle('ipc-local-update', async (_event, mode: string) => {
  if (preparing) throw Error('正在准备更新')
  if (process.platform !== 'win32' || !['installer', 'portable'].includes(mode)) throw Error('不支持的更新类型或平台')
  preparing = true
  try {
    await assertReady()
    const result = await dialog.showOpenDialog(mode === 'installer'
      ? { title: '选择本地安装程序', properties: ['openFile'], filters: [{ name: 'Windows 安装程序', extensions: ['exe'] }] }
      : { title: '选择包含 ecubus-update.json 的更新包目录', properties: ['openDirectory'] })
    if (result.canceled) return { cancelled: true }
    const source = result.filePaths[0]
    const runtime = { electron: process.versions.electron!, arch: process.arch }
    let stage = ''
    let version = ''
    if (mode === 'portable') {
      const manifest = await validateLocalUpdate(source, runtime)
      version = manifest.version
      stage = await fs.mkdtemp(path.join(app.getPath('temp'), 'ecubus-update-'))
      for (const file of Object.keys(manifest.files)) {
        await fs.mkdir(path.dirname(path.join(stage, file)), { recursive: true })
        await fs.copyFile(path.join(source, file), path.join(stage, file))
      }
      await fs.copyFile(path.join(source, 'ecubus-update.json'), path.join(stage, 'ecubus-update.json'))
      await validateLocalUpdate(stage, runtime)
    } else if (path.extname(source).toLowerCase() !== '.exe') throw Error('请选择 .exe 安装程序')
    const choice = await dialog.showMessageBox({ type: 'question', message: `安装本地更新 ${version} 并退出软件？`, detail: mode === 'portable' ? '校验通过。原程序资源自动备份，成功后重启。工程和用户数据保留。' : source, buttons: ['取消', '安装'], defaultId: 0, cancelId: 0 })
    if (choice.response !== 1) return { cancelled: true }
    await assertReady()
    let child
    if (mode === 'portable') {
      await fs.writeFile(path.join(stage, 'config.json'), JSON.stringify({ pid: process.pid, resources: process.resourcesPath, stage, exe: app.getPath('exe'), args: process.argv.slice(1) }))
      await fs.writeFile(path.join(stage, 'install.ps1'), '\ufeff' + localUpdateHelper)
      child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(stage, 'install.ps1')], { detached: true, stdio: 'ignore', windowsHide: true })
    } else child = spawn(source, [], { detached: true, stdio: 'ignore' })
    await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    child.unref(); app.quit(); return { installing: true }
  } finally { preparing = false }
})
