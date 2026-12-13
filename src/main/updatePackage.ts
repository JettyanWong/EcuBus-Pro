import { promises as nodeFs } from 'fs'

// Electron's patched fs treats ASAR archives as directories. Update packages need raw disk I/O.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const fs: typeof nodeFs = process.versions.electron ? require('original-fs').promises : nodeFs
import path from 'path'
import { createHash } from 'crypto'

export const updateRepository = { owner: 'JettyanWong', repo: 'EcuBus-Pro' }
export async function validateLocalUpdate(root: string, runtime: { electron: string; arch: string }) {
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'ecubus-update.json'), 'utf8'))
  if (manifest.format !== 1 || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(manifest.version)) throw Error('更新包格式或版本无效')
  if (manifest.electron !== runtime.electron || manifest.arch !== runtime.arch || manifest.platform !== 'win32') throw Error('更新包与当前运行环境不兼容')
  if (!manifest.files || !Object.keys(manifest.files).includes('app.asar')) throw Error('更新包缺少 app.asar')
  for (const [file, hash] of Object.entries(manifest.files)) {
    if (file !== 'app.asar' && !/^app\.asar\.unpacked\/[\w./@+ -]+$/.test(file)) throw Error('更新包包含非法路径')
    if (file.split('/').some(p => p === '..' || p === '.' || !p)) throw Error('更新包包含非法路径')
    const real = await fs.realpath(path.join(root, ...file.split('/')))
    const relative = path.relative(await fs.realpath(root), real)
    if ((relative === '..' || relative.startsWith('..' + path.sep)) || path.isAbsolute(relative) || !(await fs.stat(real)).isFile()) throw Error('更新文件超出包目录')
    const actual = createHash('sha256').update(await fs.readFile(real)).digest('hex')
    if (typeof hash !== 'string' || actual !== hash.toLowerCase()) throw Error(`文件校验失败：${file}`)
  }
  return manifest as { version: string; files: Record<string, string> }
}
