// Keep self-contained: the client embeds this function verbatim. Offsets index the original JS string.
export function detectRange(text) {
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
