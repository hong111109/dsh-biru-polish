/**
 * 笔润 × DSH 插件 —— Host 半场。
 *
 * 只做四件事：
 *   1. 注册两条人工命令（biru-polish / biru-account），客户端按钮通过
 *      ctx.remote.commands.execute 调用它们；
 *   3. 付费档：带会话令牌走 https://www.biruistudio.cn 的润色管线（SSE）；
 *   4. 账号：邮箱验证码登录、令牌存系统凭据库、单飞刷新。
 *
 * 不写含正文的日志：错误只带 code 与 requestId。
 */

import os from 'node:os'
import { draftFiles } from './lib/files.js'
import { manuscriptTask } from './lib/range.js'
import { createHash, randomUUID } from 'node:crypto'
import { ApiError, createBiruClient } from './lib/api.js'
import { createDeliveries } from './lib/delivery.js'
import { registerAuthRpc } from './lib/auth-rpc.js'
import { assembleOutput, charCount, cleanOutput, splitTitle, stripDividerLines } from './lib/compose.js'
import { loadPrompt, promptAvailability } from './lib/prompts.js'

export const name = 'biru-polish'
export const inject = ['commands', 'credentials', 'llm', 'connection']

/**
 * 凭据记录键：与 `credentialKey('biru-polish', '<id>')` 的产物逐字一致。
 * 不 import 那个包，是因为本地目录安装的 bundle 解析不到 dsh 安装目录里的包；
 * 记录键在运行时就是一个字符串，本地凭据库按字符串存取。
 */
const SESSION_KEY = 'biru-polish/session'
const DEVICE_KEY = 'biru-polish/device'
const STATS_KEY = 'biru-polish/stats'

/** 六种模式。tier: free=会话模型；polish=直接润色；plus=先提示词再润色。 */
const MODES = {
  'free-article': { tier: 'free', kind: 'article' },
  'free-novel': { tier: 'free', kind: 'novel' },
  'polish-article': { tier: 'polish', kind: 'article' },
  'polish-novel': { tier: 'polish', kind: 'novel' },
  'plus-article': { tier: 'plus', kind: 'article' },
  'plus-novel': { tier: 'plus', kind: 'novel' },
}

/** 免费档最短正文：太短的东西没有整理价值，也容易被模型当成指令。 */
const MIN_CHARS = 20

/**
 * 真正的价格以服务端建单返回的 amountCents 为准，停售档服务端会拒单。
 */
const PLANS = [
  { sku: 'monthly_trial', group: 'monthly', name: '体验月卡', cents: 1000, chars: 50000, validity: '1 个月' },
  { sku: 'monthly_light_120k', group: 'monthly', name: '轻享月卡', cents: 2000, chars: 120000, validity: '1 个月' },
  { sku: 'monthly_plus_200k', group: 'monthly', name: '进阶月卡', cents: 3000, chars: 200000, validity: '1 个月' },
  { sku: 'monthly_main', group: 'monthly', name: '主力月卡', cents: 5000, chars: 400000, validity: '1 个月' },
  { sku: 'monthly_premium', group: 'monthly', name: '尊享月卡', cents: 10000, chars: 1000000, validity: '1 个月' },
  { sku: 'pack_6m', group: 'wordpacks', name: '600 万字包', cents: 59900, chars: 6000000, validity: '180 天' },
  { sku: 'pack_9m', group: 'wordpacks', name: '900 万字包', cents: 79900, chars: 9000000, validity: '180 天' },
  { sku: 'pack_25m', group: 'wordpacks', name: '2500 万字包', cents: 198000, chars: 25000000, validity: '180 天' },
  { sku: 'addon_10k', group: 'addons', name: '加油包·小', cents: 500, chars: 25000, validity: '随月卡有效期' },
  { sku: 'addon_22k', group: 'addons', name: '加油包·大', cents: 1000, chars: 50000, validity: '随月卡有效期' },
]

/** 订单备注码形状（契约 paymentOrderSchema 的 code 约束）。 */
const ORDER_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/u

/**
 * 校验一笔订单能不能付款：id、6 位备注码、SKU 与所选一致、金额为正、到期时间可解析。
 * 任一不符就不展示收款码（与网页版 orderShapeOk 同口径）。
 * @param {unknown} order - 服务端返回的订单
 * @param {string} sku - 所选 SKU
 * @returns {boolean} 是否可信
 */
function validOrder(order, sku) {
  return !!order && typeof order === 'object'
    && typeof order.id === 'string' && order.id.length > 0
    && ORDER_CODE_RE.test(String(order.code ?? ''))
    && order.sku === sku
    && Number.isInteger(order.amountCents) && order.amountCents > 0
    && typeof order.expiresAt === 'string' && Number.isFinite(Date.parse(order.expiresAt))
}

/**
 * 把订单收拢成只带展示字段的形状（履约信息只留校验过的三项）。
 * @param {object} order - 服务端订单
 * @returns {object} 展示用订单
 */
function presentOrder(order) {
  const f = order.fulfillment
  const fulfillment = f && Number.isInteger(f.quotaChars) && f.quotaChars > 0
    && typeof f.expiresAt === 'string' && Number.isFinite(Date.parse(f.expiresAt))
    && typeof f.startsAt === 'string' && Number.isFinite(Date.parse(f.startsAt))
    ? { startsAt: f.startsAt, expiresAt: f.expiresAt, quotaChars: f.quotaChars }
    : null
  return {
    id: String(order.id),
    code: order.code,
    sku: order.sku,
    amountCents: order.amountCents,
    createdAt: order.createdAt ?? null,
    expiresAt: order.expiresAt ?? null,
    status: order.status,
    fulfillment,
  }
}

/**
 * 档位可买门禁（与网页版 canPick 同口径）：月卡距当前周期到期不足 7 天才可续费；
 * 加油包必须当前有有效月卡。余额读不到时返回 null（放行，服务端仍会 403 拒绝）。
 * @param {object} plan - 档位
 * @param {object|null} balance - /v1/balance 结果（subscriptionEndsAt 是当前月卡到期）
 * @returns {string|null} 不可买时的中文说明；可买返回 null
 */
function planGate(plan, balance) {
  if (!balance) return null
  const addonEnd = typeof balance.subscriptionEndsAt === 'string' ? Date.parse(balance.subscriptionEndsAt) || 0 : 0
  if (plan.group === 'monthly' && addonEnd - Date.now() > 604800000) {
    const dateText = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'long', day: 'numeric' }).format(new Date(addonEnd))
    return '当前月卡 ' + dateText + '到期，到期前 7 天可续费。'
  }
  if (plan.sku.startsWith('addon_') && !(addonEnd > Date.now())) {
    return '加油包要配合月卡使用。先开通月卡，再买加油包。'
  }
  return null
}

/**
 * 一次可预期的失败：带稳定 code 与给用户看的中文文案。
 */
class BiruError extends Error {
  /**
   * @param {string} code - 稳定错误码
   * @param {string} message - 可直接展示的文案
   * @param {string} [action] - 客户端可执行的动作：login / subscribe / topup / account / retry
   */
  constructor(code, message, action) {
    super(message)
    this.name = 'BiruError'
    this.code = code
    this.action = action
  }
}

/**
 * 读一条凭据记录里的 JSON。
 * @param {object} ctx - 插件上下文
 * @param {string} key - 凭据记录键
 * @returns {Promise<any|null>} payload 或 null
 */
async function readRecord(ctx, key) {
  try {
    const record = await ctx.credentials.readRecord(key)
    if (!record || record.kind !== 'grant') return null
    return record.payload ?? null
  } catch {
    return null
  }
}

/**
 * 整条覆盖写一条凭据记录。
 * @param {object} ctx - 插件上下文
 * @param {string} key - 凭据记录键
 * @param {unknown} payload - 要保存的 JSON
 * @returns {Promise<void>} 完成
 */
async function writeRecord(ctx, key, payload) {
  await ctx.credentials.modifyRecord(key, async () => ({ kind: 'grant', payload }))
}

/**
 * 删掉一条凭据记录。
 * @param {object} ctx - 插件上下文
 * @param {string} key - 凭据记录键
 * @returns {Promise<void>} 完成
 */
async function deleteRecord(ctx, key) {
  await ctx.credentials.deleteRecord(key)
}

/**
 * 邮箱打码：只留首尾，用于界面与日志。
 * @param {string} email - 邮箱
 * @returns {string} 打码后的邮箱
 */
function maskEmail(email) {
  const value = String(email ?? '')
  const at = value.indexOf('@')
  if (at <= 0) return value
  const head = value.slice(0, at)
  const tail = value.slice(at)
  const keep = head.length <= 2 ? head.slice(0, 1) : head.slice(0, 1) + '***'
  return keep + tail
}

/**
 * 本机设备登记：deviceId 必须以 web- 开头，服务端据此把插件算作网页入口
 * （不占桌面 2 台设备，也不会把用户自己的桌面端挤下线）。
 * @param {object} ctx - 插件上下文
 * @returns {Promise<{deviceId: string, displayName: string, platform: string}>} 设备登记
 */
async function ensureDevice(ctx) {
  const stored = await readRecord(ctx, DEVICE_KEY)
  if (stored && typeof stored.deviceId === 'string' && stored.deviceId.startsWith('web-dsh-')) {
    return { deviceId: stored.deviceId, displayName: stored.displayName, platform: stored.platform }
  }
  const platform = process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : '其他'
  const host = String(os.hostname() ?? '').replace(/[^\w.-]/gu, '') || '本机'
  const device = {
    deviceId: 'web-dsh-' + randomUUID(),
    displayName: Array.from('笔润 DSH 插件 · ' + host).slice(0, 60).join(''),
    platform,
  }
  await writeRecord(ctx, DEVICE_KEY, device)
  return device
}

/**
 * 读会话并把一份过期时间换成可判断的毫秒数。
 * @param {object} ctx - 插件上下文
 * @returns {Promise<{accessToken: string, accessExpiresAt: string, refreshToken: string, refreshExpiresAt: string, email: string}|null>} 会话
 */
async function readSession(ctx) {
  const stored = await readRecord(ctx, SESSION_KEY)
  if (!stored || typeof stored.accessToken !== 'string' || typeof stored.refreshToken !== 'string') return null
  return stored
}

/**
 * 判断 access token 是否还够用（留 60 秒余量）。
 * @param {{accessExpiresAt?: string}} session - 会话
 * @returns {boolean} 是否新鲜
 */
function isFresh(session) {
  const at = Date.parse(String(session.accessExpiresAt ?? ''))
  return Number.isFinite(at) && at - Date.now() > 60_000
}

/**
 * 账号与令牌管理：读、刷新（单飞）、写入、清理。
 * @param {object} deps - 依赖
 * @param {object} deps.ctx - 插件上下文
 * @param {ReturnType<typeof createBiruClient>} deps.api - 服务客户端
 * @returns {object} 账号操作
 */
function createAccounts({ ctx, api }) {
  let refreshing = null
  let memorySession = null
  let memoryOnly = false
  let sessionVersion = 0
  const instance = randomUUID()
  const generation = () => `${instance}:${sessionVersion}`
  let authIntent = 0
  let sessionWrite = Promise.resolve()

  function queueWrite(operation) {
    const next = sessionWrite.then(operation)
    sessionWrite = next.catch(() => {})
    return next
  }

  async function read() {
    await sessionWrite
    return memoryOnly ? memorySession : readSession(ctx)
  }

  /**
   * 保存一次登录结果。
   * @param {object} session - 服务端 sessionResponse
   * @returns {Promise<void>} 完成
   */
  async function store(session, remember) {
    const record = {
      accessToken: session.accessToken,
      accessExpiresAt: session.accessExpiresAt,
      refreshToken: session.refreshToken,
      refreshExpiresAt: session.refreshExpiresAt,
      email: session.user && typeof session.user.email === 'string' ? session.user.email : '',
      device: session.device,
    }
    if (remember) {
      await writeRecord(ctx, SESSION_KEY, record)
      memorySession = null
      memoryOnly = false
    } else {
      await deleteRecord(ctx, SESSION_KEY)
      memorySession = record
      memoryOnly = true
    }
  }

  function startSignIn() {
    return ++authIntent
  }

  async function save(session, remember, intent) {
    await queueWrite(async () => {
      if (intent !== authIntent) throw new BiruError('login_required', '这次登录已被新的账号操作取代。', 'login')
      sessionVersion += 1
      await store(session, remember)
    })
  }

  /**
   * 清掉本地登录态（设备登记保留，重登复用同一台）。
   * @returns {Promise<void>} 完成
   */
  async function clear() {
    authIntent += 1
    sessionVersion += 1
    await queueWrite(async () => {
      memorySession = null
      memoryOnly = true
      await deleteRecord(ctx, SESSION_KEY)
    })
  }

  /**
   * 拿到可用的 access token；过期就用 refresh 换，并发请求共用一次刷新。
   * @returns {Promise<string>} access token
   * @throws {BiruError} 未登录或刷新失败
   */
  async function accessToken() {
    const version = sessionVersion
    const session = await read()
    if (session === null || version !== sessionVersion) {
      throw new BiruError('login_required', '还没登录笔润账号，登录后就能润色。', 'login')
    }
    if (isFresh(session)) return session.accessToken
    if (refreshing === null || refreshing.version !== version) {
      const task = (async () => {
        try {
          const next = await api.refresh(session.refreshToken)
          await queueWrite(() => {
            if (version !== sessionVersion) throw new BiruError('login_required', '登录状态已改变，请重试。', 'login')
            return store(next, !memoryOnly)
          })
          return next.accessToken
        } catch (failure) {
          const code = failure instanceof ApiError ? failure.code : 'refresh_failed'
          if (['unauthorized', 'access_expired', 'refresh_expired', 'refresh_replayed', 'session_replaced', 'session_revoked'].includes(code)) {
            if (version === sessionVersion) await clear()
            throw new BiruError('login_required', '登录已过期，请重新登录。', 'login')
          }
          throw failure
        }
      })()
      refreshing = { version, task }
      const finish = () => { if (refreshing?.task === task) refreshing = null }
      void task.then(finish, finish)
    }
    return refreshing.task
  }

  /**
   * 读订阅与额度，供界面展示。
   * @param {string} token - access token
   * @returns {Promise<{subscription: object, balance: object}>} 账号快照
   */
  async function snapshot(token, operation, signal) {
    const reads = await Promise.allSettled([api.subscription(token, undefined, signal), api.balance(token)])
    for (const read of reads) {
      if (read.status === 'rejected' && read.reason instanceof ApiError && read.reason.status === 401) throw read.reason
    }
    const subscription = reads[0].value
    const balance = reads[1].value
    const balanceUnavailable = !Number.isSafeInteger(balance?.availableChars) || balance.availableChars < 0
    const subscriptionUnavailable = typeof subscription?.status !== 'string'
    if (operation && (subscriptionUnavailable || !subscription.status.trim())) {
      if (signal?.aborted) throw new BiruError('cancelled', '已取消。')
      throw new BiruError('probe_failed', '未能确认润色服务版本，原稿未发送。请稍后重试。', 'retry')
    }
    return { subscriptionUnavailable, balanceUnavailable,
      subscription: subscriptionUnavailable ? { status: 'unknown' } : subscription,
      balance: balanceUnavailable ? { availableChars: null } : balance }

  }

  async function logout() {
    authIntent += 1
    const version = sessionVersion
    let revoked = false
    try {
      await api.logout(await accessToken())
      revoked = true
    } catch (failure) {
      revoked = (failure instanceof BiruError && failure.code === 'login_required') ||
        (failure instanceof ApiError && ['unauthorized', 'session_replaced', 'session_revoked'].includes(failure.code))
    } finally {
      if (version === sessionVersion) await clear()
    }
    return { ok: true, revoked }
  }

  async function clearIfAccess(token) {
    const version = sessionVersion
    const current = await read()
    if (version === sessionVersion && current?.accessToken === token) await clear()
  }

  return { generation, read, startSignIn, isCurrentIntent: intent => intent === authIntent, clear, save, clearIfAccess, accessToken, snapshot, logout }
}

// Ordinary polish asks only for boundaries. Condensing shares that same model call.
async function prepareManuscript(ctx, agent, spec, text, signal, prompt, auto, onChunk, candidates) {
  const { kind } = spec
  // 正文只交给当前会话选定的服务商和模型，不能用全局默认值补齐缺失字段。
  const { provider, model } = agent.session.requestHeader()?.config ?? {}
  if (typeof provider !== 'string' || typeof model !== 'string' || !provider.trim() || !model.trim()) {
    throw new BiruError('no_route', '无法确认当前会话的模型，未发送稿件。请在会话中选好模型后重试。')
  }

  const task = auto ? manuscriptTask(text, kind, prompt, candidates) : null
  const { title, body } = splitTitle(text)
  const input = task?.input ?? stripDividerLines(body.trim().length > 0 ? body : text, kind)
  if (input.trim().length === 0) throw new BiruError('empty', '这条回复没有可以整理的正文。')

  let raw = ''
  let finish
  let usage
  for await (const chunk of ctx.llm.stream({
    provider,
    model,
    system: task?.system ?? prompt,
    messages: [{ role: 'user', content: [{ type: 'text', text: input }] }],
    sessionId: agent.session.id,
    signal,
  })) {
    if (chunk.type === 'text-delta') { raw += chunk.text; onChunk(auto ? raw.slice(raw.indexOf('\n') < 0 ? raw.length : raw.indexOf('\n') + 1) : raw) }
    else if (chunk.type === 'usage') usage = chunk.usage
    else if (chunk.type === 'finish') finish = chunk.reason
  }

  if (finish && finish.kind === 'aborted') throw new BiruError('cancelled', '已取消。')
  if (finish && finish.kind === 'max-tokens') {
    throw new BiruError('truncated', '模型输出被截断了，请把这段拆短一点再试。', 'retry')
  }
  if (finish?.kind === 'error' || ((auto || spec.tier === 'plus') && finish?.kind !== 'stop')) {
    throw new BiruError('model_failed', '模型未完整输出，请重试。', 'retry')
  }

  const result = task ? task.parse(raw) : { source: text, draft: raw }
  if (result && 'indices' in result) return result
  if (!result || charCount(result.source.trim()) < MIN_CHARS) {
    throw new BiruError('no_manuscript', raw.trim() === 'NONE' ? '未找到可润色的正文。请在原回复中选中正文再试。' : '无法确认正文范围。请在原回复中选中至少 20 字再试。')
  }
  const cleaned = prompt ? cleanOutput(result.draft) : result.source
  if (prompt && (charCount(cleaned.trim()) < MIN_CHARS || /^(?:NONE|BODY |\[\d+,\s*")/mu.test(cleaned))) {
    throw new BiruError('empty_output', '未得到有效的脱水稿，请选中正文再试。')
  }
  return {
    source: result.source,
    text: auto ? cleaned : assembleOutput(title, cleaned),
    provider,
    model,
    tokens: usage && Number.isFinite(usage.outputTokens) && Number.isFinite(usage.inputTokens)
      ? usage.inputTokens + usage.outputTokens
      : null,
  }
}

/**
 * 把任意失败折成给界面用的结构。
 * @param {unknown} failure - 抛出的值
 * @param {string} mode - 模式
 * @returns {object} 结果 JSON
 */
function failureOf(failure, mode) {
  if (failure instanceof BiruError) {
    return { v: 1, mode, status: 'error', code: failure.code, message: failure.message, action: failure.action ?? null }
  }
  if (failure instanceof ApiError) {
    const action = {
      subscription_required: 'subscribe',
      subscription_expired: 'subscribe',
      subscription_frozen: 'subscribe',
      quota_exhausted: 'topup',
      consent_required: 'account',
      phone_required: 'account',
      phone_already_bound: 'account',
      upgrade_required: 'account',
      busy: 'retry',
      cancelled: null,
      timeout: 'retry',
      network: 'retry',
      incomplete: 'retry',
    }[failure.code] ?? 'retry'
    if (failure.code === 'unauthorized' || failure.code === 'access_expired') {
      return { v: 1, mode, status: 'error', code: 'login_required', message: '登录已过期，请重新登录。', action: 'login' }
    }
    return { v: 1, mode, status: 'error', code: failure.code, message: failure.message, action }
  }
  const message = '出了点问题，请重试。'
  return { v: 1, mode, status: 'error', code: 'unknown', message, action: 'retry' }
}

/**
 * 插件入口。
 * @param {object} ctx - Host 上下文
 * @param {object} [config] - 行配置
 * @returns {void}
 */
export function apply(ctx, config = {}) {
  const baseUrl = typeof config.baseUrl === 'string' && config.baseUrl.length > 0
    ? config.baseUrl
    : 'https://www.biruistudio.cn'
  const freeCharsLimit = Number.isSafeInteger(config.freeCharsLimit) && config.freeCharsLimit > 0
    ? config.freeCharsLimit
    : 8000
  const api = createBiruClient({ baseUrl })
  const accounts = createAccounts({ ctx, api })
  const deliveries = createDeliveries(accounts, api)

  /** requestId → AbortController，取消命令按这个表打断在途请求。 */
  const running = new Map()
  const previews = new Map()
  const files = draftFiles(ctx)
  // 同一回复、模式仅保留最近一次确认。原文和余额不写入确认命令。
  const proposals = new Map()
  const segments = new Intl.Segmenter('zh-CN', { granularity: 'grapheme' })
  // 沿用服务端 countBillableText 的原文口径，仅作提醒。增强后的字数仍由服务端判定。
  function estimateChars(text) {
    let count = 0
    const normalized = text.replace(/\[A\d{1,3}\]/gu, '').replace(/\r\n?/gu, '\n').normalize('NFC')
    for (const { segment } of segments.segment(normalized)) if (!/^\p{White_Space}+$/u.test(segment)) count++
    return count
  }

  const enhancing = new Set()

  function sourceOf(session, id) {
    return session.deriveMessages().find(item => item.role === 'assistant' && item.id === id)
      ?.content.filter(block => block.type === 'text').map(block => block.text).join('\n')
  }

  /**
   * 免费次数统计（只记数字与时间，不记正文）。
   * @param {'article'|'novel'} kind - 体裁
   * @returns {Promise<void>} 完成
   */
  async function noteFree(kind) {
    const current = await readRecord(ctx, STATS_KEY)
    const stats = current && typeof current === 'object' ? current : {}
    const free = stats.free && typeof stats.free === 'object' ? stats.free : { article: 0, novel: 0 }
    free[kind] = Number.isFinite(free[kind]) ? free[kind] + 1 : 1
    await writeRecord(ctx, STATS_KEY, { free, lastAt: new Date().toISOString() })
  }

  /**
   * 处理 /biru-polish。
   * @param {object} invocation - 命令调用
   * @returns {Promise<object>} CommandResult
   */
  async function handlePolish(invocation) {
    const parts = invocation.rawInput.trim().split(/\s+/u)
    if (parts[0] === 'cancel') return cancel(parts[1], invocation.agent.session.id)
    // UI 首次提交带上点击时的登录代次。低余额续单由原确认记录绑定代次。
    const [mode, messageId, requestId, marker] = parts
    const bound = marker?.startsWith('g:')
    const manual = marker?.startsWith('m:')
    const decision = bound || manual ? undefined : marker
    const spec = Object.hasOwn(MODES, mode) ? MODES[mode] : undefined
    if (spec === undefined) {
      return { kind: 'error', text: JSON.stringify({ v: 1, mode: mode ?? '', status: 'error', code: 'bad_mode', message: '未知的处理方式。', action: null }) }
    }
    const started = Date.now()

    const session = invocation.agent.session
    // A range suffix makes older hosts fail closed (no such message). No manuscript in command history.
    const [baseId, range, extra] = (messageId || '').split('~')
    const raw = sourceOf(session, baseId)
    const rejectRange = () => ({ kind: 'error', text: JSON.stringify({ v: 1, mode, status: 'error', code: 'range_required',
      message: '未发送。请从原回复的「润」重新选择正文范围。', action: 'blocked' }) })
    if (raw === undefined || extra !== undefined) return rejectRange()
    // A picker command can only return a fresh proposal. Never read, run a model or send here.
    if (range === 'pick') {
      const options = files.candidates(session, raw)
      const generation = accounts.generation()
      if (!options || (spec.tier !== 'free' && marker !== 'g:' + generation)) return rejectRange()
      return files.offer(session, baseId, mode, raw, generation, options, options.names.map((_, i) => i + 1))
    }
    let original = raw
    const auto = range === undefined || range.startsWith('auto:')
    const handle = /^file:([a-f0-9-]{36})$/.exec(range)?.[1]
    if (!handle && range !== undefined) {
      const digest = createHash('sha256').update(raw).digest('hex')
      if (auto) {
        if (range !== `auto:${digest}`) return rejectRange()
      } else {
        const match = /^sel:(\d{1,9}):(\d{1,9}):([a-f0-9]{64})$/.exec(range)
        if (!match || digest !== match[3]) return rejectRange()
        const start = Number(match[1]), end = Number(match[2])
        if (start >= end || end > raw.length) return rejectRange()
        original = raw.slice(start, end)
        if (/[\uD800-\uDFFF]/u.test(original)) return rejectRange()
      }
    }
    let source = original.trim()
    let sourceChars = charCount(source)
    const candidates = auto && raw.includes('](') ? files.candidates(session, raw) : null
    const identify = auto || Boolean(handle)
    if (!handle && !candidates && sourceChars < MIN_CHARS) {
      return { kind: 'error', text: JSON.stringify({ v: 1, mode, status: 'error', code: 'too_short', message: '这条回复太短（不足 ' + MIN_CHARS + ' 字），不用整理。', action: null }) }
    }
    const controller = new AbortController()
    const scope = spec.tier === 'plus' ? JSON.stringify([session.id, baseId, mode]) : null
    if ((requestId && running.has(requestId)) || (scope && enhancing.has(scope))) {
      return { kind: 'error', text: JSON.stringify({ v: 1, mode, status: 'error', code: 'busy', message: '正在处理，请稍候。' }) }
    }
    const onAbort = () => controller.abort()
    invocation.signal.addEventListener('abort', onAbort, { once: true })
    if (invocation.signal.aborted) onAbort()
    if (requestId) running.set(requestId, controller)
    if (scope) enhancing.add(scope)
    const generation = accounts.generation()
    const preview = { generation, sessionId: session.id, messageId, mode, stage: 'preflight', dryChars: 0, text: '' }
    if (requestId) previews.set(requestId, preview)
    let sent = false
    let chargedRequestId
    let recognition
    let freeInfo = null
    try {
      const checkActive = () => {
        if (controller.signal.aborted) throw new BiruError('cancelled', '已取消。')
        if (spec.tier !== 'free' && ((bound && marker !== 'g:' + generation) || generation !== accounts.generation())) {
          throw new BiruError('account_changed', '账号已切换，本次操作已停止。')
        }
      }
      checkActive()
      const expired = () => new BiruError('confirmation_expired', '确认已失效，请从原回复重新发起。')
      // 旧页面和手工命令共用三参数格式，不能推断点击时的账号。确认只在当前 Host 有效。
      const manualKey = JSON.stringify(['manual', session.id, messageId, mode])
      if (manual) {
        const pending = proposals.get(manualKey)
        if (!pending || pending.id !== marker || pending.requestId !== requestId) throw expired()
        proposals.delete(manualKey)
        if (pending.generation !== generation || pending.expires <= Date.now() ||
            pending.digest !== createHash('sha256').update(JSON.stringify([messageId, raw])).digest('hex')) throw expired()
      }
      if (bound || decision) proposals.delete(manualKey)
      const proposal = proposals.get(scope)
      if (decision && (proposal?.id !== decision || proposal.requestId !== requestId ||
          proposal.generation !== generation)) throw expired()
      if (scope) proposals.delete(scope)
      if (decision && (proposal.expires <= Date.now() ||
          proposal.digest !== createHash('sha256').update(JSON.stringify([messageId, raw])).digest('hex'))) throw expired()
      let fileBinding
      if (handle) {
        if ((spec.tier !== 'free' && !bound && !decision) || (decision && proposal.fileBinding?.handle !== handle)) throw expired()
        const file = await files.read(handle, session, baseId, mode, raw, generation, controller.signal, decision ? proposal.fileBinding : undefined).catch(() => null)
        checkActive()
        if (!file) throw new BiruError('file_unavailable', '无法读取成稿或确认已过期。请检查文件权限、大小和 UTF-8 编码，从「润」重新选择。')
        original = file.text
        source = original.trim()
        sourceChars = charCount(source)
        if (sourceChars < MIN_CHARS) throw new BiruError('too_short', '文件正文不足 20 字。')
        fileBinding = file.binding
      }
      if (spec.tier !== 'polish' && sourceChars > freeCharsLimit) {
        throw new BiruError('text_too_long', `这条回复超过脱水上限 ${freeCharsLimit} 字，请拆开处理。`)
      }
      let serverLimit
      if (spec.tier !== 'free') {
        const token = await accounts.accessToken()
        if (!marker) {
          checkActive()
          const order = requestId || randomUUID()
          if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/iu.test(order)) {
            throw new BiruError('invalid_request', '请求号无效，请从原回复重新发起。')
          }
          const id = 'm:' + randomUUID()
          for (const [key, value] of proposals) if (value.expires <= Date.now()) proposals.delete(key)
          proposals.set(manualKey, { id, expires: Date.now() + 5 * 60_000, generation, sessionId: session.id,
            requestId: order, digest: createHash('sha256').update(JSON.stringify([messageId, raw])).digest('hex') })
          throw new BiruError('account_confirmation', '未发送稿件。请刷新页面，核对笔润账号后从「润」重新发起。手工操作请核对账号，五分钟内执行一次以下命令。\n' +
            `/biru-polish ${mode} ${messageId} ${order} ${id}`)
        }
        // 与服务端 phone-gate 对齐，在增强档调用用户模型前处理绑手机提示。
        const [{ balance, subscription }, phone] = await Promise.all([
          accounts.snapshot(token, mode, controller.signal),
          api.phoneStatus(token).catch(error => {
            if (error.status === 404) return { required: false } // 旧版没有手机接口
            if (spec.tier === 'polish' && error.status !== 401) return null // 直润仍由服务端裁决
            throw error
          }),
        ])
        checkActive()
        if (spec.tier === 'plus' && typeof phone?.required !== 'boolean') {
          throw new BiruError('phone_unknown', '暂时无法核验手机号，请稍后重试。', 'retry')
        }
        const inGrace = phone?.mode === 'grace' && Date.parse(phone.graceUntil) > Date.now()
        if (phone?.required === true && !inGrace) {
          throw new BiruError('phone_required', '请先在笔润账号中绑定手机号，再润色。', 'account')
        }
        if (!Number.isSafeInteger(balance?.availableChars)) throw new BiruError('balance_unknown', '额度暂不可查，请稍后重试。', 'retry')
        if (balance.availableChars <= 0) throw new BiruError('quota_exhausted', '暂无可用字数，请查看额度。', 'topup')
        serverLimit = subscription?.inputLimit?.[spec.kind]
        const estimate = scope ? estimateChars(source) : 0
        if (scope && balance.availableChars < estimate && (!decision || proposal.balance !== balance.availableChars)) {
          const id = randomUUID()
          const expires = Date.now() + 5 * 60_000
          for (const [key, value] of proposals) if (value.expires <= Date.now()) proposals.delete(key)
          const order = requestId || randomUUID()
          proposals.set(scope, { id, expires, fileBinding, generation, sessionId: session.id, requestId: order, balance: balance.availableChars,
            digest: createHash('sha256').update(JSON.stringify([messageId, raw])).digest('hex') })
          return { kind: 'success', text: JSON.stringify({ v: 1, mode, status: 'confirm', sourceChars: estimate,
            generation, expires, decision: id, requestId: order, message: '请在笔润卡片确认会话模型费用后继续。' }) }
        }
      }
      let working = source
      if (identify || spec.tier !== 'polish') {
        const prompt = spec.tier === 'polish' ? null : await loadPrompt(spec.kind)
        if (!prompt && spec.tier !== 'polish') throw new BiruError('prompt_missing', '脱水提示词未安装。')
        checkActive()
        if ((decision && proposal.expires <= Date.now()) || sourceOf(session, baseId) !== raw) throw expired()
        preview.stage = identify ? 'identify' : 'dry'
        const result = await prepareManuscript(ctx, invocation.agent, spec, identify ? original : source, controller.signal, prompt, identify, draft => {
          checkActive()
          if (prompt && draft) {
            preview.stage = 'dry'
            preview.dryChars = draft.length
          }
        }, candidates)
        checkActive()
        if (sourceOf(session, baseId) !== raw) throw expired()
        if ('indices' in result) return files.offer(session, baseId, mode, raw, generation, candidates, result.indices)
        sourceChars = charCount(result.source.trim())
        working = result.text
        const meter = { provider: result.provider, model: result.model, tokens: result.tokens }
        if (prompt) {
          freeInfo = meter
          await noteFree(spec.kind)
        } else recognition = meter
      }

      let paidInfo = null
      if (spec.tier === 'polish' || spec.tier === 'plus') {
        checkActive()
        if (Number.isSafeInteger(serverLimit) && serverLimit > 0 && charCount(working) > serverLimit) {
          throw new BiruError('text_too_long', `正文超过单篇上限 ${serverLimit} 字，请拆开处理。`)
        }
        const token = await accounts.accessToken()
        checkActive()
        if (sourceOf(session, baseId) !== raw) throw expired()
        preview.stage = 'polish'
        sent = true
        const paid = await api.polish({ token, mode: spec.kind, text: spec.tier === 'plus' || identify ? working : original,
          signal: controller.signal, onId: id => { chargedRequestId = id },
          onProgress: update => { checkActive(); Object.assign(preview, update) } })
        checkActive()
        if (sourceOf(session, baseId) !== raw) throw expired()
        paidInfo = { requestId: chargedRequestId, recordId: paid.recordId,
          chargedChars: paid.chargedChars, chargeReason: paid.chargeReason }
        if (paid.delivery) {
          paidInfo.delivery = deliveries.remember({ generation, sessionId: session.id, messageId, mode,
            requestId: chargedRequestId }, paid.delivery)
        }
        working = paid.text
      }
      checkActive()
      const payload = {
        v: 1,
        mode,
        kind: spec.kind,
        tier: spec.tier,
        status: 'ok',
        localId: sent ? requestId : undefined,
        text: working,
        sourceChars,
        outChars: charCount(working),
        ms: Date.now() - started,
        recognition,
        free: freeInfo,
        paid: paidInfo,
        generation: paidInfo?.delivery ? generation : undefined,
      }
      return { kind: 'success', text: JSON.stringify(payload) }
    } catch (failure) {
      if (handle && failure?.code === 'no_manuscript') {
        failure = new BiruError('no_manuscript', '文件中未识别到连续正文，未送去润色。请将正文单独贴到回复里再试。')
      }
      const payload = failureOf(failure, mode)
      if (recognition) payload.recognition = recognition
      if (freeInfo) payload.free = freeInfo
      if (sent) payload.localId = requestId
      if (failure instanceof ApiError && ((failure.code === 'busy' && [409, 429].includes(failure.status)) ||
          (failure.code === 'invalid_request' && failure.status === 426))) {
        payload.action = 'blocked'
        payload.message = failure.status === 426 ? '请先升级笔润插件。'
          : failure.status === 409 ? '有一笔润色尚未结算，请先查看原成稿卡或查询原单。'
          : '连续多次未确认收稿，润色暂时受限。请先查看原单结算。'
      } else if (sent && (!(failure instanceof ApiError) || failure.status < 400 || failure.status === 408 || failure.status >= 500 || failure.code === 'incomplete' || failure.code === 'bad_payload' ||
          failure.code === 'duplicate_request' || failure.status === 409)) {
        payload.action = 'settlement'
        payload.requestId = chargedRequestId
        payload.message = '结算尚未确认，请先查询，避免重复扣字。'
      }
      if (!auto || recognition || freeInfo) payload.sourceChars = sourceChars
      payload.ms = Date.now() - started
      return { kind: 'error', text: JSON.stringify(payload) }
    } finally {
      invocation.signal.removeEventListener('abort', onAbort)
      if (requestId) { running.delete(requestId); previews.delete(requestId) }
      if (scope) enhancing.delete(scope)
    }
  }

  /**
   * 取消一次在途处理。
   * @param {string|undefined} requestId - 客户端生成并写进命令行里的 id
   * @param {string} sessionId - 当前宿主会话
   * @returns {object} CommandResult
   */
  function cancel(requestId, sessionId) {
    for (const [key, proposal] of proposals) {
      if (proposal.id === requestId && proposal.sessionId === sessionId && proposal.generation === accounts.generation()) {
        proposals.delete(key)
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'cancel', status: 'cancelled' }) }
      }
    }
    const controller = requestId ? running.get(requestId) : undefined
    if (controller === undefined) {
      return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'cancel', status: 'idle' }) }
    }
    controller.abort()
    return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'cancel', status: 'cancelled' }) }
  }

  /**
   * 读一次账号状态（订阅 + 额度 + 免费次数）。
   * @returns {Promise<object>} 状态 JSON
   */
  async function accountStatus() {
    const generation = accounts.generation()
    const value = await readStatus()
    if (generation !== accounts.generation() && (value.loggedIn || await accounts.read())) {
      throw new ApiError(409, 'account_changed', '账号已切换，请刷新。')
    }
    return { ...value, generation: accounts.generation() }
  }

  async function readStatus() {
    const stats = await readRecord(ctx, STATS_KEY)
    const free = stats && stats.free ? stats.free : { article: 0, novel: 0 }
    const session = await accounts.read()
    if (session === null) {
      return { v: 1, status: 'ok', loggedIn: false, free, prompts: await promptAvailability() }
    }
    let token
    try {
      token = await accounts.accessToken()
      const [snapshot, phone] = await Promise.all([accounts.snapshot(token), api.phoneStatus(token).catch(error => {
        if (error.status === 401) throw error
        return null
      })])
      return {
        v: 1,
        status: 'ok',
        loggedIn: true,
        balanceUnavailable: snapshot.balanceUnavailable,
        subscriptionUnavailable: snapshot.subscriptionUnavailable,
        emailVerified: typeof phone?.emailVerified === 'boolean' ? phone.emailVerified : null,
        phoneVerified: typeof phone?.phoneVerified === 'boolean' ? phone.phoneVerified : phone?.verified ?? null,
        passwordSet: typeof phone?.passwordSet === 'boolean' ? phone.passwordSet : null,
        phone: phone ? { required: phone.required === true, verified: phone.verified === true, mode: typeof phone.mode === 'string' ? phone.mode : 'off', graceUntil: phone.graceUntil ?? null } : null,
        email: maskEmail(session.email),
        subscription: {
          status: snapshot.subscription.status,
          endsAt: snapshot.subscription.ends_at ?? null,
          inputLimit: snapshot.subscription.inputLimit ?? null,
        },
        availableChars: snapshot.balance.availableChars,
        tier: snapshot.balance.tier ?? null,
        endsAt: snapshot.balance.subscriptionEndsAt ?? null,
        periodQuotaChars: snapshot.balance.periodQuotaChars ?? null,
        periodRemainingChars: snapshot.balance.periodRemainingChars ?? null,
        grants: (snapshot.balance.grants ?? []).map(grant => ({
          source: grant.source,
          remaining: grant.remaining,
          expiresAt: grant.expiresAt,
          usable: grant.usable,
        })),
        plans: PLANS.map(plan => ({ ...plan, selectable: !snapshot.balanceUnavailable && planGate(plan, snapshot.balance) === null })),
        free,
        prompts: await promptAvailability(),
      }
    } catch (failure) {
      const invalid = failure instanceof ApiError && ['unauthorized', 'session_replaced', 'session_revoked'].includes(failure.code)
      if (invalid || (failure instanceof BiruError && failure.code === 'login_required')) {
        if (invalid && token) await accounts.clearIfAccess(token)
        return { v: 1, status: 'ok', loggedIn: false, free, prompts: await promptAvailability() }
      }
      const masked = maskEmail(session.email)
      return {
        v: 1,
        status: 'ok',
        loggedIn: true,
        email: masked,
        degraded: true, balanceUnavailable: true, subscriptionUnavailable: true,
        availableChars: null, subscription: { status: 'unknown' },
        message: failure instanceof Error ? failure.message : '账号状态暂时读不到。',
        free,
        prompts: await promptAvailability(),
      }
    }
  }

  /**
   * 把下单链路的服务端失败折成给界面看的文案（沿用网页版购买失败口径：说明有没有扣款）。
   * @param {unknown} failure - 原始失败
   * @returns {Error} 可直接抛出的失败
   */
  function purchaseFailure(failure) {
    if (failure instanceof BiruError) return failure
    if (failure instanceof ApiError) {
      if (failure.code === 'unauthorized' || failure.code === 'access_expired') return failure
      if (failure.code === 'network' || failure.code === 'timeout' || failure.code === 'cancelled') return failure
      const known = ['manual_payment_disabled', 'payment_not_enabled', 'manual_payment_unavailable',
        'payment_gateway_unavailable', 'order_already_paid', 'addon_requires_subscription',
        'monthly_renewal_too_early', 'invalid_request']
      if (known.includes(failure.code)) {
        return new BiruError(failure.code, failure.message || '订单没建成，没有扣款。稍后重试，仍不行找客服微信。')
      }
      return new BiruError('pay_failed', '订单没建成，没有扣款。稍后重试，仍不行找客服微信。')
    }
    return failure instanceof Error ? failure : new BiruError('pay_failed', '订单没建成，没有扣款。稍后重试，仍不行找客服微信。')
  }

  /**
   * 探测收款方式；探不到返回 null（与网页版一致：下单时探不到就按手动通道走，服务端会拒绝错通道的单）。
   * @param {string} token - access token
   * @returns {Promise<boolean|null>} true=支付宝通道，false=手动通道，null=没探到
   */
  async function probePaymentEnabled(token) {
    try {
      const r = await api.paymentStatus(token)
      return r && typeof r.enabled === 'boolean' ? r.enabled : null
    } catch {
      return null
    }
  }

  /** 收款码 base64 形状校验（契约 manualPaymentQrSchema）。 */
  function validQrPng(value) {
    return typeof value === 'string' && value.length >= 12 && value.length <= 700000 && /^[A-Za-z0-9+/]+={0,2}$/u.test(value)
  }

  /**
   * 下单：探收款方式 → 对应通道建单 → 手动通道附收款码。返回给界面的 pay-* 结果。
   * @param {string} sku - 所选 SKU
   * @returns {Promise<object>} pay-manual / pay-alipay / pay-opened 结果
   */
  async function createPayOrder(sku) {
    const plan = PLANS.find(candidate => candidate.sku === sku)
    if (!plan) throw new BiruError('bad_sku', '没有这个档位，请重新选择。')
    const generation = accounts.generation()
    const token = await accounts.accessToken()
    const balance = await api.balance(token)
    if (!Number.isSafeInteger(balance?.availableChars)) throw new BiruError('balance_unknown', '暂时无法确认当前权益。')
    const gateText = planGate(plan, balance)
    if (gateText) throw new BiruError('plan_blocked', gateText)

    const enabled = await probePaymentEnabled(token)
    if (generation !== accounts.generation()) throw new BiruError('account_changed', '账号已切换，请刷新。')
    if (enabled === null) throw new BiruError('pay_channel_unknown', '暂时无法确认付款方式，请稍后查询。')
    if (enabled === true) {
      let created
      try {
        created = await api.createAlipayOrder(token, sku)
      } catch (failure) {
        const code = failure instanceof ApiError ? failure.code : ''
        if (code === 'payment_not_enabled') {
          throw new BiruError('channel_switched', '支付宝付款暂未启用，可以继续用扫码付款。')
        }
        if (code === 'manual_payment_disabled') {
          throw new BiruError('channel_switched', '收款方式已更新为扫码付款，请重新选择付款方式。')
        }
        if (code === 'order_already_paid') {
          throw new BiruError('order_already_paid', '这笔订单已经付好了，没有重复扣款。请刷新页面查看开通状态。')
        }
        throw purchaseFailure(failure)
      }
      if (!created || !validOrder(created.order, sku) || created.order.status !== 'pending') {
        throw new BiruError('pay_failed', '暂时无法付款，没有扣款。几分钟后重试或找客服微信。')
      }
      let payUrl = ''
      try {
        const u = new URL(String(created.payUrl ?? ''))
        if (u.protocol === 'https:') payUrl = u.href
      } catch { /* 保持空，走下面的失败 */ }
      if (!payUrl) throw new BiruError('pay_failed', '暂时无法付款，没有扣款。几分钟后重试或找客服微信。')
      return { status: 'pay-alipay', channel: 'alipay', order: presentOrder(created.order), payUrl }
    }

    let order
    try {
      order = await api.createManualOrder(token, sku)
    } catch (failure) {
      const code = failure instanceof ApiError ? failure.code : ''
      if (code === 'manual_payment_disabled') {
        const again = await probePaymentEnabled(token)
        throw new BiruError('channel_switched', again === true
          ? '收款方式已更新为支付宝付款，请重新选择付款方式。'
          : '收款方式已更新，请关闭后重试。')
      }
      throw purchaseFailure(failure)
    }
    if (!validOrder(order, sku)) {
      throw new BiruError('pay_failed', '订单没建成，没有扣款。稍后重试，仍不行找客服微信。')
    }
    if (order.status === 'opened') {
      return { status: 'pay-opened', channel: 'manual', order: presentOrder(order) }
    }
    if (order.status !== 'pending') {
      throw new BiruError('pay_failed', '订单不能付款，没有扣款。稍后重试，仍不行联系客服。')
    }
    let qrPngBase64 = null
    try {
      const qr = await api.manualQr(token)
      if (qr && validQrPng(qr.pngBase64)) qrPngBase64 = qr.pngBase64
    } catch {
      /* 收款码取不到不作废订单：界面显示备注码并给出「重新显示」入口 */
    }
    return { status: 'pay-manual', channel: 'manual', order: presentOrder(order), qrPngBase64 }
  }

  /**
   * 处理 /biru-account。
   * @param {object} invocation - 命令调用
   * @returns {Promise<object>} CommandResult
   */
  async function handleAccount(invocation) {
    const raw = invocation.rawInput.trim()
    const [verb, ...rest] = raw.split(/\s+/u)
    try {
      if (verb === 'logout') {
        await accounts.logout()
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'ok', loggedIn: false }) }
      }
      if (verb === 'consents') {
        const token = await accounts.accessToken()
        const required = await api.consentsRequired(token)
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'consents', items: required.items }) }
      }
      if (verb === 'consent') {
        const token = await accounts.accessToken()
        const required = await api.consentsRequired(token)
        const pending = (required.items ?? []).filter(item => item && item.accepted !== true)
        if (pending.length === 0) {
          return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'ok', accepted: [] }) }
        }
        const submitted = await api.submitConsents(token, pending.map(item => ({ doc: item.doc, version: item.version })))
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'ok', accepted: submitted.accepted ?? [] }) }
      }
      if (verb === 'usage') {
        const days = [7, 30, 90].includes(Number(rest[0])) ? Number(rest[0]) : 7
        const token = await accounts.accessToken()
        const usage = await api.usage(token, days)
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'usage', days, modes: usage.modes }) }
      }
      if (verb === 'pay-status') {
        const token = await accounts.accessToken()
        const enabled = await probePaymentEnabled(token)
        if (enabled === null) {
          throw new BiruError('pay_channel_unknown', '暂时无法查询收款方式，请关闭后重试。', 'retry')
        }
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'pay-status', enabled }) }
      }
      if (verb === 'pay') {
        const sku = String(rest[0] ?? '')
        const created = await createPayOrder(sku)
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', ...created }) }
      }
      if (verb === 'pay-qr') {
        const token = await accounts.accessToken()
        let qr
        try {
          qr = await api.manualQr(token)
        } catch (failure) {
          throw purchaseFailure(failure)
        }
        if (!qr || !validQrPng(qr.pngBase64)) {
          throw new BiruError('pay_failed', '收款码暂时不可用，没有扣款。请稍后再试，或联系客服微信。')
        }
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'pay-qr', qrPngBase64: qr.pngBase64 }) }
      }
      if (verb === 'poll') {
        const orderId = String(rest[0] ?? '')
        if (!orderId) throw new BiruError('bad_order', '订单号不对，请重新下单。')
        const token = await accounts.accessToken()
        const list = await api.listOrders(token)
        const orders = list && Array.isArray(list.orders) ? list.orders : []
        const found = orders.find(o => o && String(o.id ?? '') === orderId)
        if (!found) {
          return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'poll', orderStatus: 'missing' }) }
        }
        return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'poll', orderStatus: found.status, order: presentOrder(found) }) }
      }
      const status = await accountStatus()
      return { kind: 'success', text: JSON.stringify({ ...status, mode: 'account' }) }
    } catch (failure) {
      const payload = failureOf(failure, 'account')
      return { kind: 'error', text: JSON.stringify(payload) }
    }
  }

  ctx.effect(() => registerAuthRpc(ctx, { api, accounts, deliveries, previews, files, ensureDevice, accountStatus, handleAccount,
    async orders(token) {
      const list = await api.listOrders(token)
      if (!Array.isArray(list?.orders)) throw new ApiError(502, 'bad_payload', '暂时无法读取订单。')
      return { orders: list.orders.filter(order => validOrder(order, order?.sku)).map(presentOrder) }
    } }), 'biru-polish: private account RPC')

  ctx.effect(() => ctx.commands.register({
    name: 'biru-polish',
    description: '笔润：把这条回复整理或润色成稿（由右下角的按钮发起）',
    input: { hint: '<free-article|free-novel|polish-article|polish-novel|plus-article|plus-novel> <messageId> <requestId>' },
    recordInput: true,
    handler: handlePolish,
  }), 'biru-polish: command')

  ctx.effect(() => ctx.commands.register({
    name: 'biru-account',
    description: '笔润：登录、退出与查看账号状态（由笔润面板发起）',
    input: { hint: 'status | logout' },
    recordInput: false,
    async handler(invocation) {
      const verb = invocation.rawInput.trim()
      if (verb === 'logout') return handleAccount(invocation)
      if (verb && verb !== 'status') {
        return { kind: 'error', text: JSON.stringify({ v: 1, mode: 'account', status: 'error', action: 'account',
          message: '请在笔润面板操作，勿在对话中输入验证码或密码。' }) }
      }
      const state = await accountStatus()
      return { kind: 'success', text: JSON.stringify({ v: 1, mode: 'account', status: 'ok', loggedIn: state.loggedIn }) }
    },
  }), 'biru-polish: account command')

  ctx.effect(() => () => {
    for (const controller of running.values()) controller.abort()
    running.clear()
    files.clear()
    proposals.clear()
    deliveries.clear()
  }, 'biru-polish: in-flight requests')
}
