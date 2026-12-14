/**
 * 提示词装载。
 *
 *
 * 文件缺失时返回 null：免费档与增强档据此置灰，付费直接润色不受影响。
 */

import { readFile } from 'node:fs/promises'

const KINDS = { article: 'article.md', novel: 'novel.md' }
const cache = new Map()

/**
 * 读一份提示词，按体裁缓存。
 * @param {'article'|'novel'} kind - 体裁
 * @returns {Promise<string|null>} 提示词正文；文件缺失时为 null
 */
export async function loadPrompt(kind) {
  if (cache.has(kind)) return cache.get(kind)
  const file = KINDS[kind]
  if (file === undefined) return null
  let text = null
  try {
    const raw = await readFile(new URL('../prompts/' + file, import.meta.url), 'utf8')
    const trimmed = raw.trim()
    text = trimmed.length > 0 ? trimmed : null
  } catch {
    text = null
  }
  cache.set(kind, text)
  return text
}

/**
 * 两份提示词是否都已就位。
 * @returns {Promise<Record<'article'|'novel', boolean>>} 就位情况
 */
export async function promptAvailability() {
  const article = await loadPrompt('article')
  const novel = await loadPrompt('novel')
  return { article: article !== null, novel: novel !== null }
}
