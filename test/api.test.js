import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRoutes, compileRoutes, normalize, HttpError } from '../lib/api.js';

// 内存里的 store，接口和 lib/store.js / 安卓版 NativeStore 一致
function memoryStore() {
  return {
    data: normalize({}),
    saves: 0,
    get items() { return this.data.items; },
    get log() { return this.data.log; },
    get settings() { return this.data.settings; },
    find(id) { return this.data.items.find((i) => i.id === id); },
    replaceAll(data) { this.data = normalize(data); },
    async save() { this.saves++; },
  };
}

function client() {
  const store = memoryStore();
  const match = compileRoutes(createRoutes(store));
  const call = (method, url, body = {}) => {
    const u = new URL(url, 'http://x');
    const route = match(method, u.pathname);
    assert.ok(route, `${method} ${u.pathname} 应该存在`);
    return route.handler({ body, params: route.params, query: u.searchParams });
  };
  return { store, call };
}

test('标题可以带图片：原样保存，今日页能选中它', async () => {
  const { call } = client();
  const title = '这是什么曲线？![](/uploads/abc123.png)';
  const { items: [created] } = await call('POST', '/api/items', { title, content: '心形线' });
  assert.equal(created.title, title);
  const today = await call('GET', '/api/today');
  assert.equal(today.item.id, created.id);
  assert.equal(today.reason, 'new');
});

test('标题为空时报 400', async () => {
  const { call } = client();
  await assert.rejects(call('POST', '/api/items', { title: '   ' }), (e) => e instanceof HttpError && e.status === 400);
});

test('打分、编辑、删除都会写盘', async () => {
  const { store, call } = client();
  const { items: [a] } = await call('POST', '/api/items', { title: 'A' });
  const res = await call('POST', '/api/review', { id: a.id, rating: 3 });
  assert.equal(res.item.meta.state, 'scheduled');
  await call('PUT', `/api/items/${a.id}`, { paused: true });
  assert.equal(store.find(a.id).paused, true);
  assert.equal(store.find(a.id).title, 'A');
  await call('DELETE', `/api/items/${a.id}`);
  assert.equal(store.items.length, 0);
  assert.equal(store.saves, 4);
});

test('恢复备份：按 id 合并，复习记录去重', async () => {
  const { store, call } = client();
  await call('POST', '/api/items', { title: 'A' });
  const backup = structuredClone(store.data);
  backup.items.push({ id: 'zzz', title: 'B' });
  backup.log.push({ id: 'zzz', rating: 3, at: 1 });
  const res = await call('POST', '/api/import', backup);
  assert.deepEqual(res, { added: 1, total: 2 });
  await call('POST', '/api/import', backup);
  assert.equal(store.log.length, 1);
});

test('分组：编辑时可以设置，批量放进 / 移出，重命名和解散', async () => {
  const { store, call } = client();
  const { items } = await call('POST', '/api/items', {
    items: [{ title: 'Daily Derivation 1' }, { title: 'Daily Derivation 2', group: '  每日推导 ' }, { title: '别的' }],
  });
  const [a, b, c] = items;
  assert.equal(a.group, '');
  assert.equal(b.group, '每日推导');

  await call('POST', '/api/groups/assign', { ids: [a.id, b.id], group: 'Daily Derivation' });
  let list = await call('GET', '/api/items');
  assert.deepEqual(list.groups, ['Daily Derivation']);

  // 只改其他字段时，分组保持不变
  await call('PUT', `/api/items/${a.id}`, { title: 'Daily Derivation 01' });
  assert.equal(store.find(a.id).group, 'Daily Derivation');

  await call('POST', '/api/groups/rename', { from: 'Daily Derivation', to: 'DD' });
  assert.deepEqual([a, b, c].map((i) => store.find(i.id).group), ['DD', 'DD', '']);

  await call('POST', '/api/groups/assign', { ids: [b.id], group: '' });
  assert.equal(store.find(b.id).group, '');

  await call('POST', '/api/groups/rename', { from: 'DD', to: '' });
  list = await call('GET', '/api/items');
  assert.deepEqual(list.groups, []);
  assert.equal(list.items.length, 3, '解散分组不会删除卡片');

  await assert.rejects(call('POST', '/api/groups/rename', { from: '不存在', to: 'x' }), (e) => e.status === 404);
  await assert.rejects(call('POST', '/api/groups/assign', { ids: [], group: 'x' }), (e) => e.status === 400);
});

test('资料库排序方式会保存，非法值被忽略', async () => {
  const { store, call } = client();
  assert.equal(store.settings.librarySort, 'review');
  await call('PUT', '/api/settings', { librarySort: 'alpha' });
  await call('PUT', '/api/settings', { librarySort: 'random' });
  assert.equal(store.settings.librarySort, 'alpha');
});
