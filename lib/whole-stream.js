import { deliveryOf } from './delivery.js'
import { WXWholeVerify } from './whole-check.js'

// Read through EOF. Returning on the first completed event would accept a second
// terminal or a late delta. Failure never promotes an interrupted prefix to text.
export async function readWholeStream(body, { original, mode, requestId, signal, ack = false, wholeMode = true }) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const reader = body.getReader()
  let buffer = ''
  let output = ''
  let frameCount = 0
  let terminal
  let broken = false
  let foreign = false
  function consume(data) {
    let frame
    try { frame = JSON.parse(data) } catch { broken = true; return }
    if (frame?.requestId !== undefined && frame.requestId !== requestId) foreign = true
    if (frame?.type === 'error') foreign = true // Never surface content on explicit delivery denial.
    if (frame?.type === 'completed' && (frame.requestId !== requestId ||
        (frame.whole && (frame.whole.requestId !== requestId || frame.whole.mode !== mode)))) foreign = true
    if (broken || terminal || foreign) { broken = true; return }
    if (frame?.type === 'completed') {
      const fields = ['type', 'requestId', 'whole', 'chargedChars', 'freeRetry', 'nearUnchanged', 'lengthRatio']
      if (ack) fields.push('delivery')
      if ((!wholeMode && 'whole' in frame) || Object.keys(frame).some(key => !fields.includes(key)) ||
          ['freeRetry', 'nearUnchanged'].some(key => key in frame && typeof frame[key] !== 'boolean') ||
          ('lengthRatio' in frame && (!Number.isFinite(frame.lengthRatio) || frame.lengthRatio < 0))) broken = true
      terminal = frame
      return
    }
    if (frame?.type !== 'delta' || typeof frame.text !== 'string' || !frame.text || (wholeMode ? frame.wholeSeq !== frameCount : 'wholeSeq' in frame) ||
        Object.keys(frame).some(key => !['type', 'text', 'wholeSeq'].includes(key))) {
      broken = true
      return
    }
    output += frame.text
    frameCount++
  }
  try {
    for (;;) {
      const { value, done } = await reader.read()
      buffer += decoder.decode(value, { stream: !done })
      const events = buffer.split(/\r?\n\r?\n/)
      buffer = events.pop()
      for (const event of events) {
        const lines = event.split(/\r?\n/).filter(line => line.startsWith('data:'))
        if (lines.length) consume(lines.map(line => line.slice(5)).join('\n'))
      }
      if (done) break
    }
  } catch {
    broken = true
  } finally {
    await reader.cancel().catch(() => {})
  }
  const whole = terminal?.whole
  // Unverified bytes must never enter the command history, even as a comparison.
  const incomplete = { state: 'incomplete', comparison: '', chargedChars: null }
  if (signal?.aborted || broken || buffer.trim() || !terminal) return incomplete
  const delivery = ack ? deliveryOf(terminal, output, requestId) : undefined
  if (ack && !delivery) return incomplete
  const chargedChars = delivery?.status === 'free' ? 0 : null
  if (!wholeMode) return { state: 'complete', text: output, delivery, chargedChars,
    freeRetry: terminal.freeRetry === true, nearUnchanged: terminal.nearUnchanged === true }
  if (!whole || terminal.chargedChars !== (whole.chargedChars ?? undefined)) return incomplete
  const result = await WXWholeVerify({ original, output, whole, mode, requestId, frameCount })
  if (signal?.aborted || !result.receiptValid) return incomplete
  const paid = { chargedChars: whole.chargedChars, chargeReason: whole.chargeReason }
  if (result.state !== 'complete') return { state: 'review', comparison: output, ...paid }
  return { state: 'complete', text: result.text, ...paid, ...(ack ? { delivery, chargedChars } : {}) }
}
