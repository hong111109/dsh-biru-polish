/**
 * 稿件拼装与清洗。
 *
 * 与网页版「润色增强」一致的三件事：
 *   1. 标题行单独拆出，不发给模型，成稿后再接回（enhance-flow.js 的 splitTitle）；
 *   2. 文章的纯符号分隔行先剔掉，不让模型去猜它是什么；
 *   3. 模型可能吐出的寒暄/引导语/代码围栏在本地清掉，不让它们混进成稿。
 *
 * 与网页版刻意不同的地方：v1 不把剔除的分隔行插回、也不补回丢失的小标题，
 * 这一条写进 docs/DETAIL.md 的已知限制。
 */

/** 句末与收尾标点：首行以它们结尾的，不当标题看。 */
const SENTENCE_END = /[。！？；：，、）】》”’…!?;:,.)\]>"']$/u

/** 纯符号行（破折号、星号、下划线、等号线），整行匹配才算。 */
const DIVIDER_LINE = /^[\s\-—–_=*·.~<>\\/|+]{2,}$/u

/** 模型常见开场白，整行匹配才删。 */
const SCAFFOLD = [
  /^(?:好的|好[，,]|收到[，,]|明白[，,]|没问题)[^\n]{0,40}$/u,
  /^(?:以下是|下面是|这是|下面是整理后的|整理后的全文|改写后的全文|润色后的全文)[^\n]{0,40}[:：]?\s*$/u,
]

/**
 * 按 NFC 归一后数可见字符（与服务端计费口径同源，避免客户端自造另一套统计）。
 * @param {string} text - 任意文本
 * @returns {number} 字符数
 */
export function charCount(text) {
  return Array.from(String(text ?? '').normalize('NFC')).length
}

/**
 * 拆出标题行：只认两种最稳的形状，避免把正文首句误当标题。
 * @param {string} text - 原文
 * @returns {{title: string, body: string}} 标题（含原分隔空行）与正文
 */
export function splitTitle(text) {
  const source = String(text ?? '').replace(/\r\n?/gu, '\n')
  const lines = source.split('\n')
  const first = lines.findIndex(line => line.trim().length > 0)
  if (first < 0) return { title: '', body: source }

  const heading = lines[first]
  const isMarkdownHeading = /^#{1,6}\s+\S/u.test(heading)
  const isStandaloneShortLine = heading.trim().length <= 30
    && !SENTENCE_END.test(heading.trim())
    && lines[first + 1] !== undefined
    && lines[first + 1].trim().length === 0
  if (!isMarkdownHeading && !isStandaloneShortLine) return { title: '', body: source }

  let end = first + 1
  while (end < lines.length && lines[end].trim().length === 0) end += 1
  return {
    title: lines.slice(0, end).join('\n') + '\n',
    body: lines.slice(end).join('\n'),
  }
}

/**
 * 剔掉纯符号分隔行（文章才有这一层）。
 * @param {string} body - 正文
 * @param {'article'|'novel'} kind - 体裁
 * @returns {string} 处理后的正文
 */
export function stripDividerLines(body, kind) {
  if (kind !== 'article') return body
  const kept = String(body ?? '').split('\n').filter(line => !DIVIDER_LINE.test(line))
  return kept.join('\n')
}

/**
 * 清掉模型可能加在成稿外面的脚手架。
 * @param {string} text - 模型输出
 * @returns {string} 成稿正文
 */
export function cleanOutput(text) {
  let value = String(text ?? '').replace(/\r\n?/gu, '\n').trim()
  if (value.length === 0) return ''

  const fence = /^```[^\n]*\n([\s\S]*?)\n```$/u.exec(value)
  if (fence !== null && fence[1] !== undefined) value = fence[1].trim()

  const lines = value.split('\n')
  let cut = 0
  while (cut < lines.length && cut < 3) {
    const line = lines[cut].trim()
    if (line.length === 0) { cut += 1; continue }
    if (!SCAFFOLD.some(pattern => pattern.test(line))) break
    cut += 1
  }
  if (cut > 0 && cut < lines.length) value = lines.slice(cut).join('\n').trim()
  return value
}

/**
 * 成稿重组：标题 + 清洗后的正文。
 * @param {string} title - 原标题（可能为空）
 * @param {string} body - 清洗后的正文
 * @returns {string} 成稿
 */
export function assembleOutput(title, body) {
  const head = String(title ?? '').trimEnd()
  const tail = String(body ?? '').trim()
  if (head.length === 0) return tail
  if (tail.length === 0) return head
  return head + '\n\n' + tail
}
