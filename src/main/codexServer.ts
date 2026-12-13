import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { createInterface } from 'readline'
import { constants } from 'fs'
import { promises as fs } from 'fs'
import path from 'path'

export interface CodexEvent {
  method: string
  params: any
  id?: string | number
}

// Launch the native executable directly: Windows cannot spawn npm .cmd shims without a shell.
export async function resolveCodexExecutable(configured = '', resources = '') {
  const filename = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const candidates: string[] = []
  if (configured) candidates.push(configured)
  else {
    if (resources)
      candidates.push(
        path.join(resources, 'codex', 'bin', filename),
        path.join(resources, 'codex', filename)
      )
    for (const dir of (process.env.PATH || '').split(path.delimiter)) {
      if (!path.isAbsolute(dir)) continue
      candidates.push(path.join(dir, filename))
      if (process.platform === 'win32') {
        for (const base of [
          path.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai'),
          path.join(dir, 'node_modules', '@openai')
        ]) {
          candidates.push(
            path.join(base, 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin', filename)
          )
          candidates.push(
            path.join(
              base,
              'codex-win32-arm64',
              'vendor',
              'aarch64-pc-windows-msvc',
              'bin',
              filename
            )
          )
        }
      }
    }
  }
  for (const candidate of candidates) {
    if (/\.(cmd|ps1|bat)$/i.test(candidate)) continue
    if (
      await fs
        .stat(candidate)
        .then(async (s) => {
          if (!s.isFile()) return false
          await fs.access(candidate, constants.X_OK)
          return true
        })
        .catch(() => false)
    )
      return candidate
  }
  throw new Error(`未找到可运行的 ${filename}；请在设置中填写绝对路径，或安装 Codex CLI`)
}

export class CodexServer {
  private child?: ChildProcessWithoutNullStreams
  private pending = new Map<
    number,
    {
      resolve: (value: any) => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()
  private sequence = 0
  private failed = false
  onEvent: (event: CodexEvent) => void = () => {}
  onExit: (error: Error) => void = () => {}
  constructor(
    private executable: string,
    private args = ['app-server', '--listen', 'stdio://'],
    private env: NodeJS.ProcessEnv = process.env
  ) {}

  async start() {
    if (this.child || this.failed) throw new Error('Codex 连接不可重复启动，请创建新连接')
    this.child = spawn(this.executable, this.args, {
      windowsHide: true,
      stdio: 'pipe',
      env: this.env
    })
    this.child.stdin.on('error', () =>
      this.fail(new Error('Codex 输入管道已断开，任务结果可能不完整'))
    )
    this.child.stdout.on('error', () =>
      this.fail(new Error('Codex 输出管道已断开，任务结果可能不完整'))
    )
    this.child.stderr.on('data', () => {}) // Do not leak local configuration or credentials to the UI.
    const lines = createInterface({ input: this.child.stdout })
    lines.on('close', () => this.fail(new Error('Codex 输出已关闭，任务结果可能不完整')))
    lines.on('line', (line) => {
      try {
        const message = JSON.parse(line)
        if (message.method) this.onEvent(message)
        else if (typeof message.id === 'number') {
          const request = this.pending.get(message.id)
          if (!request) return
          this.pending.delete(message.id)
          clearTimeout(request.timer)
          if (message.error)
            request.reject(new Error(`Codex ${message.error.code}: ${message.error.message}`))
          else request.resolve(message.result)
        }
      } catch (e: any) {
        this.fail(new Error(`Codex 协议错误：${e.message}`))
      }
    })
    this.child.on('error', () => this.fail(new Error('Codex 进程无法启动，请检查可执行文件路径')))
    this.child.on('exit', (code) =>
      this.fail(new Error(`Codex 进程已退出（${code ?? '终止'}），任务结果可能不完整`))
    )
    try {
      const result = await this.request('initialize', {
        clientInfo: { name: 'ecubus_agent', title: 'EcuBus-Pro', version: '1.0.0' },
        capabilities: { experimentalApi: true }
      })
      this.notify('initialized', {})
      return result
    } catch (error) {
      this.dispose()
      throw error
    }
  }
  request(method: string, params: any, timeout = 30000): Promise<any> {
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Codex 接口超时：${method}`))
      }, timeout)
      this.pending.set(id, { resolve, reject, timer })
      try {
        this.write({ id, method, params })
      } catch (e: any) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(e)
      }
    })
  }
  notify(method: string, params: any) {
    this.write({ method, params })
  }
  respond(id: string | number, result: any) {
    this.write({ id, result })
  }
  reject(id: string | number, message: string) {
    this.write({ id, error: { code: -32601, message } })
  }
  private write(value: any) {
    if (this.failed || !this.child || this.child.killed || !this.child.stdin.writable)
      throw new Error('Codex 连接已断开')
    this.child.stdin.write(JSON.stringify(value) + '\n')
  }
  private fail(error: Error) {
    if (this.failed) return
    this.failed = true
    for (const p of this.pending.values()) {
      clearTimeout(p.timer)
      p.reject(error)
    }
    this.pending.clear()
    this.child?.kill()
    this.child?.stdout.destroy()
    this.child?.stderr.destroy()
    this.child?.stdin.destroy()
    this.onExit(error)
  }
  dispose() {
    this.child?.stdin.end()
    this.child?.kill()
    this.child?.stdout.destroy()
    this.child?.stderr.destroy()
    this.child?.stdin.destroy()
    this.fail(new Error('Codex 连接已关闭'))
  }
}
