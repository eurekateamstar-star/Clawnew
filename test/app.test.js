import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { start } from './helper.js';

let t, a, b;
before(async () => { t = await start(); a = await t.login('U-a', '阿明'); b = await t.login('U-b', '小美'); });
after(() => t.stop());

const rec = x => ({ machineId: 'A', type: 'income', date: '2026-01-02', amount: 100, desc: '收幣', timestamp: 1000, ...x });
const batch = (u, ...ops) => u.call('POST', '/records/batch', { ops });
const add = data => ({ op: 'add', data });
const all = async u => (await u.call('GET', '/records')).data.flatMap(p => Object.entries(p).map(([id, data]) => ({ id, data })))
  .sort((x, y) => x.data.timestamp - y.data.timestamp);
const jpg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const upload = (u, thumb, full, size = thumb.length) => fetch(`${t.base}/api/images`, {
  method: 'POST', body: Buffer.concat([thumb, full]),
  headers: { cookie: u.sid, 'X-Requested-With': 'claw', 'Content-Type': 'application/octet-stream', 'X-Thumb-Size': String(size) },
});

test('LINE 登入：同一個 LINE 帳號重複登入是同一個使用者', async () => {
  const again = await t.login('U-a', '阿明新名字');
  assert.equal((await again.call('GET', '/me')).data.name, '阿明新名字');
  assert.deepEqual(await all(again), await all(a));
  assert.equal((await t.db.collection('clawUsers').doc('U-a').get()).get('name'), '阿明新名字');
});

test('LINE 登入：拒絕錯誤的 state、重複使用的 code、不符的 nonce', async () => {
  const go = (url, cookie) => fetch(url, { redirect: 'manual', headers: { cookie } }).then(r => [r.headers.get('location'), r.headers.getSetCookie().some(c => /^sid=\w/.test(c))]);
  const bad = new URL(a.callbackUrl); bad.searchParams.set('state', 'x');
  assert.deepEqual(await go(bad, a.oauth), ['/?login=expired', false]);
  assert.deepEqual(await go(a.callbackUrl, ''), ['/?login=expired', false]);
  assert.deepEqual(await go(a.callbackUrl, a.oauth), ['/?login=failed', false]);
  t.line.tamperNonce = true;
  assert.equal((await t.login('U-z', 'z')).sid, undefined);
  t.line.tamperNonce = false;
});

test('未登入、缺少防 CSRF 標頭、登出後都會被擋', async () => {
  assert.equal((await fetch(`${t.base}/api/records`)).status, 401);
  assert.equal((await fetch(`${t.base}/api/records/batch`, { method: 'POST', headers: { cookie: a.sid } })).status, 403);
  const u = await t.login('U-out', 'x');
  assert.equal((await u.call('POST', '/logout')).status, 204);
  assert.equal((await u.call('GET', '/me')).status, 401);
});

test('紀錄：依時間排序、修改只動指定欄位、刪除', async () => {
  const u = await t.login('U-r', 'r');
  const { ids } = (await batch(u, add(rec({ timestamp: 20 })), add(rec({ timestamp: 3, type: 'scratch_normal', holes: 5 })))).data;
  assert.deepEqual((await all(u)).map(r => r.id), [ids[1], ids[0]]);
  await batch(u, { op: 'update', id: ids[0], data: { amount: 250 } });
  assert.deepEqual((await all(u))[1].data, rec({ timestamp: 20, amount: 250 }));
  await batch(u, { op: 'delete', id: ids[0] });
  assert.equal((await all(u)).length, 1);
});

test('一次多筆：其中一筆失敗就全部不寫', async () => {
  const u = await t.login('U-tx', 'tx');
  assert.equal((await batch(u, add(rec()), add(rec({ amount: 'x' })))).status, 400);
  // 結算：同一批裡用「@0」指到剛新增的獎品，存下來是真正的編號；指到不存在的就拒絕
  const st = (await batch(u, add(rec({ type: 'cost', isPrize: true })), add(rec({ type: 'scratch_start', oldPrizeIds: ['@0'] })))).data.ids;
  assert.deepEqual((await all(u)).find(r => r.id === st[1]).data.oldPrizeIds, [st[0]]);
  assert.equal((await batch(u, add(rec({ type: 'scratch_start', oldPrizeIds: ['@0'] })))).status, 400);
  await batch(u, { op: 'delete', id: st[0] }, { op: 'delete', id: st[1] });
  assert.equal((await batch(u, add(rec()), { op: 'update', id: '1-0000000000000000', data: { amount: 1 } })).status, 404);
  assert.deepEqual(await all(u), []);
});

test('台主之間資料隔離', async () => {
  const id = (await batch(a, add(rec()))).data.ids[0];
  const img = (await (await upload(a, jpg(200), jpg(300))).json()).url.slice(4);
  await a.call('PUT', '/settings/machines', { list: [{ id: 'A', name: '甲', icon: '🎰', status: 'active' }] });
  const before = await all(a);
  assert.deepEqual(await all(b), []);
  assert.equal((await batch(b, { op: 'update', id, data: { amount: 1 } })).status, 404);
  await batch(b, { op: 'delete', id });
  assert.equal((await b.call('GET', img)).status, 404);
  assert.equal((await b.call('GET', '/settings/machines')).data, null);
  assert.equal((await batch(b, add(rec({ img: `/api${img}` })))).status, 400);   // 不能引用別人的照片
  assert.equal((await a.call('GET', img)).status, 200);
  assert.deepEqual(await all(a), before);
});

test('欄位檢查', async () => {
  for (const x of [{ type: 'hack' }, { date: '2026-02-30' }, { amount: 1e10 }, { holes: -1 }, { img: 'https://evil.test/x.png' }, { machineId: "A');alert(1)//" }, { nope: 1 }, { prizeIds: ['x'] }, { timestamp: undefined }])
    assert.equal((await batch(b, add(rec(x)))).status, 400, JSON.stringify(x));
  const okList = [{ id: 'A', name: 'a', icon: 'x', status: 'active' }], shop = { name: '再夾5分鐘', branch: '板橋' };
  assert.equal((await b.call('PUT', '/settings/machines', { list: okList, shop })).status, 204);
  assert.deepEqual((await b.call('GET', '/settings/machines')).data, { list: okList, shop });
  assert.equal((await b.call('PUT', '/settings/machines', { list: okList, shop: { x: 'y' } })).status, 400);
  const stores = [{ id: 'S0', name: '四維店' }, { id: 'S1', name: '亞東店' }], put = (list, st = stores) => b.call('PUT', '/settings/machines', { list, shop, stores: st }).then(r => r.status);
  assert.equal(await put([{ ...okList[0], store: 'S1' }]), 204);
  assert.equal(await put([{ ...okList[0], store: 'S9' }]), 400);
  assert.equal(await put(okList, [stores[0], stores[0]]), 400);
  for (const list of [[], [{ id: 'A' }], [{ id: 'A', name: 'a', icon: 'x', status: 'active' }, { id: 'A', name: 'b', icon: 'x', status: 'active' }]])
    assert.equal((await b.call('PUT', '/settings/machines', { list })).status, 400);
});

test('照片：大小圖、格式檢查、最後一筆引用刪除時一起刪', async () => {
  const u = await t.login('U-img', 'i');
  assert.equal((await upload(u, Buffer.alloc(200, 60), Buffer.alloc(200, 60))).status, 400);
  assert.equal((await upload(u, jpg(200), jpg(300), 9999)).status, 400);
  const { url } = await (await upload(u, jpg(200), jpg(300))).json();
  const size = async q => (await (await fetch(t.base + url + q, { headers: { cookie: u.sid } })).arrayBuffer()).byteLength;
  assert.deepEqual([await size(''), await size('?s=1')], [304, 204]);
  const { ids } = (await batch(u, add(rec({ img: url })), add(rec({ img: url })))).data;
  await batch(u, { op: 'delete', id: ids[0] });
  assert.equal((await u.call('GET', url.slice(4))).status, 200);
  await batch(u, { op: 'delete', id: ids[1] });
  assert.equal((await u.call('GET', url.slice(4))).status, 404);
});

test('超過一包 300 筆會自動分包，順序、修改、刪除都正確', async () => {
  const u = await t.login('U-many', 'm');
  const n = i => add(rec({ timestamp: i, amount: i }));
  const first = (await batch(u, ...Array.from({ length: 500 }, (_, i) => n(i)))).data.ids;
  await batch(u, ...Array.from({ length: 200 }, (_, i) => n(500 + i)));
  assert.deepEqual((await all(u)).map(r => r.data.amount), Array.from({ length: 700 }, (_, i) => i));
  assert.equal((await t.db.collection('clawUsers').doc('U-many').collection('ledger').get()).size, 3);
  await batch(u, { op: 'update', id: first[0], data: { amount: 9999 } }, { op: 'delete', id: first[499] });
  const list = await all(u);
  assert.deepEqual([list.length, list[0].data.amount, list.some(r => r.id === first[499])], [699, 9999, false]);
});

test('同時送出多筆不會互相覆蓋', async () => {
  const u = await t.login('U-race', 'r');
  const rs = await Promise.all(Array.from({ length: 5 }, (_, i) => batch(u, add(rec({ timestamp: i })))));
  const ok = rs.filter(r => r.status === 200).length;
  assert.equal((await all(u)).length, ok);      // 回報成功的一定都在
  assert.equal(ok, 5);
});

test('過期的登入會失效', async () => {
  const u = await t.login('U-exp', 'e');
  const q = await t.db.collection('clawSessions').where('userId', '==', 'U-exp').get();
  await q.docs[0].ref.update({ expiresAt: new Date(Date.now() - 1000) });
  assert.equal((await u.call('GET', '/me')).status, 401);
});

test('LIFF 登入：和一般 LINE 登入是同一個使用者，拒絕無效或別的 channel 的 token', async () => {
  const post = (idToken, h = { 'X-Requested-With': 'claw' }) => fetch(`${t.base}/api/liff-login`, { method: 'POST', body: JSON.stringify({ idToken }), headers: h });
  t.line.nextUser = { sub: 'U-a', name: '阿明' };
  const ok = await post('liff-good');
  assert.equal(ok.status, 204);
  const cookie = ok.headers.getSetCookie()[0].split(';')[0];
  assert.deepEqual(await (await fetch(`${t.base}/api/records`, { headers: { cookie } })).json(), (await a.call('GET', '/records')).data);
  for (const bad of ['liff-other', 'liff-expired', undefined, 'x'.repeat(6000)]) {
    const r = await post(bad);
    assert.ok(r.status === 401 || r.status === 400);
    assert.deepEqual(r.headers.getSetCookie(), []);
  }
  assert.equal((await post('liff-good', {})).status, 403);
});

test('機台照片：換掉就刪除，獎品還在用的留著', async () => {
  const u = await t.login('U-mp', 'mp'), url = async () => (await (await upload(u, jpg(200), jpg(300))).json()).url;
  const save = img => u.call('PUT', '/settings/machines', { list: [{ id: 'A', name: '甲', icon: '🎰', status: 'active', img }] });
  const get = x => fetch(t.base + x, { headers: { cookie: u.sid } }).then(r => r.status);
  const one = await url(), two = await url();
  await batch(u, add(rec({ type: 'cost', isPrize: true, img: two })));
  assert.equal((await save(one)).status, 204);
  assert.equal((await save(two)).status, 204);
  assert.deepEqual([await get(one), await get(two)], [404, 200]);
  assert.equal((await save(undefined)).status, 204);
  assert.equal(await get(two), 200);
  assert.equal((await save('/api/images/00000000-0000-4000-8000-000000000000')).status, 400);
});
