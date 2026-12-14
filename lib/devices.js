import { randomUUID } from 'node:crypto'
import { ApiError } from './api.js'

const invalid = () => new ApiError(502, 'bad_payload', '无法确认设备信息，请刷新后重试。')
const expired = () => new ApiError(409, 'code_expired', '选择已失效，请重新登录。')
const utc = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/u.test(value) && Number.isFinite(Date.parse(value))

// Mirror the strict trustedDeviceGroupSchema in this dependency-free Host bundle.
function readGroups(groups, choice) {
  if (!Array.isArray(groups) || groups.length > 3 || new Set(groups.map(g => g?.id)).size !== groups.length ||
      (choice && groups.length !== 3)) throw invalid()
  for (const g of groups) {
    if (!g || Object.keys(g).length !== 6 || typeof g.id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/iu.test(g.id) ||
        !Number.isSafeInteger(g.version) || g.version < 1 || typeof g.label !== 'string' || !g.label.trim() || g.label.length > 60 ||
        !utc(g.lastSeenAt) || !Number.isInteger(g.memberCount) || g.memberCount < 1 || g.memberCount > 5 ||
        typeof g.isCurrent !== 'boolean' || (choice && g.isCurrent)) throw invalid()
  }
  return groups
}

function selected(groups, { groupId, version }) {
  const group = groups.find(g => g.id === groupId && g.version === version)
  if (!group) throw expired()
  return group
}

export function trustedDevices(api, accounts) {
  let pending
  let timer
  function forget() {
    clearTimeout(timer)
    pending = undefined
  }

  async function finish(session, remember, intent, generation, signal, allowChoice) {
    signal.throwIfAborted()
    if (!accounts.isCurrentIntent(intent) || generation !== accounts.generation()) throw expired()
    if (allowChoice && session?.status === 'choose') {
      const { ticket, expiresAt } = session
      if (Object.keys(session).length !== 4 || typeof ticket !== 'string' || !/^[a-f0-9]{64}$/u.test(ticket) || !utc(expiresAt)) throw invalid()
      const groups = readGroups(session.groups, true)
      const lifetime = Math.min(300000, Date.parse(expiresAt) - Date.now())
      if (lifetime <= 0) throw expired()
      const handle = randomUUID()
      forget()
      pending = { handle, ticket, groups, intent, remember, generation, expiresAt }
      timer = setTimeout(forget, lifetime)
      timer.unref()
      return { status: 'choose', handle, groups, expiresAt }
    }
    if (!session || session.status === 'choose' || !['accessToken', 'refreshToken'].every(k => typeof session[k] === 'string' && session[k]) ||
        !utc(session.accessExpiresAt) || !session.user) throw invalid()
    await accounts.save(session, remember, intent)
    return { ok: true }
  }

  async function resolve(payload, cancel, signal) {
    const item = pending
    if (!item || item.handle !== payload.handle) throw expired()
    forget() // Claim before the first await, including concurrent confirms from another view.
    const { ticket, intent, remember, generation } = item
    if (!accounts.isCurrentIntent(intent) || generation !== accounts.generation() || Date.parse(item.expiresAt) <= Date.now()) throw expired()
    if (cancel) {
      if ((await api.resolveDevice({ ticket, action: 'cancel' }, signal))?.ok !== true) throw invalid()
      return { ok: true }
    }
    const { id, version } = selected(item.groups, payload)
    const session = await api.resolveDevice({ ticket, action: 'replace', groupId: id, version }, signal)
    return finish(session, remember, intent, generation, signal, false)
  }

  async function manage(action, payload, guard, signal) {
    guard()
    if (payload.generation !== accounts.generation()) throw expired()
    const token = await accounts.accessToken()
    guard()
    try {
      if (action === 'device-code') {
        const { code, expiresInSeconds } = await api.linkCode(token, signal)
        guard()
        if (typeof code !== 'string' || !/^\d{8}$/u.test(code) || expiresInSeconds !== 300) throw invalid()
        return { code, expiresInSeconds }
      }
      const groups = readGroups((await api.devices(token, signal))?.groups, false)
      guard()
      if (action === 'devices') return { groups }
      const { id, version, isCurrent } = selected(groups, payload)
      const result = await api.revokeDevice(token, { groupId: id, version }, signal)
      guard()
      if (result?.ok !== true) throw invalid()
      if (isCurrent) {
        forget()
        await accounts.clear()
      }
      return { ok: true, signedOut: isCurrent }
    } catch (error) {
      guard()
      if (error.status === 401) {
        await accounts.clearIfAccess(token)
        throw new ApiError(401, 'account_changed', '登录已失效，请重新登录。')
      }
      throw error
    }
  }
  return { finish, forget, resolve, manage }
}
