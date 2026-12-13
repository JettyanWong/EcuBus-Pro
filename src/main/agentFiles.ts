import { promises as fs } from 'fs'
import path from 'path'
import { createHash, randomUUID } from 'crypto'

export const fileHash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
async function inside(root: string, file: string, create = false) {
  if (!root) throw new Error('请先创建或打开有目录的工程')
  const base = await fs.realpath(root)
  let target = path.resolve(base, file || '.')
  const relative = path.relative(base, target)
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative))
    throw new Error('文件路径不在当前工程内')
  if (create) {
    let parent = path.dirname(target)
    const missing: string[] = []
    while (!(await fs.stat(parent).catch(() => null))) {
      missing.push(path.basename(parent))
      parent = path.dirname(parent)
    }
    const realParent = await fs.realpath(parent)
    const rel = path.relative(base, realParent)
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
      throw new Error('目录链接指向工程外')
    target = path.join(realParent, ...missing.reverse(), path.basename(target))
  }
  const real = await fs
    .realpath(target)
    .catch(() => (create ? target : Promise.reject(new Error('文件或目录不存在'))))
  const rel = path.relative(base, real)
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel))
    throw new Error('文件链接指向工程外')
  return real
}
export async function listAgentFiles(root: string, args: any) {
  const target = await inside(root, args.path || '.')
  const entries = await fs.readdir(target, { withFileTypes: true })
  const limit = Math.max(1, Math.min(1000, Number(args.limit) || 200))
  const rows = await Promise.all(
    entries.slice(0, limit).map(async (entry) => {
      const stat = await fs.stat(path.join(target, entry.name)).catch(() => null)
      return {
        name: entry.name,
        directory: entry.isDirectory(),
        symlink: entry.isSymbolicLink(),
        size: stat?.size,
        modified: stat?.mtime.toISOString()
      }
    })
  )
  return { path: target, total: entries.length, truncated: entries.length > limit, entries: rows }
}
export async function readAgentFile(root: string, args: any) {
  const target = await inside(root, args.path)
  const stat = await fs.stat(target)
  const limit = Math.max(1, Math.min(256 * 1024, Number(args.limit) || 65536))
  const offset = args.tail
    ? Math.max(0, stat.size - limit)
    : Math.max(0, Math.min(stat.size, Number(args.offset) || 0))
  const handle = await fs.open(target, 'r')
  try {
    const buffer = Buffer.alloc(Math.min(limit, stat.size - offset))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
    // Large files have no editable revision; they can still be inspected incrementally.
    const sha256 = stat.size <= 4 * 1024 * 1024 ? fileHash(await fs.readFile(target)) : null
    return {
      path: target,
      size: stat.size,
      offset,
      nextOffset: offset + bytesRead,
      truncated: offset > 0 || offset + bytesRead < stat.size,
      sha256,
      text: buffer.subarray(0, bytesRead).toString('utf8')
    }
  } finally {
    await handle.close()
  }
}
const writes = new Set<string>()
export async function writeAgentFile(root: string, args: any) {
  const target = await inside(root, args.path, true)
  if (typeof args.content !== 'string' || Buffer.byteLength(args.content) > 4 * 1024 * 1024)
    throw new Error('写入内容无效或超过 4MB')
  const lock = target.toLowerCase()
  if (writes.has(lock)) throw new Error('文件正在写入')
  writes.add(lock)
  const temp = `${target}.agent-${randomUUID()}.tmp`
  try {
    const original = await fs.readFile(target).catch((error: any) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if ((original ? fileHash(original) : null) !== args.expectedHash)
      throw new Error('文件版本不匹配，未覆盖；请先 read_file 获取当前 sha256')
    await fs.mkdir(path.dirname(target), { recursive: true })
    const backup = original ? `${target}.agent-${Date.now()}-${randomUUID()}.bak` : null
    if (backup) await fs.writeFile(backup, original!, { flag: 'wx' })
    await fs.writeFile(temp, args.content, { flag: 'wx' })
    const latest = await fs.readFile(target).catch((error: any) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if ((latest ? fileHash(latest) : null) !== args.expectedHash)
      throw new Error('写入期间文件被外部修改，未覆盖')
    await fs.rename(temp, target)
    return {
      path: target,
      backup,
      bytes: Buffer.byteLength(args.content),
      sha256: fileHash(args.content)
    }
  } finally {
    writes.delete(lock)
    await fs.unlink(temp).catch(() => {})
  }
}
export async function agentResults(root: string, args: any) {
  const dir = await inside(root, 'runs').catch(() => null)
  if (!dir)
    return { available: false, reason: '当前工程没有 runs 目录，请用 list_files 查找其他结果格式' }
  const names = (await fs.readdir(dir, { withFileTypes: true }))
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}T/.test(e.name))
    .map((e) => e.name)
    .sort()
    .reverse()
  const runId = args.runId || names[0]
  if (!runId || !names.includes(runId))
    return { available: false, runs: names.slice(0, 30), reason: '没有指定轮次的记录' }
  const base = path.join('runs', runId)
  const json = async (name: string) => {
    try {
      const file = await readAgentFile(root, { path: path.join(base, name), limit: 256 * 1024 })
      return file.truncated
        ? { error: '文件过大，请分段读取', path: file.path }
        : JSON.parse(file.text.replace(/^\uFEFF/, ''))
    } catch (e: any) {
      return { error: e.message, path: path.join(base, name) }
    }
  }
  const [manifest, verdict, completion] = await Promise.all(
    ['manifest.json', 'verdict.json', 'completion.json'].map(json)
  )
  const limit = Math.max(1, Math.min(500, Number(args.limit) || 100))
  const eventFile = await inside(root, path.join(base, 'events.jsonl')).catch(() => null)
  const matches: any[] = []
  let malformed = 0,
    total = 0,
    scanLimited = false
  if (eventFile) {
    const stat = await fs.stat(eventFile)
    // Stream in chunks; retain only the final matching events and cap inspection work.
    const handle = await fs.open(eventFile, 'r')
    let carry = '',
      offset = 0
    const decoder = new TextDecoder()
    try {
      while (offset < stat.size && offset < 32 * 1024 * 1024) {
        const buffer = Buffer.alloc(65536)
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
        if (!bytesRead) break
        offset += bytesRead
        const lines = (
          carry + decoder.decode(buffer.subarray(0, bytesRead), { stream: true })
        ).split('\n')
        carry = lines.pop() || ''
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const event = JSON.parse(line.replace(/^\uFEFF/, ''))
            total++
            if (event.run_id && event.run_id !== runId) {
              malformed++
              continue
            }
            if (
              (!args.source || event.source === args.source) &&
              (!args.eventType ||
                event.event_type === args.eventType ||
                event.event === args.eventType ||
                event.type === args.eventType)
            ) {
              matches.push(event)
              if (matches.length > limit) matches.shift()
            }
          } catch {
            malformed++
          }
        }
      }
      scanLimited = offset < stat.size
      if (carry.trim()) malformed++ // Partial final line is reported, never silently treated as complete.
    } finally {
      await handle.close()
    }
  }
  return {
    available: true,
    runId,
    runs: names.slice(0, 30),
    manifest,
    verdict,
    completion,
    eventsPath: path.join(base, 'events.jsonl'),
    scannedEvents: total,
    malformedOrPartial: malformed,
    scanLimited,
    events: matches
  }
}
