import { describe, it, expect } from 'vitest'
import { promises as fs } from 'fs'
import os from 'os'
import path from 'path'
import { createHash } from 'crypto'
import { validateLocalUpdate } from '../src/main/updatePackage'

const runtime = { electron: '38.0.0', arch: 'x64' }
async function fixture(patch = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ecubus-update-test-'))
  await fs.writeFile(path.join(root, 'app.asar'), 'archive')
  const manifest = { format: 1, version: '0.8.69', ...runtime, platform: 'win32', files: { 'app.asar': createHash('sha256').update('archive').digest('hex') }, ...patch }
  await fs.writeFile(path.join(root, 'ecubus-update.json'), JSON.stringify(manifest))
  return root
}
describe('local update validation', () => {
  it('accepts a compatible package', async () => {
    expect((await validateLocalUpdate(await fixture(), runtime)).version).toBe('0.8.69')
  })
  it('rejects damaged files', async () => {
    const root = await fixture(); await fs.writeFile(path.join(root, 'app.asar'), 'damaged')
    await expect(validateLocalUpdate(root, runtime)).rejects.toThrow('校验失败')
  })
  it.each([{ electron: '39.0.0' }, { arch: 'arm64' }, { platform: 'linux' }])('rejects incompatible runtime %j', async patch => {
    await expect(validateLocalUpdate(await fixture(patch), runtime)).rejects.toThrow('不兼容')
  })
  it('rejects missing archive', async () => {
    await expect(validateLocalUpdate(await fixture({ files: {} }), runtime)).rejects.toThrow('缺少')
  })
  it('rejects traversal', async () => {
    const root = await fixture(); const manifest = JSON.parse(await fs.readFile(path.join(root, 'ecubus-update.json'), 'utf8'))
    manifest.files['app.asar.unpacked/../../outside'] = 'hash'
    await fs.writeFile(path.join(root, 'ecubus-update.json'), JSON.stringify(manifest))
    await expect(validateLocalUpdate(root, runtime)).rejects.toThrow('非法路径')
  })
})
