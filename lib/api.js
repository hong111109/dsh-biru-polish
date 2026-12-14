import { deliveryOf } from './delivery.js'

/**
 * 笔润服务客户端（Host 半场）。
 *
 * 每个请求都必须带 `X-Wenxiu-Client: web`，否则会被当成过旧桌面端直接拒。
 *
 * 纪律：正文与成稿只在内存流转，不写日志、不进错误体；错误只带 code / requestId。
 */

/** 服务端要求：网页入口标识。缺了它连 401 都拿不到，直接 426。 */
const CLIENT_HEADER = 'X-Wenxiu-Client'
const CLIENT_VALUE = 'web'

/**
 * 一次服务端失败。
 * @property {number} status HTTP 状态码（网络失败为 0）
 * @property {string} code 服务端稳定错误码，或本端定义的传输码
 * @property {string} message 可直接展示的中文文案
 */
export class ApiError extends Error {
  constructor(status, code, message, retryAfterSeconds) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.retryAfterSeconds = retryAfterSeconds
  }
}

const NETWORK_MESSAGE = '网络连接失败，请检查网络后重试。'
const TIMEOUT_MESSAGE = '请求超时，请重试。'

/**
 * 读服务端错误体。两种形状都出现过：
 * 笔润统一错误 `{error:{code,message}, requestId, retryAfter}`，
 * OpenAI 兼容 `{error:{code,message,type}}`。
 * @param {Response} response - 非 2xx 响应
 * @returns {Promise<{code: string, message: string, retryAfterSeconds?: number}>} 归一后的错误
 */
async function readFault(response) {
  let body
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  const raw = body && typeof body === 'object' ? body.error : undefined
  const code = raw && typeof raw.code === 'string' && raw.code.length > 0 ? raw.code : 'http_' + response.status
  const message = raw && typeof raw.message === 'string' && raw.message.trim().length > 0
    ? raw.message
    : '服务暂时不可用（HTTP ' + response.status + '），请稍后重试。'
  const retryAfterSeconds = [body?.retryAfter, Number(response.headers.get('retry-after'))]
    .find(seconds => Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400)
  return { code, message, retryAfterSeconds }
}

/**
 * 把 fetch 抛出的异常归一成 ApiError，超时与断网分开报。
 * @param {unknown} failure - fetch 抛出的值
 * @param {AbortSignal} [signal] - 调用方信号，用于区分主动取消
 * @returns {ApiError} 归一后的错误
 */
function transportFault(failure, signal) {
  if (signal && signal.aborted) return new ApiError(0, 'cancelled', '已取消。')
  if (failure && typeof failure === 'object' && failure.name === 'TimeoutError') {
    return new ApiError(0, 'timeout', TIMEOUT_MESSAGE)
  }
  return new ApiError(0, 'network', NETWORK_MESSAGE)
}

/**
 * 创建笔润服务客户端。
 * @param {object} options - 配置
 * @param {string} options.baseUrl - 服务根地址，不含 /v1
 * @param {number} [options.timeoutMs] - 单次请求上限
 * @returns {object} 客户端方法集
 */
export function createBiruClient({ baseUrl, timeoutMs = 300000 }) {
  const root = String(baseUrl).replace(/\/+$/u, '')

  /**
   * 发一个 JSON 请求。
   * @param {string} path - 以 / 开头的路径
   * @param {object} [options] - 方法与载荷
   * @returns {Promise<any>} 解析后的 JSON
   */
  async function request(path, options = {}) {
    const { method = 'GET', token, body, signal } = options
    const headers = { [CLIENT_HEADER]: CLIENT_VALUE, accept: 'application/json' }
    if (options.login) headers['X-Biru-Devices'] = 'groups-v1'
    if (options.operation) headers['X-Biru-Operation'] = options.operation
    if (token) headers.authorization = 'Bearer ' + token
    if (body !== undefined) headers['content-type'] = 'application/json'
    const timeout = AbortSignal.timeout(Math.min(timeoutMs, options.timeoutMs ?? timeoutMs))
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    let response
    try {
      response = await fetch(root + path, {
        method,
        redirect: options.ack || options.login || options.deviceRequest ? 'error' : 'follow',
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: combined,
      })
    } catch (failure) {
      throw transportFault(failure, signal)
    }
    if (!response.ok) {
      const fault = await readFault(response)
      throw new ApiError(response.status, fault.code, fault.message, fault.retryAfterSeconds)
    }
    if (options.ack && response.status !== 200) throw new ApiError(response.status, 'bad_payload', '未能确认结算。')
    try {
      const value = await response.json()
      if (options.login || options.deviceRequest) {
        const choice = options.login && response.status === 202 && value?.status === 'choose'
        if (!choice && (response.status !== 200 || value?.status === 'choose')) throw new Error()
      }
      return value
    } catch {
      throw new ApiError(response.status, 'bad_payload', '服务返回了无法识别的内容，请稍后重试。')
    }
  }

  /**
   * 请求邮箱验证码。
   * @param {string} email - 邮箱
   * @returns {Promise<{expiresInSeconds: number, retryAfterSeconds: number}>} 有效期
   */
  function sendCode(email, purpose, signal) {
    return request('/v1/auth/email/code', { method: 'POST', body: { email, purpose }, signal })
  }

  async function authPolicy(signal) {
    try {
      const policy = await request('/v1/auth/policy', { signal, timeoutMs: 8000 })
      if (typeof policy?.unified !== 'boolean') throw new ApiError(0, 'bad_payload', '无法确认当前登录方式，请重试。')
      return policy
    } catch (failure) {
      if (failure instanceof ApiError && failure.status === 404) return { unified: false }
      throw failure
    }
  }

  const authPaths = {
    'signup-email-check': '/v1/auth/signup/email/check',
    sms: '/v1/auth/sms/code',
    register: '/v1/auth/register',
    email: '/v1/auth/login/email',
    password: '/v1/auth/login/password',
    recover: '/v1/auth/password/recover',
    change: '/v1/auth/password/change',
  }

  function unifiedAuth(action, body, token, signal) {
    if (!Object.hasOwn(authPaths, action)) throw new TypeError('Unknown auth action')
    return request(authPaths[action], { method: 'POST', body, token, signal, login: action === 'email' || action === 'password' })
  }

  /**
   * 校验验证码并取得会话。
   * @param {object} input - 邮箱、验证码与设备登记
   * @returns {Promise<object>} sessionResponse（access/refresh/user/device）
   */
  function verify(email, code, device, signal) {
    return request('/v1/auth/email/verify', { method: 'POST', body: { email, code, device }, signal })
  }

  /**
   * TC-2 凭网页生成的一次性授权码兑换会话（免邮箱验证码）。
   * @param {string} code - 网页版生成的 8 位一次性码
   * @param {object} device - 本机设备登记（deviceId 必须 web- 前缀）
   * @returns {Promise<object>} sessionResponse（access/refresh/user/device）
   */
  function exchangeLinkCode(code, device, signal, remember) {
    return request('/v1/auth/link/exchange', { method: 'POST', body: { code, device, remember }, signal, deviceRequest: true })
  }

  /**
   * 用 refresh token 换新会话。
   * @param {string} refreshToken - 上一次下发的刷新令牌
   * @returns {Promise<object>} 新的 sessionResponse
   */
  function refresh(refreshToken) {
    return request('/v1/auth/refresh', { method: 'POST', body: { refreshToken } })
  }

  /**
   * 撤销当前服务端会话。
   */
  async function logout(accessToken) {
    await request('/v1/auth/logout', { method: 'POST', token: accessToken, body: {} })
  }

  /**
   * 读订阅状态。
   * @param {string} token - access token
   * @returns {Promise<object>} {status, ends_at, inputLimit}
   */
  function subscription(token, operation, signal) {
    return request('/v1/subscription', { token, operation, signal, timeoutMs: operation ? 8000 : undefined })
  }

  /**
   * 读额度与套餐批次。
   * @param {string} token - access token
   * @returns {Promise<object>} balanceResponse
   */
  function balance(token) {
    return request('/v1/balance', { token })
  }

  /**
   * 读按体裁的用量统计。
   * @param {string} token - access token
   * @param {7|30|90} days - 窗口天数
   * @returns {Promise<object>} {days, modes:{article,novel}}
   */
  function usage(token, days) {
    return request('/v1/usage/polish?days=' + encodeURIComponent(String(days)), { token })
  }

  /**
   * 读当前账号的协议同意状态（三份文档各一版，含是否已同意当前版）。
   * @param {string} token - access token
   * @returns {Promise<object>} {items:[{doc,version,accepted}]}
   */
  function consentsRequired(token) {
    return request('/v1/consents/required', { token })
  }

  /**
   * 提交协议同意。items 必须用服务端下发的版本号（客户端不得自带版本）。
   * @param {string} token - access token
   * @param {Array<{doc: string, version: string}>} items - 要同意的文档与版本
   * @returns {Promise<object>} {ok, accepted}
   */
  function submitConsents(token, items) {
    return request('/v1/consents', { method: 'POST', token, body: { items } })
  }

  /**
   * 读手机号绑定状态（TC-3：登录后先查这个，决定要不要弹绑定面）。
   * @param {string} token - access token
   * @returns {Promise<object>} {required, verified, mode:"off"|"grace"|"now"|"blocked", graceUntil}
   */
  function phoneStatus(token) {
    return request('/v1/account/phone?identity=1', { token, timeoutMs: 15000 })
  }

  /**
   * 给已登录账号发短信验证码（绑定用）。需会话；phone 必须是 +86 开头的 E.164。
   * @param {string} token - access token
   * @param {string} phone - E.164 手机号（如 +86138xxxx1234）
   * @returns {Promise<object>} {expiresInSeconds:300, retryAfterSeconds:60}
   */
  function sendPhoneCode(token, phone) {
    return request('/v1/auth/phone/code', { method: 'POST', token, body: { phone } })
  }

  /**
   * 验码并绑定手机号。device 同登录登记形状（web- 前缀的本机设备）。
   * @param {string} token - access token
   * @param {string} phone - E.164 手机号
   * @param {string} code - 6 位短信码
   * @param {object} device - 设备登记
   * @returns {Promise<object>} {ok:true}
   */
  function verifyPhoneCode(token, phone, code, device) {
    return request('/v1/auth/phone/verify', { method: 'POST', token, body: { phone, code, device } })
  }

  /**
   * 探测收款方式：{enabled:true}=支付宝通道，false=手动扫码通道。
   * 需会话；只读，不建单。
   * @param {string} token - access token
   * @returns {Promise<{enabled: boolean}>} 收款能力
   */
  function paymentStatus(token) {
    return request('/v1/payments/alipay/status', { token })
  }

  /**
   * 取人工收款码图片（PNG base64）。需会话；支付宝通道开启时服务端 409。
   * @param {string} token - access token
   * @returns {Promise<{pngBase64: string}>} 收款码
   */
  function manualQr(token) {
    return request('/v1/payments/manual/qr', { token })
  }

  /**
   * 创建（或复用）手动扫码订单。请求体只有 sku；返回订单对象
   * {id, code(6位备注码), sku, amountCents, createdAt, expiresAt, status}，状态 pending/opened/expired/cancelled。
   * @param {string} token - access token
   * @param {string} sku - 商品 SKU
   * @returns {Promise<object>} 订单
   */
  function createManualOrder(token, sku) {
    return request('/v1/orders', { method: 'POST', token, body: { sku } })
  }

  /**
   * 创建（或复用）支付宝订单并取已签名收银台地址。
   * @param {string} token - access token
   * @param {string} sku - 商品 SKU
   * @returns {Promise<{order: object, payUrl: string}>} 订单与付款地址
   */
  function createAlipayOrder(token, sku) {
    return request('/v1/orders/alipay', { method: 'POST', token, body: { sku } })
  }

  /**
   * 读我的订单列表（带履约明细）：终态 opened 时带 fulfillment{startsAt, expiresAt, quotaChars}。
   * @param {string} token - access token
   * @returns {Promise<{orders: Array<object>}>} 订单列表
   */
  function listOrders(token) {
    return request('/v1/orders?details=fulfillment', { token })
  }

  function history(token, days, cursor, signal) {
    const query = new URLSearchParams({ days: String(days), window: 'calendar', limit: '50' })
    if (cursor) query.set('cursor', cursor)
    return request('/v1/usage/history?' + query, { token, signal, timeoutMs: 15000 })
  }

  function ack(token, body, signal) {
    return request('/v1/polish/ack', { method: 'POST', token, body, signal, ack: true, timeoutMs: 15000 })
  }

  function settlement(token, requestId, signal) {
    return request('/v1/usage/settlement?requestId=' + encodeURIComponent(requestId), { token, signal, timeoutMs: 15000 })
  }

  // Same request and SSE boundaries as the web editor. Never retry a POST.
  async function polish({ token, mode, text, signal, onId, onProgress }) {
    const model = 'wenxiu-' + mode
    const timeout = AbortSignal.timeout(timeoutMs)
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout
    const invalid = () => new ApiError(200, 'incomplete', '未收到完整成稿。')
    let reader
    try {
      const response = await fetch(root + '/v1/chat/completions', {
        method: 'POST', redirect: 'error', signal: combined,
        headers: { [CLIENT_HEADER]: CLIENT_VALUE, authorization: 'Bearer ' + token,
          'content-type': 'application/json', accept: 'text/event-stream', 'X-Biru-Delivery': 'ack-v1' },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: text }], stream: true }),
      })
      const requestId = response.headers.get('x-wenxiu-request-id')?.trim()
      const valid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u.test(requestId)
      if (valid) onId?.(requestId)
      if (!response.ok) {
        const fault = await readFault(response)
        throw new ApiError(response.status, fault.code, fault.message, fault.retryAfterSeconds)
      }
      reader = response.body?.getReader()
      const ack = response.headers.get('x-biru-delivery')
      if (!reader || !valid || (ack && ack !== 'ack-v1')) throw invalid()
      const id = 'chatcmpl-' + requestId.replaceAll('-', '').slice(0, 24)
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let buffer = '', output = '', stop, done = false
      function append(block) {
        for (const line of block.split(/\r?\n/u)) {
          const meta = /^: wx-(queue|progress) (.+)$/u.exec(line)
          if (meta) {
            const { waiting, percent } = JSON.parse(meta[2])
            if (Number.isSafeInteger(waiting) && waiting >= 0) onProgress?.({ waiting })
            if (Number.isFinite(percent) && percent >= 0 && percent <= 100) onProgress?.({ percent: Math.floor(percent), waiting: 0 })
          }
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (done) throw invalid()
          if (data === '[DONE]' && stop) { done = true; continue }
          const frame = JSON.parse(data)
          const choice = frame?.choices?.[0]
          if (stop || frame?.error || frame?.id !== id || frame.model !== model || frame.choices?.length !== 1 || choice?.index !== 0) throw invalid()
          if (choice.finish_reason === 'stop') {
            if (choice.delta?.content || (!!ack !== ('delivery' in frame))) throw invalid()
            stop = frame
          } else {
            if (choice.finish_reason !== null || typeof choice.delta?.content !== 'string' || 'delivery' in frame) throw invalid()
            output += choice.delta.content
            onProgress?.({ text: output, waiting: 0 })
          }
        }
      }
      for (;;) {
        const chunk = await reader.read()
        buffer += decoder.decode(chunk.value, { stream: !chunk.done })
        const blocks = buffer.split(/\r?\n\r?\n/u)
        buffer = blocks.pop()
        blocks.forEach(append)
        if (chunk.done) break
      }
      if (buffer.trim() || !done || !output.trim() || /[\uD800-\uDFFF]/u.test(output)) throw invalid()
      const delivery = ack ? deliveryOf(stop, output, requestId) : undefined
      if (ack && !delivery) throw invalid()
      const result = { text: output, delivery, chargedChars: null }
      if (delivery?.status !== 'pending' && !combined.aborted) {
        // A failed read must not discard a completed manuscript or trigger resubmission.
        const bill = await settlement(token, requestId, AbortSignal.any([combined, AbortSignal.timeout(3000)])).catch(() => null)
        if (bill?.status === 'settled' && /^api:\d+$/u.test(bill.recordId) && Number.isSafeInteger(bill.chargedChars) && bill.chargedChars >= 0) {
          result.recordId = bill.recordId
          result.chargedChars = bill.chargedChars
          result.chargeReason = bill.chargeReason
        }
      }
      return result
    } catch (failure) {
      if (failure instanceof ApiError) throw failure
      if (reader && !combined.aborted) throw invalid()
      throw transportFault(failure, signal)
    } finally {
      await reader?.cancel().catch(() => {})
      reader?.releaseLock()
    }
  }

  function devices(token, signal) {
    return request('/v1/trusted-devices', { token, signal, deviceRequest: true })
  }

  function resolveDevice(body, signal) {
    return request('/v1/trusted-devices/resolve', { method: 'POST', body, signal, deviceRequest: true })
  }

  function revokeDevice(token, body, signal) {
    return request('/v1/trusted-devices/revoke', { method: 'POST', token, body, signal, deviceRequest: true })
  }

  function linkCode(token, signal) {
    return request('/v1/auth/link/code', { method: 'POST', token, signal, deviceRequest: true })
  }

  return { devices, resolveDevice, revokeDevice, linkCode, sendCode, authPolicy, unifiedAuth, verify, exchangeLinkCode, refresh, logout, subscription, balance, usage, consentsRequired, submitConsents, phoneStatus, sendPhoneCode, verifyPhoneCode, paymentStatus, manualQr, createManualOrder, createAlipayOrder, listOrders, history, settlement, ack, polish }
}
