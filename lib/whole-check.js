// Source: packages/contracts/src/whole-check.js. Ship unchanged to both clients.
// The service must prove the mapping independently before assessing structure.
const review = why => ({ state: 'review', why });
const count = n => Number.isSafeInteger(n) && n >= 0;
const reasons = ['charged', 'free_retry', 'near_unchanged'];

// Hash the decoded wire text exactly once, before any layout restoration.
export async function wholeSha256(output) {
  if (typeof output !== 'string' || /[\uD800-\uDFFF]/u.test(output)) throw new TypeError('Invalid Unicode');
  const bytes = new TextEncoder().encode(output);
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, '0')).join('');
}

export async function WXWholeVerify(input) {
  const failed = () => ({ ...review('未能核对完整成稿'), integrityFailed: true });
  if (!input.whole) return failed();
  const { outputSha256, ...whole } = input.whole;
  if (typeof outputSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(outputSha256)) return failed();
  const snapshot = { ...input, whole };
  try {
    if (await wholeSha256(snapshot.output) !== outputSha256) return failed();
  } catch {
    return failed();
  }
  const result = WXWholeCheck(snapshot);
  return result.receiptValid ? result : failed();
}

export function WXWholeCheck({ original, output, whole, mode, requestId, frameCount }) {
  if (!whole || whole.processingVersion !== 'whole-v1' || whole.requestId !== requestId ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId) ||
      whole.mode !== mode || !['article', 'novel'].includes(mode) || whole.delivery !== 'complete' ||
      !count(frameCount) || !frameCount || whole.frameCount !== frameCount ||
      whole.meter !== 'grapheme-nfc-v1' || whole.decision !== 'near-unchanged-v1' ||
      typeof requestId !== 'string' || !count(whole.sourceChars) || !count(whole.reservedChars)) return review('未收到完整回执');
  const { settlement, chargedChars, chargeReason } = whole;
  const pending = settlement === 'pending' && chargedChars === null && chargeReason === null;
  if (whole.mapping === 'unavailable') return review('无法确认段落对应关系');
  const validMap = (Array.isArray(whole.mapping) && whole.mapping.length > 0 &&
    whole.mapping.every((p, i, rows) => Array.isArray(p) && p.length === 2 && p.every(count) &&
      (!i || (rows[i-1][0] < p[0] && rows[i-1][1] < p[1]))));
  if (!validMap || Object.keys(whole).length !== 13) return review('回执格式异常');
  const settled = settlement === 'settled' && count(chargedChars) && reasons.includes(chargeReason) &&
    chargedChars <= whole.reservedChars && (chargedChars > 0) === (chargeReason === 'charged');
  if (!pending && !settled) return review('结算信息不完整');
  return { ...assessWhole(original, output, whole.mapping), receiptValid: true };
}

// Physical addresses include headings and dividers. Reconstruct from original separators,
// never from normalized billing text or by lining up paragraphs of the same length.
function scan(text) {
  const parts = text.split(/(\r\n|\r|\n)/), slots = [];
  for (let i = 0; i < parts.length; i += 2) {
    const token = parts[i].trim();
    if (token) slots.push({ index: i / 2, token });
  }
  return { parts, slots };
}
const edges = s => JSON.stringify([s.slice(0, 3), s.slice(-3)]);
const protectedText = s => JSON.stringify([
  s.match(/^\d+[.、．)]|^[-*+]|^“|^——/u)?.[0],
  s.match(/[\p{Extended_Pictographic}\p{M}\u200d\d“”「」]/gu),
]);

export function assessWhole(original, output, mapping) {
  if (!Array.isArray(mapping) || typeof original !== 'string' || typeof output !== 'string')
    return review('无法确认段落对应关系');
  if (/(?:```|~~~|^ {4}|^\t)/mu.test(original)) return review('含代码或缩进块');
  const { parts, slots } = scan(original), out = scan(output).slots;
  if (!slots.length || mapping.length !== slots.length || out.length !== slots.length)
    return review('段落数量变化');
  const originals = new Set(), signatures = new Set(), conflicts = new Set();
  for (const { token } of slots) {
    if (originals.has(token)) continue;
    originals.add(token);
    const key = edges(token);
    if (signatures.has(key)) conflicts.add(key);
    signatures.add(key);
  }
  const copies = new Map(), sources = new Map();
  for (const [i, { index, token }] of slots.entries()) {
    const pair = mapping[i], next = out[i].token;
    if (!Array.isArray(pair) || pair.length !== 2 || pair[0] !== index || pair[1] !== out[i].index)
      return review('段落次序或位置有变化');
    if ((copies.has(token) && copies.get(token) !== next) || (sources.has(next) && sources.get(next) !== token))
      return review('重复段落的改法有冲突');
    copies.set(token, next);
    sources.set(next, token);
    if (token === next) continue;
    // 05-B conservative vetoes. These checks can reject a map, never infer one.
    if (protectedText(token) !== protectedText(next) || /[*_`<>\[\]~#]|\p{Regional_Indicator}/u.test(token + next) ||
        /^第[一二三四五六七八九十百千0-9]+章\s+\S/u.test(token)) return review('标题、编号或特殊字符有变化');
    if (conflicts.has(edges(token)) || originals.has(next) || token.length < 10 ||
        next.length < token.length * .75 || next.length > token.length * 1.25 || edges(next) !== edges(token))
      return review('段落内容需要核对');
    parts[index * 2] = parts[index * 2].replace(token, () => next);
  }
  return { state: 'complete', text: parts.join('') };
}
