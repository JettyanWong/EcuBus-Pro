// node scripts/create-local-update.cjs <resources-directory> <output-directory> <electron-version> <version>
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
async function main() {
  const [source, output, electron, version] = process.argv.slice(2)
  if (!source || !output || !electron || !version) throw Error('需要 resources目录、输出目录、Electron版本、应用版本')
  const root = path.resolve(source), dest = path.resolve(output)
  if (root === dest || dest.startsWith(root + path.sep)) throw Error('输出目录必须在 resources 目录之外')
  await fs.mkdir(dest, { recursive: true })
  if ((await fs.readdir(dest)).length) throw Error('输出目录必须为空')
  const files = {}
  async function copy(file) {
    const src = path.join(root, file), target = path.join(dest, file)
    const stat = await fs.lstat(src)
    if (stat.isSymbolicLink()) throw Error('不支持符号链接')
    if (stat.isDirectory()) {
      for (const name of await fs.readdir(src)) await copy(file + '/' + name)
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.copyFile(src, target)
      files[file] = createHash('sha256').update(await fs.readFile(target)).digest('hex')
    }
  }
  await copy('app.asar')
  try { await fs.access(path.join(root, 'app.asar.unpacked')) } catch { /* An archive without unpacked files is valid. */ }
  if (await fs.stat(path.join(root, 'app.asar.unpacked')).catch(() => null)) await copy('app.asar.unpacked')
  await fs.writeFile(path.join(dest, 'ecubus-update.json'), JSON.stringify({ format: 1, version, electron, arch: process.arch, platform: 'win32', files }, null, 2))
  console.log(`更新包已生成：${dest}（${Object.keys(files).length} 文件）`)
}
main().catch(err => { console.error(err.message); process.exitCode = 1 })
