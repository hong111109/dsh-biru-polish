import path from 'node:path'
import { randomUUID, createHash } from 'node:crypto'

const digest = value => createHash('sha256').update(value).digest('hex')
const limit = 512 * 1024

export function draftFiles(ctx) {
  const pending = new Map()
  const policyOf = session => ctx.get('sandboxPolicy')?.resolve({ session })
  // Write scope does not grant read consent. Only an explicit absolute link and owner approval qualify.
  function save(entry) {
    for (const [id, item] of pending) if (item.expires <= Date.now()) pending.delete(id)
    if (pending.size >= 128) pending.delete(pending.keys().next().value)
    const id = randomUUID()
    pending.set(id, entry)
    return id
  }
  function candidates(session, raw) {
    const policy = policyOf(session)
    const root = policy?.workspaceRoot
    if (!root || !path.isAbsolute(root) || root === path.parse(root).root) return null
    const files = new Map()
    const references = new Map()
    const links = /(?<!!)\[[^\]\n]*\]\((?:<([^>\n]+)>|([^\s)]+))\)/gu
    for (const match of raw.matchAll(links)) {
      let link
      try { link = decodeURIComponent((match[1] || match[2]).replace(/#L\d+(?:-L?\d+)?$/, '')) } catch { continue }
      if (/[\p{Cc}\p{Cf}?#]/u.test(link) || /^(?:[a-z]+:|[/\\]{2})/iu.test(link) && !/^[a-z]:[\\/]/iu.test(link)) continue
      if (link.split(/[\\/]/u).includes('..')) continue
      const full = path.resolve(root, link)
      const local = path.relative(root, full)
      const outside = path.isAbsolute(local) || local.startsWith('..' + path.sep)
      if (outside && !path.isAbsolute(link)) continue
      const relative = outside ? full : local
      if (relative.split(path.sep).some(part => part.startsWith('.') || part === 'node_modules')) continue
      if (!/\.(?:md|txt|markdown)$/iu.test(relative)) continue
      if (!files.has(relative) && files.size >= 12) continue
      if (!files.has(relative)) files.set(relative, files.size + 1)
      references.set(match.index, `[文件${files.get(relative)} ${path.basename(relative)}]`)
    }
    if (!files.size) return null
    // Candidate numbers are positional. The model never supplies a path or a read capability.
    return { root, names: [...files.keys()], input: raw.replace(links, (whole, a, b, offset) => {
      const label = whole.slice(0, whole.indexOf('](') + 1)
      return (/[\\/]/u.test(label) ? '' : label) + (references.get(offset) ?? '[其他链接]')
    }) }
  }
  function offer(session, baseId, mode, raw, generation, candidates, indices) {
    const { root } = candidates
    const uncertain = indices === null
    const names = uncertain ? candidates.names : indices.map(i => candidates.names[i - 1])
    const expires = Date.now() + 300000
    const ticket = save({ sessionId: session.id, baseId, mode, root, names, generation, hash: digest(raw), expires })
    return { kind: 'success', text: JSON.stringify({ v: 1, status: 'files', mode, names, ticket, expires, uncertain }) }
  }
  // Only the private owner RPC can exchange a proposal for a single-use command handle.
  function approve({ ticket, index, sessionId, baseId, mode }, generation) {
    const item = pending.get(ticket)
    if (!item?.names || item.sessionId !== sessionId || item.baseId !== baseId || item.mode !== mode || item.generation !== generation || item.expires <= Date.now()) return null
    if (!Number.isInteger(index) || index < -1 || index >= item.names.length) return null
    pending.delete(ticket)
    return index === -1 ? { cancelled: true } : { handle: save({ ...item, names: undefined, name: item.names[index] }) }
  }
  async function read(handle, session, baseId, mode, raw, generation, signal, resume) {
    const item = resume ?? pending.get(handle)
    if (!item?.name || item.sessionId !== session.id || item.baseId !== baseId || item.mode !== mode || item.hash !== digest(raw) || item.expires <= Date.now() || item.generation !== generation || item.root !== policyOf(session)?.workspaceRoot) return null
    pending.delete(handle)
    const fs = ctx.get('fs')
    const root = await fs.resolve(item.root, { signal })
    const target = await fs.resolve(item.name, { cwd: item.root, signal })
    if (path.isAbsolute(item.name)) {
      if (target.targetKey !== item.name) return null
    } else if (!fs.contains(root, target) || path.relative(root.targetKey, target.targetKey) !== item.name) return null
    const info = await fs.stat(target, signal)
    if (info?.type !== 'file' || info.size > limit) return null
    const data = await fs.readBytes(target, signal, limit)
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    if (!text.trim() || text.includes('\0') || (resume && item.content !== digest(text))) return null
    return { text, binding: { ...item, content: digest(text), handle } }
  }
  return { candidates, offer, approve, read, clear: () => pending.clear() }
}
