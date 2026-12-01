// Patch only out/renderer; preserve every native/main/unpacked file and offset.
// Usage: node scripts/patch-records-renderer.cjs original.asar renderer-dir output.asar
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pipeline } = require('node:stream/promises')
const asar = require('@electron/asar')
const { Pickle } = require('@electron/asar/lib/pickle')
const { getFileIntegrity } = require('@electron/asar/lib/integrity')

async function main() {
  const [original, renderer, output] = process.argv.slice(2).map((p) => path.resolve(p))
  assert(original && renderer && output, 'Three paths required')
  assert.notEqual(original, output, 'Never overwrite the original archive')
  assert(!fs.existsSync(output), 'Output must be new')
  const raw = asar.getRawHeader(original)
  const header = structuredClone(raw.header)
  let offset = fs.statSync(original).size - raw.headerSize - 8
  const additions = []
  async function collect(dir) {
    const files = {}
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, e.name)
      if (e.isDirectory()) files[e.name] = { files: await collect(file) }
      else {
        assert(e.isFile(), 'No symlinks in renderer')
        const size = fs.statSync(file).size
        files[e.name] = {
          size,
          offset: String(offset),
          integrity: await getFileIntegrity(fs.createReadStream(file))
        }
        offset += size
        additions.push(file)
      }
    }
    return files
  }
  header.files.out.files.renderer = { files: await collect(renderer) }
  const hp = Pickle.createEmpty()
  hp.writeString(JSON.stringify(header))
  const hb = hp.toBuffer()
  const sp = Pickle.createEmpty()
  sp.writeUInt32(hb.length)
  fs.writeFileSync(output, Buffer.concat([sp.toBuffer(), hb]), { flag: 'wx' })
  await pipeline(
    fs.createReadStream(original, { start: raw.headerSize + 8 }),
    fs.createWriteStream(output, { flags: 'a' })
  )
  for (const file of additions)
    await pipeline(fs.createReadStream(file), fs.createWriteStream(output, { flags: 'a' }))
  const check = asar.getRawHeader(output).header
  const oldWithoutRenderer = structuredClone(raw.header)
  delete oldWithoutRenderer.files.out.files.renderer
  const newWithoutRenderer = structuredClone(check)
  delete newWithoutRenderer.files.out.files.renderer
  assert.deepEqual(newWithoutRenderer, oldWithoutRenderer, 'Only renderer header may change')
  for (const file of additions) {
    const relative = path.relative(renderer, file)
    assert.deepEqual(
      asar.extractFile(output, path.join('out', 'renderer', relative)),
      fs.readFileSync(file)
    )
  }
  for (const file of ['out/main/index.js', 'out/preload/index.js', 'package.json']) {
    const p = path.normalize(file)
    assert.deepEqual(asar.extractFile(output, p), asar.extractFile(original, p))
  }
  console.log(
    `Verified ${additions.length} renderer files; all non-renderer headers and main/preload bytes unchanged.`
  )
}
main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
