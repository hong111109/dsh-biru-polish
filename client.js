/**
 * 笔润 × DSH 插件 —— Client 半场。
 *
 * 三块界面：
 *   1. conversation.chat.assistant-actions：模型输出右下角的 6 颗按钮 + 齿轮；
 *   2. conversation.chat.commandview：该条回复下方的成稿块（持久、可复制、可替换、可重试）；
 *   3. settings.section + shell.overlay：笔润面板（登录、额度、打开账号中心）。
 *
 * 只走 shipped 插槽与主题令牌，不 require 任何 DSH 客户端包，不碰 document.body。
 */

window.__ModuleLoader__.load({
  id: 'dsh-biru-polish',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } = React

    const NS = 'biru'
    const ACCOUNT_URL = 'https://www.biruistudio.cn/app/'
    /** 购买须知（与网页版 PURCHASE 同址）：勾选购买须知前先能看原文。 */
    const PURCHASE_URL = new URL('/purchase/', ACCOUNT_URL).href
    /** 验证码重发冷却的兜底秒数：服务端没给 retryAfterSeconds 时用这个，避免用户连点把发信接口打到限流/故障。 */
    const DEFAULT_RESEND_COOLDOWN = 60

    /** 六种模式：与 Host 的 MODES 一一对应。 */
    const MODES = [
      { mode: 'free-article', label: 'freeArticle' },
      { mode: 'free-novel', label: 'freeNovel' },
      { mode: 'polish-article', label: 'polishArticle' },
      { mode: 'polish-novel', label: 'polishNovel' },
      { mode: 'plus-article', label: 'plusArticle' },
      { mode: 'plus-novel', label: 'plusNovel' },
    ]

    /** 模式 → 词典键后缀（结果块标题用，mode.*）。 */
    const MODE_KEY = Object.fromEntries(MODES.map(spec => [spec.mode, spec.label]))

    // 四种付费模式共用同一条回复的锁。仅记会话和消息，不保留正文、账号或账单。
    const inFlight = new Set()
    const submitted = new Set()
    const sourceKey = (sessionId, messageId) => JSON.stringify([sessionId, messageId?.split('~')[0]])
    const paidMode = mode => /^(polish|plus)-(article|novel)$/.test(mode)
    function mayHaveRun(result) {
      if (result?.status === 'confirm') return false
      if (result?.paid || result?.free || result?.action === 'settlement') return true
      return !['login_required', 'probe_failed', 'phone_required', 'phone_unknown', 'balance_unknown',
        'quota_exhausted', 'text_too_long', 'confirmation_expired', 'account_confirmation', 'prompt_missing', 'empty', 'no_route'].includes(result?.code)
    }

    /**
     * apply 时填充的运行时能力。组件优先用注入面；注入面缺失时退回这里，
     * 避免一个插槽不注入就让整块 UI 白屏。
     */
    let runtime = {}

    const panel = { open: false, listeners: new Set() }
    const notifyPanel = () => { for (const listener of panel.listeners) listener() }

    let returningFocus = false
    function restoreFocus(element) {
      if (!element?.isConnected) return
      returningFocus = true
      try { element.focus({ preventScroll: true }) } finally { returningFocus = false }
    }

    function openPanel(recordId = null, page = 'overview') {
      if (panel.repeat) return
      panel.recordId = recordId
      panel.page = recordId ? 'history' : page
      panel.opener = pop.open ? pop.anchor : document.activeElement
      closePop()
      panel.open = true
      notifyPanel()
    }

    function confirmRepeat(mode) {
      if (panel.open) return false
      return new Promise(resolve => {
        panel.repeat = { mode, resolve }
        panel.opener = document.activeElement
        panel.open = true
        notifyPanel()
      })
    }

    function closePanel(confirmed = false) {
      panel.repeat?.resolve(confirmed === true)
      panel.repeat = null
      panel.open = false
      panel.recordId = null
      panel.page = 'overview'
      notifyPanel()
    }

    /** 悬停浮板：常态只一颗「润」，扫过即在其上方展开六格。 */
    const POP_WIDTH = 288
    const pop = { open: false, sessionId: null, messageId: null, x: 0, y: 0, below: false, timer: null, listeners: new Set() }

    /** 发布浮板状态。 */
    function notifyPop() { for (const listener of pop.listeners) listener() }

    /** 取消待执行的收起（鼠标从按钮滑进浮板时用）。 */
    function cancelClosePop() {
      if (pop.timer !== null) { clearTimeout(pop.timer); pop.timer = null }
    }

    /** 收起浮板。 */
    function closePop() {
      cancelClosePop()
      if (!pop.open) return
      pop.raw = null
      pop.range = null
      pop.editing = false
      pop.anchor = null
      pop.open = false
      notifyPop()
    }

    // Inline copy of lib/range.js for the standalone DSH Client factory.
    function detectRange(text) {
      const manual = { start: 0, end: 0, kind: 'manual' };
      if (typeof text !== 'string' || !text.trim()) return manual;
      const lines = [];
      for (const match of text.matchAll(/[^\r\n]+/g)) {
        const raw = match[0].trim();
        if (!raw) continue;
        const label = raw.replace(/^[#>*_【\s]+/, '').replace(/[*_】]/g, '').trim();
        const rule = /^(?:-{3,}|\*{3,}|_{3,}|—{3,})$/.test(raw);
        const list = /^(?:[-*+•]\s+|\d+[.、)）]\s*|[一二三四五六七八九十]+、)/.test(raw);
        if (/^(?:`{3}|~{3}|(?:const|let|var|function|import|export|def|class)\s+\w|\|?\s*:?-{3,}:?\s*\|)/.test(raw)) return manual;
        if (/^(?:第?[一二三四五六七八九十\d]+[稿版篇]|(?:版本|稿件|方案|文稿|正文|改写稿)\s*[一二三四五六七八九十\dAB甲乙]+(?=[\s：:、.（(\-]|$)(?!\s*字)|[AB甲乙][稿版]|原文[：:]?$|.{0,16}[两二三多2-9](?:个版本|篇稿件|版稿子|份稿件))/.test(label)) return manual;
        lines.push({ raw, label, rule, list, start: match.index, end: match.index + match[0].length });
      }
      const titleOptions = /^(?:标题(?:建议|推荐|备选|候选|方案|选项)|(?:建议|备选|候选|推荐)标题)/;
      const intro = /^(?:好的[，。！ ]*)?(?:以下|下面|这是|这里是).{0,32}(?:正文|文章|稿件|成稿|改写稿|小说|文案|标题|版本).{0,12}[：:]$/;
      const body = /^(?:文章|小说|文稿|改写后|润色后)?正文\s*[：:]?$/;
      const outro = /^(?:(?:修改|改写|润色|写作|创作|补充|编辑|附加|发布|使用)?说明(?:和链接|与链接)?|(?:参考|相关|附上|原文|下载|资料)?链接|参考资料|参考来源|参考文献|修改要点|修改建议|备注|附注|字数|来源)(?:\s|[：:]|$)|^(?:如果你(?:还)?(?:需要|希望|想)|如有需要|如需进一步|我还可以|这一版我|这版我)/;
      const link = /^(?:[-*+]\s*)?(?:https?:\/\/|\[.+?\]\([^)]+\))/;
      const fileNote = /^(?:成稿文件|文件|其他|附件|文档|保存路径)\s*[：:]/;
      let first = 0, last = lines.length;
      const divider = lines.findIndex(l => l.rule);
      const front = divider > 0 ? lines.slice(0, divider) : [];
      const delivery = front.some(l => /^标题\s*[：:]/.test(l.label)) &&
        front.some(l => /^(?:选题.*(?:完成|成稿)|正文.{0,20}字|字数\s*[：:])/.test(l.label));
      const markers = lines.flatMap((line, i) => body.test(line.label) ? [i] : []);
      if (markers.length > 1) return manual;
      if (delivery && (!markers.length || markers[0] <= divider)) {
        first = divider + 1;
      } else if (markers.length) {
        first = markers[0] + 1;
        if (markers[0] && !titleOptions.test(lines[0].label) && lines.slice(0, markers[0]).some(l => /[。！？]/.test(l.raw) && !l.list && !intro.test(l.label))) return manual;
      } else if (titleOptions.test(lines[0].label) || (intro.test(lines[0].label) && /标题/.test(lines[0].label))) {
        if (divider < 0 || lines.slice(1, divider).some(l => !l.list && /[。！？].+[。！？]/.test(l.raw))) return manual;
        first = divider + 1;
      } else if (intro.test(lines[0].label)) {
        first = 1;
      }
      while (first < last && lines[first].rule && first > 0) first++;
      for (let i = first; i < last; i++) {
        const { label, raw, rule } = lines[i];
        if (rule) continue;
        if (intro.test(label) || titleOptions.test(label)) return manual;
        if (outro.test(label) || link.test(raw) || (lines[i - 1]?.rule && (fileNote.test(label) || /\[[^\]]+\]\([^)]+\)/.test(raw)))) {
          if (i === first || (link.test(raw) && lines.slice(i).some(l => !link.test(l.raw) && !l.rule))) return manual;
          last = i;
          while (last > first && lines[last - 1].rule) last--;
          break;
        }
      }
      const selected = lines.slice(first, last);
      let prose = 0, listed = 0, titles = 0, sectionLength = 0;
      for (const { raw, rule, list } of selected) {
        if (rule) {
          if (!sectionLength) return manual;
          sectionLength = 0;
        } else if (list) listed += raw.length;
        else if (/^#\s/.test(raw) && !/^#\s+第.+[章节卷回]/.test(raw)) titles++;
        else if (/[。！？….!?]/.test(raw)) {
          prose += raw.length;
          sectionLength += raw.length;
        }
      }
      if (titles > 1 || !sectionLength || prose < 12 || listed >= prose) return manual;
      if (!first && last === lines.length) return { start: 0, end: text.length, kind: 'full' };
      return { start: lines[first].start, end: lines[last - 1].end, kind: 'body' };
    }
    const rangeCount = text => Array.from(text.trim().normalize('NFC')).length
    // Textarea offsets use LF even when the original message uses CRLF.
    function editorOffset(raw, index) {
      return raw.slice(0, index).replace(/\r\n/g, '\n').length
    }
    function sourceOffset(raw, index) {
      for (const match of raw.matchAll(/\r\n/g)) {
        if (match.index >= index) break
        index++
      }
      return index
    }
    function wanted(raw, anchor, nodes, messageId) {
      const sel = anchor.ownerDocument.getSelection()
      const selection = sel?.toString().trim()
      if (!selection) return detectRange(raw)
      const node = sel.anchorNode
      const block = (node?.nodeType === 1 ? node : node?.parentElement)?.closest('[data-chat-node-key]')
      if (!block?.contains(sel.focusNode) || nodes?.get(block.dataset.chatNodeKey)?.data?.finalNode?.messageId !== messageId) {
        return { kind: 'manual', start: 0, end: 0 }
      }
      const start = raw.indexOf(selection)
      if (start >= 0 && start === raw.lastIndexOf(selection)) return { kind: 'selected', start, end: start + selection.length }
      return { kind: 'manual', start: 0, end: 0 }
    }
    async function submitRange(props, mode, snapshot) {
      const { raw, range, sessionId, messageId } = snapshot
      try {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw))
        const digest = Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2,'0')).join('')
        await props.runMode(mode, sessionId, `${messageId}~${range.start}:${range.end}:${digest}`)
      } catch { props.notify(props.tr('range.unavailable')) }
    }
    function openPop(sessionId, messageId, anchor, raw, nodes) {
      if (returningFocus || panel.open) return
      if (!pop.open || pop.anchor !== anchor) {
        if (raw === undefined) return
        pop.raw = raw
        pop.range = wanted(raw, anchor, nodes, messageId)
        pop.editing = false
      }
      const rect = anchor.getBoundingClientRect()
      pop.anchor = anchor
      cancelClosePop()
      pop.open = true
      pop.sessionId = sessionId
      pop.messageId = messageId
      pop.x = Math.max(8, Math.min(Math.round(rect.right - POP_WIDTH), window.innerWidth - POP_WIDTH - 8))
      // 按钮贴近视口顶部时改向下展开，避免浮板被推出屏幕上沿
      pop.below = rect.top < 250 && rect.top < window.innerHeight - rect.bottom
      pop.y = Math.round(pop.below ? rect.bottom + 8 : rect.top - 8)
      notifyPop()
    }

    /**
     * 延迟收起：给鼠标从按钮滑进浮板留一条路，超时才真的收。
     * @returns {void}
     */
    function scheduleClosePop() {
      cancelClosePop()
      pop.timer = setTimeout(() => {
        if (!pop.editing && !document.activeElement?.closest('.biru-pop') && document.activeElement !== pop.anchor) closePop()
      }, 180)
    }

        /** 账号快照（面板与设置页共用）。 */
    const identity = () => account.data?.loggedIn ? account.data.generation || 'legacy' : 'guest'
    const account = { loading: false, data: null, error: null, fetchedAt: 0, listeners: new Set() }

    /**
     * 合并发布账号快照。
     * @param {object} patch - 要覆盖的字段
     * @returns {void}
     */
    function publishAccount(patch) {
      Object.assign(account, patch)
      if (patch && 'data' in patch && patch.data !== null) account.fetchedAt = Date.now()
      for (const listener of account.listeners) listener()
    }

    /** 短暂提示（toast）状态：由面板宿主渲染，不写 document.body。 */
    const toast = { text: null, seq: 0, listeners: new Set() }

    /**
     * 发布一条短暂提示。
     * @param {string} text - 提示文案
     * @returns {void}
     */
    function publishToast(text) {
      toast.text = text
      toast.seq += 1
      for (const listener of toast.listeners) listener()
    }

    /**
     * 订阅悬停浮板。
     * @returns {object} 当前浮板状态
     */
    function usePop() {
      const [, bump] = useState(0)
      useEffect(() => {
        const listener = () => bump(value => value + 1)
        pop.listeners.add(listener)
        return () => { pop.listeners.delete(listener) }
      }, [])
      return pop
    }

    /**
     * 订阅一个外部小状态。
     * @param {{listeners: Set<Function>}} source - 带 listeners 的状态对象
     * @returns {number} 版本号，每次发布自增
     */
    function useSubscription(source) {
      const [version, bump] = useState(0)
      useEffect(() => {
        const listener = () => bump(value => value + 1)
        source.listeners.add(listener)
        return () => { source.listeners.delete(listener) }
      }, [source])
      return version
    }

    /**
     * 生成一个 uuid v4（浏览器环境）。
     * @returns {string} uuid
     */
    function newId() {
      const cryptoObject = globalThis.crypto
      if (cryptoObject && typeof cryptoObject.randomUUID === 'function') return cryptoObject.randomUUID()
      const bytes = new Uint8Array(16)
      if (cryptoObject && typeof cryptoObject.getRandomValues === 'function') cryptoObject.getRandomValues(bytes)
      else for (let i = 0; i < 16; i += 1) bytes[i] = Math.floor(Math.random() * 256)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('')
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
    }

    /**
     * 把命令返回的文本解析成结构化结果。
     * @param {unknown} value - 命令结果
     * @returns {object|null} 结果 JSON
     */
    function parsePayload(value) {
      if (value === null || typeof value !== 'object') return null
      const text = value.text
      if (typeof text !== 'string') return null
      try {
        const parsed = JSON.parse(text)
        return parsed && typeof parsed === 'object' ? parsed : null
      } catch {
        return null
      }
    }

    /**
     * 数字加千分位。
     * @param {number} value - 数字
     * @returns {string} 展示文本
     */
    function grouped(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—'
    }

    /**
     * 把毫秒折成「多少秒」。
     * @param {number} ms - 毫秒
     * @returns {string} 秒数
     */
    function seconds(ms) {
      if (ms > 0 && ms < 1000) return Math.round(ms) + ' ms'
      const total = Math.max(0, Math.round(ms / 1000))
      return total < 60 ? total + 's' : Math.floor(total / 60) + 'm' + String(total % 60).padStart(2, '0') + 's'
    }

    /** 金额展示：与网页版 yuan() 同口径（整元不带小数）。 */
    function yuanText(cents) {
      if (!Number.isFinite(cents)) return '—'
      const n = typeof cents === 'number' && Number.isFinite(cents) ? cents : 0
      return '¥' + (n / 100).toLocaleString('zh-CN', { minimumFractionDigits: n % 100 ? 2 : 0, maximumFractionDigits: 2 })
    }

    /** 字数展示：与网页版 words() 同口径（万字进位）。 */
    function wordsText(n) {
      return typeof n === 'number' && n >= 10000
        ? (n / 10000).toFixed(n % 10000 ? 1 : 0) + ' 万字'
        : grouped(n) + ' 字'
    }

    /**
     * 复制到剪贴板，尽量不静默失败。
     * @param {string} text - 要复制的文本
     * @returns {Promise<boolean>} 是否成功
     */
    async function copyText(text, manualOnFailure = false) {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch {
        /* 退到下面的人工复制路径 */
      }
      if (manualOnFailure) return false
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(area)
        return ok
      } catch {
        return false
      }
    }

    // ---- 图标

    /** 工具图标：结果块与面板里的小动作（1.5px 描边，20 格）。 */
    const UTIL = {
      download: ['M10 3v9m-4-4 4 4 4-4', 'M3 12v4h14v-4'],
      copy: ['M7.2 7.2h8.1v9.1H7.2z', 'M4.7 12.9V3.7h8.6'],
      draft: ['M5.2 3.4h9.6v13.2H5.2z', 'M7.6 7.6h4.8M7.6 10.6h4.8M7.6 13.2h3.2'],
      next: ['M7 4l6 6-6 6'],
      back: ['M13 4l-6 6 6 6'],
      security: ['M10 2l7 3v4q0 6-7 9-7-3-7-9V5z', 'M7 9l2 2 4-4'],
      retry: ['M16.2 6.6A6.8 6.8 0 1 0 16.9 11.8', 'M16.6 3.2v3.7h-3.7'],
      close: ['M5.4 5.4l9.2 9.2', 'M14.6 5.4l-9.2 9.2'],
    }

    /**
     * 工具图标。
     * @param {{name: string}} props - 图标名
     * @returns {object} React 节点
     */
    function Icon({ name }) {
      const paths = UTIL[name] ?? UTIL.copy
      return h('svg', { viewBox: '0 0 20 20', 'aria-hidden': 'true', className: 'biru-glyph' },
        paths.map((d, index) => h('path', { key: index, d })))
    }

    function AccountTitle({ tag, title }) {
      return h(tag, { className: 'biru-title biru-wordmark' },
        h('svg', { width: 36, height: 36, viewBox: '0 0 44 44', 'aria-hidden': true },
          h('rect', { x: 2, y: 2, width: 40, height: 40, rx: 10, fill: '#C8442F' }),
          h('path', { transform: 'translate(4 4)', d: 'M6 6l3 2.4M5 13l3.2 2.2M5.7 29l3.5-8.4M14.2 5l2.2 3.2M13 12v18M21 6.5h9.5v21q0 2.5-2.5 2.5h-1.5M17.5 13h8.3M18 19h7.3M21.7 13v12M17 25h9.4',
            stroke: '#fff', fill: 'none', strokeWidth: 2.65, strokeLinecap: 'round', strokeLinejoin: 'round' })), title)
    }

    // ---- 样式

    const CSS = `
.biru-strip{display:inline-flex;align-items:center;margin:0;min-width:0;white-space:nowrap}
.biru-run{height:26px;padding:0 9px;border:0;border-radius:7px;background:transparent;
  color:#C8442F;color:light-dark(#C8442F,#F08A75);font:inherit;font-size:13px;font-weight:600;line-height:1;
  display:inline-flex;align-items:center;gap:5px;cursor:pointer;white-space:nowrap;
  transition:background .12s ease,color .12s ease}
.biru-run:hover,.biru-run[data-open="true"]{background:var(--dsw-alias-bg-layer-2);color:#C8442F;color:light-dark(#C8442F,#F08A75)}
.biru-run:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.biru-glyph{width:17px;height:17px;flex:none;stroke:currentColor;fill:none;stroke-width:1.5;
  stroke-linecap:round;stroke-linejoin:round}
.biru-btn svg,.biru-icon-btn svg{width:14px;height:14px;flex:none;stroke:currentColor;fill:none;
  stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.biru-pop{--paper:light-dark(#fff,#242321);--ink:light-dark(#1f1b17,#faf8f3);--muted:light-dark(#68635e,#c5bfb8);
  --seal:light-dark(#c8442f,#f08a75);--line:color-mix(in srgb,var(--ink) 11%,transparent);
  position:fixed;z-index:930;box-sizing:border-box;max-width:calc(100vw - 16px);padding:8px;border-radius:12px;
  border:1px solid var(--line);background:var(--paper);color:var(--ink);
  box-shadow:0 1px 2px rgba(31,27,23,.05),0 8px 24px rgba(31,27,23,.05)}
.biru-pop,.biru-veil{pointer-events:auto}
.biru-pop button:focus-visible{outline:2px solid var(--seal);outline-offset:1px}
.biru-panel :is(button,summary,a,input):focus-visible,.biru-unified-auth :is(button,summary,a,input):focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.biru-scope{display:flex;align-items:center;justify-content:space-between;gap:4px;font-size:13px;color:var(--ink);border-bottom:1px solid color-mix(in srgb,var(--ink) 12%,transparent);padding:0 4px 5px;margin-bottom:6px}
.biru-scope button,.biru-range-edit button{border:0;background:transparent;color:var(--seal);font:inherit;font-weight:600;cursor:pointer;padding:6px 2px;white-space:nowrap}
.biru-scope button:disabled{opacity:.45;cursor:default}
.biru-range-edit{font-size:13px;color:var(--muted)}
.biru-range-edit textarea{display:block;box-sizing:border-box;width:100%;height:min(38vh,288px);resize:none;background:var(--paper);color:var(--ink);font:inherit;line-height:1.65;border:1px solid var(--muted);border-radius:7px;padding:8px;margin-top:6px;user-select:text;outline-color:var(--seal)}
.biru-range-edit textarea::selection{background:color-mix(in srgb,var(--seal) 28%,var(--paper));color:var(--ink)}
.biru-pop-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}
.biru-pop-col{font-family:inherit;font-size:12px;font-weight:600;line-height:20px;text-align:center;color:var(--muted)}
.biru-pop-cell,.biru-pop-account{position:static;display:grid;place-items:center;box-sizing:border-box;
  height:32px;border:0;padding:0;border-radius:6px;background:color-mix(in srgb,var(--ink) 4%,transparent);
  color:var(--ink);font:inherit;font-size:14px;line-height:20px;cursor:pointer}
.biru-pop-cell:is(:hover,:focus-visible,[aria-pressed=true]){background:color-mix(in srgb,var(--seal) 9%,var(--paper));
  box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--seal) 40%,transparent)}
.biru-pop-cell:active{background:color-mix(in srgb,var(--seal) 16%,var(--paper))}
.biru-pop-desc{position:absolute;z-index:1;bottom:calc(100% + 4px);left:50%;transform:translateX(-50%);
  visibility:hidden;pointer-events:none;box-sizing:border-box;max-width:100%;width:max-content;white-space:normal;padding:4px 8px;border:1px solid var(--line);border-radius:6px;
  background:var(--paper);color:var(--ink);font-size:12px;line-height:16px;box-shadow:0 1px 2px rgba(31,27,23,.05),0 8px 24px rgba(31,27,23,.05)}
.biru-pop[data-tip-below=true] .biru-pop-desc{top:calc(100% + 4px);bottom:auto}
.biru-pop-cell[data-tier=free] .biru-pop-desc{left:0;transform:none}
.biru-pop-cell[data-tier=plus] .biru-pop-desc{left:auto;right:0;transform:none}
.biru-pop-cell[aria-pressed=true] .biru-pop-desc,.biru-pop-grid:not(:has(button:hover)) .biru-pop-cell:focus-visible .biru-pop-desc{visibility:visible}
@media (any-hover:hover){.biru-pop-cell:hover .biru-pop-desc{visibility:visible;transition:visibility 0s 160ms}}
.biru-pop-foot{display:flex;justify-content:flex-end;margin-top:8px;padding-top:4px;border-top:1px solid var(--line)}
.biru-pop-account{height:24px;padding:0 8px;background:transparent;color:var(--muted);font-size:12px}
@media (any-pointer:coarse){.biru-pop .biru-pop-cell,.biru-pop .biru-pop-account{height:44px}.biru-run{min-height:36px}}
.biru-pop-account:hover{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.biru-bar{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:6px 0 2px;padding:8px 12px;
  border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);
  font-size:12px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.biru-bar-brand{font-size:12px;font-weight:600;color:#C8442F;color:light-dark(#C8442F,#F08A75);letter-spacing:.02em}
.biru-bar-sep{width:1px;height:12px;background:var(--dsw-alias-border-l1);margin:0 2px}
.biru-bar-cell{white-space:nowrap}
.biru-bar-cell b{font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0 2px}
.biru-card{margin:4px 0 2px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;
  background:var(--dsw-alias-bg-layer-1);max-width:100%;box-sizing:border-box}
.biru-card :is(.biru-head,.biru-badge,.biru-note,.biru-btn){white-space:normal;overflow-wrap:anywhere;min-width:0}
.biru-card :is(.biru-badge,.biru-btn){max-width:100%;height:auto;min-height:26px;box-sizing:border-box}
.biru-card .biru-badge{min-height:20px}
.biru-card .biru-note{line-height:1.55}
.biru-card .biru-linky{margin-inline-start:8px;font:inherit;min-height:24px;max-width:100%}
.biru-card .biru-linky:focus-visible{outline:2px solid var(--biru-accent);outline-offset:1px}
.biru-card .biru-number{display:block;width:100%;max-width:42ch;box-sizing:border-box;resize:none;
  padding:5px 7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);
  border:1px solid var(--dsw-alias-border-l2);border-radius:6px;font:13px/1.5 monospace;overflow-wrap:anywhere}
.biru-number:focus-visible{outline:2px solid var(--biru-accent);outline-offset:1px}
@media(any-pointer:coarse){.biru-card .biru-btn{min-height:44px}}
.biru-card[data-state="error"]{border-color:var(--dsw-alias-state-error-primary)}
.biru-head{display:flex;align-items:center;gap:8px;flex-wrap:wrap;white-space:nowrap;margin-bottom:6px;font-size:12px;
  color:var(--dsw-alias-label-secondary)}
.biru-badge{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;
  background:var(--dsw-alias-bg-layer-2);color:#C8442F;color:light-dark(#C8442F,#F08A75);font-size:11px;font-weight:600}
.biru-head .biru-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.biru-head[data-state="running"] .biru-dot{background:var(--dsw-alias-state-warn-primary);animation:biru-pulse 1.2s ease-in-out infinite}
.biru-head[data-state="ok"] .biru-dot{background:var(--dsw-alias-state-success-primary)}
.biru-head[data-state="error"] .biru-dot{background:var(--dsw-alias-state-error-primary)}
@keyframes biru-pulse{0%,100%{opacity:.35}50%{opacity:1}}
.biru-body{white-space:pre-wrap;overflow-wrap:anywhere;font-size:14px;line-height:1.72;
  color:var(--dsw-alias-label-primary);max-height:340px;overflow:auto}
.biru-note{margin-top:6px;font-size:12px;color:var(--dsw-alias-state-error-primary)}
.biru-foot{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.biru-btn{display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 10px;border-radius:7px;
  white-space:nowrap;
  border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);
  color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;cursor:pointer}
.biru-btn:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.biru-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.biru-btn:disabled{opacity:.5;cursor:default}
.biru-btn[data-kind="primary"],.biru-btn[data-kind="primary"]:hover:not(:disabled){background:var(--biru-accent);border-color:transparent;color:light-dark(#fffdf9,#1c1a18)}
.biru-btn[data-kind="primary"]:hover:not(:disabled){background:var(--biru-accent-ink)}
.biru-btn[data-kind="quiet"]{background:transparent;border-color:transparent;color:var(--dsw-alias-label-secondary)}
.biru-btn[data-kind="quiet"]:hover{background:var(--dsw-alias-bg-layer-2)}
.biru-line{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-secondary);
  margin:2px 0}
.biru-line b{color:var(--dsw-alias-label-primary);font-weight:600}

.biru-status{display:flex;align-items:center;gap:6px;margin:2px 0 10px;font-size:12px;
  color:var(--dsw-alias-label-secondary)}
.biru-status .biru-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-idle-primary)}
.biru-status .biru-dot[data-on="true"]{background:var(--dsw-alias-state-success-primary)}
.biru-days{display:inline-flex;gap:2px;padding:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2);margin-left:8px}
.biru-day{height:24px;padding:0 9px;border:0;border-radius:6px;background:transparent;white-space:nowrap;
  color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.biru-day[data-on="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:600}
.biru-consent{margin-top:12px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;
  background:#f7f4ee;background:light-dark(#f7f4ee,#241e18)}
.biru-consent-title{margin:0 0 4px;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.biru-consent-agree{display:flex;align-items:center;gap:7px;margin-top:8px;font-size:12.5px;
  color:var(--dsw-alias-label-primary);cursor:pointer}
dialog.biru-veil{width:100%;height:100%;max-width:none;max-height:none;margin:0;border:0;box-sizing:border-box;color:inherit}
dialog.biru-veil::backdrop{background:transparent}
.biru-veil[data-biru-repeat] .biru-foot{margin-top:16px;justify-content:flex-end;gap:8px}
.biru-veil[data-biru-repeat] .biru-btn{min-height:40px;max-width:100%;white-space:normal}
.biru-veil[data-biru-repeat] .biru-sub{font-size:14px;line-height:1.6}
.biru-veil{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;padding:16px;
  background:rgba(0,0,0,.36);z-index:900}
.biru-panel,.biru-bar,.biru-card,.biru-btn,.biru-unified-auth,.biru-sign-in{
  --biru-accent:light-dark(#c8442f,#ee8f78);--biru-accent-ink:light-dark(#a8341f,#ffa892)}
.biru-panel{width:min(520px,100%);max-height:min(82vh,760px);overflow:hidden;box-sizing:border-box;
  display:flex;border:1px solid #e3dccf;border-color:light-dark(#e3dccf,#4a4036);border-radius:16px;
  background:#fffdf9;background:light-dark(#fffdf9,#2b241e);
  box-shadow:0 1px 2px rgba(42,31,22,.05),0 8px 28px rgba(42,31,22,.10)}
.biru-panel[data-signed-in="true"]{width:min(560px,100%)}
.biru-panel[data-signed-in=false]{width:min(456px,100%);background:light-dark(#fff,#242322);border-color:light-dark(#e4e2df,#484541)}
.biru-access{--ba-line:light-dark(#dedbd7,#504d49);--ba-muted:light-dark(#66615c,#beb9b4);--ba-fill:light-dark(#f4f3f1,#353432);color:var(--dsw-alias-label-primary);line-height:1.5;overflow-wrap:anywhere}
.biru-access.biru-settings-auth{width:min(100%,400px);margin-inline:auto;padding-block:clamp(12px,6vh,64px) 24px}
.biru-access .biru-wordmark{justify-content:center;font-size:22px;gap:8px;margin-bottom:22px}
.biru-access .biru-panel-head{margin:0;padding:0}
.biru-access .biru-auth-tabs{border:0;background:var(--ba-fill);padding:4px;border-radius:11px;gap:4px}
.biru-access .biru-auth-tabs button{font:inherit;font-size:14px;color:var(--ba-muted);border:0;min-height:38px;border-radius:8px;padding:6px 8px;cursor:pointer}
.biru-access .biru-auth-tabs button[aria-selected=true]{color:inherit;font-weight:600;background:light-dark(white,#504b46);box-shadow:0 1px 3px #0002}
.biru-access .biru-unified-auth{gap:16px}
.biru-access .biru-auth-form{gap:14px}
.biru-access .biru-auth-field{gap:6px;font-size:13px;font-weight:500}
.biru-access .biru-input{height:44px;background:light-dark(#fff,#292827);font-weight:400;font-size:15px}
.biru-access .biru-input:not(:focus){border-color:var(--ba-line)}
.biru-access .biru-auth-field .biru-btn{height:auto;min-height:44px;white-space:normal;max-width:100%;font-size:13px}
.biru-access .biru-auth-form>.biru-btn[data-kind=primary]{font-size:15px;border-radius:9px;height:46px;margin:0;font-weight:600}
.biru-access .biru-auth-form>.biru-btn[data-kind=primary]:disabled{opacity:1;background:var(--ba-fill);color:var(--ba-muted)}
.biru-access .biru-auth-links,.biru-access .biru-options{display:flex;align-items:center;justify-content:space-between;gap:4px 12px;flex-wrap:wrap}
.biru-access .biru-auth-remember{font-size:13px;color:var(--ba-muted);min-height:30px;cursor:pointer}
.biru-access .biru-auth-remember input{margin:0;width:15px;height:15px}
.biru-access .biru-linky,.biru-access .biru-link-sign-in summary{min-height:28px;line-height:28px;font-size:13px;font-weight:500}
.biru-access .biru-options .biru-linky,.biru-access .biru-link-sign-in summary,.biru-access .biru-legal a{color:var(--ba-muted)}
.biru-access .biru-link-sign-in{border-color:var(--ba-line);padding-top:10px}
.biru-access .biru-auth-links{justify-content:center;margin-top:-8px}
.biru-access .biru-legal{display:flex;justify-content:center;gap:18px;margin-top:8px}
.biru-access .biru-sign-in-footer{margin-top:6px}
.biru-access .biru-sign-in-footer .biru-hint,.biru-access .biru-legal a{font-size:12px;color:var(--ba-muted)}
.biru-access :is(button,a,summary):focus-visible{outline:2px solid light-dark(#a8341f,#ee8f78);outline-offset:2px}
@media(any-pointer:coarse){.biru-access .biru-linky,.biru-access .biru-link-sign-in summary,.biru-access .biru-auth-tabs button{min-height:44px;line-height:44px;padding-block:0}}
.biru-main{position:relative;flex:1;min-width:0;padding:24px;overflow-y:auto;box-sizing:border-box}
@media (max-width:552px){
  .biru-panel{flex-direction:column;overflow:auto}
  .biru-main{flex:none;overflow:visible;padding:20px}
}
.biru-sign-in{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
.biru-sign-in .biru-field{flex-wrap:wrap}
.biru-sign-in .biru-input{flex-basis:10ch}
.biru-sign-in .biru-notice,.biru-auth-form .biru-notice{line-height:1.55}
.biru-panel .biru-btn:focus-visible,.biru-auth-tabs button:focus-visible{outline:2px solid var(--biru-accent)}
.biru-sign-in .biru-btn{border-radius:12px}
.biru-link-sign-in{min-width:0;border-top:1px solid #e3dccf;border-top-color:light-dark(#e3dccf,#4a4036);padding-top:12px;margin-top:4px}
.biru-link-sign-in summary{width:fit-content;font-size:13px;font-weight:650;color:#a8341f;color:light-dark(#a8341f,#ee8f78);cursor:pointer}
.biru-link-sign-in summary:hover{text-decoration:underline}
.biru-link-sign-in[open] summary{margin-bottom:10px}
.biru-sign-in-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-top:14px}
.biru-sign-in-footer .biru-hint{margin:0}
.biru-unified-auth,.biru-auth-form{display:grid;gap:12px;min-width:0}
.biru-device-dialog{background:light-dark(#fffdf9,#2b241e);color:var(--dsw-alias-label-primary);border:1px solid currentColor;border-radius:12px;max-width:min(360px,85vw);overflow-wrap:anywhere}
.biru-device-dialog::backdrop{background:rgb(0 0 0 / .35)}
.biru-unified-auth h3{font-size:15px;margin:0}
.biru-auth-tabs,.biru-auth-links{display:flex;gap:12px;flex-wrap:wrap}
.biru-auth-tabs{border-bottom:1px solid var(--dsw-alias-border-l1)}
.biru-auth-tabs button{flex:1;padding:6px 12px 10px;border:0;border-bottom:2px solid transparent;
  color:var(--dsw-alias-label-secondary);background:none;cursor:pointer;font:inherit}
.biru-auth-tabs button[aria-selected="true"]{color:light-dark(#a8341f,#ee8f78);border-bottom-color:currentColor;font-weight:650}
.biru-auth-form details[open] + .biru-invite-error{display:none}
.biru-auth-field,.biru-auth-field .biru-field{min-width:0}
.biru-auth-field .biru-field{flex-wrap:wrap}
.biru-auth-field .biru-input{flex-basis:9ch;box-sizing:border-box}
.biru-auth-field{display:grid;gap:4px;font-size:12px}
.biru-auth-field .biru-btn,.biru-auth-field .biru-input{font-size:14px}
.biru-auth-remember{display:flex;align-items:center;gap:6px;font-size:12px}
.biru-auth-remember input{accent-color:#a8341f}
.biru-auth-form > .biru-btn[data-kind="primary"]{min-height:44px;justify-content:center;margin-top:0}
.biru-unified-auth .biru-link-sign-in{margin-top:0}
.biru-seal{width:40px;height:40px;border-radius:8px;flex:none;display:flex;align-items:center;justify-content:center;
  background:var(--biru-accent);color:#fffdf9;color:light-dark(#fffdf9,#1c1a18);
  font-size:22px;font-weight:700;line-height:1}
.biru-notice{font-size:13px;line-height:1.5;margin:0;color:var(--dsw-alias-label-secondary)}
.biru-notice[data-kind="error"]{color:var(--dsw-alias-state-error-primary);font-weight:600}
.biru-linky{border:0;background:transparent;padding:0;font:inherit;font-size:13px;color:#a8341f;
  color:light-dark(#a8341f,#ee8f78);cursor:pointer}
.biru-linky:hover{text-decoration:underline}
.biru-codebox{position:relative;height:48px}
.biru-codes{display:flex;gap:8px;height:48px}
.biru-cell{flex:1 1 0;min-width:0;height:48px;box-sizing:border-box;border:1px solid #e3dccf;border-color:light-dark(#e3dccf,#4a4036);
  border-radius:8px;background:#f7f4ee;background:light-dark(#f7f4ee,#241e18);
  display:inline-flex;align-items:center;justify-content:center;font-size:20px;font-style:normal;font-weight:650;
  color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums}
.biru-cell.on{border-color:#a8341f;border-color:light-dark(#a8341f,#ee8f78)}
.biru-code-input{position:absolute;inset:0;width:100%;height:48px;box-sizing:border-box;margin:0;padding:0 12px;border:0;
  background:transparent;color:transparent;caret-color:transparent}
.biru-code-input:focus{outline:none}
.biru-codebox:focus-within .biru-cell{box-shadow:0 0 0 3px color-mix(in srgb, #a8341f 16%, transparent)}
.biru-panel .biru-btn[data-kind="primary"]{width:100%;height:48px;font-size:16px;margin-top:8px;justify-content:center}
.biru-sign-in > .biru-btn[data-kind="primary"]{margin-top:0}
.biru-panel-head{padding-right:24px;margin-bottom:16px}
.biru-title{margin:0;font-size:19px;line-height:1.6;font-weight:700;color:var(--dsw-alias-label-primary)}
.biru-panel-head .biru-icon-btn{position:absolute;top:8px;right:8px;display:grid;place-items:center;flex:none;width:32px;height:32px;padding:0;border:0;
  background:transparent;border-radius:8px;color:var(--dsw-alias-label-secondary);cursor:pointer}
.biru-panel-head .biru-icon-btn:hover{background:light-dark(#efeae0,#40302b)}
.biru-sub{margin:4px 0 0;font-size:12.5px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.biru-section{margin-top:14px;padding-top:12px;border-top:1px solid var(--dsw-alias-border-l1)}
.biru-sect{margin-top:20px;padding-top:16px;border-top:1px solid #e3dccf;border-top-color:light-dark(#e3dccf,#4a4036)}
.biru-sect-title{margin:0;font-size:13px;font-weight:600;color:var(--dsw-alias-label-primary)}
.biru-sect-hint{margin:4px 0 0;font-size:12px;line-height:1.55;color:var(--dsw-alias-label-secondary)}
.biru-fgroup{margin-top:12px}
.biru-flabel{display:block;margin-bottom:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.biru-field{display:flex;align-items:stretch;gap:8px}
.biru-field .biru-btn{height:48px;padding:0 14px;white-space:nowrap}
.biru-input{flex:1;min-width:0;height:48px;padding:0 12px;border-radius:8px;font:inherit;font-size:16px;
  border:1px solid #e3dccf;border-color:light-dark(#e3dccf,#4a4036);background:#f7f4ee;background:light-dark(#f7f4ee,#241e18);
  color:var(--dsw-alias-label-primary);box-sizing:border-box}
.biru-input:focus,:is(.biru-panel,.biru-unified-auth,.biru-hub) .biru-input:focus{
  --biru-field-focus:#a8341f;outline:none;border-color:var(--biru-field-focus);
  box-shadow:inset 0 0 0 1px var(--biru-field-focus)}
@supports (color:light-dark(black,white)){
  .biru-input:focus,:is(.biru-panel,.biru-unified-auth,.biru-hub) .biru-input:focus{--biru-field-focus:light-dark(#a8341f,#ee8f78)}}
@media (forced-colors:active){
  .biru-input:focus,:is(.biru-panel,.biru-unified-auth,.biru-hub) .biru-input:focus{outline:2px solid Highlight;outline-offset:-2px;box-shadow:none}}
.biru-field .biru-btn:not([data-kind="primary"]){background:transparent;color:var(--dsw-alias-label-secondary);
  border-color:#e3dccf;border-color:light-dark(#e3dccf,#4a4036)}
.biru-hint{margin-top:6px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.biru-hint[data-kind="error"]{color:var(--dsw-alias-state-error-primary)}
.biru-section .biru-btn{height:30px}
.biru-facts{display:flex;margin-top:12px}
.biru-fact{flex:1;min-width:0;padding:2px 0}
.biru-fact+.biru-fact{border-left:1px solid var(--dsw-alias-border-l1);padding-left:14px;margin-left:14px}
.biru-fact span{display:block;font-size:11px;color:var(--dsw-alias-label-secondary)}
.biru-fact b{display:block;margin-top:2px;font-size:14px;line-height:1.35;font-weight:650;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.biru-toast{position:fixed;left:50%;bottom:88px;transform:translateX(-50%);z-index:950;
  padding:8px 14px;border-radius:999px;font-size:13px;background:var(--dsw-alias-bg-overlay);
  border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-primary);
  box-shadow:0 10px 30px rgba(0,0,0,.22)}
.biru-wordmark{display:flex;align-items:center;gap:8px;letter-spacing:.04em}
.biru-panel[data-signed-in=true] .biru-panel-head{margin-bottom:0}
.biru-wordmark+div .biru-status,.biru-panel[data-signed-in=true] .biru-status{margin:6px 0 0}
.biru-hub{container-type:inline-size;--br-muted:light-dark(#696560,#bcb6af);--br-line:light-dark(#e6e3df,#484541);--br-red:light-dark(#ab3522,#ff9984);--br-wash:light-dark(#fff5f1,#412b27);--br-fill:light-dark(#f5f4f2,#373532)}
.biru-hub .biru-toolbar,.biru-detail,.biru-balance,.biru-checkout{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap}
.biru-hub .biru-toolbar{border-top:1px solid var(--br-line);margin-top:18px;padding-top:12px;justify-content:flex-start;gap:4px;font-size:16px}
.biru-toolbar b{margin-right:auto;font-weight:600}
.biru-hub .biru-nav,.biru-hub .biru-meter,.biru-categories button{appearance:none;background:transparent;border:none;color:inherit;padding:0;font:inherit;cursor:pointer;border-radius:6px;min-height:36px}
.biru-hub .biru-nav{display:inline-flex;align-items:center;gap:4px;font-size:13px;color:var(--br-muted)}
.biru-toolbar .biru-nav{width:36px;justify-content:center}
.biru-nav .biru-glyph{width:16px;height:16px}
.biru-hub :is(.biru-nav,.biru-meter):hover{color:var(--br-red)}
.biru-toolbar .biru-nav:hover{background:var(--br-fill)}
.biru-balance{padding:22px 0 6px;align-items:center}
.biru-balance span,.biru-detail span,.biru-meter span,.biru-detail small,.biru-caption{font-size:13px;color:var(--br-muted)}
.biru-amount{font-size:clamp(30px,8cqi,44px);font-weight:600;letter-spacing:-.035em;line-height:1.3}
.biru-amount small{font-size:14px;font-weight:400;letter-spacing:0}
.biru-hub .biru-btn.biru-action[data-kind=primary]{width:auto;min-height:44px;margin:0;font-size:14px;font-weight:600;padding:8px 20px;border-radius:9px;background:#c8442f;color:white}
.biru-hub .biru-btn.biru-action[data-kind=primary]:hover:not(:disabled){background:#ad3623;color:white}
.biru-ledger{border-top:1px solid var(--br-line);padding-top:15px;margin-top:18px}
.biru-meters{display:grid;grid-template-columns:1fr 1fr;padding:14px 0 6px}
.biru-hub .biru-meter{text-align:left;display:grid;gap:4px}
.biru-meter strong{font-size:19px;font-weight:550}
.biru-meter+.biru-meter{border-left:1px solid var(--br-line);border-radius:0;padding-left:8%}
.biru-categories{display:grid;grid-template-columns:repeat(3,1fr);background:var(--br-fill);padding:4px;border-radius:10px;margin-top:14px}
.biru-categories button{font-size:14px;color:var(--br-muted)}
.biru-categories button[aria-pressed=true]{background:light-dark(white,#504b46);color:inherit;font-weight:600;box-shadow:0 1px 3px #0002}
.biru-caption{margin:14px 0 10px}
.biru-choices{display:grid;gap:6px}
.biru-hub .biru-btn.biru-plane{display:grid;grid-template-columns:16px minmax(0,1fr) minmax(0,1fr) auto 72px;gap:10px;text-align:left;font:inherit;min-height:56px;padding:10px 14px;background:transparent;color:inherit;border:1px solid var(--br-line);border-radius:10px;white-space:normal;width:100%;box-sizing:border-box}
.biru-hub .biru-plane:hover:not(:disabled){background:var(--br-fill)}
.biru-hub .biru-plane[data-on=true]:not(:disabled){border-color:var(--br-red);background:var(--br-wash)}
.biru-pick{width:16px;height:16px;box-sizing:border-box;border:1px solid var(--br-muted);border-radius:50%}
.biru-plane[data-on=true] .biru-pick{border:5px solid var(--br-red)}
.biru-plane-name,.biru-plane-price{font-weight:600;font-size:16px}
.biru-plane-price{text-align:right}
.biru-unit,.biru-plane-meta{font-size:12px;color:var(--br-muted)}
.biru-checkout{margin-top:18px;padding-top:16px;border-top:1px solid var(--br-line)}
.biru-checkout .biru-foot{margin:0}
.biru-checkout .biru-consent-agree{margin-top:2px;accent-color:var(--br-red)}
.biru-checkout .biru-consent-agree .biru-btn{color:var(--br-red);min-height:30px}
.biru-hub :is(.biru-nav,.biru-meter,.biru-categories button,.biru-plane,.biru-action):focus-visible{outline:2px solid var(--br-red);outline-offset:2px}
@container (max-width:475px){
  .biru-hub .biru-btn.biru-plane{grid-template-columns:16px 1fr auto;gap:1px 10px;padding:9px 12px}
  .biru-pick{grid-row:1/3}.biru-plane-meta{grid-area:2/2}.biru-unit{grid-area:2/3;text-align:right}.biru-plane-price{grid-area:1/3}
  .biru-checkout .biru-foot,.biru-checkout .biru-foot .biru-action[data-kind=primary]{width:100%}
  .biru-hub .biru-balance .biru-action[data-kind=primary]{padding-inline:12px}
}
@media(any-pointer:coarse){.biru-hub .biru-nav,.biru-categories button{min-height:44px}}
@media(forced-colors:active){.biru-hub [aria-pressed=true]{outline:2px solid Highlight;outline-offset:-3px}}
.biru-qr{display:block;width:168px;height:168px;margin:10px auto;background:#fff;border-radius:10px;
  padding:8px;box-sizing:border-box}
.biru-code{font-size:20px;font-weight:700;letter-spacing:.18em;text-align:center;
  color:var(--dsw-alias-label-primary)}
.biru-panel[data-signed-in="true"] .biru-brand{display:none}
.biru-status,.biru-hub{overflow-wrap:anywhere;min-width:0;font-variant-numeric:tabular-nums}
.biru-hub{font-size:14px;line-height:1.55;color:var(--dsw-alias-label-primary)}
.biru-hub .biru-foot,.biru-hub .biru-line,.biru-hub .biru-days,.biru-hub .biru-plane,.biru-hub .biru-field{flex-wrap:wrap;align-items:center}
.biru-hub .biru-days{margin:0}
.biru-hub .biru-btn,.biru-hub .biru-day{max-width:100%;height:auto;min-height:36px;white-space:normal;justify-content:center}
.biru-hub .biru-plane{justify-content:flex-start;min-height:46px}
.biru-hub .biru-plane span{white-space:normal}
.biru-hub .biru-field input{flex-basis:13ch}
.biru-hub .biru-qr{max-width:100%;height:auto}
.biru-hub :is(button,summary,a,input,article):focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.biru-entry{width:100%;padding:12px 0;background:transparent;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);text-align:start;color:inherit;font:inherit}
.biru-trend{display:grid;grid-template-columns:auto minmax(12px,1fr) auto;gap:8px;align-items:center;font-size:12px;line-height:2}
.biru-trend>span:nth-child(2){height:6px;background:var(--dsw-alias-bg-layer-2);border-radius:3px}
.biru-trend i{display:block;border-radius:3px;height:100%;background:light-dark(#C8442F,#F08A75)}
.biru-hub .biru-foot>b{margin-inline-end:auto}
@media(any-pointer:coarse){.biru-hub .biru-btn,.biru-hub .biru-day{min-height:44px}}
.biru-pay-ok{color:var(--dsw-alias-state-success-primary);font-weight:600}
.biru-badge[data-state="ok"]{color:var(--dsw-alias-state-success-primary)}
`

    // ---- 词典

    const zh = {
      'card.notDelivered': '原回复已保留。查账只能核对扣字，无法补回成稿。',
      'card.query': '查询结算',
      'card.number': '请求号',
      'card.copyNumber': '复制请求号',
      'card.numberCopied': '已复制请求号。',
      'card.manual': '未能自动复制。请选中下方请求号手动复制。',
      'card.noNumber': '没有可核对的请求号。请用原账号查看用量。',
      'card.waiting': '结算还在处理中，请稍后再查。',
      'card.absent': '当前账号查不到这笔记录。请核对账号或稍后再查。',
      'card.offline': '网络连接失败，请恢复连接后再查。',
      'card.checkFailed': '暂时无法核对这笔结算，请稍后再查。',
      'card.signInAgain': '登录状态已变化，请登录原账号后再查。',
      'card.help': '有疑问可在网页版顶部选「客服」，或在菜单选「联系客服」。无需发送原文。',
      'card.review': '需核对段落',
      'card.denied': '服务未能交付完整结果，原回复已保留。',
      'card.changed': '账号已切换，结果未显示。请用原账号查询结算。',
      'card.edited': '原回复已变化，结果未显示。请查询原单结算。',
      'card.cost': '再次发起润色可能扣字。',
      'card.incomplete': '未收到完整结果',
      'card.compare': '原回复已保留。以下文字仅供对照，不能作为整稿使用。',
      'card.missing': '原回复已保留。请按原单号查询结算，查账无法补回成稿。',
      'card.again': '重新润色会另开一单，可能再次扣字。',
      'card.newOrder': '另开一单润色',
      'card.history': '查看用量',
      'card.pending': '实扣待确认',
      'card.ack': '确认收到并扣 {n} 字',
      'card.ackWait': '请核对成稿。5 分钟内未确认，预占字数将释放。',
      'card.ackUnknown': '尚未确认扣字结果。可重试本单确认或查询结算。',
      'card.ackClosed': '确认入口已关闭，请查询原单结算。',
      'card.noQuota': '不扣笔润字数',
      'reason.charged': '按实际用量扣字',
      'reason.free_retry': '免费重试',
      'reason.near_unchanged': '几乎原样',
      'reason.failed': '处理失败',
      'reason.cancelled': '已取消',
      'reason.released': '预留额度已释放',
      'outcome.ok': '成功',
      'outcome.error': '失败',
      'outcome.cancelled': '取消',
      'outcome.unchanged': '几乎原样，未扣字',
      'outcome.unknown': '结果未知',
      'source.api': 'API',
      'source.dsh': 'DSH',
      'source.desktop': '桌面版',
      'source.web': '网页版',
      'grant.monthly': '月度',
      'grant.trial': '试用',
      'grant.addon': '加油包',
      'grant.pack': '字数包',
      'grant.referral': '推荐奖励',
      'grant.compensation': '补偿',
      'hub.overview': '账号概览',
      'hub.quota': '额度明细',
      'hub.history': '使用记录',
      'hub.unconfirmed': '实扣待核实',
      'hub.processed': '服务处理成功',
      'hub.security': '账号安全',
      'hub.purchase': '购买与开通',
      'hub.refresh': '刷新',
      'hub.back': '返回概览',
      'hub.unknown': '暂不可查',
      'hub.empty': '暂无记录',
      'hub.notFound': '当前账号近 30 天没有这条记录。请确认登录账号和日期。',
      'hub.all': '查看全部记录',
      'hub.more': '加载更多',
      'hub.articles': '完成 {n} 篇',
      'hub.today': '今天',
      'hub.todayCharge': '今日实扣',
      'hub.week': '近 7 天实扣',
      'hub.asOf': '截至（上海时间）',
      'hub.updated': '更新于',
      'hub.nextExpiry': '最近到期',
      'hub.noExpiry': '近期没有到期额度',
      'hub.expires': '到期时间',
      'hub.permanent': '无到期日',
      'hub.estimate': '约 {n} 篇千字稿',
      'hub.burn': '按近 7 天用量，预计 {date} 用完',
      'hub.usable': '可用批次',
      'hub.frozen': '冻结批次',
      'hub.expired': '已失效或用完',
      'hub.verified': '已验证',
      'hub.unverified': '未验证',
      'hub.set': '已设置',
      'hub.unset': '未设置',
      'hub.link': '前往网页版生成一次性码',
      'hub.readError': '读取失败，请刷新重试。',
      'hub.cursor': '分页已失效，请刷新记录。',
      'hub.failure': '最近未完成',
      'hub.lastOrder': '最近订单',
      'hub.restored': '已找回原订单，仅查询状态。订单备注码和到期时间',
      'hub.orderUnknown': '订单状态暂不可查，请查询原订单，避免重复付款。',
      'hub.queryOrder': '查询原订单',
      'device.title': '受信任设备',
      'device.here': '本机',
      'device.count': '{n} 个入口',
      'device.seen': '最近使用',
      'device.full': '已达 3 台受信任设备',
      'device.help': '同一台电脑可共用一个名额。返回登录后，点「关联已有设备」，输入已登录入口生成的关联码。',
      'device.link': '关联已有设备',
      'device.secret': '关联码可直接登录账号，仅限本人在同一台电脑使用。5 分钟内有效，仅可使用一次，切勿分享。',
      'device.risk': '所选设备上的所有浏览器和插件都将退出，未签收的成稿可能无法确认。',
      'device.replace': '确认替换并登录',
      'device.expired': '选择已失效或结果未确认，请重新登录。',
      'device.refresh': '刷新设备',
      'device.issue': '生成关联码',
      'device.confirmCode': '确认生成',
      'device.revoke': '退出整台设备',
      'device.confirmRevoke': '确认退出',
      'device.cancel': '取消',
      'device.share': '同一台电脑上的浏览器和笔润插件可共用一个名额，每台最多 5 个入口。',
      'auth.register': '注册',
      'auth.invite': '邀请码（选填）',
      'auth.inviteBad': '请输入 8 位邀请码，不含 I、O、0、1。',
      'auth.emailBad': '请输入有效邮箱。',
      'auth.setOrChange': '设置或修改密码',
      'auth.title': '笔润账号',
      'pop.confirm': ' · 再点开始',
      'auth.registerAndLogin': '注册并登录',
      'auth.password': '密码',
      'auth.newPassword': '新密码',
      'auth.emailCode': '邮箱验证码',
      'auth.send': '发送验证码',
      'auth.emailSent': '邮箱验证码已发送。',
      'auth.smsSent': '请查收短信验证码。',
      'auth.recoverSent': '若账号已绑定手机，请查收短信。',
      'auth.boundPhone': '使用账号已绑定的手机号接收短信验证码。',
      'auth.remember': '保持登录 180 天',
      'auth.usePassword': '使用密码登录',
      'auth.useEmail': '使用邮箱验证码登录',
      'auth.forgot': '忘记密码？',
      'auth.back': '返回登录',
      'auth.recover': '找回密码',
      'auth.change': '修改密码',
      'auth.updated': '密码已更新。',
      'auth.working': '正在提交…',
      'auth.passwordLength': '密码需为 12–128 个字符。',
      'auth.retry': '重试',
      'auth.logoutUnconfirmed': '已退出本机，服务端会话撤销尚未确认。',
      'auth.policyError': '暂时无法确认登录方式，请重试。',
      'strip.settings': '笔润 · 账号与用量',
      'strip.run': '润',
      'strip.runLabel': '润 · 选择处理方式',
      'pop.desc.free-article': '删冗句 · 免登录',
      'pop.desc.free-novel': '精简叙述 · 免登录',
      'pop.desc.polish-article': '理顺语句 · 用额度',
      'pop.desc.polish-novel': '润色叙述 · 用额度',
      'pop.desc.plus-article': '删冗句再润色 · 用额度',
      'pop.desc.plus-novel': '精简叙述再润色 · 用额度',
      'pop.freeT': '脱水',
      'pop.polishT': '润色',
      'pop.plusT': '增强润色',
      'pop.article': '文章',
      'pop.novel': '小说',
      'pop.account': '账号与设置',
      'range.body': '正文',
      'range.full': '整条回复',
      'range.selected': '已选',
      'range.manual': '请选择正文',
      'range.adjust': '调整范围',
      'range.done': '用这段',
      'range.reset': '恢复自动识别',
      'range.help': '拖选要处理的正文，至少 20 字。',
      'range.count': '{n} 字',
      'range.unavailable': '正文不可用，请刷新后重选。',
      'range.enhanced': '会话模型脱水完成，笔润服务未能交付成稿。原回复已保留。',
      'range.source': '原稿范围 · {n} 字',
      'bar.left': '剩余',
      'bar.chars': '字',
      'pay.planLocale': 'zh',
      'bar.planUntil': '套餐至 {date}',
      'bar.planNone': '无有效套餐',
      'bar.detail': '详情',
      'bar.signIn': '登录',
      'bar.openWeb': '打开网页版',
      'bar.codeSent': '验证码已发往 {email}',
      'bar.continue': '继续登录',
      'hint.free': '会话模型 · tokens 暂不可查',
      'hint.polish': '笔润润色管线 · 按字数扣额度',
      'hint.plus': '先脱水再润色 · 模型额度 + 扣字',
      'hint.account': '注册 / 开通 / 续费 · 打开笔润网页',
      'panel.period': '本周期剩余',
      'panel.buy': '开通 / 充值',
      'panel.consentTitle': '使用确认',
      'panel.consentAgree': '我已阅读并同意以上内容',
      'panel.consentSubmit': '同意并继续',
      'panel.usageTitle': '处理统计',
      'usage.days': '近 {n} 天',
      'usage.note': '次数含失败和取消，平均耗时只算完成的请求。',
      'usage.run': '次',
      'usage.char': '字',
      'usage.avg': '平均',
      'consent.terms': '用户协议',
      'consent.privacy': '隐私政策',
      'consent.no_label_request': '标识义务说明',
      'phone.title': '绑定手机号',
      'phone.hint': '润色前需要完成手机号实名核验。填手机号，收短信码，5 分钟内填回来。',
      'phone.grace': '请在 {date} 前绑定手机号，之后将无法润色；不愿绑定可联系客服退款。',
      'phone.blocked': '绑定截止时间已过。绑好手机号后即可继续使用润色。',
      'phone.now': '请先绑定手机号，再使用润色。',
      'phone.verified': '手机号已绑定。',
      'phone.number': '手机号',
      'phone.code': '短信验证码',
      'phone.send': '获取短信验证码',
      'phone.bind': '绑定并继续',
      'phone.sending': '发送中…',
      'phone.binding': '绑定中…',
      'phone.sent': '短信已发送，5 分钟内有效。',
      'phone.bad': '请输入中国大陆手机号（11 位，不含 170/171）。',
      'pay.title': '开通 / 充值',
      'pay.pick': '单价按万字折算，实付金额以订单为准。',
      'pay.ack': '我已阅读并同意',
      'pay.needAck': '请先勾选同意购买须知',
      'pay.creating': '正在创建订单…',
      'pay.buyPlan': '购买 {name} {price}',
      'pay.waiting': '等待付款 · 付款后需人工核对，最多 24 小时开通',
      'pay.amountLine': '用支付宝扫码，付 {amount}',
      'pay.codeHint': '付款时把这 6 位备注码填进支付宝备注',
      'pay.copy': '复制',
      'pay.copied': '已复制',
      'pay.qrAlt': '收款码',
      'pay.qrFail': '收款码显示不了，没有扣款。点下面重新显示，或找客服微信。',
      'pay.qrRetry': '重新显示收款码',
      'pay.opened': '已开通',
      'pay.openedFallback': '订单已开通，到账明细暂不可用。',
      'pay.arrived': '{quota}，已到账。',
      'pay.validUntil': '有效至 {date}',
      'pay.expired': '订单已关闭。付过款找客服微信核对，没付款重新下单。',
      'pay.cancelled': '订单已取消。付过款找客服微信核对，没付款重新下单。',
      'pay.goAlipay': '去支付宝付款',
      'pay.alipayNote': '在打开的页面完成付款，开通状态以账户显示为准。付款后回到这里，余额会自动刷新。',
      'pay.again': '再买一档',
      'pay.closeOrder': '关闭',
      'pay.blockedMonthly': '当前月卡未到期，到期前 7 天可续费。',
      'pay.blockedAddon': '加油包要配合月卡使用。先开通月卡，再买加油包。',
      'pay.createFailed': '订单没建成，没有扣款。稍后重试，仍不行找客服微信。',
      'pay.terms': '购买须知',
      'panel.signedAs': '已登录 {email}',
      'panel.device': '本机按网页入口注册，不占桌面端的两台设备名额。',
      'panel.loginTitle2': '登录笔润',
      'panel.free': '免费脱水无需登录',
      'panel.prices': '查看套餐',
      'panel.keep': '在此设备保持登录',
      'panel.legacy': '用邮箱验证码登录，首次验证即注册。登录后按提示绑定手机。',
      'panel.continue': '登录或注册',
      'panel.signup': '第 1 步，共 2 步。设置密码并验证邮箱。',
      'auth.next': '下一步',
      'auth.mobileStep': '第 2 步，共 2 步。填写手机号，再点「发送验证码」接收短信。',
      'auth.editEmail': '返回验证邮箱',
      'auth.emailExpired': '邮箱验证码有误或已过期，请重新验证邮箱。',
      'auth.checkBoth': '请核对短信验证码。若邮箱验证码已过期，请返回验证邮箱。',
      'auth.oldAccount': '还没设置密码？用邮箱验证码登录后，在账号安全中绑定手机、设置密码。',
      'auth.setupLater': '绑定手机后可在账号安全中设置密码。两次短信至少间隔 60 秒，若已达每日上限，可改天再设置。',
      'panel.codeNotice': '没收到？查垃圾箱，1 分钟后可重发',
      'panel.linkSect': '用网页版一次性码登录',
      'panel.linkCode': '一次性码（8 位）',
      'panel.linkHint': '在网页版账号菜单选「登录其他设备」，获取 8 位码，5 分钟内有效。',
      'panel.linkLogin': '登录',
      'panel.linking': '登录中…',
      'menu.article': '文',
      'menu.novel': '小',
      'mode.freeArticle': '文章脱水',
      'mode.freeNovel': '小说脱水',
      'mode.polishArticle': '文章润色',
      'mode.polishNovel': '小说润色',
      'mode.plusArticle': '文章增强润色',
      'mode.plusNovel': '小说增强润色',
      'card.running': '正在核对额度',
      'card.dryCount': '正在脱水 · 已生成 {n} 字', 'card.dry': '正在脱水', 'card.polish': '正在润色', 'card.queue': '排队中 · 前面 {n} 单',
      'card.live': '已收到 {n} 字 · 未完成',
      'card.done': '已完成',
      'card.failed': '未完成',
      'card.cancelled': '已取消',
      'card.cancel': '取消',
      'repeat.title': '再次提交{mode}？',
      'repeat.reason': '将用当前账号另开一单，可能再次扣字。若上次结算不明，请先查询原单。',
      'repeat.model': '增强润色还会调用会话模型，可能产生额外费用。',
      'repeat.accept': '确认另开一单',
      'repeat.switched': '登录状态已变更。请核对账号，再从原回复发起。',
      'repeat.changed': '未能确认是同一账号，请检查登录状态后重试。',
      'card.risk': '原文约 {source} 字，笔润可用 {balance} 字，余额可能不足。继续会先把正文发给当前会话模型，即使润色失败，模型服务商也可能收费。笔润实际扣字以服务端结算为准。',
      'card.continue': '继续增强',
      'card.expired': '确认已失效，请从原回复重新发起。',
      'card.download': '下载 TXT',
      'card.files': '下载的文件请自行保管，退出账号不会删除。',
      'card.requested': '请查看下载记录。若未下载，请复制成稿。',
      'card.unavailable': '当前环境不支持下载，请复制成稿。',
      'card.failedDownload': '无法发起下载，请复制成稿。',
      'card.invalidText': '部分字符无法原样写入 TXT，请复制成稿并核对。',
      'card.copy': '复制',
      'card.copied': '已复制',
      'card.toDraft': '替换输入框',
      'card.retry': '再来一次',
      'card.close': '收起',
      'card.freeMeter': '会话模型输入与输出合计 · {tokens} tokens',
      'card.freeMeterNoUsage': '会话模型 · tokens 暂不可查',
      'card.paidMeter': '笔润实扣 {charged} 字',
      'card.nearUnchanged': '几乎原样',
      'card.chars': '原文 {from} 字 → 成稿 {to} 字',
      'card.tooLong': '成稿比原文长，提示词要求不超原文，建议再来一次。',
      'card.login': '去登录',
      'card.subscribe': '去开通',
      'card.topup': '去充值',
      'card.account': '去账号中心',
      'panel.title': '笔润',
      'panel.sub': '免费，用你的模型；付费，走笔润润色。',
      'panel.close': '关闭',
      'panel.loggedIn': '已登录',
      'panel.loggedOut': '未登录',
      'panel.logout': '退出登录',
      'panel.email': '邮箱',
      'panel.code': '验证码',
      'panel.sendCode': '获取验证码',
      'panel.resendIn': '{n}s 后重发',
      'panel.doLogin': '登录',
      'panel.sending': '发送中…',
      'panel.verifying': '登录中…',
      'panel.loading': '读取中…',
      'panel.balance': '剩余字数',
      'panel.plan': '套餐',
      'panel.planNone': '无有效订阅',
      'panel.until': '至 {date}',
      'panel.needSession': '先在对话里点一次笔润按钮，或在这个页面稍后再试。',
      'panel.promptMiss': '提示词未安装，免费档与增强档不可用。',
      'panel.tagline': '润一润，\n有人味。',
      'panel.brandPlans': '文章与小说\n润色改写',
      'panel.hint': '正文不进服务端日志。',
      'error.login_required': '还没登录笔润账号，登录后就能润色。',
      'error.generic': '出了点问题，请重试。',
    }

    const en = {
      'card.notDelivered': 'The original reply is still available. Checking charges cannot recover the draft.',
      'card.query': 'Check settlement',
      'card.number': 'Request ID',
      'card.copyNumber': 'Copy request ID',
      'card.numberCopied': 'Request ID copied.',
      'card.manual': 'Copy failed. Select the request ID below and copy it manually.',
      'card.noNumber': 'No request ID available. View usage with the original account.',
      'card.waiting': 'Still processing the charge. Check again later.',
      'card.absent': 'No record found for this account. Check the account or try again later.',
      'card.offline': 'Connection lost. Reconnect and check again.',
      'card.checkFailed': 'Unable to verify this charge. Check again later.',
      'card.signInAgain': 'Sign in with the original account to check this charge.',
      'card.help': 'For help, open Biru web and choose 客服 at the top or 联系客服 in the menu. No draft needed.',
      'card.review': 'Review paragraphs',
      'card.denied': 'Delivery failed. The original reply is still available.',
      'card.changed': 'Account changed. The result is hidden. Check settlement with the original account.',
      'card.edited': 'The original reply changed. The result is hidden. Check the original request for charges.',
      'card.cost': 'Starting another request may use credits.',
      'card.incomplete': 'Incomplete result',
      'card.compare': 'Original reply preserved. Use the following text for comparison only.',
      'card.missing': 'Original reply preserved. Check the original order for charges. This cannot recover the draft.',
      'card.again': 'Polishing again starts a new request and may use more credits.',
      'card.newOrder': 'Start a new request',
      'card.history': 'View usage',
      'card.pending': 'Charge pending confirmation',
      'card.ack': 'Confirm receipt and charge {n} chars',
      'card.ackWait': 'Check the complete draft. Unconfirmed reservations are released after 5 minutes.',
      'card.ackUnknown': 'Charge unknown. Retry confirmation for this order or check settlement.',
      'card.ackClosed': 'Confirmation closed. Check settlement for this order.',
      'card.noQuota': 'No Biru quota used',
      'reason.charged': 'Usage charged',
      'reason.free_retry': 'Free retry',
      'reason.near_unchanged': 'Nearly unchanged',
      'reason.failed': 'Processing failed',
      'reason.cancelled': 'Cancelled',
      'reason.released': 'Reserved quota released',
      'outcome.ok': 'Completed',
      'outcome.error': 'Failed',
      'outcome.cancelled': 'Cancelled',
      'outcome.unchanged': 'Nearly unchanged, no charge',
      'outcome.unknown': 'Unknown result',
      'source.api': 'API',
      'source.dsh': 'DSH',
      'source.desktop': 'Desktop',
      'source.web': 'Web',
      'grant.monthly': 'Monthly plan',
      'grant.trial': 'Gift',
      'grant.addon': 'Add-on',
      'grant.pack': 'Character pack',
      'grant.referral': 'Referral reward',
      'grant.compensation': 'Compensation',
      'hub.overview': 'Overview',
      'hub.quota': 'Quota details',
      'hub.history': 'Usage history',
      'hub.unconfirmed': 'Charge unconfirmed',
      'hub.processed': 'Processed by the service',
      'hub.security': 'Account security',
      'hub.purchase': 'Plans and top-ups',
      'hub.refresh': 'Refresh',
      'hub.back': 'Back to overview',
      'hub.unknown': 'Unavailable',
      'hub.empty': 'No records yet',
      'hub.notFound': 'No match in the last 30 days. Check the account and date.',
      'hub.all': 'All records',
      'hub.more': 'Load more',
      'hub.articles': '{n} completed',
      'hub.today': 'Today',
      'hub.todayCharge': 'Charged today',
      'hub.week': 'Charged in 7 days',
      'hub.asOf': 'As of (Shanghai time)',
      'hub.updated': 'Updated',
      'hub.nextExpiry': 'Next expiry',
      'hub.noExpiry': 'No upcoming expiry',
      'hub.expires': 'Expires',
      'hub.permanent': 'No expiry',
      'hub.estimate': 'About {n} drafts of 1,000 characters',
      'hub.burn': 'Estimated to last until {date} based on the past 7 days',
      'hub.usable': 'Available',
      'hub.frozen': 'Frozen',
      'hub.expired': 'Expired or spent',
      'hub.verified': 'Verified',
      'hub.unverified': 'Unverified',
      'hub.set': 'Set',
      'hub.unset': 'Not set',
      'hub.link': 'Get a one-time code on the web',
      'hub.readError': 'Unable to load. Refresh to retry.',
      'hub.cursor': 'Page expired. Refresh history.',
      'hub.failure': 'Last incomplete request',
      'hub.lastOrder': 'Latest order',
      'hub.restored': 'Original order recovered. Status checks only. Reference and expiry',
      'hub.orderUnknown': 'Order status unavailable. Check the original order before paying again.',
      'hub.queryOrder': 'Check original order',
      'device.title': 'Trusted devices',
      'device.here': 'This device',
      'device.count': 'Browsers and plugins · {n}',
      'device.seen': 'Last used',
      'device.full': 'All 3 trusted device slots are in use',
      'device.help': 'On the same computer, return to sign-in and choose Link existing device to share a slot with a signed-in browser or plugin.',
      'device.link': 'Link existing device',
      'device.secret': 'This code signs you in once within 5 minutes. Use it only on this computer. Never share it.',
      'device.risk': 'All browsers and plugins on the selected device will sign out. Pending drafts may lose delivery confirmation.',
      'device.replace': 'Replace and sign in',
      'device.expired': 'Selection expired or unconfirmed. Sign in again.',
      'device.refresh': 'Refresh devices',
      'device.issue': 'Generate link code',
      'device.confirmCode': 'Generate code',
      'device.revoke': 'Sign out device',
      'device.confirmRevoke': 'Confirm sign-out',
      'device.cancel': 'Cancel',
      'device.share': 'Share one slot across up to 5 browsers and plugins on the same computer.',
      'auth.register': 'Register',
      'auth.invite': 'Invite code (optional)',
      'auth.inviteBad': 'Use 8 letters or digits, excluding I, O, 0 and 1.',
      'auth.emailBad': 'Enter a valid email address.',
      'auth.setOrChange': 'Set or change password',
      'auth.title': 'Biru account',
      'pop.confirm': ' · Tap again',
      'auth.registerAndLogin': 'Register and sign in',
      'auth.password': 'Password',
      'auth.newPassword': 'New password',
      'auth.emailCode': 'Email code',
      'auth.send': 'Send code',
      'auth.emailSent': 'Email code sent.',
      'auth.smsSent': 'Check your phone for a code.',
      'auth.recoverSent': 'If a phone is linked to this account, check your text messages.',
      'auth.boundPhone': 'The code is sent to the phone number linked to this account.',
      'auth.remember': 'Stay signed in for 180 days',
      'auth.usePassword': 'Use a password',
      'auth.useEmail': 'Use an email code',
      'auth.forgot': 'Forgot password?',
      'auth.back': 'Back to sign-in',
      'auth.recover': 'Reset password',
      'auth.change': 'Change password',
      'auth.updated': 'Password updated.',
      'auth.working': 'Submitting…',
      'auth.passwordLength': 'Use 12–128 characters.',
      'auth.retry': 'Try again',
      'auth.logoutUnconfirmed': 'Signed out here. Server revocation could not be confirmed.',
      'auth.policyError': 'Unable to check available sign-in methods. Try again.',
      'strip.settings': 'Biru account and usage',
      'strip.run': 'Biru',
      'strip.runLabel': 'Biru · choose processing',
      'pop.desc.free-article': 'Trim prose · No login',
      'pop.desc.free-novel': 'Trim narration · No login',
      'pop.desc.polish-article': 'Smooth prose · Uses quota',
      'pop.desc.polish-novel': 'Refine style · Uses quota',
      'pop.desc.plus-article': 'Trim + polish prose · Uses quota',
      'pop.desc.plus-novel': 'Trim + polish story · Uses quota',
      'pop.freeT': 'De-water',
      'pop.polishT': 'Polish',
      'pop.plusT': 'Deep polish',
      'pop.article': 'Post',
      'pop.novel': 'Novel',
      'pop.account': 'Account and settings',
      'range.body': 'Body',
      'range.full': 'Full reply',
      'range.selected': 'Selection',
      'range.manual': 'Select manuscript',
      'range.adjust': 'Adjust',
      'range.done': 'Use selection',
      'range.reset': 'Reset',
      'range.help': 'Select at least 20 characters.',
      'range.count': '{n} chars',
      'range.unavailable': 'Reload to select text.',
      'range.enhanced': 'First pass complete. Biru could not deliver the final text. Your reply is intact.',
      'range.source': 'Source · {n} chars',
      'bar.left': 'Left',
      'bar.chars': 'chars',
      'pay.planLocale': 'en',
      'pay.monthly_trial': 'Trial monthly',
      'pay.monthly_light_120k': 'Light monthly',
      'pay.monthly_plus_200k': 'Plus monthly',
      'pay.monthly_main': 'Standard monthly',
      'pay.monthly_premium': 'Premium monthly',
      'pay.pack_6m': '6M pack',
      'pay.pack_9m': '9M pack',
      'pay.pack_25m': '25M pack',
      'pay.addon_10k': 'Small add-on',
      'pay.addon_22k': 'Large add-on',
      'bar.planUntil': 'Plan until {date}',
      'bar.planNone': 'No active plan',
      'bar.detail': 'Details',
      'bar.signIn': 'Sign in',
      'bar.openWeb': 'Open Biru web',
      'bar.codeSent': 'Code sent to {email}',
      'bar.continue': 'Continue',
      'hint.free': 'Session model · tokens unavailable',
      'hint.polish': 'Biru polish pipeline · charged by chars',
      'hint.plus': 'De-water then polish · model + chars',
      'hint.account': 'Sign up, subscribe, renew · opens the Biru site',
      'panel.period': 'This period',
      'panel.buy': 'Subscribe / top up',
      'panel.consentTitle': 'Please confirm',
      'panel.consentAgree': 'I have read and agree to the above',
      'panel.consentSubmit': 'Agree and continue',
      'panel.usageTitle': 'Processing statistics',
      'usage.days': 'Last {n} days',
      'usage.note': 'Failures and cancellations count as runs; average time uses completed runs only.',
      'usage.run': 'runs',
      'usage.char': 'chars',
      'usage.avg': 'avg',
      'consent.terms': 'Terms of service',
      'consent.privacy': 'Privacy policy',
      'consent.no_label_request': 'AI labelling notice',
      'phone.title': 'Bind your phone number',
      'phone.hint': 'A verified phone number is required before polishing. Enter it, get the SMS code (valid 5 minutes).',
      'phone.grace': 'Bind your phone by {date}; after that polishing is paused. Prefer not to? Contact support for a refund.',
      'phone.blocked': 'The binding deadline has passed. Bind your phone to keep polishing.',
      'phone.now': 'Bind your phone first, then polish.',
      'phone.verified': 'Phone number bound.',
      'phone.number': 'Phone number',
      'phone.code': 'SMS code',
      'phone.send': 'Get SMS code',
      'phone.bind': 'Bind and continue',
      'phone.sending': 'Sending…',
      'phone.binding': 'Binding…',
      'phone.sent': 'SMS sent. Valid for 5 minutes.',
      'phone.bad': 'Enter a mainland China mobile number (11 digits, no 170/171).',
      'pay.title': 'Subscribe / top up',
      'pay.pick': 'Rates are rounded per 10k characters. The order shows the final price.',
      'pay.ack': 'I have read and agree to the',
      'pay.needAck': 'Please tick the purchase terms first',
      'pay.creating': 'Creating your order…',
      'pay.buyPlan': 'Buy {name} {price}',
      'pay.waiting': 'Waiting for payment · checked manually, activation within 24 hours',
      'pay.amountLine': 'Scan with Alipay and pay {amount}',
      'pay.codeHint': 'Put these 6 characters in the Alipay payment note',
      'pay.copy': 'Copy',
      'pay.copied': 'Copied',
      'pay.qrAlt': 'Payment QR code',
      'pay.qrFail': 'The QR code did not load; nothing was charged. Retry below or contact support.',
      'pay.qrRetry': 'Show the QR code again',
      'pay.opened': 'Activated',
      'pay.openedFallback': 'Order activated; credit details are unavailable.',
      'pay.arrived': '{quota} credited.',
      'pay.validUntil': 'Valid until {date}',
      'pay.expired': 'This order is closed. If you paid, contact support; otherwise order again.',
      'pay.cancelled': 'This order was cancelled. If you paid, contact support; otherwise order again.',
      'pay.goAlipay': 'Pay at Alipay',
      'pay.alipayNote': 'Complete payment on the page that opens; activation follows the account balance. Come back here and it refreshes.',
      'pay.again': 'Buy another',
      'pay.closeOrder': 'Close',
      'pay.blockedMonthly': 'The current monthly plan has not reached its renewal window yet.',
      'pay.blockedAddon': 'Add-on packs need an active monthly plan. Subscribe first.',
      'pay.createFailed': 'The order was not created and nothing was charged. Retry, or contact support.',
      'pay.terms': 'purchase terms',
      'panel.signedAs': 'Signed in as {email}',
      'panel.device': 'This machine registers as a web device and does not use the two desktop slots.',
      'panel.loginTitle2': 'Sign in to Biru',
      'panel.free': 'No sign-in needed to condense',
      'panel.prices': 'View plans',
      'panel.keep': 'Stay signed in on this device',
      'panel.legacy': 'Verify your email to sign in or create an account. Link a phone if prompted after sign-in.',
      'panel.continue': 'Sign in or register',
      'panel.signup': 'Step 1 of 2. Set a password and verify your email.',
      'auth.next': 'Next',
      'auth.mobileStep': 'Step 2 of 2. Enter your mobile number and select Send code to receive a text.',
      'auth.editEmail': 'Back to email verification',
      'auth.emailExpired': 'Your email code is incorrect or expired. Verify your email again.',
      'auth.checkBoth': 'Check your SMS code. If your email code expired, go back to verify your email.',
      'auth.oldAccount': 'No password yet? Sign in with an email code, then link your phone and set a password in Account security.',
      'auth.setupLater': 'Once your phone is linked, set a password in Account security whenever you like. Wait at least 60 seconds between texts. If you reach the daily limit, try another day.',
      'panel.codeNotice': 'No code? Check spam. Resend in 1 minute.',
      'panel.linkSect': 'Use a code from Biru web',
      'panel.linkCode': 'One-time code (8 digits)',
      'panel.linkHint': 'Choose Sign in on another device on Biru web. The 8-digit code expires in 5 minutes.',
      'panel.linkLogin': 'Sign in',
      'panel.linking': 'Signing in…',
      'menu.article': 'post',
      'menu.novel': 'novel',
      'mode.freeArticle': 'De-water post',
      'mode.freeNovel': 'De-water novel',
      'mode.polishArticle': 'Polish post',
      'mode.polishNovel': 'Polish novel',
      'mode.plusArticle': 'Deep polish post',
      'mode.plusNovel': 'Deep polish novel',
      'card.running': 'Checking quota',
      'card.dryCount': 'Condensing · {n} characters', 'card.dry': 'Condensing', 'card.polish': 'Polishing', 'card.queue': 'Queued · {n} ahead',
      'card.live': '{n} characters · In progress',
      'card.done': 'Done',
      'card.failed': 'Not finished',
      'card.cancelled': 'Cancelled',
      'card.cancel': 'Cancel',
      'repeat.title': 'Submit {mode} again?',
      'repeat.reason': 'This opens a new order on the current account and may use credits again. Check the previous order first if its charge is unclear.',
      'repeat.model': 'Enhanced polishing also calls the chat model and may incur additional fees.',
      'repeat.accept': 'Place new order',
      'repeat.switched': 'Sign-in changed. Check the account, then start again from the original reply.',
      'repeat.changed': 'Could not verify the same account. Check your sign-in and try again.',
      'card.risk': 'About {source} characters in the original, {balance} available in Biru. Your balance may be too low. Continuing sends the text to your session model first. Its provider may charge even if polishing fails. The Biru server determines the final deduction.',
      'card.continue': 'Continue enhancement',
      'card.expired': 'Confirmation expired. Start again from the original reply.',
      'card.download': 'Download TXT',
      'card.files': 'Keep downloaded files safe. Signing out won’t delete them.',
      'card.requested': 'Check your downloads. If the file is missing, copy the draft.',
      'card.unavailable': 'Downloads are unavailable here. Copy the draft instead.',
      'card.failedDownload': 'Couldn’t start the download. Copy the draft instead.',
      'card.invalidText': 'Some characters cannot be preserved in TXT. Copy and check the draft.',
      'card.copy': 'Copy',
      'card.copied': 'Copied',
      'card.toDraft': 'Use as draft',
      'card.retry': 'Run again',
      'card.close': 'Collapse',
      'card.freeMeter': 'Session model · {tokens} tokens',
      'card.freeMeterNoUsage': 'Session model · tokens unavailable',
      'card.paidMeter': 'Charged {charged} chars',
      'card.nearUnchanged': 'Nearly unchanged',
      'card.chars': '{from} chars → {to} chars',
      'card.tooLong': 'Longer than the source; the prompt asks for no growth. Try again.',
      'card.login': 'Sign in',
      'card.subscribe': 'Subscribe',
      'card.topup': 'Add quota',
      'card.account': 'Account center',
      'panel.title': 'Biru',
      'panel.sub': 'Free: your model. Paid: Biru polish.',
      'panel.close': 'Close',
      'panel.loggedIn': 'Signed in',
      'panel.loggedOut': 'Not signed in',
      'panel.logout': 'Sign out',
      'panel.email': 'Email',
      'panel.code': 'Code',
      'panel.sendCode': 'Send code',
      'panel.resendIn': 'Resend in {n}s',
      'panel.doLogin': 'Sign in',
      'panel.sending': 'Sending…',
      'panel.verifying': 'Signing in…',
      'panel.loading': 'Loading…',
      'panel.balance': 'Characters left',
      'panel.plan': 'Plan',
      'panel.planNone': 'No active plan',
      'panel.until': 'until {date}',
      'panel.needSession': 'Click a Biru button in a conversation first, then try again.',
      'panel.promptMiss': 'Prompts are missing; free and enhanced modes are unavailable.',
      'panel.tagline': 'Polished,\nwith a human touch.',
      'panel.brandPlans': 'Polish and revise existing articles and fiction.',
      'panel.hint': 'Text never enters server logs.',
      'error.login_required': 'Sign in to Biru first, then polish.',
      'error.generic': 'Something went wrong. Try again.',
    }

    // ---- 按钮条

    /**
     * 模型输出右下角的 6 颗按钮 + 齿轮。
     * @param {object} props - 插槽属性与注入面
     * @returns {object} React 节点
     */
    /** 六个动作：顺序与产品定义一致（脱水 / 润色 / 增强润色，各文章与小说）。 */
    const ACTIONS = [
      { mode: 'free-article', genre: '文', tier: 'free', name: 'mode.freeArticle', hint: 'hint.free' },
      { mode: 'free-novel', genre: '说', tier: 'free', name: 'mode.freeNovel', hint: 'hint.free' },
      { mode: 'polish-article', genre: '文', tier: 'polish', name: 'mode.polishArticle', hint: 'hint.polish' },
      { mode: 'polish-novel', genre: '说', tier: 'polish', name: 'mode.polishNovel', hint: 'hint.polish' },
      { mode: 'plus-article', genre: '文', tier: 'plus', name: 'mode.plusArticle', hint: 'hint.plus' },
      { mode: 'plus-novel', genre: '说', tier: 'plus', name: 'mode.plusNovel', hint: 'hint.plus' },
    ]

    function ActionStrip(props) {
      props = { ...runtime, ...props }
      const messageId = props.messageId ?? props.owner?.messageId
      const sessionId = props.sessionId
      const popState = usePop()
      useLayoutEffect(() => () => {
        if (pop.messageId === messageId && pop.sessionId === sessionId) closePop()
      }, [messageId, sessionId])
      const expanded = popState.open && popState.messageId === messageId && popState.sessionId === sessionId
      const nodes = props.useChat?.(state => state.nodes)
      const raw = props.useChat?.(state => state.legacy?.nodes?.findLast(n => n.kind === 'assistant' && n.messageId === messageId)
        ?.blocks?.filter(b => b.kind === 'text').map(b => b.text).join('\n')) ?? ''
      if (!messageId) return null
      const expand = event => openPop(sessionId, messageId, event.currentTarget, raw, nodes)
      const enter = event => {
        if (event.nativeEvent.pointerType === 'touch') {
          expand(event)
          return
        }
        if (!expanded) expand(event)
        cancelClosePop()
        const anchor = event.currentTarget
        queueMicrotask(() => {
          if (pop.anchor === anchor) document.getElementById('biru-choices')?.querySelector('button')?.focus()
        })
      }
      return h('div', { className: 'biru-strip' },
        h('button', {
          type: 'button',
          className: 'biru-run',
          'data-open': expanded ? 'true' : 'false',
          'aria-haspopup': 'dialog', 'aria-controls': expanded ? 'biru-choices' : undefined,
          'aria-expanded': expanded ? 'true' : 'false',
          'aria-label': props.tr('strip.runLabel'),
          style: { color: 'light-dark(#C8442F, #F08A75)' },
          onPointerEnter: event => { if (event.pointerType === 'mouse') expand(event) },
          onPointerLeave: event => { if (event.pointerType === 'mouse') scheduleClosePop() },
          onFocus: expand,
          onBlur: event => { if (!event.relatedTarget?.closest('.biru-pop')) scheduleClosePop() },
          onClick: enter,
          onKeyDown: event => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (expanded && event.key === 'Tab' && !event.shiftKey)) {
              event.preventDefault()
              enter(event)
            }
          },
        }, h('span', null, props.tr('strip.run'))))
    }

    // ---- 成稿块

    // 下载属性没有写盘回执，静默拦截或用户取消只能由用户核对。
    function downloadDraft(text) {
      if (/[\uD800-\uDFFF]/u.test(text)) return 'card.invalidText'
      try {
        const link = document.createElement('a')
        if (!('download' in link) || typeof Blob !== 'function' || typeof URL?.createObjectURL !== 'function' ||
            typeof URL.revokeObjectURL !== 'function') return 'card.unavailable'
        const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }))
        try {
          link.href = url
          link.download = '笔润成稿.txt'
          link.click()
          return 'card.requested'
        } finally {
          setTimeout(() => URL.revokeObjectURL(url), 5000)
        }
      } catch {
        return 'card.failedDownload'
      }
    }

    // 会话记录可能在切号、宿主重启后重放。余额只从私有账号接口取。
    function EnhancementChoice({ payload, label, tr, reload, exec, runMode, sessionId, messageId, notify }) {
      const [closed, setClosed] = useState(false)
      const [checked, setChecked] = useState(false)
      const sent = useRef(false)
      useEffect(() => {
        const left = payload.expires - Date.now()
        if (left <= 0) { setClosed(true); return }
        void reload(true).then(() => setChecked(true))
        const timer = setTimeout(() => setClosed(true), left)
        return () => clearTimeout(timer)
      }, [payload.decision])
      const data = account.data
      const available = data?.availableChars
      if (sent.current) return null
      if (!closed && (!checked || account.loading)) return h('div', { className: 'biru-line' }, tr('panel.loading'))
      if (closed || account.error || !data || data.generation !== payload.generation || data.balanceUnavailable ||
          !Number.isSafeInteger(available) || available <= 0 || available >= payload.sourceChars) {
        return h('div', { className: 'biru-line' }, label, tr('card.expired'))
      }
      const choose = async yes => {
        if (sent.current) return
        sent.current = true
        setClosed(true)
        if (yes) return runMode(payload.mode, sessionId, messageId, payload)
        try { await exec(sessionId, '/biru-polish cancel ' + payload.decision) }
        catch { notify(tr('error.generic')) }
      }
      return h('div', { className: 'biru-card', 'data-state': 'confirm' },
        h('div', { className: 'biru-head' }, h('span', { className: 'biru-badge' }, label)),
        h('div', { className: 'biru-body', role: 'status' }, tr('card.risk')
          .replace('{source}', grouped(payload.sourceChars)).replace('{balance}', grouped(available))),
        h('div', { className: 'biru-foot' },
          h('button', { type: 'button', className: 'biru-btn', onClick: () => choose(false) }, tr('card.cancel')),
          h('button', { type: 'button', className: 'biru-btn', onClick: () => choose(true) }, tr('card.continue'))))
    }

    // Keep proof on this mounted card only. A restart or identity change requires a fresh lookup.
    function useSettlement({ authCall, reload, openPanel }, requestId, knownCharge) {
      const [lookup, setLookup] = useState(null)
      const generation = account.data?.generation
      const current = lookup?.generation === generation && lookup?.requestId === requestId ? lookup : null
      const manual = useRef(null)
      const active = useRef(null)
      useLayoutEffect(() => () => { active.current = null }, [requestId])
      useLayoutEffect(() => { if (current?.note === 'manual') manual.current?.select() }, [current])

      async function check(copy = false) {
        if (!requestId || active.current || (copy && !knownCharge && !current?.result)) return
        const ticket = {}
        active.current = ticket
        setLookup({ ...current, requestId, generation, busy: true, note: null })
        try {
          const session = account.data ?? await reload(true)
          if (active.current !== ticket || session?.generation !== account.data?.generation ||
              (generation && session?.generation !== generation)) return
          if (!session?.loggedIn || !session.generation) {
            setLookup({ requestId, generation: session?.generation, note: session ? 'signInAgain' : 'checkFailed' })
            if (session) openPanel()
            return
          }
          const key = { requestId, generation: session.generation }
          const live = () => active.current === ticket && account.data?.loggedIn && account.data.generation === key.generation
          try {
            const result = await authCall('settlement', key)
            if (!live()) return
            if (result.generation !== key.generation || (result.status === 'settled' && result.recordId !== 'polish:' + requestId && !/^api:\d+$/u.test(result.recordId))) {
              setLookup({ ...key, note: 'checkFailed' })
              return
            }
            const note = copy ? (await copyText(requestId, true) ? 'numberCopied' : 'manual') : null
            if (live()) setLookup({ ...key, result, note })
          } catch (failure) {
            if (!live()) return
            const note = failure.code === 'not_found' ? 'absent' : failure.code === 'network' || (!failure.code && navigator.onLine === false) ? 'offline'
              : failure.code === 'login_required' ? 'signInAgain' : 'checkFailed'
            setLookup({ ...key, note })
            if (note === 'signInAgain') void reload()
          }
        } finally {
          if (active.current === ticket) active.current = null
        }
      }
      async function acknowledge(binding, chars) {
        if (active.current || binding.generation !== account.data?.generation || !account.data?.loggedIn) return
        const ticket = {}
        active.current = ticket
        const key = { requestId, generation }
        setLookup({ ...key, busy: true })
        try {
          const value = await authCall('ack', binding)
          if (active.current !== ticket || generation !== account.data?.generation) return
          if (value?.generation === generation && value.requestId === requestId &&
              ((value.status === 'captured' && value.chargedChars === chars) || value.status === 'released')) {
            const captured = value.status === 'captured'
            setLookup({ ...key, result: { status: 'settled', recordId: undefined,
              chargedChars: captured ? chars : 0, chargeReason: captured ? 'charged' : 'released' } })
            void reload()
          } else setLookup({ ...key, note: value?.status === 'unavailable' ? 'ackClosed' : 'ackUnknown' })
        } catch {
          if (active.current === ticket && generation === account.data?.generation) setLookup({ ...key, note: 'ackUnknown' })
        } finally {
          if (active.current === ticket) active.current = null
        }
      }
      return { current, check, manual, acknowledge }
    }

    // Match the web editor's pumpTick. Historical cards and reduced motion render immediately.
    function useStreamText(key, active, text) {
      const cursor = useRef({ key, animate: active, count: 0, high: 0 })
      const [visible, setVisible] = useState(null)
      useLayoutEffect(() => {
        if (cursor.current.key !== key) cursor.current = { key, animate: active, count: 0, high: 0 }
        const state = cursor.current
        if (!state.animate || !text || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          setVisible(null)
          if (!active) state.animate = false
          return
        }
        const chars = Array.from(text)
        state.high = Math.max(state.high, chars.length - state.count)
        const step = Math.ceil(Math.max(80, state.high / 0.6) * 0.04)
        let timer
        function tick() {
          state.count = Math.min(state.count + step, chars.length)
          if (state.count === chars.length) {
            if (!active) state.animate = false
            setVisible(null)
          } else {
            setVisible(chars.slice(0, state.count).join(''))
            timer = setTimeout(tick, 40)
          }
        }
        tick()
        return () => clearTimeout(timer)
      }, [key, active, text])
      return visible ?? text
    }

    /**
     * 一条命令的结果块（成稿 / 失败 / 取消）。
     * @param {object} props - 插槽属性与注入面
     * @returns {object} React 节点
     */
    function ResultRow(props) {
      props = { ...runtime, ...props }
      const node = props.node
      const sessionId = props.sessionId
      const running = node.outcome === null
      const payload = useMemo(() => parsePayload(node.outcome), [node.outcome, node.seq])
      const args = useMemo(() => String(node.args ?? '').trim().split(/\s+/u), [node.args])
      const mode = payload?.mode ?? args[0] ?? ''
      useLayoutEffect(() => {
        if (!sessionId || !args[1] || !paidMode(mode)) return
        const source = sourceKey(sessionId, args[1])
        if (running ? !inFlight.has(source) : mayHaveRun(payload)) submitted.add(source)
      }, [sessionId, args, mode, running, payload])
      const [elapsed, setElapsed] = useState(() => Date.now() - node.time)
      const [copied, setCopied] = useState(false)
      const [collapsed, setCollapsed] = useState(false)

      useEffect(() => {
        if (!running) return undefined
        const timer = setInterval(() => setElapsed(Date.now() - node.time), 500)
        return () => clearInterval(timer)
      }, [running, node.seq, node.time])

      useSubscription(account)
      const id = payload?.requestId ?? payload?.paid?.requestId
      const requestId = typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(id) &&
        (!args[2] || args[2] === (payload?.localId ?? id)) &&
        (payload?.paid?.requestId == null || payload.paid.requestId === id) &&
        (payload?.paid?.recordId == null || payload.paid.recordId === 'polish:' + id || (payload.localId && /^api:\d+$/u.test(payload.paid.recordId))) ? id : null
      const uncertain = payload?.action === 'settlement' || (payload?.paid && !Number.isFinite(payload.paid.chargedChars))
      const knownCharge = !uncertain && Number.isSafeInteger(payload?.paid?.chargedChars) && payload.paid.chargedChars >= 0
      const { current, check, manual, acknowledge } = useSettlement(props, requestId, knownCharge)
      const delivery = payload?.paid?.delivery
      const generation = account.data?.generation
      const [preview, show] = useState(null)
      useEffect(() => {
        show(null)
        if (!running || !args[2] || !sessionId) return
        const controller = new AbortController()
        const { signal } = controller
        let timer
        async function refresh() {
          try {
            const value = await props.authCall('preview', { generation, sessionId, messageId: args[1], mode, requestId: args[2] }, signal)
            if (!signal.aborted) show({ ...value, id: args[2] })
          } catch { if (!signal.aborted) show(null) }
          if (!signal.aborted) timer = setTimeout(refresh, 200)
        }
        void refresh()
        return () => { clearTimeout(timer); controller.abort() }
      }, [running, generation, sessionId, mode, args, props.authCall])
      const live = running && preview?.id === args[2] && preview?.generation === generation ? preview : null
      const stage = live?.waiting > 0 ? props.tr('card.queue').replace('{n}', live.waiting)
        : live?.stage === 'dry' && live.dryChars ? props.tr('card.dryCount').replace('{n}', grouped(live.dryChars))
        : live?.stage === 'dry' || !paidMode(mode) ? props.tr('card.dry')
        : live?.stage === 'polish' ? props.tr('card.polish') + (Number.isFinite(live.percent) ? ' · ' + live.percent + '%' : '')
        : props.tr('card.running')
      const streamed = useStreamText(args[2], running && paidMode(mode), running ? live?.text : payload?.text)
      const deadline = Date.parse(delivery?.expiresAt)
      const [, tick] = useState(0)
      useEffect(() => {
        if (!delivery) return
        if (!account.data) void props.reload(true)
        if (deadline > Date.now()) {
          const timer = setTimeout(() => tick(value => value + 1), deadline - Date.now() + 1)
          return () => clearTimeout(timer)
        }
      }, [delivery, deadline])
      const settlement = current?.result

      /**
       * 复制成稿并给一次短暂反馈。
       * @returns {Promise<void>} 完成
       */
      const onCopy = async () => {
        if (!payload?.text) return
        const ok = await copyText(payload.text)
        if (!ok) { props.notify(props.tr('error.generic')); return }
        setCopied(true)
        setTimeout(() => setCopied(false), 1600)
      }

      /**
       * 把成稿放回输入框（不发送）。
       * @returns {void}
       */
      const onDraft = () => {
        if (!payload?.text) return
        if (props.inputActions && typeof props.inputActions.setDraft === 'function') {
          props.inputActions.setDraft(payload.text)
          props.notify(props.tr('card.toDraft'))
        } else {
          props.notify(props.tr('error.generic'))
        }
      }

      /**
       * 用同一模式重跑同一条回复。
       * @returns {Promise<void>} 完成
       */
      const onRetry = async () => {
        const messageId = args[1]
        if (!mode || !messageId) return
        try {
          await props.runMode(mode, sessionId, messageId)
        } catch (failure) {
          props.notify(failure instanceof Error ? failure.message : props.tr('error.generic'))
        }
      }

      /**
       * 取消在途处理。
       * @returns {Promise<void>} 完成
       */
      const onCancel = async () => {
        const requestId = args[2]
        if (!requestId) return
        try {
          await props.exec(sessionId, '/biru-polish cancel ' + requestId)
        } catch {
          /* 取消失败不打断界面 */
        }
      }

      if (mode === 'cancel') {
        return h('div', { className: 'biru-line' },
          h('span', { className: 'biru-badge' }, '笔润'),
          payload?.status === 'cancelled' ? props.tr('card.cancelled') : props.tr('card.done'))
      }

      const label = MODE_KEY[mode] ? props.tr('mode.' + MODE_KEY[mode]) : mode
      if (payload?.status === 'confirm') return h(EnhancementChoice, { ...props, key: payload.decision, payload, label, messageId: args[1] })
      if (delivery && (!generation || (generation !== payload.generation &&
          generation.split(':')[0] === payload.generation?.split(':')[0]))) {
        return h('div', { className: 'biru-line', role: 'status' }, props.tr(account.loading ? 'panel.loading' : 'card.changed'))
      }
      const whole = payload?.processingVersion === 'whole-v1'
      const comparison = whole && ['review', 'incomplete'].includes(payload.status)
      const failureKey = payload?.code === 'polish_unavailable' ? (payload.free ? 'range.enhanced' : 'card.denied') : whole && payload.action === 'settlement' && (
        settlement?.status === 'settled' || !requestId ? 'card.notDelivered'
          : payload.code === 'account_changed' ? 'card.changed'
          : payload.code === 'confirmation_expired' ? 'card.edited' : null)
      const retryLabel = props.tr(whole ? 'card.newOrder' : 'card.retry')
      const canRetry = payload?.action !== 'blocked' && (!uncertain || ((whole || payload?.localId) && settlement?.status === 'settled'))
      const state = running ? 'running' : comparison ? payload.status : payload?.status === 'ok' ? 'ok' : payload?.status === 'cancelled' ? 'cancelled' : 'error'
      const head = h('div', { className: 'biru-head', 'data-state': state },
        h('span', { className: 'biru-dot' }),
        h('span', { className: 'biru-badge' }, label),
        h('span', null, state === 'running' ? stage + ' · ' + seconds(elapsed)
          : state === 'ok' ? props.tr('card.done') + (payload?.ms ? ' · ' + seconds(payload.ms) : '')
          : comparison ? props.tr('card.' + state)
          : state === 'cancelled' ? props.tr('card.cancelled')
          : props.tr('card.failed')),
        state === 'ok' && payload ? h('span', null, '· ' + props.tr('card.chars').replace('{from}', grouped(payload.sourceChars)).replace('{to}', grouped(payload.outChars))) : null)

      const bodyText = running ? streamed : failureKey ? props.tr(failureKey) : comparison ? (state === 'review' ? payload.comparison : '') : payload?.status === 'ok' ? streamed : uncertain ? props.tr('card.notDelivered') : (payload?.message ?? (running ? '' : props.tr('error.generic')))
      const metrics = []
      if (live?.text) metrics.push(props.tr('card.live').replace('{n}', grouped(Array.from(live.text).length)))
      if (state === 'error' && payload?.sourceChars) metrics.push(props.tr('range.source').replace('{n}', grouped(payload.sourceChars)))
      const actions = []
      if (payload?.free || (state === 'ok' && (payload.tier === 'free' || payload.tier === 'plus'))) {
        metrics.push(Number.isFinite(payload.free?.tokens) ? props.tr('card.freeMeter').replace('{tokens}', grouped(payload.free.tokens)) : props.tr('card.freeMeterNoUsage'))
        if (payload.tier === 'free') metrics.push(props.tr('card.noQuota'))
      }
      const awaiting = delivery?.status === 'pending' && settlement?.status !== 'settled'
      const paid = !uncertain ? payload?.paid : settlement?.status === 'settled' ? settlement : null
      if (paid || uncertain) {
        const meter = Number.isFinite(paid?.chargedChars) ? props.tr('card.paidMeter').replace('{charged}', grouped(paid.chargedChars)) : props.tr('card.pending')
        const copyNumber = event => { if (event.isTrusted) void check(true) }
        if (!awaiting) metrics.push(knownCharge && requestId ? h(React.Fragment, null, meter,
          h('button', { type: 'button', className: 'biru-linky', disabled: current?.busy, onClick: copyNumber },
            props.tr(current?.busy ? 'panel.loading' : 'card.copyNumber'))) : meter)
        if (paid?.nearUnchanged) metrics.push(props.tr('card.nearUnchanged'))
        if (paid?.freeRetry) metrics.push(props.tr('reason.free_retry'))
        if (paid?.chargeReason) metrics.push(props.tr('reason.' + paid.chargeReason))
        if (uncertain || (knownCharge && requestId)) {
          if (settlement?.status === 'pending') metrics.push(props.tr('card.waiting'))
          if (!requestId) metrics.push(props.tr('card.noNumber'))
          else if (account.data?.loggedIn === false) metrics.push(props.tr('card.signInAgain'))
          else if (current?.note) metrics.push(props.tr('card.' + current.note))
        }
        if (uncertain) {
          if (requestId && settlement?.status !== 'settled') actions.push(h('button', { key: 'query', type: 'button', className: 'biru-btn', 'data-kind': awaiting ? undefined : 'primary', disabled: current?.busy, onClick: () => check() }, props.tr(current?.busy ? 'panel.loading' : 'card.query')))
          if (settlement) actions.push(h('button', { key: 'number', type: 'button', className: 'biru-btn', disabled: current.busy,
            onClick: copyNumber }, props.tr('card.copyNumber')))
          if (!awaiting) metrics.push(props.tr('card.help'))
          actions.push(h('button', { key: 'web', type: 'button', className: 'biru-btn', title: props.tr('card.help'), onClick: event => { if (event.isTrusted) props.openAccount() } }, props.tr('bar.openWeb')))
        }
        if (paid?.recordId || uncertain) actions.push(h('button', { key: 'detail', type: 'button', className: 'biru-btn', onClick: () => props.openPanel(uncertain ? settlement?.recordId ?? null : paid.recordId, 'history') }, props.tr('card.history')))
      }
      const downloadable = state === 'ok' && node.outcome.kind === 'success' && payload.v === 1 &&
        ACTIONS.some(action => action.mode === payload.mode && action.tier === payload.tier) &&
        (payload.tier === 'free' || payload.paid?.requestId) && typeof payload.text === 'string' && payload.text.trim() &&
        payload.outChars === Array.from(payload.text.normalize('NFC')).length
      if (awaiting) {
        const eligible = downloadable && generation === payload.generation && account.data?.loggedIn &&
          requestId && sessionId && args[1] && args[0] === mode && Number.isSafeInteger(delivery.chars) &&
          delivery.chars > 0 && deadline > Date.now() && current?.note !== 'ackClosed'
        if (!current?.note || !['ackUnknown', 'ackClosed'].includes(current.note)) metrics.unshift(props.tr(eligible ? 'card.ackWait' : 'card.ackClosed'))
        if (eligible && !collapsed && streamed === payload.text) actions.unshift(h('button', { key: 'ack', type: 'button', className: 'biru-btn',
          'data-kind': 'primary', disabled: current?.busy, onClick: event => {
            if (!event.isTrusted || deadline <= Date.now() || !event.currentTarget.isConnected) return
            void acknowledge({ generation, sessionId, messageId: args[1], mode, requestId }, delivery.chars)
          } }, props.tr('card.ack').replace('{n}', grouped(delivery.chars))))
      }
      if (state === 'ok' && payload?.text) {
        actions.push(h('button', { key: 'copy', type: 'button', className: 'biru-btn', onClick: () => { void onCopy() } },
          h(Icon, { name: 'copy' }), h('span', null, copied ? props.tr('card.copied') : props.tr('card.copy'))))
        if (downloadable) actions.push(h('button', { key: 'download', type: 'button', className: 'biru-btn',
          title: props.tr('card.files'), 'aria-description': props.tr('card.files'),
          onClick: event => { if (event.isTrusted) props.notify(props.tr(downloadDraft(payload.text))) },
        }, h(Icon, { name: 'download' }), h('span', null, props.tr('card.download'))))
        actions.push(h('button', { key: 'draft', type: 'button', className: 'biru-btn', onClick: onDraft },
          h(Icon, { name: 'draft' }), h('span', null, props.tr('card.toDraft'))))
        if (canRetry) actions.push(h('button', { key: 'retry', type: 'button', className: 'biru-btn', 'data-kind': 'quiet', onClick: () => { void onRetry() } },
          h(Icon, { name: 'retry' }), h('span', null, retryLabel)))
        actions.push(h('button', {
          key: 'fold', type: 'button', className: 'biru-btn', 'data-kind': 'quiet',
          onClick: () => setCollapsed(value => !value),
        }, h('span', null, collapsed ? props.tr('card.done') : props.tr('card.close'))))
      }
      if (state === 'running') {
        actions.push(h('button', { key: 'cancel', type: 'button', className: 'biru-btn', 'data-kind': 'quiet', onClick: () => { void onCancel() } },
          h(Icon, { name: 'close' }), h('span', null, props.tr('card.cancel'))))
      }
      if (state === 'error' || comparison) {
        const actionKey = { login: 'card.login', subscribe: 'card.subscribe', topup: 'card.topup', account: 'card.account' }[payload?.action]
        if (actionKey) {
          actions.push(h('button', {
            key: 'fix', type: 'button', className: 'biru-btn', 'data-kind': 'primary',
            onClick: () => props.openPanel(null, ['subscribe', 'topup'].includes(payload.action) ? 'purchase' : 'security'),
          }, h('span', null, props.tr(actionKey))))
        }
        if (canRetry && (payload?.action === 'retry' || args[1])) {
          actions.push(h('button', { key: 'retry', type: 'button', className: 'biru-btn', 'data-kind': 'quiet', onClick: () => { void onRetry() } },
            h(Icon, { name: 'retry' }), h('span', null, retryLabel)))
        }
      }

      const notes = []
      if (!awaiting && !whole && state === 'ok' && payload && payload.outChars > payload.sourceChars) notes.push(props.tr('card.tooLong'))
      if (whole && (canRetry || comparison) && args[1]) metrics.push(props.tr('card.again'))
      if (!running && !whole && canRetry && args[1] && mode.startsWith('polish-')) metrics.push(props.tr('card.cost'))
      if (downloadable && !awaiting) metrics.push(props.tr('card.files'))
      notes.push(...metrics)

      return h('div', { className: 'biru-card', 'data-state': state },
        head,
        running && Number.isFinite(live?.percent) ? h('progress', { max: 100, value: live.percent,
          'aria-label': stage, style: { display: 'block', width: '100%', height: '4px', marginTop: '8px', accentColor: 'var(--biru-accent, #C8442F)' } }) : null,
        comparison ? h('div', { className: 'biru-note' }, props.tr(bodyText ? 'card.compare' : requestId && settlement?.status !== 'settled' ? 'card.missing' : 'card.notDelivered')) : null,
        bodyText && bodyText.length > 0
          ? h('div', {
            className: 'biru-body',
            style: running ? { maxHeight: 'none' } : collapsed ? { maxHeight: '120px' } : delivery?.status === 'pending' ? { maxHeight: 'none' } : undefined,
            onDoubleClick: () => setCollapsed(value => !value),
          }, bodyText)
          : null,
        notes.length > 0 ? h('div', { className: 'biru-note', role: uncertain || knownCharge ? 'status' : undefined, style: { color: 'var(--dsw-alias-label-secondary)' } }, notes.map((note, index) => h('div', { key: index }, note))) : null,
        current?.note === 'manual' ? h('textarea', { className: 'biru-number', ref: manual, rows: 3, readOnly: true,
          value: requestId, 'aria-label': props.tr('card.number'), onFocus: event => event.target.select() }) : null,
        actions.length > 0 ? h('div', { className: 'biru-foot' }, actions) : null)
    }

    /**
     * 账号命令的紧凑行（登录、状态、退出都走这里，避免刷屏）。
     * @param {object} props - 插槽属性与注入面
     * @returns {object} React 节点
     */
    function AccountRow(props) {
      props = { ...runtime, ...props }
      const node = props.node
      const payload = useMemo(() => parsePayload(node.outcome), [node.outcome, node.seq])
      const running = node.outcome === null
      const brand = h('span', { className: 'biru-bar-brand' }, '笔润')

      if (running) {
        return h('div', { className: 'biru-bar' }, brand, h('span', null, props.tr('panel.loading')))
      }
      if (!payload) {
        return h('div', { className: 'biru-bar' }, brand, h('span', null, props.tr('card.failed')))
      }
      // 历史命令只保留访问入口，私有资料始终经当前账号重新读取。
      return h('div', { className: 'biru-bar' }, brand,
        h('button', { type: 'button', className: 'biru-btn', onClick: () => props.openPanel() }, props.tr('bar.detail')),
        h('button', { type: 'button', className: 'biru-btn', 'data-kind': 'quiet', onClick: () => props.openAccount() }, props.tr('bar.openWeb')))
    }

    // ---- 面板    // ---- 面板

    /**
     * 登录 / 额度 / 快捷入口。面板与设置页共用同一份内容。
     * @param {object} props - 注入面与关闭动作
     * @returns {object} React 节点
     */
    /**
     * 把 ISO 时间折成日期。
     * @param {unknown} value - ISO 字符串
     * @returns {string} YYYY-MM-DD 或空串
     */
    function day(value) {
      return typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : ''
    }

    /**
     * 一页真正的账号与用量管理：额度、用量、账号三个页签，全部在插件内。
     * @param {object} props - 注入面
     * @returns {object} React 节点
     */
    /**
     * 六格验证码（与网页版登录页同款）：隐藏输入框取键盘，格子回显数字。
     * @param {{value: string}} props - 当前已输入数字
     * @returns {object} React 节点
     */
    function CodeCells({ value }) {
      return h('div', { className: 'biru-codes', 'aria-hidden': 'true' },
        [0, 1, 2, 3, 4, 5].map(index => h('i', {
          key: index, className: 'biru-cell' + (value[index] !== undefined ? ' on' : ''),
        }, value[index] ?? '')))
    }

    function deviceLabel(group, tr) {
      return `${group.label}${group.isCurrent ? ' · ' + tr('device.here') : ''} · ${tr('device.count').replace('{n}', group.memberCount)} · ${tr('device.seen')} ${shanghai(group.lastSeenAt)}`
    }

    function DeviceManagement({ tr, authCall, generation, reload }) {
      const [groups, setGroups] = useState([])
      const [code, setCode] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [selection, setSelection] = useState(null)
      const dialog = useRef(null)
      const request = useRef(null)
      const run = async (action, group) => {
        if (request.current) return
        const controller = new AbortController()
        request.current = controller
        setBusy(true)
        setError('')
        if (action !== 'devices') setCode('')
        try {
          const { signal } = controller
          const result = await authCall(action, { generation, ...(group ? { groupId: group.id, version: group.version } : {}) }, signal)
          if (signal.aborted) return
          if (result.signedOut) return void reload()
          if (action === 'device-code') return setCode(result.code)
          if (action === 'device-revoke') setGroups([])
          const list = action === 'devices' ? result : await authCall('devices', { generation }, signal)
          if (!signal.aborted) setGroups(list.groups)
        } catch (failure) {
          if (!controller.signal.aborted) setError(failure.message || tr('error.generic'))
        } finally {
          if (request.current === controller) { request.current = null; setBusy(false) }
        }
      }
      useEffect(() => {
        void run('devices')
        return () => { request.current?.abort(); request.current = null }
      }, [generation])
      useEffect(() => {
        if (!code) return
        const timer = setTimeout(() => setCode(''), 300000)
        return () => clearTimeout(timer)
      }, [code])
      const button = (text, onClick) => h('button', { className: 'biru-btn', type: 'button', disabled: busy, onClick }, text)
      const confirm = group => { setSelection(group); dialog.current.showModal() }
      return h('section', { className: 'biru-unified-auth' },
        h('h3', null, tr('device.title')),
        h('p', { className: 'biru-hint' }, tr('device.share')),
        h('div', { className: 'biru-foot' }, button(tr('device.refresh'), () => run('devices')), button(tr('device.issue'), () => confirm(null))),
        code ? h('p', { role: 'status' }, h('strong', null, code), ' · ', tr('device.secret')) : null,
        error ? h('p', { role: 'alert', className: 'biru-notice', 'data-kind': 'error' }, error) : null,
        busy ? h('p', { role: 'status' }, tr('auth.working')) : null,
        groups.map(group => h('div', { key: group.id, className: 'biru-foot' },
          h('span', { style: { overflowWrap: 'anywhere' } }, deviceLabel(group, tr)), button(tr('device.revoke'), () => confirm(group)))),
        h('dialog', { ref: dialog, className: 'biru-device-dialog', onKeyDown: event => event.stopPropagation(), 'aria-label': tr(selection ? 'device.revoke' : 'device.issue') },
          h('p', null, selection ? deviceLabel(selection, tr) + ' · ' + tr('device.risk') : tr('device.secret')),
          h('div', { className: 'biru-foot' }, button(tr('device.cancel'), () => dialog.current.close()),
            button(tr(selection ? 'device.confirmRevoke' : 'device.confirmCode'), () => {
              dialog.current.close()
              void run(selection ? 'device-revoke' : 'device-code', selection)
            }))))
    }

    function UnifiedAuthForm({ tr, authCall, onLogin, signedIn, trusted }) {
      const [choice, setChoice] = useState(null)
      const [selected, setSelected] = useState(null)
      const pendingChoice = useRef(null)
      const cancelChoice = () => {
        const handle = pendingChoice.current
        pendingChoice.current = null
        if (handle) void authCall('device-cancel', { handle }).catch(() => {})
      }
      useEffect(() => () => cancelChoice(), [])
      useEffect(() => {
        if (!choice) return
        const timer = setTimeout(() => {
          if (!pendingChoice.current) return
          cancelChoice()
          setChoice(null)
          setMessage({ error: true, text: tr('device.expired') })
        }, Math.min(300000, Math.max(0, Date.parse(choice.expiresAt) - Date.now())))
        return () => clearTimeout(timer)
      }, [choice])
      const formId = useId()
      const [mode, setMode] = useState(signedIn ? 'change' : 'login')
      const [method, setMethod] = useState('password')
      const [fields, setFields] = useState({ email: '', password: '', phone: '', emailCode: '', phoneCode: '', linkCode: '', inviteCode: '' })
      const [remember, setRemember] = useState(false)
      const [busy, setBusy] = useState('')
      const [message, setMessage] = useState(null)
      const [cooldowns, setCooldowns] = useState({})
      const [now, setNow] = useState(Date.now)
      const request = useRef(null)
      const [mobileStep, setMobileStep] = useState(false)
      const previousView = useRef({ mode, method, mobileStep })
      useLayoutEffect(() => {
        const previous = previousView.current
        previousView.current = { mode, method, mobileStep }
        if (mode === 'register' && previous.mobileStep !== mobileStep) {
          document.getElementById(`${formId}-${mobileStep ? 'phone' : 'email'}`)?.focus()
          return
        }
        if (previous.mode === mode && previous.method === method) return
        if (mode === 'register' || (previous.mode === 'register' && mode === 'login')) return
        const target = !hasEmail ? 'email' : method === 'code' ? 'emailCode' : 'password'
        document.getElementById(`${formId}-${target}`)?.focus()
      }, [mode, method, mobileStep])
      useEffect(() => () => request.current?.abort(), [])
      const activeCooldown = Object.values(cooldowns).some(until => until > now)
      useEffect(() => {
        if (!activeCooldown) return undefined
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [activeCooldown])

      const email = fields.email.trim()
      const phone = /^1[3-9]\d{9}$/u.test(fields.phone) && !/^17[01]/u.test(fields.phone) ? '+86' + fields.phone : ''
      const hasEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)
      const passwordLength = [...fields.password].length
      const canUsePassword = passwordLength >= 12 && passwordLength <= 128
      const inviteCode = fields.inviteCode.trim().toUpperCase()
      const validInvite = !inviteCode || /^[A-HJ-NP-Z2-9]{8}$/u.test(inviteCode)
      const cancelSend = () => {
        if (!request.current || busy === 'submit' || busy === 'link') return
        request.current.abort()
        request.current = null
        setBusy('')
      }
      const changeMode = next => {
        if (next === mode) return
        cancelSend()
        setMobileStep(false)
        setMode(next)
        setMethod('password')
        setFields(previous => ({ ...previous, password: '', emailCode: '', phoneCode: '', linkCode: '' }))
        setMessage(null)
      }

      const backToEmail = () => {
        cancelSend()
        setMobileStep(false)
        setFields(previous => ({ ...previous, emailCode: '', phoneCode: '' }))
        setMessage(null)
      }
      const submitting = busy === 'submit' || busy === 'link'
      const startCooldown = (id, seconds) => {
        const started = Date.now()
        setNow(started)
        setCooldowns(previous => ({ ...previous, [id]: started + seconds * 1000 }))
      }
      const run = async (id, action, body, after, target) => {
        if (request.current) return
        const controller = new AbortController()
        request.current = controller
        setBusy(id)
        setMessage(null)
        try {
          const result = await authCall(action, body, controller.signal)
          if (!controller.signal.aborted) await after(result)
        } catch (failure) {
          if (controller.signal.aborted) return
          if (action === 'device-replace') {
            setChoice(null)
            setMessage({ error: true, text: tr('device.expired') })
            return
          }
          if (failure.retryAfterSeconds) startCooldown(action === 'signup-email-check' ? action : id, failure.retryAfterSeconds)
          if (registration && failure.code === 'code_invalid') {
            if (action === 'sms') backToEmail()
            const both = action === 'register'
            const key = both ? 'phoneCode' : 'emailCode'
            setMessage({ target: key, error: true, text: tr(both ? 'auth.checkBoth' : 'auth.emailExpired') })
            document.getElementById(`${formId}-${key}`)?.focus()
            return
          }
          const fieldKey = target ?? (failure.code === 'invite_code_invalid' && registration ? 'inviteCode'
            : failure.code === 'code_invalid' && !registration ? codeLogin ? 'emailCode' : recovery || changing ? 'phoneCode' : undefined
            : undefined)
          if (fieldKey && (!target || document.activeElement === document.body)) {
            const input = document.getElementById(`${formId}-${fieldKey}`)
            const details = input?.closest('details')
            if (details) details.open = true
            input?.focus()
          }
          setMessage({ target: fieldKey, error: true, text: failure instanceof Error ? failure.message : tr('error.generic') })
        } finally {
          if (request.current === controller) { request.current = null; setBusy('') }
        }
      }

      const send = (id, action, body, origin) => {
        const target = action === 'email-code' ? 'emailCode' : 'phoneCode'
        return run(id, action, body, result => {
          const seconds = result.retryAfterSeconds
          startCooldown(id, Number.isFinite(seconds) && seconds > 0 ? seconds : DEFAULT_RESEND_COOLDOWN)
          setFields(previous => previous[target] === fields[target] ? { ...previous, [target]: '' } : previous)
          setMessage({ target, error: false, text: tr(action === 'email-code' ? 'auth.emailSent' : recovery ? 'auth.recoverSent' : 'auth.smsSent') })
          if (document.activeElement === document.body || document.activeElement === origin) {
            document.getElementById(`${formId}-${target}`)?.focus()
          }
        }, target)
      }

      const field = (key, label, options = {}, sendCode) => {
        const id = `${formId}-${key}`
        const invalid = key === 'email' && email && !hasEmail ? 'auth.emailBad'
          : key === 'phone' && fields.phone && !phone ? 'phone.bad'
          : key === 'inviteCode' && !validInvite ? 'auth.inviteBad'
          : key === 'password' && fields.password && !canUsePassword ? 'auth.passwordLength' : null
        const notice = message?.target === key ? message : null
        const hint = invalid || (!notice && key === 'password' && mode !== 'login' ? 'auth.passwordLength' : null)
        return h('div', { className: 'biru-auth-field' },
          h('label', { htmlFor: id }, tr(label)),
          h('div', { className: 'biru-field' },
            h('input', { id, className: 'biru-input', ...options, readOnly: submitting, value: fields[key],
              'aria-invalid': Boolean(invalid || notice?.error), 'aria-describedby': hint || notice ? id + '-hint' : undefined,
              onChange: event => {
                if ((key === 'email' && (busy.startsWith('signup-email') || busy.startsWith('login-email') || busy.startsWith('recover-sms'))) ||
                    (key === 'phone' && busy.startsWith('signup-sms'))) cancelSend()
                setMessage(null)
                const text = event.target.value
                const value = options.inputMode === 'numeric' ? text.replace(/\D/gu, '').slice(0, options.maxLength) : text
                setFields(previous => ({ ...previous, [key]: value,
                  ...(key === 'email' ? { emailCode: '', ...(mode === 'recover' ? { phoneCode: '' } : {}) } : {}),
                  ...(key === 'phone' ? { phoneCode: '' } : {}),
                }))
              },
            }),
            sendCode ?? null),
          hint || notice ? h('p', { className: 'biru-notice', id: id + '-hint', role: 'status',
            'data-kind': invalid || notice?.error ? 'error' : undefined }, hint ? tr(hint) : notice.text) : null)
      }

      const remaining = id => Math.max(0, Math.ceil(((cooldowns[id] ?? 0) - now) / 1000))
      const sendButton = (purpose, enabled, action, body) => {
        const id = purpose + ':' + (body.phone ?? body.email?.toLowerCase() ?? '')
        const wait = remaining(id)
        return h('button', { type: 'button', className: 'biru-btn', disabled: Boolean(busy) || wait > 0 || !enabled,
          'aria-label': tr('auth.send') + ' · ' + tr(action === 'email-code' ? 'auth.emailCode' : 'phone.code') +
            (wait > 0 ? ' · ' + tr('panel.resendIn').replace('{n}', String(wait)) : ''),
          onClick: event => { void send(id, action, body, event.currentTarget) },
        }, wait > 0 ? tr('panel.resendIn').replace('{n}', String(wait)) : tr(busy === id ? 'panel.sending' : 'auth.send'))
      }

      let primaryAction
      let primaryBody
      let ready
      let primaryLabel
      const registration = mode === 'register'
      const recovery = mode === 'recover'
      const changing = mode === 'change'
      const codeLogin = mode === 'login' && method === 'code'
      const emailStep = registration && !mobileStep
      const proof = { email, emailCode: fields.emailCode }
      if (emailStep) {
        primaryAction = 'signup-email-check'
        primaryBody = proof
        ready = hasEmail && canUsePassword && fields.emailCode.length === 6
        primaryLabel = 'auth.next'
      } else if (registration) {
        primaryAction = 'register'
        primaryBody = { email, phone, password: fields.password, emailCode: fields.emailCode, phoneCode: fields.phoneCode, remember, ...(inviteCode ? { inviteCode } : {}) }
        ready = validInvite && hasEmail && phone && canUsePassword && fields.emailCode.length === 6 && fields.phoneCode.length === 6
        primaryLabel = 'auth.registerAndLogin'
      } else if (recovery || changing) {
        primaryAction = recovery ? 'recover' : 'change'
        primaryBody = { ...(recovery ? { email } : {}), code: fields.phoneCode, password: fields.password }
        ready = (changing || hasEmail) && canUsePassword && fields.phoneCode.length === 6
        primaryLabel = recovery ? 'auth.recover' : 'auth.change'
      } else {
        primaryAction = codeLogin ? 'email' : 'password'
        primaryBody = { email, remember, ...(codeLogin ? { code: fields.emailCode } : { password: fields.password }) }
        ready = hasEmail && (codeLogin ? fields.emailCode.length === 6 : canUsePassword)
        primaryLabel = 'panel.doLogin'
      }

      const submitWait = remaining(emailStep ? primaryAction : 'submit')
      const submit = event => {
        event.preventDefault()
        if (!ready || submitWait) return
        void run('submit', primaryAction, primaryBody, async result => {
          if (emailStep) {
            if (result?.ok !== true) throw new Error(tr('error.generic'))
            setMobileStep(true)
          } else if (recovery || changing) {
            if (recovery) changeMode('login')
            else setFields(previous => ({ ...previous, password: '', phoneCode: '' }))
            setMessage({ error: false, text: tr('auth.updated') })
            if (changing) void onLogin()
          } else {
            setFields(previous => ({ ...previous, password: '', emailCode: '', phoneCode: '', linkCode: '' }))
            if (result?.status === 'choose') {
              pendingChoice.current = result.handle
              setSelected(null)
              setChoice(result)
              return
            }
            await onLogin()
          }
        })
      }

      if (choice) return h('section', { className: 'biru-unified-auth' },
        h('h3', { role: 'status' }, tr('device.full')),
        h('p', { className: 'biru-hint' }, tr('device.help')),
        choice.groups.map(group => h('label', { key: group.id, style: { overflowWrap: 'anywhere' } },
          h('input', { type: 'radio', name: 'biru-device', checked: selected === group, disabled: submitting,
            onChange: () => setSelected(group) }), ' ', deviceLabel(group, tr))),
        h('p', { className: 'biru-notice' }, tr('device.risk')),
        h('button', { type: 'button', className: 'biru-btn', 'data-kind': 'primary', disabled: !selected || submitting,
          onClick: () => {
            pendingChoice.current = null
            void run('submit', 'device-replace', { handle: choice.handle, groupId: selected.id, version: selected.version }, onLogin)
          } }, tr(submitting ? 'auth.working' : 'device.replace')),
        h('button', { type: 'button', className: 'biru-linky', disabled: submitting,
          onClick: () => { cancelChoice(); setChoice(null) } }, tr('auth.back')))

      const otp = { type: 'text', inputMode: 'numeric', maxLength: 6, autoComplete: 'one-time-code' }
      return h('div', { className: 'biru-unified-auth' },
        !recovery && !changing ? h('div', { className: 'biru-auth-tabs', role: 'tablist', 'aria-label': tr('panel.title') },
          ['login', 'register'].map(tab => h('button', { key: tab, type: 'button', role: 'tab',
            'aria-selected': mode === tab, tabIndex: mode === tab ? 0 : -1, disabled: submitting, id: `${formId}-${tab}`, 'aria-controls': formId,
            onClick: () => changeMode(tab),
            onKeyDown: event => {
              const other = tab === 'login' ? 'register' : 'login'
              if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return
              event.preventDefault()
              event.currentTarget.parentElement.querySelector('[aria-selected="false"]')?.focus()
              changeMode(other)
            },
          }, tr(tab === 'login' ? 'panel.doLogin' : 'auth.register')))) : h('h3', null, tr(primaryLabel)),
        h('form', { id: formId, className: 'biru-auth-form', onSubmit: submit,
          ...(!recovery && !changing ? { role: 'tabpanel', 'aria-labelledby': `${formId}-${mode}` } : {}) },
          recovery || changing ? h('p', { className: 'biru-notice' }, tr('auth.boundPhone')) : null,
          registration ? h('p', { className: 'biru-notice', role: 'status' }, tr(emailStep ? 'panel.signup' : 'auth.mobileStep')) : null,
          mobileStep ? h('button', { type: 'button', className: 'biru-linky', disabled: submitting, onClick: backToEmail }, tr('auth.editEmail')) : null,
          !changing && !mobileStep ? field('email', 'panel.email', { type: 'email', autoComplete: 'email', maxLength: 254 }) : null,
          !codeLogin && !mobileStep ? field('password', mode === 'login' || registration ? 'auth.password' : 'auth.newPassword', {
            type: 'password', autoComplete: mode === 'login' ? 'current-password' : 'new-password', maxLength: 256,
          }) : null,
          emailStep || codeLogin ? field('emailCode', 'auth.emailCode', otp,
            sendButton(registration ? 'signup-email' : 'login-email', hasEmail, 'email-code', { email, purpose: registration ? 'signup' : 'login' })) : null,
          mobileStep ? field('phone', 'phone.number', { type: 'tel', inputMode: 'numeric', autoComplete: 'tel-national', maxLength: 11 }) : null,
          mobileStep || recovery || changing ? field('phoneCode', 'phone.code', otp,
            sendButton(registration ? 'signup-sms' : recovery ? 'recover-sms' : 'change-sms', registration ? Boolean(phone) : changing || hasEmail,
              'sms', registration ? { purpose: 'signup', phone, ...proof } : recovery ? { purpose: 'recover', email } : { purpose: 'change' })) : null,
          mobileStep ? h('details', { className: 'biru-link-sign-in' },
            h('summary', null, tr('auth.invite') + (inviteCode && validInvite ? ' · ' + inviteCode : '')),
            field('inviteCode', 'auth.invite', { autoComplete: 'off', autoCapitalize: 'characters', maxLength: 64 })) : null,
          mobileStep && !validInvite ? h('p', { className: 'biru-notice biru-invite-error', 'data-kind': 'error' }, tr('auth.inviteBad')) : null,
          !recovery && !changing && !emailStep ? h('div', { className: 'biru-options' },
            h('label', { className: 'biru-auth-remember' }, h('input', { type: 'checkbox', checked: remember,
            disabled: Boolean(busy), onChange: event => setRemember(event.target.checked) }), tr('auth.remember')),
            mode === 'login' && !codeLogin ? h('button', { type: 'button', className: 'biru-linky', disabled: Boolean(busy), onClick: () => changeMode('recover') }, tr('auth.forgot')) : null) : null,
          message && !message.target ? h('p', { role: 'status', className: 'biru-notice', 'data-kind': message.error ? 'error' : undefined }, message.text) : null,
          h('button', { type: 'submit', className: 'biru-btn', 'data-kind': 'primary', disabled: !ready || Boolean(busy) || submitWait > 0 },
            tr(busy === 'submit' ? 'auth.working' : primaryLabel) + (submitWait ? ` (${submitWait}s)` : ''))),
        mode === 'login' ? h('div', { className: 'biru-auth-links' },
          h('button', { type: 'button', className: 'biru-linky', disabled: Boolean(busy), onClick: () => {
            cancelSend()
            setMethod(codeLogin ? 'password' : 'code')
            setFields(previous => ({ ...previous, password: '', emailCode: '' }))
            setMessage(null)
          } }, tr(codeLogin ? 'auth.usePassword' : 'auth.useEmail'))) : null,
        recovery ? h('button', { type: 'button', className: 'biru-linky', disabled: Boolean(busy), onClick: () => changeMode('login') }, tr('auth.back')) : null,
        mode === 'login' ? h('details', { className: 'biru-link-sign-in', onToggle: event => {
          if (event.currentTarget.open) return
          if (busy === 'link') request.current?.abort()
          setFields(previous => ({ ...previous, linkCode: '' }))
          if (message?.target === 'linkCode') setMessage(null)
        } },
          h('summary', null, tr(trusted ? 'device.link' : 'panel.linkSect')),
          field('linkCode', 'panel.linkCode', { ...otp, maxLength: 8 }, h('button', { type: 'button', className: 'biru-btn',
            disabled: fields.linkCode.length !== 8 || Boolean(busy) || remaining('link') > 0, onClick: () => { void run('link', 'link', { code: fields.linkCode, remember, trusted }, onLogin, 'linkCode') },
          }, tr(busy === 'link' ? 'panel.linking' : 'panel.linkLogin') + (remaining('link') ? ` (${remaining('link')}s)` : ''))),
          h('p', { className: 'biru-hint' }, tr(trusted ? 'device.secret' : 'panel.linkHint'))) : null)
    }

    const shanghai = timestamp => {
      const ms = new Date(timestamp).getTime()
      return Number.isFinite(ms) ? new Date(ms + 28800000).toISOString().slice(0, 19).replace('T', ' ') : '—'
    }
    const calendarReads = new Map()
    // 建单可能在关闭面板后才返回。重开时等它结束，随后只向服务端查询原单。
    const creatingOrders = new Map()
    function useCalendar(authCall, generation, days, refresh, recordId) {
      const [state, setState] = useState({})
      const seq = useRef(0)
      const key = JSON.stringify([generation, days, recordId])
      const view = state.key === key ? state : {}
      const load = async (cursor = null) => {
        if (!days || !generation) return
        const ticket = ++seq.current
        const live = () => seq.current === ticket && account.data?.generation === generation
        setState({ ...view, key, loading: true, error: null })
        try {
          const id = JSON.stringify([generation, days, cursor])
          if (!calendarReads.has(id)) calendarReads.set(id, authCall('history', { generation, days, ...(cursor ? { cursor } : {}) }).finally(() => calendarReads.delete(id)))
          const result = await calendarReads.get(id)
          if (!live()) return
          if (result.generation !== generation || result.days !== days || result.timezone !== 'Asia/Shanghai' || !result.asOf || !result.totals || !Array.isArray(result.recent) || !Array.isArray(result.daily) || (cursor && view.data.asOf !== result.asOf)) throw new Error('calendar')
          const recent = cursor ? view.data.recent.concat(result.recent) : result.recent
          setState({ key, data: { ...result, recent }, paged: Boolean(cursor) })
        } catch (error) {
          if (live()) setState({ ...view, key, error: error.code || error.message || 'error', loading: false })
        }
      }
      useEffect(() => {
        if (days && !view.paged && !view.loading) void load()
      }, [key, refresh])
      useEffect(() => () => { seq.current++ }, [key])
      useEffect(() => {
        if (recordId && !view.loading && !view.error && view.data?.nextCursor && !view.data.recent.some(item => item.recordId === recordId)) void load(view.data.nextCursor)
      }, [view.data, recordId])
      return { ...view, load }
    }

    function HistoryView({ tr, history, range, setRange, recordId, clearRecord }) {
      const { data, loading, error, load } = history
      const row = useRef(null)
      const match = recordId && data?.recent.find(item => item.recordId === recordId)
      useLayoutEffect(() => { if (match) row.current?.focus() }, [match])
      const calendar = data?.daily.length ? Array.from({ length: range }, (_, i) => {
        const date = shanghai(Date.parse(data.asOf) - (range - i - 1) * 86400000).slice(0, 10)
        return data.daily.find(item => item.date === date) || { date, articles: 0, charged_chars: 0 }
      }) : []
      const peak = Math.max(1, ...(data?.daily || []).map(item => item.charged_chars))
      const rows = recordId ? match ? [match] : [] : data?.recent ?? []
      return h('section', { className: 'biru-history' },
        h('div', { className: 'biru-foot' }, recordId ? h('button', { type: 'button', className: 'biru-btn', onClick: clearRecord }, tr('hub.all')) :
          [1, 7, 30].map(n => h('button', { type: 'button', key: n, className: 'biru-day', 'aria-pressed': n === range, 'data-on': String(n === range), onClick: () => setRange(n) }, n === 1 ? tr('hub.today') : tr('usage.days').replace('{n}', n))),
          h('button', { type: 'button', className: 'biru-btn', disabled: loading, onClick: () => load() }, tr('hub.refresh'))),
        error ? h('p', { role: 'alert', className: 'biru-hint', 'data-kind': 'error' }, tr(error === 'invalid_cursor' ? 'hub.cursor' : 'hub.readError')) : null,
        loading ? h('p', { role: 'status' }, tr('panel.loading')) : null,
        data && !recordId ? h(React.Fragment, null,
          h('p', null, tr('card.paidMeter').replace('{charged}', grouped(data.totals.charged_chars)), ' · ', tr('hub.articles').replace('{n}', grouped(data.totals.articles))),
          h('p', { className: 'biru-hint' }, tr('hub.asOf'), ' ', shanghai(data.asOf)),
          calendar.map(item => h('div', { key: item.date, className: 'biru-trend' }, h('span', null, item.date.slice(5)),
            h('span', { 'aria-hidden': true }, h('i', { style: { width: item.charged_chars / peak * 100 + '%' } })),
            h('span', null, grouped(item.charged_chars), ' ', tr('usage.char'), ' · ', tr('hub.articles').replace('{n}', grouped(item.articles)))))
        ) : null,
        data && !loading && !error && !rows.length && !data.nextCursor ? h('p', { role: 'status' }, tr(recordId ? 'hub.notFound' : 'hub.empty')) : null,
        rows.map((entry, index) => {
          const unconfirmed = entry.charged_chars === 0 && entry.chargeReason === null
          const outcome = ({ '成功': 'ok', '失败': 'error', '取消': 'cancelled', '未扣字(几乎无改动)': 'unchanged' }[entry.outcome] || 'unknown')
          const result = unconfirmed && outcome === 'ok' ? tr('hub.processed')
            : unconfirmed && outcome === 'unchanged' ? tr('reason.near_unchanged') : tr('outcome.' + outcome)
          return h('article', { className: 'biru-entry', key: entry.recordId || index, ref: recordId ? row : undefined, tabIndex: -1 },
            h('b', null, unconfirmed ? tr('hub.unconfirmed') : tr('card.paidMeter').replace('{charged}', grouped(entry.charged_chars))), ' · ', shanghai(entry.at),
            h('div', null, entry.entrySource ? tr('source.' + entry.entrySource) : tr('hub.unknown'), ' · ', MODE_KEY[entry.operation] ? tr('mode.' + MODE_KEY[entry.operation]) : tr('hub.unknown'), ' · ', seconds(entry.duration_ms)),
            h('div', { className: 'biru-hint' }, result, unconfirmed ? null : ' · ' + (entry.chargeReason ? tr('reason.' + entry.chargeReason) : tr('hub.unknown'))))
        }),
        !recordId && data?.nextCursor && !error ? h('button', { type: 'button', className: 'biru-btn', disabled: loading, onClick: () => load(data.nextCursor) }, tr('hub.more')) : null)
    }

    function AccountBody(props) {
      props = { ...runtime, ...props }
      useSubscription(account)
      const data = account.data
      const [stage, setStage] = useState('idle')
      const [email, setEmail] = useState('')
      const [keepSession, setKeepSession] = useState(false)
      const [code, setCode] = useState('')
      const [linkCode, setLinkCode] = useState('')
      const [linkError, setLinkError] = useState(null)
      const [pending, setPending] = useState('')
      const [hint, setHint] = useState(null)
      const [cooldown, setCooldown] = useState(0)
      const [consents, setConsents] = useState(null)
      const [agree, setAgree] = useState(false)
      const [phoneNumber, setPhoneNumber] = useState('')
      const [phoneCode, setPhoneCode] = useState('')
      const [phoneStage, setPhoneStage] = useState('idle')
      const [phoneCooldown, setPhoneCooldown] = useState(0)
      const [phoneMsg, setPhoneMsg] = useState(null)
      const [page, setPage] = useState(props.initialPage || 'overview')
      const [recordId, setRecordId] = useState(props.recordId)
      const [range, setRange] = useState(props.recordId ? 30 : 7)
      const [days, setDays] = useState(7)
      const root = useRef(null)
      const positions = useRef({})
      const previousPage = useRef(page)
      const scroller = () => {
        let node = root.current?.parentElement
        while (node && !['auto', 'scroll'].includes(getComputedStyle(node).overflowY)) node = node.parentElement
        return node
      }
      const navigate = next => {
        positions.current[page] = scroller()?.scrollTop || 0
        setPage(next)
      }
      useLayoutEffect(() => {
        if (previousPage.current === page) return
        previousPage.current = page
        const node = scroller()
        if (node) node.scrollTop = positions.current[page] || 0
        root.current?.focus({ preventScroll: true })
      }, [page])
      const generation = data?.loggedIn ? data.generation : null
      const week = useCalendar(props.authCall, generation, 7, account.fetchedAt, null)
      const history = useCalendar(props.authCall, generation, page === 'history' ? range : 0, account.fetchedAt, recordId)
      const [usageSnapshot, setUsage] = useState(null)
      const usage = usageSnapshot?.days === days ? usageSnapshot.value : null
      const [usageError, setUsageError] = useState(false)
      const [usageRetry, setUsageRetry] = useState(0)
      const [usageLoading, setUsageLoading] = useState(false)
      const [category, setCategory] = useState(null)
      const [payPlan, setPayPlan] = useState(null)
      const [payAck, setPayAck] = useState(false)
      const [payBusy, setPayBusy] = useState(false)
      const [payOrder, setPayOrder] = useState(null)
      const [payMsg, setPayMsg] = useState(null)
      const [payCopied, setPayCopied] = useState(false)
      const [trusted, setTrusted] = useState(false)
      const [policy, setPolicy] = useState(null)
      const [policyRetry, setPolicyRetry] = useState(0)
      const { authCall, reload } = props
      const legacyRequest = useRef(null)
      useEffect(() => () => legacyRequest.current?.abort(), [])
      const legacyCall = (action, body) => {
        legacyRequest.current?.abort()
        const controller = new AbortController()
        legacyRequest.current = controller
        return authCall(action, generation ? { ...body, generation } : body, controller.signal)
      }

      useEffect(() => {
        const controller = new AbortController()
        setPolicy(null)
        void authCall('policy', undefined, controller.signal).then(result => {
          if (!controller.signal.aborted) setTrusted(result?.unified === true && result.trustedDevices === true)
          if (!controller.signal.aborted) setPolicy(typeof result?.unified !== 'boolean' ? 'error' : result.unified ? 'unified' : 'legacy')
        }, () => {
          if (!controller.signal.aborted) setPolicy('error')
        })
        return () => controller.abort()
      }, [authCall, policyRetry])

      useEffect(() => {
        let timer
        const refresh = () => {
          clearInterval(timer)
          if (document.hidden) return
          void reload(true)
          timer = setInterval(() => { if (!document.hidden && account.data?.loggedIn) void reload(true) }, 30000)
        }
        refresh()
        document.addEventListener('visibilitychange', refresh)
        window.addEventListener('focus', refresh)
        return () => {
          clearInterval(timer)
          document.removeEventListener('visibilitychange', refresh)
          window.removeEventListener('focus', refresh)
        }
      }, [reload])

      /** 发验证码后的倒计时：到 0 才能再点一次，避免把邮箱验证码接口打到限流/故障。 */
      useEffect(() => {
        if (cooldown <= 0) return undefined
        const timer = setTimeout(() => setCooldown(value => Math.max(0, value - 1)), 1000)
        return () => clearTimeout(timer)
      }, [cooldown])

      /** 短信重发冷却，与邮箱验证码同理。 */
      useEffect(() => {
        if (phoneCooldown <= 0) return undefined
        const timer = setTimeout(() => setPhoneCooldown(value => Math.max(0, value - 1)), 1000)
        return () => clearTimeout(timer)
      }, [phoneCooldown])

      const sendCode = async () => {
        setPending('code'); setHint(null)
        try {
          const payload = await legacyCall('email-code', { email: email.trim() })
          const wait = payload && Number.isFinite(payload.retryAfterSeconds) && payload.retryAfterSeconds > 0
            ? Math.ceil(payload.retryAfterSeconds)
            : DEFAULT_RESEND_COOLDOWN
          setCooldown(wait)
          setStage('code')
        } catch (failure) {
          if (failure.retryAfterSeconds) setCooldown(failure.retryAfterSeconds)
          setHint(failure instanceof Error ? failure.message : props.tr('error.generic'))
        } finally { setPending('') }
      }

      const verify = async () => {
        setPending('verify'); setHint(null)
        try {
          await legacyCall('legacy-email', { email: email.trim(), code: code.trim(), remember: keepSession })
          setStage('idle'); setCode('')
          await props.reload()
        } catch (failure) {
          setHint(failure instanceof Error ? failure.message : props.tr('error.generic'))
        } finally { setPending('') }
      }

      const linkLogin = async () => {
        setPending('link'); setLinkError(null)
        try {
          await legacyCall('link', { code: linkCode, remember: keepSession })
          setLinkCode('')
          await props.reload()
        } catch (failure) {
          if (!legacyRequest.current?.signal.aborted) setLinkError(failure instanceof Error ? failure.message : props.tr('error.generic'))
        } finally { setPending('') }
      }

      /** 发短信验证码（绑定手机号用）。 */
      const sendPhone = async () => {
        const digits = phoneNumber.replace(/\D/gu, '')
        if (!/^1[3-9]\d{9}$/u.test(digits) || digits.startsWith('170') || digits.startsWith('171')) {
          setPhoneMsg({ bad: true, text: props.tr('phone.bad') }); return
        }
        setPending('phone-code'); setPhoneMsg(null)
        try {
          const payload = await legacyCall('phone-code', { phone: '+86' + digits })
          const wait = payload && Number.isFinite(payload.retryAfterSeconds) && payload.retryAfterSeconds > 0
            ? Math.ceil(payload.retryAfterSeconds) : DEFAULT_RESEND_COOLDOWN
          setPhoneCooldown(wait)
          setPhoneStage('code')
          setPhoneMsg({ bad: false, text: props.tr('phone.sent') })
        } catch (failure) {
          if (failure.retryAfterSeconds) setPhoneCooldown(failure.retryAfterSeconds)
          setPhoneMsg({ bad: true, text: failure instanceof Error ? failure.message : props.tr('error.generic') })
        } finally { setPending('') }
      }

      /** 验码并绑定手机号。 */
      const bindPhone = async () => {
        const digits = phoneNumber.replace(/\D/gu, '')
        setPending('phone-bind'); setPhoneMsg(null)
        try {
          await legacyCall('phone-verify', { phone: '+86' + digits, code: phoneCode.trim() })
          setPhoneMsg({ bad: false, text: props.tr('phone.verified') })
          await props.reload()
        } catch (failure) {
          setPhoneMsg({ bad: true, text: failure instanceof Error ? failure.message : props.tr('error.generic') })
        } finally { setPending('') }
      }

      const logout = async () => {
        setPending('logout')
        try {
          const result = await props.authCall('logout', { generation })
          publishAccount({ data: null, error: null })
          if (!result.revoked) props.notify(props.tr('auth.logoutUnconfirmed'))
        } catch (failure) {
          setHint(failure instanceof Error ? failure.message : props.tr('error.generic'))
        } finally {
          await props.reload()
          setPending('')
        }
      }

      const loggedIn = data !== null && data.loggedIn === true

      useEffect(() => {
        if (!loggedIn) return
        let live = true
        void props.loadConsents().then(result => {
          if (live) { setConsents(result); setAgree(false) }
        }, () => { if (live) setConsents(null) })
        return () => { live = false }
      }, [loggedIn])

      useEffect(() => {
        if (!loggedIn || page !== 'history' || recordId) return
        let live = true
        setUsageLoading(true)
        setUsageError(false)
        void props.loadUsage(days).then(result => {
          if (!live) return
          if (result) setUsage({ value: result, days, at: Date.now() })
          else setUsageError(true)
          setUsageLoading(false)
        }, () => { if (live) { setUsageError(true); setUsageLoading(false) } })
        return () => { live = false }
      }, [loggedIn, days, page, account.fetchedAt, usageRetry, recordId])

      const submitConsent = async () => {
        setPending('consent'); setHint(null)
        try {
          const result = await props.accountCall('consent')
          if (result && result.kind === 'error') throw new Error(parsePayload(result)?.message ?? props.tr('error.generic'))
          setConsents([])
          await props.reload()
        } catch (failure) {
          setHint(failure instanceof Error ? failure.message : props.tr('error.generic'))
        } finally { setPending('') }
      }

      const englishPlans = props.tr('pay.planLocale') === 'en'
      const plans = (Array.isArray(data?.plans) ? data.plans : []).map(plan => {
        if (!englishPlans) return plan
        const validity = { '1 个月': '1 month', '180 天': '180 days', '随月卡有效期': 'expires with plan' }
        return { ...plan, name: props.tr('pay.' + plan.sku) || plan.name, validity: validity[plan.validity] ?? plan.validity }
      })
      const categories = ['monthly', 'wordpacks', 'addons'].filter(key => plans.some(p => p.group === key))
      const group = categories.includes(category) ? category : plans.find(p => p.selectable && p.group !== 'wordpacks')?.group ?? categories[0]
      const choices = plans.filter(p => p.group === group)
      const selectedPlan = choices.find(plan => plan.sku === payPlan) ?? null
      const payOrderPlan = payOrder ? plans.find(plan => plan.sku === payOrder.sku) ?? null : null
      const [orderRead, setOrderRead] = useState('loading')
      const [orderRetry, setOrderRetry] = useState(0)
      const [pollRetry, setPollRetry] = useState(0)
      const [pollUnknown, setPollUnknown] = useState(false)
      const [lastOrder, setLastOrder] = useState(null)
      const pollId = page === 'purchase' && payOrder?.status === 'pending' ? payOrder.id : null
      useEffect(() => {
        if (page !== 'purchase' || !generation || payOrder || payBusy) return
        let live = true
        setOrderRead('loading')
        const recover = async () => {
          await creatingOrders.get(generation)?.catch(() => {})
          if (!live) return
          const result = await authCall('orders', { generation })
          if (!live || result.generation !== generation) return
          const list = [...result.orders].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
          const pendingOrder = list.find(item => !['opened', 'expired', 'cancelled'].includes(item.status))
          if (pendingOrder) {
            setPayOrder({ ...pendingOrder, restored: true })
            setPayMsg(null)
          }
          setLastOrder(list[0] ?? null)
          setOrderRead('ready')
        }
        void recover().catch(() => { if (live) setOrderRead('error') })
        return () => { live = false }
      }, [page, generation, payOrder, payBusy, orderRetry])

      /** 订单终态到了要刷余额：reload 会把新的 availableChars/batches 发进面板。 */
      const refreshAfterPay = props.reload

      /**
       * 轮询订单状态（3 秒一拍，与网页版同节奏）：opened 停表并刷新余额，expired/cancelled 停表提示。
       * 面板关闭或订单离开 pending 时 effect 清理停表，迟到响应不写状态。
       */
      useEffect(() => {
        if (!pollId || !loggedIn) return undefined
        let live = true, timer, busy = false
        const tick = async () => {
          clearTimeout(timer)
          if (busy || document.hidden || !live) return
          busy = true
          try {
            const payload = parsePayload(await props.accountCall('poll', pollId))
            if (!live || account.data?.generation !== generation) return
            if (!payload?.order || String(payload.order.id) !== String(pollId) || !['opened', 'expired', 'cancelled', 'pending'].includes(payload.orderStatus)) throw new Error('order')
            setPollUnknown(false)
            if (payload.orderStatus !== 'pending') {
              live = false
              setPayOrder({ ...payload.order, status: payload.orderStatus })
              if (payload.orderStatus === 'opened') void refreshAfterPay()
            }
          } catch {
            if (live) setPollUnknown(true)
          } finally {
            busy = false
            if (live && !document.hidden) timer = setTimeout(tick, 3000)
          }
        }
        void tick()
        document.addEventListener('visibilitychange', tick)
        return () => { live = false; clearTimeout(timer); document.removeEventListener('visibilitychange', tick) }
      }, [pollId, generation, pollRetry])

      /** 选档下单：探收款方式与建单都在 Host 一次做完，界面只拿订单与收款码。 */
      const startPay = async () => {
        if (!selectedPlan?.selectable || payBusy || payOrder || orderRead !== 'ready' || !generation || creatingOrders.has(generation) || account.data?.generation !== generation) return
        if (!payAck) { setPayMsg({ text: props.tr('pay.needAck'), bad: true }); return }
        setPayBusy(true); setPayMsg(null)
        try {
          const pendingOrder = props.accountCall('pay', payPlan)
          creatingOrders.set(generation, pendingOrder)
          const result = await pendingOrder.finally(() => creatingOrders.delete(generation))
          if (account.data?.generation !== generation) return
          const payload = parsePayload(result)
          if (!payload?.order?.id || !['pay-opened', 'pay-alipay', 'pay-manual'].includes(payload.status)) {
            setOrderRead('loading')
            setPayMsg({ text: payload?.message ?? props.tr('pay.createFailed'), bad: true })
            return
          }
          if (payload.status === 'pay-opened') {
            setPayOrder({ ...(payload.order ?? {}), channel: payload.channel ?? 'manual', qrPngBase64: null, payUrl: null })
            void refreshAfterPay()
            return
          }
          setPayOrder({
            ...(payload.order ?? {}),
            channel: payload.channel ?? (payload.status === 'pay-alipay' ? 'alipay' : 'manual'),
            qrPngBase64: payload.qrPngBase64 ?? null,
            payUrl: payload.payUrl ?? null,
          })
        } catch (failure) {
          setPayMsg({ text: failure instanceof Error ? failure.message : props.tr('error.generic'), bad: true })
        } finally { setPayBusy(false); setPayAck(false); setOrderRead('loading') }
      }

      /** 收款码没取到时单独重取，不重建订单。 */
      const reloadPayQr = async () => {
        if (payBusy) return
        setPayBusy(true); setPayMsg(null)
        try {
          const result = await props.accountCall('pay-qr')
          const payload = parsePayload(result)
          if (!payload || payload.status !== 'pay-qr' || typeof payload.qrPngBase64 !== 'string') {
            setPayMsg({ text: payload?.message ?? props.tr('pay.qrFail'), bad: true })
            return
          }
          setPayOrder(prev => prev ? { ...prev, qrPngBase64: payload.qrPngBase64 } : prev)
        } catch (failure) {
          setPayMsg({ text: failure instanceof Error ? failure.message : props.tr('error.generic'), bad: true })
        } finally { setPayBusy(false) }
      }

      /** 关掉收款视图（订单已在服务端，过期前可重新下单复用同一笔）。 */
      const closePayOrder = () => {
        setOrderRead('loading')
        setPayOrder(null)
        setPayPlan(null)
        setPayMsg(null)
        setPayCopied(false)
        setPollUnknown(false)
      }

      let body = null
      if (data === null) {
        body = account.error === null || account.loading
          ? h('p', { className: 'biru-hint' }, props.tr('panel.loading'))
          : h('button', { type: 'button', className: 'biru-btn', onClick: () => { void reload() } }, props.tr('auth.retry'))
      } else if (loggedIn) {
        const period = data.periodQuotaChars
          ? grouped(data.periodRemainingChars) + ' / ' + grouped(data.periodQuotaChars)
          : '—'
        const unaccepted = Array.isArray(consents) ? consents.filter(item => item && item.accepted !== true) : []
        const phone = data && data.phone && typeof data.phone === 'object' ? data.phone : null
        const usageLine = key => {
          const item = usage && usage[key] ? usage[key] : null
          if (!item) return '—'
          const label = props.tr(key === 'article' ? 'menu.article' : 'menu.novel')
          const avg = typeof item.averageDurationMs === 'number'
            ? ' · ' + props.tr('usage.avg') + ' ' + seconds(item.averageDurationMs) : ''
          return label + ' ' + grouped(item.requestCount) + ' ' + props.tr('usage.run')
            + ' · ' + grouped(item.totalChars) + ' ' + props.tr('usage.char') + avg + (item.lastFailure ? ' · ' + props.tr('hub.failure') + ' ' + shanghai(item.lastFailure.createdAt) + ' · ' + item.lastFailure.resultCode : '')
        }
        const { tr } = props
        const unknown = tr('hub.unknown')
        const chars = value => Number.isFinite(value) ? grouped(value) + ' ' + tr('usage.char') : unknown
        const date = week.data && shanghai(week.data.asOf).slice(0, 10)
        const today = week.data && (week.data.daily.find(item => item.date === date)?.charged_chars ?? 0)
        const grants = [...(data.grants || [])].sort((a, b) => (Date.parse(a.expiresAt) || Infinity) - (Date.parse(b.expiresAt) || Infinity))
        const classify = grant => grant.remaining <= 0 || Date.parse(grant.expiresAt) <= Date.now() ? 'expired' : grant.usable === false ? 'frozen' : 'usable'
        const first = grants.find(grant => grant.expiresAt && classify(grant) === 'usable')
        const expiry = first ? chars(first.remaining) + ' · ' + shanghai(first.expiresAt).slice(0, 10) : Array.isArray(data.grants) && Number.isFinite(data.availableChars) ? tr('hub.noExpiry') : unknown
        const verify = value => tr(value === true ? 'hub.verified' : value === false ? 'hub.unverified' : 'hub.unknown')
        const flags = [tr('panel.email') + ' · ' + verify(data.emailVerified), tr('phone.number') + ' · ' + verify(data.phoneVerified), tr('auth.password') + ' · ' + tr(data.passwordSet === true ? 'hub.set' : data.passwordSet === false ? 'hub.unset' : 'hub.unknown')]
        const copy = (zh, en) => englishPlans ? en : zh
        const groups = { monthly: copy('月卡', 'Monthly'), wordpacks: copy('字数包', 'Word packs'), addons: copy('加油包', 'Top-ups') }
        const summary = group === 'monthly' ? copy('有效期 1 个月', 'Valid for 1 month') : group === 'wordpacks' ? copy('有效期 180 天', 'Valid for 180 days') : copy('与当前月卡同时到期', 'Expires with your monthly plan')
        const link = (target, label, icon) => h('button', { type: 'button', className: 'biru-nav', onClick: () => navigate(target) }, icon && h(Icon, { name: icon }), label, h(Icon, { name: 'next' }))
        const meter = (label, value, n) => h('button', { type: 'button', className: 'biru-meter', onClick: () => { setRange(n); setRecordId(null); navigate('history') } },
          h('span', null, label), h('strong', null, week.loading && !week.data ? tr('panel.loading') : chars(value)))
        const avg = !account.error && !data.degraded && week.data?.daily.filter(item => item.charged_chars > 0).length >= 3 && !week.error && !data.balanceUnavailable ? week.data.totals.charged_chars / 7 : 0
        const estimatedDays = avg > 0 && data.availableChars > 0 ? Math.ceil(data.availableChars / avg) : 0
        const stale = ['balance', 'subscription'].filter(block => data[block + 'Unavailable'] || data.degraded)
        body = h('div', { ref: root, className: 'biru-hub', tabIndex: -1 },
          h('div', { className: 'biru-toolbar' }, page !== 'overview' ? h('button', { type: 'button', className: 'biru-nav', 'aria-label': tr('hub.back'), title: tr('hub.back'), onClick: () => navigate('overview') }, h(Icon, { name: 'back' })) : null,
            h('b', null, tr('hub.' + page)),
            page !== 'history' ? h('button', { type: 'button', className: 'biru-nav', disabled: account.loading, onClick: () => reload(), 'aria-label': tr('hub.refresh'), title: tr('hub.refresh') }, h(Icon, { name: 'retry' })) : null),
          stale.map(block => h('p', { key: block, role: 'status', className: 'biru-hint', 'data-kind': 'error' }, tr(block === 'balance' ? 'panel.balance' : 'panel.plan'), ' · ', tr('hub.readError'), data[block + 'At'] ? ' · ' + tr('hub.updated') + ' ' + shanghai(data[block + 'At']) : '')),
          page === 'overview' ? h(React.Fragment, null,
            h('div', { className: 'biru-balance' },
              h('div', null, h('span', null, tr('panel.balance')),
                h('div', { className: 'biru-amount' }, Number.isFinite(data.availableChars) ? grouped(data.availableChars) : unknown, ' ', h('small', null, tr('usage.char')))),
              h('button', { type: 'button', className: 'biru-btn biru-action', 'data-kind': 'primary', onClick: () => navigate('purchase') }, tr('hub.purchase'))),
            h('div', { className: 'biru-detail' }, h('span', null, data.availableChars === 0 && !data.balanceUnavailable ? copy('开通后即可使用文章和小说润色', 'Choose a plan to polish articles and fiction') : first ? tr('hub.nextExpiry') + ' · ' + expiry : expiry), link('quota', tr('hub.quota'))),
            h('div', { className: 'biru-detail biru-ledger' }, h('b', null, copy('润色用量', 'Usage')), link('history', tr('hub.history'))),
            h('div', { className: 'biru-meters' }, meter(tr('hub.todayCharge'), today, 1), meter(tr('hub.week'), week.data?.totals.charged_chars, 7)),
            h('div', { className: 'biru-detail biru-ledger' }, link('security', tr('hub.security'), 'security'), h('small', null, tr('hub.updated'), ' ', shanghai(account.fetchedAt)))) : null,
          week.error && ['quota', 'overview'].includes(page) ? h('p', { className: 'biru-hint', role: 'status' }, tr('hub.readError'), week.data ? ' · ' + shanghai(week.data.asOf) : null, h('button', { type: 'button', className: 'biru-btn', onClick: () => week.load() }, tr('auth.retry'))) : null,
          page === 'quota' ? h(React.Fragment, null,
          h('div', { className: 'biru-facts' },
            h('div', { className: 'biru-fact' }, h('span', null, props.tr('panel.balance')), h('b', null, chars(data.availableChars))),
            h('div', { className: 'biru-fact' }, h('span', null, props.tr('panel.period')), h('b', null, period)),
            h('div', { className: 'biru-fact' }, h('span', null, props.tr('panel.plan')),
              h('b', null, !data.subscription || data.subscription.status === 'unknown' ? unknown : data.subscription.status === 'active'
                ? data.subscription.endsAt || data.endsAt ? tr('panel.until').replace('{date}', shanghai(data.subscription.endsAt || data.endsAt).slice(0, 10)) : unknown
                : tr('panel.planNone')))),
          !account.error && !data.degraded && !data.balanceUnavailable && Number.isFinite(data.availableChars) && data.availableChars >= 1000 ? h('p', { className: 'biru-hint' }, tr('hub.estimate').replace('{n}', grouped(Math.floor(data.availableChars / 1000)))) : null,
          estimatedDays ? h('p', { className: 'biru-hint' }, tr('hub.burn').replace('{date}', shanghai(Date.now() + estimatedDays * 86400000).slice(0, 10))) : null,
          ['usable', 'frozen', 'expired'].map(group => {
            const list = grants.filter(item => classify(item) === group)
            return list.length ? h('section', { key: group }, h('h4', null, tr('hub.' + group)), list.map((item, index) => h('div', { className: 'biru-entry', key: index },
              h('b', null, ['monthly', 'addon', 'trial', 'referral', 'compensation', 'pack'].includes(item.source) ? tr('grant.' + item.source) : unknown), ' · ', chars(item.remaining),
              h('div', { className: 'biru-hint' }, item.expiresAt ? tr('hub.expires') + ' ' + shanghai(item.expiresAt) : tr('hub.permanent'))))) : null
          }), Array.isArray(data.grants) && !data.grants.length && !data.balanceUnavailable ? h('p', null, tr('hub.empty')) : null) : null,
          page === 'security' ? h('p', null, flags.join(' / ')) : null,
          policy === 'unified' && data.passwordSet === false && page === 'security'
            ? h('p', { className: 'biru-hint' }, tr('auth.setupLater')) : null,
          unaccepted.length > 0
            ? h('div', { className: 'biru-consent' },
              h('p', { className: 'biru-consent-title' }, props.tr('panel.consentTitle')),
              unaccepted.map(item => h('p', {
                key: item.doc, className: 'biru-hint', style: { marginTop: '2px' },
              }, '· ' + props.tr('consent.' + item.doc))),
              h('label', { className: 'biru-consent-agree' },
                h('input', { type: 'checkbox', checked: agree, onChange: event => setAgree(event.target.checked) }),
                h('span', null, props.tr('panel.consentAgree'))),
              h('div', { className: 'biru-foot' },
                h('button', {
                  type: 'button', className: 'biru-btn', 'data-kind': 'primary',
                  disabled: !agree || pending !== '', onClick: () => { void submitConsent() },
                }, props.tr('panel.consentSubmit'))))
            : null,
          (page === 'security' || page === 'overview') && phone !== null && phone.verified !== true && (policy === 'unified' || phone.required === true || phone.mode === 'grace' || phone.mode === 'now' || phone.mode === 'blocked')
            ? h('div', { className: 'biru-sect' },
              h('p', { className: 'biru-sect-title' }, props.tr('phone.title')),
              h('p', { className: 'biru-sect-hint' },
                phone.mode === 'grace'
                  ? props.tr('phone.grace').replace('{date}', day(phone.graceUntil))
                  : phone.mode === 'blocked'
                    ? props.tr('phone.blocked')
                    : phone.mode === 'now'
                      ? props.tr('phone.now')
                      : props.tr('phone.hint')),
              h('div', { className: 'biru-fgroup' },
                h('label', { className: 'biru-flabel' }, props.tr('phone.number')),
                h('div', { className: 'biru-field' },
                  h('input', {
                    className: 'biru-input', type: 'tel', inputMode: 'numeric', autoComplete: 'tel-national',
                    placeholder: props.tr('phone.number'), 'aria-label': props.tr('phone.number'),
                    value: phoneNumber, readOnly: Boolean(pending), onChange: event => {
                      setPhoneNumber(event.target.value.replace(/\D/gu, '').slice(0, 11))
                      setPhoneCode(''); setPhoneStage('idle'); setPhoneCooldown(0); setPhoneMsg(null)
                    },
                  }),
                  h('button', {
                    type: 'button', className: 'biru-btn',
                    disabled: pending !== '' || phoneNumber.trim().length !== 11 || phoneCooldown > 0,
                    onClick: () => { void sendPhone() },
                  }, pending === 'phone-code'
                    ? props.tr('phone.sending')
                    : phoneCooldown > 0
                      ? props.tr('panel.resendIn').replace('{n}', String(phoneCooldown))
                      : props.tr('phone.send')))),
              phoneStage === 'code'
                ? h('div', { className: 'biru-fgroup' },
                  h('label', { className: 'biru-flabel' }, props.tr('phone.code')),
                  h('div', { className: 'biru-field' },
                    h('input', {
                      className: 'biru-input', type: 'text', inputMode: 'numeric', autoComplete: 'one-time-code',
                      placeholder: props.tr('phone.code'), 'aria-label': props.tr('phone.code'),
                      value: phoneCode, onChange: event => setPhoneCode(event.target.value.replace(/\D/gu, '').slice(0, 6)),
                    }),
                    h('button', {
                      type: 'button', className: 'biru-btn', 'data-kind': 'primary',
                      disabled: pending !== '' || phoneCode.trim().length !== 6,
                      onClick: () => { void bindPhone() },
                    }, pending === 'phone-bind' ? props.tr('phone.binding') : props.tr('phone.bind'))))
                : null,
              phoneMsg !== null
                ? h('p', { className: 'biru-hint', 'data-kind': phoneMsg.bad ? 'error' : undefined }, phoneMsg.text)
                : null)
            : null,
          page === 'history' ? h(HistoryView, { tr, history, range, setRange, recordId, clearRecord: () => setRecordId(null) }) : null,
          page === 'history' && !recordId ? h('div', { className: 'biru-section' },
            h('div', { className: 'biru-line' },
              h('b', null, props.tr('panel.usageTitle')),
              h('span', { className: 'biru-days' },
                [7, 30, 90].map(value => h('button', {
                  key: value, type: 'button', className: 'biru-day', 'data-on': days === value ? 'true' : 'false',
                  onClick: () => setDays(value),
                }, props.tr('usage.days').replace('{n}', String(value)))))),
            usageError ? h('div', { role: 'alert', className: 'biru-hint' }, tr('hub.readError'), usage ? ' · ' + shanghai(usageSnapshot.at) : null,
              h('button', { type: 'button', className: 'biru-btn', onClick: () => setUsageRetry(n => n + 1) }, tr('auth.retry'))) : null,
            usageLoading && !usage
              ? h('p', { className: 'biru-hint' }, props.tr('panel.loading'))
              : h('div', null,
                h('p', { className: 'biru-hint' }, usageLine('article')),
                h('p', { className: 'biru-hint' }, usageLine('novel'))),
            h('p', { className: 'biru-hint' }, props.tr('usage.note'))) : null,
          page === 'purchase' ? h('div', { className: 'biru-shop' },
            payOrder === null
              ? h('div', null,
                orderRead === 'loading' ? h('p', { role: 'status' }, tr('panel.loading')) : orderRead === 'error' ? h('div', { role: 'alert' }, tr('hub.orderUnknown'),
                  h('button', { type: 'button', className: 'biru-btn', onClick: () => setOrderRetry(n => n + 1) }, tr('hub.queryOrder'))) :
                  lastOrder ? h('p', { className: 'biru-hint' }, tr('hub.lastOrder'), ' ', lastOrder.code, ' · ', yuanText(lastOrder.amountCents), ' · ', tr('pay.' + lastOrder.status)) : null,
                categories.length ? h('div', { className: 'biru-categories', role: 'group', 'aria-label': tr('panel.plan') }, categories.map(key => h('button', {
                  key, type: 'button', disabled: payBusy, 'aria-pressed': key === group,
                  onClick: () => { if (group !== key) { setCategory(key); setPayPlan(null); setPayAck(false); setPayMsg(null) } },
                }, groups[key]))) : h('p', { role: 'status' }, tr('hub.readError')),
                choices.length ? h('div', { className: 'biru-caption' }, data.balanceUnavailable ? tr('hub.readError') : choices.every(p => !p.selectable) ? tr(group === 'monthly' ? 'pay.blockedMonthly' : 'pay.blockedAddon') : summary) : null,
                h('div', { className: 'biru-choices' }, choices.map(plan => h('button', {
                  key: plan.sku,
                  type: 'button',
                  className: 'biru-btn biru-plane',
                  'data-on': payPlan === plan.sku ? 'true' : 'false',
                  disabled: plan.selectable !== true || payBusy || orderRead !== 'ready', 'aria-pressed': payPlan === plan.sku,
                  title: data.balanceUnavailable ? tr('hub.readError') : plan.selectable === true ? '' : props.tr(plan.group === 'monthly' ? 'pay.blockedMonthly' : 'pay.blockedAddon'),
                  onClick: () => { setPayPlan(plan.sku); setPayAck(false); setPayMsg(null) },
                },
                  h('span', { className: 'biru-pick', 'aria-hidden': true }),
                  h('span', { className: 'biru-plane-name' }, group === 'wordpacks' ? plan.name : englishPlans ? grouped(plan.chars) + ' chars' : wordsText(plan.chars)),
                  h('span', { className: 'biru-plane-meta' }, group === 'wordpacks' ? plan.validity : plan.name),
                  h('span', { className: 'biru-unit' }, '¥' + (plan.cents * 100 / plan.chars).toFixed(2) + copy(' / 万字', ' / 10k chars')),
                  h('span', { className: 'biru-plane-price' }, yuanText(plan.cents))))),
                h('div', { className: 'biru-checkout' },
                  h('div', null, h('strong', null, selectedPlan ? selectedPlan.name + ' · ' + selectedPlan.validity : copy('请选择套餐', 'Choose a plan')),
                  h('label', { className: 'biru-consent-agree' },
                  h('input', {
                    type: 'checkbox', checked: payAck,
                    onChange: event => { setPayAck(event.target.checked); setPayMsg(null) },
                  }),
                  h('span', null,
                    props.tr('pay.ack') + ' ',
                    h('button', {
                      type: 'button', className: 'biru-btn', 'data-kind': 'quiet',
                      style: { height: '20px', padding: '0 4px' },
                      onClick: () => props.openExternal(PURCHASE_URL),
                    }, props.tr('pay.terms'))))),
                  h('div', { className: 'biru-foot' },
                  h('button', {
                    type: 'button', className: 'biru-btn biru-action', 'data-kind': 'primary',
                    'aria-label': selectedPlan ? tr('pay.buyPlan').replace('{name}', selectedPlan.name).replace('{price}', yuanText(selectedPlan.cents)) : tr('pay.title'),
                    disabled: !selectedPlan?.selectable || payBusy || orderRead !== 'ready',
                    onClick: () => { void startPay() },
                  }, payBusy
                    ? props.tr('pay.creating')
                    : selectedPlan
                      ? copy('购买 ', 'Buy ') + yuanText(selectedPlan.cents)
                      : props.tr('pay.title')))),
                h('p', { className: 'biru-caption' }, tr('pay.pick')))
              : (() => {
                const opened = payOrder.status === 'opened'
                const closed = payOrder.status === 'expired' || payOrder.status === 'cancelled'
                const f = payOrder.fulfillment
                const arrived = f && Number.isFinite(f.quotaChars)
                  ? props.tr('pay.arrived').replace('{quota}', (f.quotaChars >= 10000 ? (f.quotaChars / 10000) + ' 万字' : grouped(f.quotaChars) + ' 字'))
                  : props.tr('pay.openedFallback')
                const validLine = f && typeof f.expiresAt === 'string' && f.expiresAt.length >= 10
                  ? (payOrderPlan ? payOrderPlan.name + ' · ' : '') + props.tr('pay.validUntil').replace('{date}', day(f.expiresAt))
                  : null
                return h('div', null,
                  h('p', { className: 'biru-line' },
                    h('span', { className: 'biru-badge', 'data-state': opened ? 'ok' : closed ? 'error' : 'running' },
                      opened ? props.tr('pay.opened') : (payOrderPlan ? payOrderPlan.name : payOrder.sku)),
                    h('span', null, '· ' + yuanText(payOrder.amountCents))),
                  opened
                    ? h('div', null,
                      h('p', { className: 'biru-pay-ok' }, arrived),
                      validLine ? h('p', { className: 'biru-hint' }, validLine) : null)
                    : closed
                      ? h('p', { className: 'biru-hint', 'data-kind': 'error' },
                        props.tr(payOrder.status === 'expired' ? 'pay.expired' : 'pay.cancelled'))
                      : pollUnknown ? h('p', { role: 'alert' }, tr('hub.orderUnknown'))
                      : payOrder.restored ? h('p', { role: 'status' }, tr('hub.restored'), ' ', payOrder.code, ' · ', shanghai(payOrder.expiresAt))
                      : payOrder.channel === 'alipay'
                        ? h('div', null,
                          h('p', { className: 'biru-hint' }, props.tr('pay.alipayNote')),
                          h('div', { className: 'biru-foot' },
                            h('button', {
                              type: 'button', className: 'biru-btn', 'data-kind': 'primary',
                              disabled: typeof payOrder.payUrl !== 'string' || payOrder.payUrl.length === 0,
                              onClick: () => { if (payOrder.payUrl) props.openExternal(payOrder.payUrl) },
                            }, props.tr('pay.goAlipay'))),
                          h('p', { className: 'biru-hint' }, props.tr('pay.waiting')))
                        : h('div', null,
                          h('p', { className: 'biru-hint' },
                            props.tr('pay.amountLine').replace('{amount}', yuanText(payOrder.amountCents))),
                          typeof payOrder.qrPngBase64 === 'string' && payOrder.qrPngBase64.length > 0
                            ? h('div', null,
                              h('img', {
                                className: 'biru-qr', alt: props.tr('pay.qrAlt'),
                                src: 'data:image/png;base64,' + payOrder.qrPngBase64,
                              }),
                              h('p', { className: 'biru-code', style: { marginTop: '2px' } }, payOrder.code ?? ''),
                              h('p', { className: 'biru-hint', style: { textAlign: 'center' } }, props.tr('pay.codeHint')),
                              h('div', { className: 'biru-foot', style: { justifyContent: 'center' } },
                                h('button', {
                                  type: 'button', className: 'biru-btn', 'data-kind': 'quiet',
                                  onClick: async () => {
                                    const ok = await copyText(String(payOrder.code ?? ''))
                                    if (ok) { setPayCopied(true); setTimeout(() => setPayCopied(false), 1600) }
                                  },
                                }, payCopied ? props.tr('pay.copied') : props.tr('pay.copy'))))
                            : h('div', null,
                              h('p', { className: 'biru-code' }, payOrder.code ?? ''),
                              h('p', { className: 'biru-hint', 'data-kind': 'error' }, props.tr('pay.qrFail')),
                              h('div', { className: 'biru-foot' },
                                h('button', {
                                  type: 'button', className: 'biru-btn', 'data-kind': 'quiet',
                                  disabled: payBusy, onClick: () => { void reloadPayQr() },
                                }, props.tr('pay.qrRetry')))),
                          h('p', { className: 'biru-hint' }, props.tr('pay.waiting'))),
                  h('div', { className: 'biru-foot', style: { marginTop: '10px' } },
                    !closed && !opened ? h('button', { type: 'button', className: 'biru-btn', onClick: () => { if (pollId) setPollRetry(n => n + 1); else closePayOrder() } }, tr('hub.queryOrder')) : null,
                    h('button', {
                      type: 'button', className: 'biru-btn', 'data-kind': opened ? 'primary' : 'quiet',
                      onClick: () => { if (!opened && !closed) navigate('overview'); else closePayOrder() },
                    }, opened ? props.tr('pay.again') : props.tr('pay.closeOrder'))))
              })(),
            payMsg !== null
              ? h('p', { className: 'biru-hint', role: 'status', 'data-kind': payMsg.bad ? 'error' : undefined, style: payMsg.bad ? undefined : { marginTop: '8px' } }, payMsg.text)
              : null) : null,
          page === 'security' && policy === 'unified' && trusted ? h(DeviceManagement,
            { key: generation, generation, tr, authCall: props.authCall, reload: props.reload }) : null,
          page === 'security' && policy === 'unified' && (data.phoneVerified ?? phone?.verified) === true ? h('details', { className: 'biru-link-sign-in' },
            h('summary', null, props.tr('auth.setOrChange')),
            h(UnifiedAuthForm, { tr: props.tr, authCall: (action, body, signal) => props.authCall(action, { ...body, generation }, signal), signedIn: true, onLogin: props.reload })) : null,
          page === 'security' ? h('div', { className: 'biru-foot', style: { marginTop: '12px' } },
            h('button', { type: 'button', className: 'biru-btn', onClick: () => props.openAccount() }, tr('hub.link')),
            ['terms', 'privacy'].map(doc => h('a', { key: doc, className: 'biru-linky', href: new URL('/' + doc, ACCOUNT_URL).href, rel: 'noopener noreferrer', target: '_blank' }, tr('consent.' + doc))),
            h('button', { type: 'button', className: 'biru-btn', 'data-kind': 'quiet', disabled: pending !== '', onClick: () => { void logout() } },
              h('span', null, props.tr('panel.logout')))) : null)
      } else if (policy === 'unified') {
        body = h(UnifiedAuthForm, { trusted, tr: props.tr, authCall: props.authCall, onLogin: () => props.reload() })
      } else if (policy !== 'legacy') {
        body = policy === 'error' ? null : h('p', { className: 'biru-notice' }, props.tr('panel.loading'))
      } else {
        body = h('div', { className: 'biru-sign-in' },
          h('p', { className: 'biru-notice' }, props.tr('panel.legacy')),
          h('div', { className: 'biru-field' },
            h('input', {
              className: 'biru-input', type: 'email', inputMode: 'email', autoComplete: 'email',
              placeholder: props.tr('panel.email'), 'aria-label': props.tr('panel.email'),
              value: email, readOnly: Boolean(pending), onChange: event => {
                setEmail(event.target.value); setCode(''); setCooldown(0); setStage('idle'); setHint(null)
              },
            }),
            h('button', {
              type: 'button', className: 'biru-btn',
              disabled: pending !== '' || email.trim().length === 0 || cooldown > 0,
              onClick: () => { void sendCode() },
            }, pending === 'code'
              ? props.tr('panel.sending')
              : cooldown > 0
                ? props.tr('panel.resendIn').replace('{n}', String(cooldown))
                : props.tr('panel.sendCode'))),
          h('div', { className: 'biru-codebox' },
            h(CodeCells, { value: code }),
            h('input', {
              className: 'biru-code-input', type: 'text', inputMode: 'numeric', autoComplete: 'one-time-code',
              maxLength: 6, 'aria-label': props.tr('panel.code'),
              value: code, onChange: event => setCode(event.target.value.replace(/\D/gu, '').slice(0, 6)),
            })),
          h('label', { className: 'biru-auth-remember' }, h('input', { type: 'checkbox', checked: keepSession,
            disabled: Boolean(pending), onChange: event => setKeepSession(event.target.checked) }), props.tr('panel.keep')),
          hint !== null || stage === 'code'
            ? h('p', {
              className: 'biru-notice', role: 'status', 'aria-live': 'polite',
              'data-kind': hint !== null ? 'error' : undefined,
            }, hint !== null ? hint : props.tr('panel.codeNotice'))
            : null,
          h('button', {
            type: 'button', className: 'biru-btn', 'data-kind': 'primary',
            disabled: pending !== '' || !email.trim() || code.trim().length !== 6,
            onClick: () => { void verify() },
          }, pending === 'verify' ? props.tr('panel.verifying') : props.tr('panel.continue')),
          h('details', { className: 'biru-link-sign-in', onToggle: event => {
            if (event.currentTarget.open) return
            if (pending === 'link') legacyRequest.current?.abort()
            setLinkCode(''); setLinkError(null)
          } },
            h('summary', null, props.tr('panel.linkSect')),
            h('div', { className: 'biru-field' },
              h('input', {
                className: 'biru-input', type: 'text', inputMode: 'numeric', autoComplete: 'one-time-code',
                placeholder: props.tr('panel.linkCode'), 'aria-label': props.tr('panel.linkCode'),
                value: linkCode, onChange: event => setLinkCode(event.target.value.replace(/\D/gu, '').slice(0, 8)),
              }),
              h('button', {
                type: 'button', className: 'biru-btn',
                disabled: pending !== '' || linkCode.trim().length !== 8,
                onClick: () => { void linkLogin() },
              }, pending === 'link' ? props.tr('panel.linking') : props.tr('panel.linkLogin'))),
            h('p', { className: 'biru-hint' }, props.tr('panel.linkHint')),
            linkError !== null ? h('p', { className: 'biru-hint', 'data-kind': 'error', role: 'alert' }, linkError) : null))
      }

      return h('div', null,
        loggedIn ? h('div', { className: 'biru-status' },
          h('span', { className: 'biru-dot', 'data-on': loggedIn ? 'true' : 'false' }),
          h('span', null, props.tr('panel.loggedIn') + (data.email ? ' · ' + data.email : ''))) : null,
        policy === 'error' ? h('div', { className: 'biru-auth-links' },
          h('p', { className: 'biru-notice', role: 'alert', 'data-kind': 'error' }, props.tr('auth.policyError')),
          h('button', { type: 'button', className: 'biru-btn', onClick: () => setPolicyRetry(value => value + 1) }, props.tr('auth.retry'))) : null,
        body,
        !loggedIn ? h('div', { className: 'biru-sign-in-footer' },
          h('span', { className: 'biru-hint' }, props.tr('panel.free')),
          h('button', { type: 'button', className: 'biru-linky', onClick: () => props.openAccount('plans') }, props.tr('panel.prices'))) : null,
          !loggedIn && policy === 'unified' ? h('div', { className: 'biru-legal' }, ['terms', 'privacy'].map(doc =>
            h('a', { key: doc, className: 'biru-linky', href: new URL('/' + doc, ACCOUNT_URL).href,
              rel: 'noopener noreferrer', target: '_blank' }, props.tr('consent.' + doc)))) : null,
        loggedIn && hint !== null ? h('p', { className: 'biru-hint', 'data-kind': 'error' }, hint) : null,
        account.error !== null ? h('p', { className: 'biru-hint', 'data-kind': 'error' }, account.error) : null,
        data && data.message ? h('p', { className: 'biru-hint', 'data-kind': 'error' }, data.message) : null,
        data && data.prompts && (data.prompts.article === false || data.prompts.novel === false)
          ? h('p', { className: 'biru-hint', 'data-kind': 'error' }, props.tr('panel.promptMiss'))
          : null,
        loggedIn && page === 'security' ? h('p', { className: 'biru-hint' }, props.tr('panel.hint')) : null)
    }

    function PanelHost(props) {
      props = { ...runtime, ...props }
      useSubscription(panel)
      useSubscription(toast)
      useSubscription(account)
      const popState = usePop()
      const [visible, setVisible] = useState(null)
      const dialog = useRef(null)
      const choices = useRef(null)
      const touch = useRef(false)
      const [preview, setPreview] = useState(null)
      const activeAnchor = popState.anchor
      useLayoutEffect(() => {
        const node = dialog.current
        if (!node) return
        const opener = panel.opener
        node.showModal()
        return () => {
          returningFocus = true
          try { node.close() } finally { returningFocus = false }
          restoreFocus(opener)
          if (!panel.open) panel.opener = null
        }
      }, [panel.open])

      useLayoutEffect(() => {
        setPreview(null)
        if (!activeAnchor) return
        const reposition = event => {
          if (choices.current?.contains(event.target)) return
          if (!activeAnchor.isConnected) { closePop(); return }
          openPop(pop.sessionId, pop.messageId, activeAnchor)
        }
        const outside = event => {
          if (!choices.current?.contains(event.target) && !activeAnchor.contains(event.target)) closePop()
        }
        const escape = event => {
          if (event.key !== 'Escape' || !pop.open) return
          event.preventDefault()
          event.stopPropagation()
          const returnToTrigger = choices.current?.contains(document.activeElement)
          closePop()
          if (returnToTrigger) restoreFocus(activeAnchor)
        }
        window.addEventListener('pointerdown', outside, true)
        window.addEventListener('keydown', escape, true)
        window.addEventListener('resize', reposition)
        document.addEventListener('scroll', reposition, true)
        return () => {
          cancelClosePop()
          window.removeEventListener('pointerdown', outside, true)
          window.removeEventListener('keydown', escape, true)
          window.removeEventListener('resize', reposition)
          document.removeEventListener('scroll', reposition, true)
        }
      }, [activeAnchor])

      useLayoutEffect(() => {
        const node = choices.current
        if (!node) return
        const fit = () => {
          const y = popState.y - (popState.below ? 0 : node.offsetHeight)
          const top = Math.max(8, Math.min(y, window.innerHeight - node.offsetHeight - 8))
          node.style.top = top + 'px'
          node.dataset.tipBelow = String(top < 52 && window.innerHeight - top - node.offsetHeight > top)
        }
        fit()
        const observer = new ResizeObserver(fit)
        observer.observe(node)
        window.addEventListener('resize', fit)
        return () => { observer.disconnect(); window.removeEventListener('resize', fit) }
      }, [activeAnchor, popState.y, popState.below])

      const moveChoice = event => {
        const buttons = [...choices.current.querySelectorAll('button')]
        const index = buttons.indexOf(event.target)
        const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: 3, ArrowUp: -3, Tab: event.shiftKey ? -1 : 1 }[event.key]
        if (!delta || index < 0) return
        event.preventDefault()
        setPreview(null)
        if (event.key === 'Tab' && index + delta < 0) { restoreFocus(pop.anchor); return }
        const count = event.key === 'Tab' ? buttons.length : buttons.length - 1
        buttons[(index + delta + count) % count].focus()
      }
      const trapTab = event => {
        if (event.key === 'Escape' && !event.isComposing) {
          event.preventDefault()
          event.stopPropagation()
          closePanel()
          return
        }
        if (event.key !== 'Tab') return
        const controls = [...dialog.current.querySelectorAll('button,input,summary,a[href],[tabindex]')]
          .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length &&
            (!node.closest('details:not([open])') || node.matches('details:not([open]) > summary')))
        const first = controls[0]
        const last = controls.at(-1)
        if (!controls.includes(event.target) || event.target === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next?.focus()
        }
      }

      useEffect(() => {
        if (toast.text === null) return undefined
        setVisible(toast.text)
        const timer = setTimeout(() => setVisible(null), 2600)
        return () => clearTimeout(timer)
      }, [toast.seq, toast.text])

      const hint = visible !== null
        ? h('div', { className: 'biru-toast', role: 'status' }, visible)
        : null
      const onVeil = event => { if (event.target === event.currentTarget) closePanel() }
      const signedIn = account.data?.loggedIn === true
      const repeat = panel.repeat
      const repeatTitle = repeat && props.tr('repeat.title').replace('{mode}', props.tr('mode.' + MODE_KEY[repeat.mode]))
      const veil = repeat
        ? h('dialog', { ref: dialog, className: 'biru-veil', 'data-biru-repeat': '', onClick: onVeil, onKeyDown: trapTab,
          'aria-label': repeatTitle, 'aria-describedby': 'biru-repeat-cost',
          onCancel: event => { event.preventDefault(); closePanel() } },
          h('div', { className: 'biru-panel' }, h('div', { className: 'biru-main' },
            h('h2', { className: 'biru-title' }, repeatTitle),
            h('p', { className: 'biru-sub', id: 'biru-repeat-cost' }, props.tr('repeat.reason'),
              repeat.mode.startsWith('plus-') && ' ' + props.tr('repeat.model')),
            h('div', { className: 'biru-foot' },
              h('button', { type: 'button', className: 'biru-btn', onClick: closePanel }, props.tr('card.cancel')),
              h('button', { type: 'button', className: 'biru-btn', onClick: event => {
                if (event.isTrusted && repeat === panel.repeat) closePanel(true)
              } }, props.tr('repeat.accept'))))))
        : panel.open
        ? h('dialog', { ref: dialog, className: 'biru-veil', onClick: onVeil, onKeyDown: trapTab,
          'aria-label': props.tr(signedIn ? 'panel.title' : 'auth.title'),
          onCancel: event => { event.preventDefault(); closePanel() } },
          h('div', { className: 'biru-panel', 'data-signed-in': signedIn },
            h('div', { className: signedIn ? 'biru-main' : 'biru-main biru-access' },
              h('div', { className: 'biru-panel-head' },
                h(AccountTitle, { tag: 'h2', title: props.tr(signedIn ? 'panel.title' : 'auth.title') }),
                h('button', {
                  type: 'button', className: 'biru-icon-btn', title: props.tr('panel.close'),
                  'aria-label': props.tr('panel.close'), onClick: closePanel,
                }, h(Icon, { name: 'close' }))),
              h(AccountBody, { ...props, key: identity(), initialPage: panel.page, recordId: panel.recordId }))), hint)
        : null

      const { raw, range, editing } = popState
      const count = range ? rangeCount(raw.slice(range.start, range.end)) : 0
      const adjust = () => {
        pop.editing = true
        cancelClosePop()
        notifyPop()
        requestAnimationFrame(() => {
          const area = choices.current?.querySelector('textarea')
          if (area && pop.range === range) {
            area.focus()
            area.setSelectionRange(editorOffset(raw, range.start), editorOffset(raw, range.end))
          }
        })
      }
      const popPanel = popState.open
        ? h('div', {
          ref: choices, id: 'biru-choices', className: 'biru-pop', role: 'dialog', 'aria-label': props.tr('strip.runLabel'), 'data-below': popState.below ? 'true' : 'false',
          style: { width: POP_WIDTH, maxHeight:'calc(100dvh - 16px)', overflowY: editing ? 'auto' : undefined, left: popState.x, top: popState.y },
          onKeyDown: moveChoice, onFocus: cancelClosePop,
          onBlur: event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== pop.anchor) closePop() },
          onPointerEnter: cancelClosePop,
          onPointerLeave: event => { if (event.pointerType === 'mouse') scheduleClosePop() },
        },
          h('div', { className: 'biru-scope' },
            h('span', { role: 'status' }, !raw ? props.tr('range.unavailable') : range.kind === 'manual' ? props.tr('range.manual') :
              props.tr('range.' + range.kind) + ' · ' + props.tr('range.count').replace('{n}', grouped(count))),
            raw ? h('button', { type: 'button', onClick: editing ? () => {
              pop.editing = false; notifyPop()
              requestAnimationFrame(() => choices.current?.querySelector('button')?.focus())
            } : adjust, disabled: editing && count < 20 }, props.tr(editing ? 'range.done' : 'range.adjust')) : null),
          editing ? h('div', { className: 'biru-range-edit' },
            h('label', null, props.tr('range.help'), h('textarea', { value: raw, readOnly: true, spellCheck: false,
              onKeyDown: e => { if (e.key !== 'Escape') e.stopPropagation() },
              onSelect: e => {
                const {selectionStart:start, selectionEnd:end} = e.currentTarget
                if (!pop.editing) return
                pop.range = {start: sourceOffset(raw, start), end: sourceOffset(raw, end), kind: end > start ? 'selected' : 'manual'}
                notifyPop()
              } })),
            h('button', { type:'button', onClick: () => {
              pop.range = detectRange(raw); pop.editing = false; notifyPop()
            } }, props.tr('range.reset'))) :
          h('div', { className: 'biru-pop-grid' },
            ['free', 'polish', 'plus'].map(tier => h('div', {
              key: 'h' + tier, className: 'biru-pop-col', 'data-tier': tier,
            }, props.tr('pop.' + tier + 'T'))),
            ['article', 'novel'].map(genre => ['free', 'polish', 'plus'].map(tier => {
              const action = ACTIONS.find(candidate => candidate.mode === tier + '-' + genre)
              return h('button', {
                key: action.mode, type: 'button', className: 'biru-pop-cell', 'data-tier': tier,
                'aria-label': props.tr(action.name), 'aria-description': props.tr('pop.desc.' + action.mode),
                'aria-pressed': preview ? preview === action.mode : undefined,
                onPointerDown: event => { touch.current = event.pointerType === 'touch' },
                onClick: event => {
                  if (event.detail && touch.current && preview !== action.mode) {
                    setPreview(action.mode)
                    return
                  }
                  if (!raw) return props.notify(props.tr('range.unavailable'))
                  if (count < 20) return adjust()
                  const snapshot = {raw,range,sessionId:popState.sessionId,messageId:popState.messageId}
                  closePop()
                  restoreFocus(activeAnchor)
                  void submitRange(props, action.mode, snapshot)
                },
              }, props.tr('pop.' + genre), h('span', { className: 'biru-pop-desc', 'aria-hidden': true },
                props.tr('pop.desc.' + action.mode), preview === action.mode ? props.tr('pop.confirm') : null))
            }))),
          h('div', { className: 'biru-pop-foot' },
            h('button', {
              type: 'button', className: 'biru-pop-account',
              onClick: () => props.openPanel(),
            }, props.tr('pop.account'))))
        : null

      if (veil === null && hint === null && popPanel === null) return null
      return h(React.Fragment, null, veil, panel.open ? null : hint, popPanel)
    }

    /**
     * DSH 设置里的「笔润」页：与弹层同一份内容。
     * @param {object} props - 注入面
     * @returns {object} React 节点
     */
    function SettingsSection(props) {
      props = { ...runtime, ...props }
      useSubscription(account)
      const signedIn = account.data?.loggedIn === true
      return h('div', signedIn ? { style: { maxWidth: '640px' } } : { className: 'biru-settings-auth biru-access' },
        h(AccountTitle, { tag: 'h3', title: props.tr(signedIn ? 'panel.title' : 'auth.title') }),
        h(AccountBody, { ...props, key: identity() }))
    }

    // ---- 插件体

    return {
      inject: ['slots', 'locale', 'connection', 'remote', 'remote.commands'],
      apply(ctx) {
        /** 一次命令调用，返回归一后的结果。 */
        const exec = async (sessionId, line) => {
          if (!sessionId) throw new Error('笔润：当前没有可用会话')
          const result = await ctx.remote.commands.execute(sessionId, line, [])
          if (!result || result.ok !== true) {
            throw new Error(result && result.error ? result.error.message : '笔润：命令执行失败')
          }
          return result.value ? result.value.result : undefined
        }

        /** 在右栏浏览器打开一个外部地址，右栏不可用时退化为新窗口。 */
        const openExternal = (url) => {
          try {
            const tabs = ctx.get('sidebarRightTabs')
            const rightbar = ctx.get('sidebarRight')
            if (tabs && typeof tabs.get === 'function' && tabs.get('browser') !== undefined
              && rightbar && typeof rightbar.openTab === 'function') {
              rightbar.openTab('browser', { params: { url } })
              return
            }
          } catch {
            /* 右栏不可用时走系统窗口 */
          }
          window.open(url, '_blank', 'noopener,noreferrer')
        }

        /** 打开账号中心：优先复用右栏浏览器页，退化为新窗口。 */
        const openAccount = section => openExternal(section === 'plans' ? ACCOUNT_URL + '#plans' : ACCOUNT_URL)

        let changes
        let reviewAccount = false
        const authCall = async (action, body, signal) => {
          const generation = body?.generation ?? account.data?.generation
          const version = reloadVersion
          const result = await ctx.connection.rpc.call('/api', 'biru-auth/submit', { action, body }, signal)
          if (!result.ok) {
            const failure = new Error(result.error.message)
            failure.code = result.error.code
            const wait = result.error.details?.retryAfterSeconds
            if (Number.isFinite(wait) && wait > 0) failure.retryAfterSeconds = Math.ceil(wait)
            // 旧请求仍向调用者报错，但不能清空新账号或后续刷新得到的状态。
            if (failure.code === 'account_changed' && generation === account.data?.generation &&
                (action !== 'status' || version === reloadVersion)) {
              publishAccount({ data: null, loading: false, error: null })
              panel.page = 'overview'
              panel.recordId = null
              if (action !== 'status') void reload()
            }
            throw failure
          }
          const signedOut = action === 'logout' || (action === 'device-revoke' && result.value?.signedOut)
          if (signedOut || (result.value?.status !== 'choose' && ['device-replace', 'link', 'register', 'email', 'password', 'legacy-email'].includes(action))) {
            if (signedOut) { panel.page = 'overview'; panel.recordId = null }
            reviewAccount = false
            signalAccountChange()
            reloadVersion++
            reading = null
            publishAccount({ data: null, error: null, loading: false })
          }
          return result.value
        }

        /** 读一次账号状态并发布。插件设置页也可在没有打开对话时读取。 */
        let reloadVersion = 0
        let reading
        const reload = (merge = false) => {
          if (merge === true && reading) return reading
          const active = readStatus().finally(() => { if (reading === active) reading = null })
          reading = active
          return active
        }
        const readStatus = async () => {
          const version = ++reloadVersion
          publishAccount({ loading: true, error: null })
          try {
            const payload = await authCall('status')
            if (version !== reloadVersion) return
            const previous = account.data
            const same = previous?.loggedIn && payload.loggedIn && payload.generation && previous.generation === payload.generation
            const next = { ...payload }
            if (previous?.generation && previous.generation !== next.generation) reviewAccount = true
            if (!same && previous?.loggedIn) { panel.recordId = null; panel.page = 'overview' }
            for (const [block, fields] of [['balance', ['availableChars', 'periodQuotaChars', 'periodRemainingChars', 'grants']], ['subscription', ['subscription', 'endsAt']]]) {
              const stamp = block + 'At'
              if (payload[block + 'Unavailable'] || payload.degraded) {
                if (same && previous[stamp]) {
                  next[stamp] = previous[stamp]
                  for (const field of fields) next[field] = previous[field]
                }
              } else next[stamp] = Date.now()
            }
            publishAccount({ loading: false, data: next })
            return next
          } catch (failure) {
            if (version !== reloadVersion) return
            publishAccount({
              loading: false,
              error: failure instanceof Error ? failure.message : '账号状态读不到',
            })
          }
        }

        // 同源窗口只广播失效通知。登录状态及额度始终由当前宿主的私有接口读取。
        const pulseKey = 'biru-polish:account-pulse'
        const signalAccountChange = () => {
          let sent = false
          try {
            if (changes) { changes.postMessage('refresh'); sent = true }
          } catch { /* 广播不可用时由同源窗口事件通知 */ }
          // 任一窗口都可能禁用广播。瞬时标志不含身份或稿件，写完立即移除。
          try {
            window.localStorage.setItem(pulseKey, sent ? 'broadcast' : 'fallback')
            window.localStorage.removeItem(pulseKey)
          } catch { /* 两种通道均不可用时保留获焦刷新和宿主代次校验 */ }
        }
        ctx.effect(() => {
          const invalidate = () => {
            reviewAccount = true
            if (panel.repeat) closePanel()
            panel.page = 'overview'
            panel.recordId = null
            publishAccount({ data: null, loading: true, error: null })
            void reload()
          }
          try {
            changes = new BroadcastChannel('biru-polish:account')
            changes.onmessage = event => { if (event.data === 'refresh') invalidate() }
          } catch { changes = undefined }
          const onPulse = event => {
            if (event.key !== pulseKey) return
            if (event.newValue === 'fallback' || (!changes && event.newValue === 'broadcast')) invalidate()
          }
          window.addEventListener('storage', onPulse)
          return () => {
            window.removeEventListener('storage', onPulse)
            changes?.close()
            changes = undefined
            reloadVersion++
          }
        }, 'biru-polish: account changes')

        /** 一次性小提示：发布到面板宿主里的 toast，不往 body 里塞节点。 */
        const notify = (text) => {
          if (typeof text !== 'string' || text.length === 0) return
          publishToast(text)
        }

        ctx.effect(() => {
          const style = document.createElement('style')
          style.setAttribute('data-biru', '')
          style.textContent = CSS
          document.head.appendChild(style)
          return () => {
            cancelClosePop()
            pop.raw = null
      pop.range = null
      pop.editing = false
      pop.anchor = null
            pop.open = false
            panel.repeat?.resolve(false)
            panel.repeat = null
            panel.open = false
            panel.opener = null
            style.remove()
          }
        }, 'biru-polish: styles')

        ctx.effect(() => ctx.locale.register(NS, {
          zh,
          en,
          ja: en,
          es: en,
          fr: en,
          de: en,
          ru: en,
          pt: en,
        }), 'biru-polish: dictionaries')

        /** 当前语言下的翻译函数（每次调用都读最新语言）。 */
        const tr = (key, params) => ctx.locale.bind(NS)(key, params)

        // 低余额确认仅延续同一笔操作。等待期间另发过单，旧确认不能沿用。
        const continuations = new Map()
        /**
         * 从菜单或结果卡发起一次处理：防重复提交，立刻关闭菜单，进度看下面的成稿块。
         * @param {string} mode - free-article / polish-novel / plus-article …
         * @returns {Promise<void>} 完成
         */
        const runMode = async (mode, sessionId, messageId, choice) => {
          if (!sessionId || !messageId) return
          const paid = paidMode(mode)
          const source = sourceKey(sessionId, messageId)
          const guard = paid ? source : mode + source
          if (inFlight.has(guard)) { notify('正在处理，请稍候'); return }
          inFlight.add(guard)
          let sent = false
          try {
            if (paid && reviewAccount) {
              reviewAccount = false
              openPanel()
              return notify(tr('repeat.switched'))
            }
            // 首次没有快照时合并读取。之后沿用点击时的代次，避免旧窗口借新账号提交。
            const expected = paid ? (account.data ?? await reload(true))?.generation : null
            if (paid && (!expected || account.data?.generation !== expected)) return notify(tr('repeat.changed'))
            if (paid && submitted.has(source) && (!choice || continuations.get(source) !== choice.decision)) {
              const current = await reload()
              if (!current || current.generation !== expected) return notify(tr('repeat.changed'))
              if (!current.loggedIn) return openPanel()
              if (!await confirmRepeat(mode)) return
              const fresh = await reload()
              if (!current.generation || !fresh?.loggedIn || fresh.generation !== current.generation ||
                  identity() !== current.generation) return notify(tr('repeat.changed'))
            }
            if (paid) continuations.delete(source)
            const order = choice ? choice.requestId + ' ' + choice.decision : newId() + (paid ? ' g:' + expected : '')
            sent = true
            const result = parsePayload(await exec(sessionId, '/biru-polish ' + mode + ' ' + messageId + ' ' + order))
            if (paid && mayHaveRun(result)) submitted.add(source)
            if (paid && result?.status === 'confirm') continuations.set(source, result.decision)
          } catch (failure) {
            if (sent && paid) submitted.add(source)
            notify(failure instanceof Error ? failure.message : tr('error.generic'))
          } finally {
            inFlight.delete(guard)
            if (sent && paid) void reload()
          }
        }

        const accountCall = (verb, argument) => authCall('account', { verb, argument, generation: account.data?.generation })

        const loadUsage = async days => {
          const payload = parsePayload(await accountCall('usage', String(days)))
          return payload?.status === 'usage' ? payload.modes ?? null : null
        }

        const loadConsents = async () => {
          const payload = parsePayload(await accountCall('consents'))
          return payload?.status === 'consents' && Array.isArray(payload.items) ? payload.items : null
        }

        runtime = { tr, exec, authCall, accountCall, openPanel, reload, notify, openAccount, openExternal, runMode, loadUsage, loadConsents }

        const face = () => ({
          tr,
          exec,
          authCall,
          accountCall,
          openPanel,
          reload,
          notify,
          openAccount,
          openExternal,
          runMode,
          loadUsage,
          loadConsents,
        })

        ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
          name: 'conversation.chat.assistant-actions',
          id: 'biru-polish',
          order: 20,
          inject: face,
        }, ActionStrip))

        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'biru-polish',
          inject: face,
        }, ResultRow))

        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'biru-account',
          inject: face,
        }, AccountRow))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'biru-polish-panel',
          order: 120,
          inject: () => face(null),
        }, PanelHost))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'biru',
          order: 90,
          label: () => tr('panel.title'),
          inject: () => face(null),
        }, SettingsSection))
      },
    }
  },
})
