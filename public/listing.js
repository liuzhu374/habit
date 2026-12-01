// 资料库列表的排序与分组。纯函数、不依赖 DOM，Node 里也能直接测试。

const IMG = /!\[[^\]\n]*\]\([^)\s]*\)/g;

// 自然排序：“第 2 条”排在“第 10 条”前面；中文按拼音；忽略大小写和标点
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base', ignorePunctuation: true });

// 中文排序规则会把所有汉字排在英文字母前面。为了让“概率论”和 “Gamma” 都排在 G 里，
// 先按首字母分桶：汉字的拼音首字母用“每个字母拼音里排最前的字”做分界来判断
const PINYIN_BOUNDS = [...'阿八嚓哒妸发旮哈讥咔垃妈拏噢妑七呥仨他穵夕丫帀'];
const PINYIN_LETTERS = 'ABCDEFGHJKLMNOPQRSTWXYZ';
const pinyinCollator = new Intl.Collator('zh-Hans-CN');

/** 首字母：英文字母 → 大写字母，汉字 → 拼音首字母，其他（数字、符号）→ '#'，排在最前。 */
export function initial(text) {
  const ch = text.trimStart()[0] || '';
  if (/[a-z]/i.test(ch)) return ch.toUpperCase();
  if (/\p{Script=Han}/u.test(ch)) {
    let letter = '#';
    PINYIN_BOUNDS.forEach((b, i) => { if (pinyinCollator.compare(ch, b) >= 0) letter = PINYIN_LETTERS[i]; });
    return letter;
  }
  return '#';
}

/** 排序时只看文字：去掉图片和 LaTeX 命令，例如 “$N(\mu,\sigma^2)$ 的密度” → “N(,2) 的密度”。 */
export const sortKey = (title = '') =>
  title.replace(IMG, '').replace(/\\[a-zA-Z]+/g, '').replace(/[$^_{}\\]/g, '').trim();

export function compareTitles(a = '', b = '') {
  const ka = sortKey(a);
  const kb = sortKey(b);
  if (!ka !== !kb) return ka ? -1 : 1; // 只有图片、没有文字的标题排在最后
  const ia = initial(ka);
  const ib = initial(kb);
  if (ia !== ib) return ia < ib ? -1 : 1;
  return collator.compare(ka, kb) || collator.compare(a, b);
}

const STATE_ORDER = { due: 0, scheduled: 1, new: 2 };

/** 复习顺序：暂停的最后；到期的（记忆度低的优先）→ 已排期（先到期的优先）→ 新内容（先建的优先）。 */
export function byReview(a, b) {
  return (a.paused - b.paused)
    || STATE_ORDER[a.meta.state] - STATE_ORDER[b.meta.state]
    || (a.meta.state === 'due' ? a.meta.mastery - b.meta.mastery
      : a.meta.state === 'scheduled' ? a.srs.due - b.srs.due
      : a.createdAt - b.createdAt);
}

export const byTitle = (a, b) => compareTitles(a.title, b.title);

/**
 * 把卡片排成列表条目：没有分组的卡片是一条 { type: 'item' }，同一分组的卡片合成一条 { type: 'group' }。
 * - 复习顺序：分组出现在它最该复习的那张卡片的位置，组内也按复习顺序；
 * - 首字母：分组按组名、单独的卡片按标题，混在一起排；组内按标题排。
 */
export function buildList(items, sort = 'review') {
  const alpha = sort === 'alpha';
  const sorted = [...items].sort(alpha ? byTitle : byReview);
  const groups = new Map();
  const entries = [];
  for (const item of sorted) {
    if (!item.group) {
      entries.push({ type: 'item', item });
      continue;
    }
    let g = groups.get(item.group);
    if (!g) {
      g = { type: 'group', name: item.group, items: [] };
      groups.set(item.group, g);
      entries.push(g);
    }
    g.items.push(item);
  }
  if (alpha) entries.sort((a, b) => compareTitles(a.type === 'group' ? a.name : a.item.title, b.type === 'group' ? b.name : b.item.title));
  return entries;
}
