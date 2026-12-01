import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildList, compareTitles, initial } from '../public/listing.js';

const item = (title, extra = {}) => ({
  id: title, title, group: '', paused: false, createdAt: 0, srs: null, meta: { state: 'new', mastery: null }, ...extra,
});
const titles = (entries) => entries.map((e) => (e.type === 'group' ? `[${e.name}]` : e.item.title));

test('首字母排序：数字按大小排，忽略大小写，公式和图片不影响', () => {
  const sorted = ['Derivation 10', 'derivation 2', 'Derivation 1', '$\\beta$ 分布', '![](/uploads/a.png)', 'apple', '2 阶矩']
    .sort(compareTitles);
  assert.deepEqual(sorted, ['2 阶矩', 'apple', 'Derivation 1', 'derivation 2', 'Derivation 10', '$\\beta$ 分布', '![](/uploads/a.png)']);
});

test('首字母排序：中文按拼音首字母，和英文混排', () => {
  const sorted = ['中心极限定理', 'Gamma 分布', '贝叶斯公式', 'Taylor 展开', '泊松分布', '概率密度', 'Rank-nullity', '日常推导'].sort(compareTitles);
  assert.deepEqual(sorted, ['贝叶斯公式', '概率密度', 'Gamma 分布', '泊松分布', '日常推导', 'Rank-nullity', 'Taylor 展开', '中心极限定理']);
});

test('拼音首字母', () => {
  const got = [...'阿八擦大鹅发嘎哈机卡拉马那哦趴七然撒他挖西压杂率论日他'].map(initial).join('');
  assert.equal(got, 'ABCDEFGHJKLMNOPQRSTWXYZLLRT');
});

test('分组：同组的卡片合成一条；首字母模式下分组按组名和其他卡片一起排', () => {
  const items = [
    item('Zeta'),
    item('DD 10', { group: 'Daily Derivation' }),
    item('DD 2', { group: 'Daily Derivation' }),
    item('Beta'),
  ];
  const entries = buildList(items, 'alpha');
  assert.deepEqual(titles(entries), ['Beta', '[Daily Derivation]', 'Zeta']);
  assert.deepEqual(entries[1].items.map((i) => i.title), ['DD 2', 'DD 10']);
});

test('复习顺序：分组出现在它最该复习的那张卡片的位置', () => {
  const items = [
    item('新卡', { createdAt: 1 }),
    item('组里的新卡', { group: 'G', createdAt: 2 }),
    item('组里到期的', { group: 'G', meta: { state: 'due', mastery: 40 } }),
    item('到期的', { meta: { state: 'due', mastery: 70 } }),
  ];
  const entries = buildList(items, 'review');
  assert.deepEqual(titles(entries), ['[G]', '到期的', '新卡']);
  assert.deepEqual(entries[0].items.map((i) => i.title), ['组里到期的', '组里的新卡']);
});
