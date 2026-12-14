import { createHash } from 'node:crypto'

// Called only after EOF. Hash the exact delta string, before any layout restoration.
export function deliveryOf(frame, output, requestId) {
  const d = frame?.delivery
  const whole = frame?.whole
  if (!d || !output.trim() || /[\uD800-\uDFFF]/u.test(output)) return null
  if (d.status === 'free') {
    return Object.keys(d).length === 1 && !('chargedChars' in frame) &&
      (!whole || (whole.settlement === 'pending' && whole.chargedChars === null)) ? d : null
  }
  if (d.status !== 'pending' || Object.keys(d).length !== 6 || d.requestId !== requestId ||
      typeof d.receipt !== 'string' || !/^[a-f0-9]{64}$/u.test(d.receipt) ||
      !Number.isSafeInteger(d.chars) || d.chars <= 0 || 'chargedChars' in frame || frame.freeRetry || frame.nearUnchanged ||
      typeof d.expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/u.test(d.expiresAt) ||
      !Number.isFinite(Date.parse(d.expiresAt)) ||
      (whole && (whole.settlement !== 'pending' || whole.reservedChars !== d.chars)) ||
      d.outputSha256 !== createHash('sha256').update(output).digest('hex')) return null
  return d
}

// One instance per Host. Nothing here is serialized into a command or credential.
export function createDeliveries(accounts, api) {
  const orders = new Map()
  const keyOf = ({ generation, sessionId, messageId, mode, requestId }) =>
    JSON.stringify([generation, sessionId, messageId, mode, requestId])

  function remember(binding, delivery) {
    if (delivery.status === 'free') return { status: 'free' }
    const { chars, expiresAt, requestId, receipt, outputSha256 } = delivery
    const key = keyOf(binding)
    const record = { chars, proof: { requestId, receipt, outputSha256 } }
    const ttl = Date.parse(expiresAt) - Date.now()
    if (ttl > 0 && !orders.has(key)) {
      orders.set(key, record)
      setTimeout(() => orders.delete(key), Math.min(ttl, 300000)).unref()
    }
    return { status: 'pending', chars, expiresAt }
  }

  async function ack(binding, signal) {
    const key = keyOf(binding)
    const record = orders.get(key)
    if (!record || binding.generation !== accounts.generation()) return { status: 'unavailable' }
    if (record.result) return record.result
    if (record.flight) return record.flight
    const send = async () => {
      const token = await accounts.accessToken()
      if (signal.aborted || orders.get(key) !== record || binding.generation !== accounts.generation()) return { status: 'unavailable' }
      try {
        const value = await api.ack(token, record.proof, signal)
        if (value?.requestId !== binding.requestId || value.status !== 'captured' || value.chargedChars !== record.chars) {
          return { status: 'unknown' }
        }
        record.result = { status: 'captured', requestId: binding.requestId, chargedChars: record.chars }
        delete record.proof
        return record.result
      } catch (failure) {
        if (failure.status === 410) {
          orders.delete(key)
          return { status: 'released', requestId: binding.requestId }
        }
        if ([401, 403, 404, 409].includes(failure.status)) {
          orders.delete(key)
          return { status: 'unavailable' }
        }
        return { status: 'unknown' }
      }
    }
    record.flight = send().finally(() => { delete record.flight })
    return record.flight
  }
  return { remember, ack, clear: () => orders.clear() }
}
