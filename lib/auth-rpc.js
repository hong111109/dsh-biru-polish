import { trustedDevices } from './devices.js'
import { ApiError } from './api.js'

const endpoint = 'biru-auth/submit'
const signIn = new Set(['register', 'email', 'password'])
const accountActions = new Set(['consents', 'consent', 'usage', 'pay-status', 'pay', 'pay-qr', 'poll'])

async function readEnvelope(request) {
  const reader = request.body?.getReader()
  if (!reader) return null
  const decoder = new TextDecoder()
  let text = ''
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > 8192) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
  }
  return JSON.parse(text + decoder.decode())
}

/** An exact Connection route is owner-only and carries RPC outside the session log. */
export function registerAuthRpc(ctx, { api, accounts, deliveries, previews, files, ensureDevice, accountStatus, handleAccount, orders }) {
  const devices = trustedDevices(api, accounts)
  async function submit(input, signal) {
    const { action, body } = input ?? {}
    const payload = body ?? {}
    if (typeof action !== 'string' || typeof payload !== 'object' || Array.isArray(payload)) {
      return { ok: false, error: { code: 'invalid_request', message: '请检查表单后重试。', details: {} } }
    }
    try {
      if (action === 'policy') return { ok: true, value: await api.authPolicy(signal) }
      if (action === 'status') return { ok: true, value: await accountStatus() }
      const generation = accounts.generation()
      function guard() {
        if (accounts.generation() !== generation || (payload.generation != null && payload.generation !== generation)) {
          throw new ApiError(409, 'account_changed', '账号已切换，请刷新。')
        }
      }
      function checked(value) {
        guard()
        return { ok: true, value: { ...value, generation } }
      }
      if (action === 'draft-file') {
        guard()
        const result = files.approve(payload, generation)
        if (!result) throw new ApiError(409, 'expired', '文件确认已过期，请从「润」重新选择。')
        return checked(result)
      }
      if (action === 'preview') {
        guard()
        const live = previews.get(payload.requestId)
        if (!live || live.generation !== generation || live.mode !== payload.mode ||
            live.messageId !== payload.messageId || live.sessionId !== payload.sessionId) return checked({})
        const { stage, waiting, percent, dryChars, text } = live
        return checked({ stage, waiting, percent, dryChars, text })
      }
      if (action === 'ack') {
        guard()
        if (payload.generation !== generation || Object.keys(payload).length !== 5 ||
            !['sessionId', 'messageId', 'mode', 'requestId'].every(key => typeof payload[key] === 'string' && payload[key])) {
          throw new ApiError(400, 'invalid_request', '无法识别这份成稿。')
        }
        return checked(await deliveries.ack(payload, signal))
      }
      if (action === 'device-replace' || action === 'device-cancel') {
        return { ok: true, value: await devices.resolve(payload, action === 'device-cancel', signal) }
      }
      if (['devices', 'device-revoke', 'device-code'].includes(action)) {
        return { ok: true, value: await devices.manage(action, payload, guard, signal) }
      }
      if (action === 'logout') {
        guard()
        devices.forget()
        return { ok: true, value: await accounts.logout() }
      }
      if (action === 'history' || action === 'settlement' || action === 'orders') {
        guard()
        const token = await accounts.accessToken()
        guard()
        if (action === 'orders') return checked(await orders(token))
        const { days, cursor, requestId } = payload
        if (action === 'history') {
          if (![1, 7, 30].includes(days) || (cursor != null && (typeof cursor !== 'string' || !cursor || cursor.length > 4000))) {
            throw new ApiError(400, 'invalid_request', '请重新选择查询范围。')
          }
          const value = await api.history(token, days, cursor, signal)
          if (value?.timezone !== 'Asia/Shanghai' || !value.totals || !Array.isArray(value.recent) || !Array.isArray(value.daily)) {
            throw new ApiError(502, 'history_unavailable', '暂时无法查询按日结算记录。')
          }
          // Project only calendar and display fields. Never forward a receipt or draft.
          const summary = ({ articles, charged_chars }) => ({ articles, charged_chars })
          const { timezone, asOf, nextCursor } = value
          return checked({ timezone, days: value.days, asOf, nextCursor, totals: summary(value.totals),
            daily: value.daily.map(row => ({ date: row.date, ...summary(row) })),
            recent: value.recent.map(({ recordId, at, entrySource, operation, duration_ms, charged_chars, chargeReason, outcome }) =>
              ({ recordId, at, entrySource, operation, duration_ms, charged_chars, chargeReason, outcome })) })
        }
        if (typeof requestId !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(requestId)) {
          throw new ApiError(400, 'invalid_request', '无法识别本次请求。')
        }
        let value
        try {
          value = await api.settlement(token, requestId, signal)
        } catch (error) {
          guard()
          if (error instanceof ApiError && error.status === 401) {
            await accounts.clearIfAccess(token)
            throw new ApiError(401, 'login_required', '请重新登录原账号。')
          }
          throw error
        }
        // The account-scoped GET returns only status while pending. Reject mixed receipts.
        const pending = value?.status === 'pending' && Object.keys(value).length === 1
        const settled = value?.status === 'settled' && Object.keys(value).length === 4 &&
          Number.isSafeInteger(value.chargedChars) && value.chargedChars >= 0 && (value.recordId === 'polish:' + requestId || /^api:\d+$/u.test(value.recordId)) &&
          [null, 'charged', 'free_retry', 'near_unchanged', 'cancelled', 'failed', 'released'].includes(value.chargeReason)
        if (!pending && !settled) throw new ApiError(502, 'bad_payload', '暂时无法确认结算。')
        return checked(value)
      }
      if (action === 'account' && accountActions.has(payload.verb)) {
        const argument = payload.argument ?? ''
        if (typeof argument !== 'string' || !/^[\w-]{0,64}$/u.test(argument)) {
          throw new ApiError(400, 'invalid_request', '账号操作参数有误。')
        }
        guard()
        return checked(await handleAccount({ rawInput: `${payload.verb} ${argument}` }))
      }
      if (action === 'email-code') {
        if (typeof payload.email !== 'string' || !['signup', 'login', undefined].includes(payload.purpose)) {
          throw new ApiError(400, 'invalid_request', '请检查邮箱后重试。')
        }
        return { ok: true, value: await api.sendCode(payload.email, payload.purpose, signal) }
      }
      if (action === 'signup-email-check' || (action === 'sms' && payload.purpose === 'signup')) {
        const sms = action === 'sms'
        if (Object.keys(payload).length !== (sms ? 4 : 2) || typeof payload.email !== 'string' || !payload.email.trim() ||
            typeof payload.emailCode !== 'string' || !/^[0-9]{6}$/u.test(payload.emailCode) ||
            (sms && (typeof payload.phone !== 'string' || !payload.phone))) {
          throw new ApiError(400, 'invalid_request', '请先验证注册邮箱。')
        }
        guard()
        const value = await api.unifiedAuth(action, payload, undefined, signal)
        guard()
        if (!sms && (value?.ok !== true || Object.keys(value).length !== 1)) {
          throw new ApiError(502, 'bad_payload', '无法确认邮箱验证结果，请重试。')
        }
        return { ok: true, value }
      }
      if (signIn.has(action) || action === 'link' || action === 'legacy-email') {
        devices.forget()
        const intent = accounts.startSignIn()
        if (await accounts.read()) {
          await accounts.accessToken()
          throw new ApiError(409, 'account_changed', '已有登录会话，请先退出当前账号再切换。')
        }
        guard()
        const device = await ensureDevice(ctx)
        const session = action === 'link'
          ? await api.exchangeLinkCode(payload.code, device, signal, payload.trusted === true ? payload.remember === true : undefined)
          : action === 'legacy-email'
            ? await api.verify(payload.email, payload.code, device, signal)
            : await api.unifiedAuth(action, { ...payload, device }, undefined, signal)
        return { ok: true, value: await devices.finish(session, payload.remember === true, intent, generation, signal,
          action === 'email' || action === 'password') }
      }
      if (action === 'phone-code' || action === 'phone-verify') {
        guard()
        const token = await accounts.accessToken()
        guard()
        const result = action === 'phone-code'
          ? await api.sendPhoneCode(token, payload.phone)
          : await api.verifyPhoneCode(token, payload.phone, payload.code, await ensureDevice(ctx))
        guard()
        return { ok: true, value: result }
      }
      if (action === 'sms' || action === 'recover' || action === 'change') {
        const requiresSession = action === 'change' || (action === 'sms' && payload.purpose === 'change')
        if (requiresSession) guard()
        const token = requiresSession ? await accounts.accessToken() : undefined
        if (requiresSession) guard()
        const fields = { ...payload }
        delete fields.generation
        const value = await api.unifiedAuth(action, fields, token, signal)
        if (requiresSession) guard()
        if (action !== 'sms') devices.forget()
        return { ok: true, value }
      }
      return { ok: false, error: { code: 'invalid_request', message: '不支持此账号操作。', details: {} } }
    } catch (failure) {
      // accessToken() can also fail before the GET, when the refresh session expired.
      if (action === 'settlement' && failure?.code === 'login_required') {
        return { ok: false, error: { code: 'login_required', message: '请重新登录原账号。', details: {} } }
      }
      const apiFailure = failure instanceof ApiError
      return { ok: false, error: {
        code: apiFailure ? failure.code : 'auth_unavailable',
        message: apiFailure ? failure.message : '账号操作未完成，请稍后重试。',
        details: apiFailure && failure.retryAfterSeconds ? { retryAfterSeconds: failure.retryAfterSeconds } : {},
      } }
    }
  }

  return ctx.connection.fetch.register({
    path: '/api/' + endpoint,
    methods: ['POST'],
    requestBody: 'streaming',
    async fetch(request) {
      const noStore = { 'cache-control': 'no-store' }
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return new Response(null, { status: 415, headers: noStore })
      }
      let message
      try { message = await readEnvelope(request) } catch { message = null }
      if (message?.type !== 'client-request' || message.method !== endpoint ||
          typeof message.rpcId !== 'string' || message.rpcId.length > 100) {
        return new Response(null, { status: 400, headers: noStore })
      }
      const result = await submit(message.payload, request.signal)
      return Response.json({ type: 'server-response', rpcId: message.rpcId, result }, { headers: noStore })
    },
  })
}
