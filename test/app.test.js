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
  assert.equal((await again.call('GET', '/me')).data.name, '開發者');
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
  const { by, byId, editBy, ...saved } = (await all(u))[1].data;
  assert.deepEqual([by, editBy], ['', undefined]);
  assert.deepEqual(saved, rec({ timestamp: 20, amount: 250 }));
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

test('審核：沒通過看不到，店長只看得到指定的分店，管理員看全部，移除馬上生效', async () => {
  const s = await t.login('U-new', '小華'), ad = await t.login('U-adm', '阿管');
  const M = (id, store) => ({ id, name: id, icon: 'x', status: 'active', store }), stores = [{ id: 'S0', name: '四維' }, { id: 'S1', name: '亞東' }, { id: 'S2', name: '華興' }];
  const dev = await t.login('U-out', '老闆');
  await dev.call('PUT', '/settings/machines', { list: [M('A', 'S0'), M('B', 'S1'), M('C', 'S2')], shop: { name: '再夾', branch: '四維' }, stores });
  const ids = (await batch(dev, ...['A', 'B', 'C', 'SHOP', 'SHOP_S1', 'OLD'].map(machineId => add(rec({ machineId }))))).data.ids;
  const seen = async u => (await all(u)).map(r => r.data.machineId).sort();
  // 還沒審核：只能知道自己在等
  const { code, ...mine } = (await s.call('GET', '/me')).data;
  assert.deepEqual(mine, { name: '小華', picture: null, role: 'pending', edit: false, tenant: false });
  for (const [m, p, b] of [['GET', '/records'], ['GET', '/settings/machines'], ['GET', '/members'], ['PUT', '/members/U-new', { role: 'admin', stores: [], edit: true }], ['POST', '/records/batch', { ops: [add(rec())] }], ['PUT', '/settings/machines', {}], ['POST', '/images', {}], ['GET', '/images/00000000-0000-4000-8000-000000000000']])
    assert.equal((await s.call(m, p, b)).status, 403, `${m} ${p}`);
  await ad.call('GET', '/me');
  assert.deepEqual((await dev.call('GET', '/members')).data.filter(x => ['U-new', 'U-adm'].includes(x.id)).map(x => x.role), ['pending', 'pending']);
  const set = (id, role, stores = [], edit = false, by = dev) => by.call('PUT', `/members/${id}`, { role, stores, edit }).then(r => r.status);
  assert.equal(await set('U-new', 'staff', []), 400);
  assert.equal(await set('U-new', 'staff', ['S9']), 400);
  assert.equal(await set('U-new', 'dev'), 400);
  assert.equal(await set('U-nobody', 'admin'), 404);
  // 只看亞東
  assert.equal(await set('U-new', 'staff', ['S1']), 204);
  assert.deepEqual(await seen(s), ['B', 'SHOP_S1']);
  const got = (await s.call('GET', '/settings/machines')).data;
  assert.deepEqual([got.stores, got.list.map(m => m.id), got.first, got.shop.branch], [[stores[1]], ['B'], 'S0', '亞東']);
  assert.equal((await batch(s, add(rec({ machineId: 'B' })))).status, 403);            // 只能看
  // 看兩間、可以記帳；別間和設定不能動
  assert.equal(await set('U-new', 'staff', ['S0', 'S1'], true), 204);
  assert.deepEqual(await seen(s), ['A', 'B', 'OLD', 'SHOP', 'SHOP_S1']);
  assert.equal((await batch(s, add(rec({ machineId: 'B' })))).status, 200);
  assert.equal((await batch(s, add(rec({ machineId: 'C' })))).status, 403);
  assert.equal((await batch(s, { op: 'update', id: ids[2], data: { amount: 1 } })).status, 404);
  assert.equal((await batch(s, { op: 'delete', id: ids[2] })).status, 404);
  assert.equal((await batch(s, { op: 'update', id: ids[1], data: { machineId: 'C' } })).status, 403);
  assert.equal((await s.call('PUT', '/settings/machines', { list: [M('A')] })).status, 403);
  assert.equal(await set('U-new', 'admin', [], true, s), 403);
  // 記錄誰登記的，不能冒名；店長只能刪自己登記的
  const own = (await batch(s, add(rec({ machineId: 'B', desc: '<img src=x>' })))).data.ids[0], got2 = (await all(s)).find(r => r.id === own).data;
  assert.deepEqual([got2.by, got2.desc], ['小華', '＜img src=x＞']);
  assert.equal((await batch(s, add(rec({ machineId: 'B', by: '老闆' })))).status, 400);
  assert.equal((await batch(s, { op: 'delete', id: ids[1] })).status, 403);
  assert.equal((await batch(s, { op: 'update', id: ids[1], data: { amount: 1 } })).status, 403);
  assert.equal((await batch(s, { op: 'update', id: own, data: { amount: 1 } })).status, 200);
  assert.equal((await batch(s, { op: 'delete', id: own })).status, 200);
  for (const [m, u] of [['GET', '/tenants'], ['PUT', '/tenants/drop']]) assert.equal((await s.call(m, u, m === 'PUT' ? { name: 'x' } : undefined)).status, 403);
  // 店長可以改名稱和照片，其他欄位和別間都不會動
  const look = (u, ...x) => u.call('PUT', '/machines/look', x).then(r => r.status), pic = (await (await upload(s, jpg(200), jpg(300))).json()).url;
  assert.equal(await look(s, { id: 'B', name: '公仔', img: pic, status: 'retired', totalHoles: 5 }), 204);
  assert.deepEqual((await dev.call('GET', '/settings/machines')).data.list, [M('A', 'S0'), { ...M('B', 'S1'), name: '公仔', img: pic }, M('C', 'S2')]);
  assert.equal(await look(s, { id: 'C', name: 'x' }), 400);
  assert.equal(await look(s, { id: 'NEW', name: 'x' }), 400);
  assert.equal(await look(s, { id: 'B', name: ' ' }), 400);
  // 管理員看全部、可以改設定；別的開發者也動不到
  assert.equal(await set('U-adm', 'admin'), 204);
  assert.equal((await seen(ad)).length, 7);
  assert.equal((await batch(ad, add(rec({ machineId: 'C' })))).status, 200);
  // 場地圖和台主名單：管理員跟開發者一樣，店長看不到、改不了
  assert.deepEqual((await ad.call('GET', '/tenants')).data, (await dev.call('GET', '/tenants')).data); assert.equal((await ad.call('GET', '/floor/S0')).status, 200);
  for (const u of [s]) for (const [m, p, d] of [['GET', '/floor/S0'], ['GET', '/tenants'], ['PUT', '/floor/S0/layout', { items: [] }], ['PUT', '/tenants/add', { name: 'x', rent: 1 }]]) assert.equal((await u.call(m, p, d)).status, 403, p);
  // 中獎登記：管理員開板，店長登記自己那間店；同一個號碼不會互相蓋掉
  const bd = (u, w, d, st = 'S0') => u.call('PUT', `/boards/${st}/${w}`, d), gs = [{ a: 55, b: 55, p: '禮券', v: 3500 }, { a: 1, b: 50, p: '禮券', v: 200 }];
  assert.equal((await bd(s, 'new', { id: null, name: '403刮', groups: gs })).status, 403);
  for (const x of [{ name: '' }, { groups: [] }, { groups: [...gs, { a: 50, b: 51, p: 'x', v: 1 }] }, { groups: [{ a: 5, b: 1, p: 'x', v: 1 }] }, { groups: [{ a: 1, b: 999, p: 'x', v: 1 }] }, { hits: [51] }]) assert.equal((await bd(ad, 'new', { id: null, name: '403刮', groups: gs, ...x })).status, 400);
  const B = (await bd(ad, 'new', { id: null, name: '403刮', groups: gs, hits: [1, 55] })).data.cur; assert.deepEqual(Object.keys(B.hits), ['1', '55']);
  assert.equal((await bd(s, 'hit', { id: B.id, n: 7, w: '小<b>', ok: false, at: 0 })).data.cur.hits[7].w, '小＜b＞');
  { const h = more => bd(s, 'hit', { id: B.id, n: 20, w: '阿明', ok: false, at: 0, more }); assert.equal((await h([{ n: 21, at: 0 }, { n: 1, at: 0 }])).status, 409); assert.equal((await h([{ n: 20, at: 0 }])).status, 400); assert.equal((await h([{ n: 51, at: 0 }])).status, 400); assert.equal((await h('x')).status, 400); assert.equal((await s.call('GET', '/boards/S0')).data.cur.hits[20], undefined);
    const H = (await h([{ n: 21, at: 0 }, { n: 22, at: 0 }])).data.cur.hits; assert.deepEqual([20, 21, 22].map(n => H[n].w + H[n].ok), ['阿明false', '阿明false', '阿明false']); }
  assert.equal((await bd(ad, 'hit', { id: B.id, n: 7, w: '別人', ok: false, at: 0 })).status, 409); assert.equal((await bd(s, 'hit', { id: B.id, n: 51, w: '', ok: true, at: 0 })).status, 400);
  assert.equal((await bd(s, 'drop', { id: B.id, n: 1 })).status, 403); assert.equal((await bd(s, 'drop', { id: B.id, n: 7 })).status, 200);
  assert.equal((await bd(ad, 'edit', { id: B.id, name: 'x', groups: [gs[1]] })).status, 409);
  assert.equal((await bd(s, 'hit', { id: B.id, n: 1, w: '', ok: true, at: 0 }, 'S2')).status, 403); assert.equal((await s.call('GET', '/boards/S2')).status, 403); assert.equal((await s.call('GET', '/boards/S9')).status, 404);
  assert.equal((await bd(ad, 'new', { id: 'old', name: 'y', groups: gs })).status, 409); assert.equal((await bd(dev, 'new', { id: B.id, name: 'y', groups: gs, hits: [2] })).status, 200);
  { const x = (await s.call('GET', '/boards/S0')).data; assert.deepEqual([x.cur.name, x.cur.hits[2].by, x.past.length, x.past[0].name], ['y', '', 1, '403刮']); }
  assert.equal((await bd(ad, 'hit', { id: B.id, n: 3, w: '', ok: true, at: 0 })).status, 409);
  for (const u of [ad, s, dev]) assert.equal((await u.call('GET', '/boards/S0')).status, 200);
  // 開發者看別人的畫面：看到的跟本人一樣，什麼都不能改；別人帶這個標頭沒有用
  { const as = id => ({ 'X-View-As': id }), G = (p, id) => dev.call('GET', p, undefined, as(id));
    for (const [u, id] of [[s, 'U-new'], [ad, 'U-adm']]) for (const p of ['/me', '/records', '/settings/machines', '/goods', '/members', '/tenants', '/boards/S2', '/boards/S0', '/vers', '/swaps']) { const [x, y] = [await G(p, id), await u.call('GET', p)]; assert.deepEqual([x.status, x.data], [y.status, y.data], id + p); }
    for (const [m, p, d] of [['POST', '/records/batch', { ops: [add(rec({ machineId: 'A' }))] }], ['PUT', '/settings/machines', {}], ['PUT', '/goods', {}], ['PUT', '/members/U-new', { role: 'blocked', stores: [], edit: false }], ['PUT', '/boards/S0/new', {}], ['POST', '/images', {}], ['POST', '/reapply', {}]]) assert.equal((await dev.call(m, p, d, as('U-adm'))).status, 403, p);
    for (const id of ['U-nobody', 'U-out', '../x']) assert.equal((await G('/me', id)).status, 404, id);
    assert.equal((await s.call('GET', '/me', undefined, as('U-adm'))).data.role, 'staff'); assert.equal((await ad.call('GET', '/me', undefined, as('U-out'))).status, 404); assert.equal((await ad.call('GET', '/me', undefined, as('U-new'))).data.role, 'staff'); assert.equal((await ad.call('PUT', '/goods', {}, as('U-new'))).status, 403); assert.equal((await dev.call('GET', '/me')).data.role, 'dev'); }
  // 分享圖：沒登入也看得到，網址要對；別間店的不能傳
  const post = (u, st, b) => fetch(`${t.base}/api/boards/${st}/share`, { method: 'POST', headers: { cookie: u.sid, 'X-Requested-With': 'claw', 'Content-Type': 'application/octet-stream' }, body: b });
  { const x = await post(s, 'S0', jpg(500)); assert.equal(x.status, 201); const g = await fetch(t.base + (await x.json()).url); assert.deepEqual([g.status, g.headers.get('content-type'), (await g.arrayBuffer()).byteLength], [200, 'image/jpeg', jpg(500).length]); }
  assert.equal((await post(s, 'S2', jpg(500))).status, 403); assert.equal((await post(s, 'S0', Buffer.from('<html>'.repeat(50)))).status, 400);
  for (const x of ['x', '00000000-0000-0000-0000-000000000000']) assert.equal((await fetch(`${t.base}/api/share/${x}`)).status, 404);
  { const id = (await s.call('GET', '/boards/S0')).data.cur.id, img = (await (await post(s, 'S0', jpg(400))).json()).url, p = { id, t: '第02版', x: '內容', img, w: 1200, h: 558 };
    const x = await bd(s, 'post', p); assert.equal(x.status, 200); assert.deepEqual(x.data.post, p);
    for (const q of [{ img: 'https://x' }, { w: 0 }, { x: 'a'.repeat(1201) }]) assert.equal((await bd(s, 'post', { ...p, ...q })).status, 400); }
  // 貨的清單：能記帳的可以新增、改價格，改名和刪除只有管理員；照片換掉或刪掉就清掉
  const goods = (u, d, w = '') => u.call('PUT', '/goods' + w, d), gp = (await (await upload(ad, jpg(200), jpg(300))).json()).url, has = async () => (await dev.call('GET', '/settings/machines'), (await fetch(t.base + gp, { headers: { cookie: dev.sid } })).status);
  assert.equal((await goods(s, { n: ' 綠寶石 ', a: 1500, img: gp })).status, 200);
  const G = async () => (await ad.call('GET', '/goods')).data.map(({ at, ...g }) => g);
  assert.deepEqual(await G(), [{ n: '綠寶石', a: 1500, img: gp }]);
  assert.equal((await goods(s, { n: '綠寶石2', was: '綠寶石', a: 1, img: '' })).status, 403); assert.equal((await goods(s, { n: '綠寶石' }, '/drop')).status, 403);
  assert.equal((await goods(ad, { n: '紅寶石', was: '綠寶石', a: 1600, img: gp })).status, 200);
  assert.deepEqual(await G(), [{ n: '綠寶石', off: true }, { n: '紅寶石', a: 1600, img: gp }]); assert.equal(await has(), 200);
  for (const d of [null, {}, { n: ' ', a: 1, img: '' }, { n: 'x', a: -1, img: '' }, { n: 'x', a: 1, img: 'http://x' }, { n: 'x', a: 1.5, img: '' }]) assert.equal((await goods(ad, d)).status, 400);
  assert.equal((await goods(ad, { n: 'x', a: 1, img: '/api/images/00000000-0000-0000-0000-000000000000' })).status, 400);
  assert.equal((await goods(ad, { n: '紅寶石' }, '/drop')).status, 200); assert.deepEqual((await G()).filter(g => !g.off), []); assert.equal(await has(), 404);
  // 管理員可以審核、改店長、不給進、設管理員；不能改自己的
  const seenBy = async u => (await u.call('GET', '/members')).data.filter(x => ['U-new', 'U-adm'].includes(x.id)).map(x => x.role);
  assert.deepEqual(await seenBy(ad), await seenBy(dev));
  assert.equal(await set('U-new', 'blocked', [], false, ad), 204); assert.equal((await s.call('GET', '/records')).status, 403);
  // 踢掉以後可以重新申請：回到等審核，還是看不到帳；沒被踢的人按了不影響權限
  assert.equal((await s.call('GET', '/me')).data.role, 'blocked'); assert.equal((await s.call('POST', '/reapply')).status, 204);
  { const me = (await s.call('GET', '/me')).data; assert.deepEqual([me.role, me.edit], ['pending', false]); assert.equal((await s.call('GET', '/records')).status, 403); }
  await ad.call('POST', '/reapply'); assert.equal((await ad.call('GET', '/me')).data.role, 'admin');
  assert.equal(await set('U-new', 'staff', ['S0', 'S1'], true, ad), 204); assert.equal((await s.call('GET', '/records')).status, 200);
  assert.equal(await set('U-new', 'staff', ['S9'], true, ad), 400);
  assert.equal(await set('U-new', 'admin', [], true, ad), 204); assert.equal((await s.call('GET', '/tenants')).status, 200); assert.equal(await set('U-new', 'staff', ['S0', 'S1'], true, ad), 204);
  for (const r of ['staff', 'blocked']) assert.equal(await set('U-adm', r, r === 'staff' ? ['S0'] : [], true, ad), 403);
  assert.equal((await s.call('GET', '/members')).status, 403); assert.equal(await set('U-new', 'staff', ['S2'], true, s), 403);
  assert.equal(await set('U-new', 'admin', [], true, a), 404);
  // 重新登入不會重設權限；移除後同一個登入馬上失效
  await t.login('U-new', '小華改名');
  assert.equal((await dev.call('GET', '/members')).data.find(x => x.id === 'U-new').role, 'staff');
  assert.equal(await set('U-new', 'blocked'), 204);
  assert.equal((await s.call('GET', '/records')).status, 403);
});

test('場地圖：搬位置、租客、繳錢分開存，店長看不到', async () => {
  const o = await t.login('U-floor', '場主'), put = (what, d, u = o, s = 'S0') => u.call('PUT', `/floor/${s}/${what}`, d);
  const at = (id, x = 10, y = 20, r = 0) => ({ id, x, y, r }), ids = ['F1', 'F2'];
  assert.equal((await o.call('GET', '/floor/S0')).data, null);
  assert.equal((await put('layout', { items: [at('F1'), at('F2', 60), at('F3', 110)] })).status, 200);
  const now = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
  assert.equal((await put('rent', { ids, name: ' <阿明> ', rent: 3000 })).status, 200);
  let d = (await put('paid', { ids: ['F1', 'F3'], month: now, paid: true })).data;
  assert.deepEqual(d.items[0], { ...at('F1'), since: now, name: '＜阿明＞', rent: 3000 });
  assert.deepEqual(Object.keys(d.paid[now]), ['F1']);                      // 空台不會記成繳了
  assert.deepEqual([d.paid[now].F1.n, d.paid[now].F1.a, d.paid[now].F1.by], ['＜阿明＞', 3000, '']);
  // 搬位置和轉向不會動到租客；拿掉的號碼不能再用
  d = (await put('layout', { items: [at('F1', 300, 500, 3), at('F2')] })).data;
  assert.deepEqual([d.items[0].x, d.items[0].r, d.items[0].name, d.next], [300, 3, '＜阿明＞', 4]);
  assert.equal((await put('layout', { items: [at('F1'), at('F3')] })).status, 409);
  assert.equal((await put('layout', { items: [at('F1'), at('F4')] })).data.items.length, 2);
  d = (await put('paid', { ids: ['F1'], month: now, paid: false })).data;
  assert.deepEqual(d.paid, {});
  d = (await put('rent', { ids: ['F1'], name: '', rent: 0 })).data;
  assert.deepEqual(d.items[0], at('F1'));
  for (const [w, x] of [['layout', { items: [at('F1', 999)] }], ['layout', { items: [at('F1'), at('F1')] }], ['layout', { items: [at('F0')] }], ['layout', { items: [at('F1', 1, 1, 4)] }], ['rent', { ids: ['F1'], name: 'x', rent: -1 }],
    ['paid', { ids: ['F1'], month: '2026-13', paid: true }], ['paid', { ids: [], month: now, paid: true }], ['constructor', {}]]) assert.equal((await put(w, x)).status, 400, w);
  assert.equal((await put('rent', { ids: ['F9'], name: 'x', rent: 1 })).status, 404);
  assert.equal((await put('layout', { items: [] }, o, 'S9')).status, 404);
  // 場地大小和牆；沒帶就維持原本的
  const wall = { x: 100, y: 4, len: 88, v: 0, t: 20 }; d = (await put('layout', { items: [at('F1')], walls: [{ ...wall, z: 1 }], w: 440, h: 220 })).data;
  assert.deepEqual([d.walls, d.w, d.h], [[wall], 440, 220]);
  d = (await put('layout', { items: [at('F1')] })).data; assert.deepEqual([d.walls.length, d.w], [1, 440]);
  for (const x of [{ walls: [{ ...wall, v: 2 }] }, { walls: [{ ...wall, len: 0 }] }, { walls: [{ ...wall, t: 4 }] }, { walls: {} }, { w: 10, h: 220 }, { w: 440 }]) assert.equal((await put('layout', { items: [at('F1')], ...x })).status, 400);
  // 改號碼：編號不變，號碼重複就要對調
  await put('layout', { items: [at('F1'), at('F8', 60), { ...at('F9', 110), no: 88 }] }); const nos = r => r.data.items.map(x => x.no);
  assert.deepEqual(nos(await put('no', { id: 'F1', no: 12 })), [12, undefined, 88]);
  assert.equal((await put('no', { id: 'F1', no: 8 })).status, 409);
  assert.deepEqual(nos(await put('no', { id: 'F1', no: 8, swap: 'F8' })), [8, 12, 88]);
  assert.deepEqual(nos(await put('no', { id: 'F1', no: 1 })), [undefined, 12, 88]);
  assert.deepEqual(nos(await put('layout', { items: [at('F1'), at('F8', 60)] })), [undefined, 12]);      // 存地圖不會動到號碼
  for (const no of [0, 1.5, '3', 10000]) assert.equal((await put('no', { id: 'F1', no })).status, 400);
  // 門口：沒帶就維持，空的就是拿掉
  d = (await put('layout', { items: [at('F1')], doors: [{ s: 0, p: 100, len: 88, z: 1 }] })).data; assert.deepEqual(d.doors, [{ s: 0, p: 100, len: 88 }]);
  assert.equal((await put('layout', { items: [at('F1')] })).data.doors.length, 1); assert.equal((await put('layout', { items: [at('F1')], doors: [{ s: 4, p: 1, len: 88 }] })).status, 400);
  d = (await put('layout', { items: [at('F1')], doors: [] })).data; assert.deepEqual(d.doors, []);
  // 兌幣機和巨無霸：兌幣機不能租、不佔編號；沒帶大小就維持原本的
  const n0 = d.next; d = (await put('layout', { items: [{ ...at('F1'), big: true }, at('C1', 90)] })).data;
  assert.deepEqual([d.items[0].big, d.items[1], d.next], [true, at('C1', 90), n0]);
  assert.equal((await put('layout', { items: [at('F1'), at('C1', 90)] })).data.items[0].big, true);
  assert.equal((await put('layout', { items: [{ ...at('F1'), big: false }] })).data.items[0].big, undefined);
  assert.equal((await put('layout', { items: [{ ...at('F1'), big: false, quad: true }] })).data.items[0].quad, true);
  assert.equal((await put('layout', { items: [{ ...at('F1'), big: true, quad: true }] })).status, 400);
  assert.equal((await put('layout', { items: [{ ...at('F1'), quad: false }] })).data.items[0].quad, undefined);
  assert.equal((await put('rent', { ids: ['C1'], name: 'x', rent: 1 })).status, 400);
  { const w = async v => (await put('layout', { items: [at('F1'), { ...at('C1', 90), ...v }] })).data.items[1].white; assert.deepEqual([await w({ white: true }), await w({}), await w({ white: false })], [true, true, undefined]); }      // 白色的兌幣機，沒帶就維持
  assert.equal((await put('layout', { items: [{ ...at('F1'), big: 2 }] })).status, 400);
  const all = await Promise.all(Array.from({ length: 5 }, (_, i) => put('rent', { ids: ['F1'], name: `客${i}`, rent: i })));
  assert.ok(all.every(r => r.status === 200));
});

test('台主名單：每一間店一起繳、選台、改名，全部成功或全部不寫', async () => {
  const o = await t.login('U-ten', '場主'), put = (w, d, u = o) => u.call('PUT', `/tenants/${w}`, d), at = id => ({ id, x: 10, y: 20, r: 0 });
  assert.equal((await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: 'x', branch: 'A' }, stores: [{ id: 'S0', name: 'A' }, { id: 'S1', name: 'B' }, { id: 'S2', name: 'C' }] })).status, 204);
  for (const s of ['S0', 'S1']) assert.equal((await o.call('PUT', `/floor/${s}/layout`, { items: [at('F1'), at('F2'), at('F3')] })).status, 200);
  const now = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);
  assert.deepEqual((await put('add', { name: ' 阿明 ', rent: 3000 })).data.men, [{ name: '阿明', rent: 3000 }]);
  assert.equal((await put('add', { name: '阿明', rent: 1 })).status, 409);
  for (const n of ['', '公司台', 'x'.repeat(21), null]) assert.equal((await put('add', { name: n, rent: 1 })).status, 400);
  let d = (await put('assign', { name: '阿明', rent: 3000, on: { S0: ['F1', 'F2'], S1: ['F3'], S2: [] }, off: {} })).data;
  assert.deepEqual([d.floors.S0.items.map(x => x.name), d.floors.S1.items[2].rent, d.floors.S2], [['阿明', '阿明', undefined], 3000, null]);
  // 別人在租的不能蓋掉，而且整筆都不會寫
  assert.equal((await put('assign', { name: '小婷', rent: 100, on: { S0: ['F3'], S1: ['F3'] }, off: {} })).status, 409);
  assert.equal((await o.call('GET', '/tenants')).data.floors.S0.items[2].name, undefined);
  const mine = { S0: ['F1', 'F2'], S1: ['F3'] };
  d = (await put('paid', { name: '阿明', month: now, paid: true, at: mine })).data;
  assert.deepEqual([Object.keys(d.floors.S0.paid[now]), d.floors.S1.paid[now].F3.a, d.floors.S1.paid[now].F3.by], [['F1', 'F2'], 3000, '']);
  // 其中一台不是他的，整筆都不記
  assert.equal((await put('paid', { name: '阿明', month: now, paid: false, at: { S0: ['F1', 'F3'] } })).status, 409);
  assert.ok((await o.call('GET', '/floor/S0')).data.paid[now].F1);
  d = (await put('edit', { name: '阿明', to: '大明' })).data;
  assert.deepEqual([d.men, d.floors.S1.items[2].name, d.floors.S1.paid[now].F3.n, d.floors.S0.items[0].rent], [[{ name: '大明', rent: 3000 }], '大明', '大明', 3000]);
  assert.equal((await put('edit', { name: '大明', to: '大明', rent: 3500 })).data.floors.S0.items[1].rent, 3500);
  d = (await put('paid', { name: '大明', month: now, paid: false, at: mine })).data; assert.deepEqual([d.floors.S0.paid, d.floors.S1.paid], [{}, {}]);
  d = (await put('assign', { name: '大明', rent: 3500, on: {}, off: { S0: ['F1'] } })).data; assert.equal(d.floors.S0.items[0].name, undefined);
  d = (await put('drop', { name: '大明' })).data; assert.deepEqual([d.men, d.floors.S1.items[2]], [[], at('F3')]);
  for (const [w, x] of [['paid', { name: 'a', month: now, paid: true, at: {} }], ['paid', { name: 'a', month: now, paid: true, at: { S0: 'F1' } }], ['paid', { name: 'a', month: now, paid: true, at: null }], ['toString', {}]]) assert.equal((await put(w, x)).status, 400, w);
  assert.equal((await put('assign', { name: 'a', rent: 1, on: { S9: ['F1'] }, off: {} })).status, 404);
  assert.equal((await put('edit', { name: '沒有', to: '沒有2' })).status, 404);
});

test('開發者的名字和大頭貼不會出現在紀錄裡，以前登記的也一樣', async () => {
  const o = await t.login('U-hide', '劉老闆'), ad = await t.login('U-hideadm', '阿管'), now = new Date(Date.now() + 288e5).toISOString().slice(0, 7);
  const me = (await o.call('GET', '/me')).data; assert.deepEqual([me.name, me.picture, me.role], ['開發者', null, 'dev']);
  await ad.call('GET', '/me'); await o.call('PUT', '/members/U-hideadm', { role: 'admin', stores: [], edit: true });
  const [id] = (await batch(o, add(rec()))).data.ids, [id2] = (await batch(ad, add(rec()))).data.ids;
  for (const x of [id, id2]) await batch(o, { op: 'update', id: x, data: { amount: 5 } });
  await o.call('PUT', '/floor/S0/layout', { items: [{ id: 'F1', x: 0, y: 0, r: 0 }] }); await o.call('PUT', '/floor/S0/rent', { ids: ['F1'], name: '租客', rent: 100 }); await o.call('PUT', '/floor/S0/paid', { ids: ['F1'], month: now, paid: true });
  assert.equal((await t.db.collection('clawUsers').doc('U-hide').get()).get('lastLoginAt'), undefined);
  // 假裝是改版以前存的：資料庫裡是 LINE 名字
  const root = t.db.collection('clawUsers').doc('U-hide'), pack = root.collection('ledger').doc('1'), old = JSON.parse((await pack.get()).get('json'));
  for (const r of Object.values(old)) { if (!r.by) r.by = '劉老闆'; r.editBy = '劉老闆'; } await pack.update({ json: JSON.stringify(old) });
  let n = 0; for (const c of await root.listCollections()) for (const d of (await c.get()).docs) { const j = d.get('json'); if (c.id !== 'ledger' && j?.includes('"by":""')) { n++; await d.ref.update({ json: j.replaceAll('"by":""', '"by":"劉老闆"') }); } }
  assert.equal(n, 1, '場地圖要改到');
  for (const u of [o, ad]) {
    const r = Object.fromEntries((await all(u)).map(x => [x.id, x.data]));
    assert.deepEqual([r[id].by, r[id].editBy, r[id2].by, r[id2].editBy], ['', '', '阿管', '']);
    if (u === o) assert.equal((await u.call('GET', '/floor/S0')).data.paid[now].F1.by, '');
    for (const x of ['/records', '/floor/S0', '/tenants', '/settings/machines', '/me']) assert.ok(!JSON.stringify((await u.call('GET', x)).data).includes('老闆'), x);
  }
});

test('台主專區：連結綁定、自己申請、只看得到自己的、帳單用官方帳號傳', async () => {
  const o = await t.login('U-zone', '場主'), put = (w, d, u = o) => u.call('PUT', `/tenants/${w}`, d), post = (w, d, u = o) => u.call('POST', `/tenants/${w}`, d), at = (id, x) => ({ id, x, y: 20, r: 0 });
  assert.equal((await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }, { id: 'S1', name: '亞東店' }] })).status, 204);
  for (const s of ['S0', 'S1']) assert.equal((await o.call('PUT', `/floor/${s}/layout`, { items: [at('F1', 30), at('F2', 80), at('F3', 130)] })).status, 200);
  for (const [name, rent, on] of [['奕昕', 3500, { S0: ['F1', 'F2'], S1: ['F3'] }], ['小美', 9999, { S0: ['F3'] }]]) { await put('add', { name, rent }); assert.equal((await put('assign', { name, rent, on, off: {} })).status, 200); }
  assert.equal((await put('cfg', { fee: { S0: 500, S1: 300 }, ver: { S0: ' 第02版<' }, day: { S0: 1, S1: 1 } })).data.cfg.ver.S0, '第02版＜');
  for (const d of [{ fee: { S9: 1 } }, { fee: { S0: -1 } }, { day: { S0: 32 } }, { ver: { S0: 'x'.repeat(11) } }, { fee: 5 }]) assert.equal((await put('cfg', d)).status, 400);

  // 用連結綁定：一次就沒了，按兩次不會錯，別人拿去沒有用
  const inv = await post('invite', { name: '奕昕' }), y = await t.login('U-yi', '奕昕LINE'), z = await t.login('U-zz', '路人'), home = u => u.call('GET', '/my/home');
  assert.equal(inv.status, 201); assert.equal((await post('invite', { name: '沒這個人' })).status, 404); assert.deepEqual((await home(y)).data, { name: null, ask: false, member: false, line: '奕昕LINE', pic: null });
  assert.equal((await y.call('POST', '/my/bind', { token: 'x'.repeat(32) })).status, 410); assert.equal((await y.call('POST', '/my/bind', {})).status, 400);
  assert.deepEqual((await y.call('POST', '/my/bind', { token: inv.data.token })).data, { name: '奕昕' }); assert.equal((await y.call('POST', '/my/bind', { token: inv.data.token })).status, 200);
  assert.equal((await z.call('POST', '/my/bind', { token: inv.data.token })).status, 410);
  { const i2 = await post('invite', { name: '小美' }); assert.equal((await y.call('POST', '/my/bind', { token: i2.data.token })).status, 409); }

  // 只有自己的台和金額；活動費照台數算
  const h = (await home(y)).data, mm = h.now; assert.deepEqual([h.name, h.shop, h.member, h.friend, h.shops.map(({ map, id, ...q }) => q)], ['奕昕', '再夾', false, true, [{ store: '四維店', nos: ['01', '02'] }, { store: '亞東店', nos: ['03'] }]]);
  assert.deepEqual(h.shops[0].map.items.map(x => [x.id, x.n, x.me ?? null]), [['F1', '奕昕LINE', 'b'], ['F2', '奕昕LINE', 'b'], ['F3', '小美', null]]); assert.deepEqual(Object.keys(h.shops[0].map.items[2]).sort(), ['id', 'n', 'r', 'vers', 'x', 'y']); assert.equal(h.shops[0].map.items[2].vers, 0);      // 別人的台有名字和做了幾版（只給數字），沒有錢和繳費
  assert.deepEqual(h.months[0].list.map(q => [q.store, q.owe.nos, q.owe.rent, q.owe.fee, q.ok, q.day]), [['四維店', ['01', '02'], 7000, 0, null, 1], ['亞東店', ['03'], 3500, 0, null, 1]]);
  // 活動費照版收：開一版每台收一次；先記第幾版不收錢；版數只能往上
  assert.equal((await put('act', { store: 'S0', v: '1', skip: true })).status, 200); assert.equal((await put('act', { store: 'S0', v: '1' })).status, 409); assert.equal((await put('act', { store: 'S0', v: '2' })).status, 200); assert.equal((await put('act', { store: 'S0', v: '3' })).status, 200); assert.equal((await put('act', { store: 'S1', v: '7' })).status, 200);
  for (const d of [{ store: 'S9', v: '4' }, { store: 'S0', v: 'x' }, { store: 'S0' }]) assert.ok((await put('act', d)).status >= 400);
  assert.deepEqual((await home(y)).data.months[0].list.map(q => [q.owe.rent, q.owe.fee, q.owe.acts]), [[7000, 2000, [{ v: '2', a: 1000 }, { v: '3', a: 1000 }]], [3500, 300, [{ v: '7', a: 300 }]]]);
  assert.equal((await put('act', { store: 'S0', v: '2', undo: true })).status, 409); assert.equal((await put('act', { store: 'S0', v: '3', undo: true })).status, 200);
  assert.ok(!/9999|U-|場主/.test(JSON.stringify(h)));
  assert.equal((await put('paid', { name: '奕昕', month: mm, paid: true, at: { S0: ['F1', 'F2'] } })).data.floors.S0.act['2'].F1[0].at > 0, true); assert.equal((await put('act', { store: 'S0', v: '2', undo: true })).status, 409);      // 有人繳了就不能拿掉
  { const p = b => o.call('PUT', '/floor/S1/paid', { ids: ['F3'], month: mm, ...b }), g = async () => (await home(y)).data.months[0].list[1];      // 台租和活動費可以分開繳
    await p({ paid: true, what: 'act' }); assert.deepEqual([(await g()).owe.rent, (await g()).owe.fee, (await g()).ok.fee], [3500, 0, 300]); await p({ paid: false }); assert.equal((await g()).ok, null); await p({ paid: true, what: 'rent' }); assert.deepEqual([(await g()).owe.rent, (await g()).owe.fee, (await g()).ok.rent], [0, 300, 3500]); assert.equal((await p({ paid: true, what: 'x' })).status, 400); assert.equal((await p({ paid: true, what: 'act', v: 'x' })).status, 400); await p({ paid: true, what: 'act', v: '9' }); assert.equal((await g()).owe.fee, 300); await p({ paid: true, what: 'act', v: '7' }); assert.equal((await g()).owe, null); await p({ paid: true }); }
  await put('cfg', { fee: { S0: 800 } });      // 之後改活動費，繳過的不會跟著變
  assert.deepEqual((await home(y)).data.months[0].list.map(q => [q.owe, q.ok.rent, q.ok.fee]), [[null, 7000, 1000], [null, 3500, 300]]);

  // 台主進不去帳本，也不會變成等審核的人；想申請記帳要自己按
  assert.deepEqual((({ role, tenant }) => [role, tenant])((await y.call('GET', '/me')).data), ['tenant', true]);
  for (const p of ['/records', '/settings/machines', '/tenants', '/floor/S0', '/members', '/boards/S0']) assert.equal((await y.call('GET', p)).status, 403, p);
  for (const w of ['invite', 'match', 'send']) assert.equal((await post(w, {}, y)).status, 403, w);
  assert.equal((await fetch(`${t.base}/api/my/home`)).status, 401); assert.equal((await y.call('GET', '/my/home', undefined, { 'X-View-Tenant': encodeURIComponent('小美') })).data.name, '奕昕');
  assert.equal((await o.call('GET', '/my/home', undefined, { 'X-View-Tenant': encodeURIComponent('小美') })).data.months[0].list[0].owe.rent, 9999);
  assert.ok(!(await o.call('GET', '/members')).data.some(x => x.id === 'U-yi'));

  // 自己申請，場主配對
  assert.equal((await z.call('POST', '/my/ask', {})).status, 204); assert.equal((await home(z)).data.ask, true);
  const ask = (await o.call('GET', '/tenants')).data.asks.find(x => x.id === 'U-zz'); assert.equal(ask.name, '路人');
  assert.equal((await post('match', { id: 'U-zz', name: '不存在' })).status, 404); assert.ok(!(await post('match', { id: 'U-zz', name: '小美' })).data.asks.some(x => x.id === 'U-zz')); assert.equal((await home(z)).data.name, '小美');
  assert.equal((await post('match', { id: 'U-zz', name: '奕昕' })).status, 404); assert.equal((await z.call('POST', '/my/ask', {})).status, 409);

  // 傳帳單：網址只能是自己的分享圖；沒加好友、則數用完要講清楚
  const url = `/api/share/${crypto.randomUUID()}`, bill = { name: '奕昕', month: mm, url, w: 1080, h: 1400, alt: '帳單' };
  assert.deepEqual((await post('send', bill)).data, [{ n: '奕昕LINE', why: '' }]); { const p = t.line.pushed.at(-1); assert.deepEqual([p.to, p.messages[0].altText, p.messages[0].contents.hero.url], ['U-yi', '帳單', t.base + url]); }
  assert.ok((await o.call('GET', '/tenants')).data.cfg.sent[mm]['奕昕'] > 0);
  // 一間店一張：各自記傳過了沒，不影響別間；店名亂填不收
  { const ids = (await o.call('GET', '/settings/machines')).data.stores.map(x => x.id), k = ids[1], had = (await o.call('GET', '/tenants')).data.cfg.sent[mm]['奕昕']; assert.equal((await post('send', { ...bill, store: k })).status, 200); const c = (await o.call('GET', '/tenants')).data.cfg; assert.ok(c.sentAt[mm][k]['奕昕'] > 0); assert.equal(c.sentAt[mm][ids[0]], undefined); assert.equal(c.sent[mm]['奕昕'], had); assert.equal((await post('send', { ...bill, store: 'S99' })).status, 404); }
  for (const q of [{ url: 'https://evil.com/a' }, { url: '//evil.com' }, { w: 0 }, { alt: '' }, { month: 'x' }]) assert.equal((await post('send', { ...bill, ...q })).status, 400);
  t.line.strangers = ['U-yi']; assert.equal((await post('send', bill)).data[0].why, '沒有加官方帳號好友'); { const g = (await home(y)).data; assert.deepEqual([g.gate, g.friend, g.name, g.shops, g.months], [true, false, null, undefined, undefined]); }      // 沒加官方帳號好友：不給資料
  t.line.strangers = ['U-zz']; assert.equal((await z.call('POST', '/my/ask', {})).status, 403); t.line.strangers = [];
  t.line.pushStatus = 429; assert.equal((await post('send', bill)).data[0].why, '這個月的則數用完了'); t.line.pushStatus = 200;
  assert.deepEqual((await o.call('GET', '/tenants/bot')).data, { ok: true, max: 200, used: 3 });

  // 改名字綁定跟著走；取消綁定、刪除台主就馬上看不到
  await put('day', { name: '奕昕', day: { S1: 20 } }); assert.equal((await put('edit', { name: '奕昕', to: '阿昕' })).status, 200);
  { const q = (await home(y)).data; assert.deepEqual([q.name, q.months[0].list[1].day], ['阿昕', 20]); }
  assert.equal((await put('unlink', { name: '阿昕', id: 'U-yi' })).status, 200); assert.equal((await home(y)).data.name, null); assert.equal((await put('drop', { name: '小美' })).status, 200); assert.equal((await home(z)).data.name, null);
  // 台主也可以是店長：兩邊都進得去
  { const i3 = await post('invite', { name: '阿昕' }); await y.call('POST', '/my/bind', { token: i3.data.token }); assert.equal((await y.call('POST', '/join')).status, 204); assert.equal((await y.call('GET', '/me')).data.role, 'pending');
    assert.equal((await o.call('PUT', '/members/U-yi', { role: 'staff', stores: ['S0'], edit: false })).status, 204); const me = (await y.call('GET', '/me')).data; assert.deepEqual([me.role, me.tenant, (await home(y)).data.member], ['staff', true, true]); assert.equal((await y.call('GET', '/records')).status, 200); }
  assert.equal((await post('send', { ...bill, name: '阿昕' })).status, 200);
});

test('官方帳號選單：預設台主專區、有權限的看記帳、兩個身份有頁籤，身份變了跟著換', async () => {
  const L = t.line, o = await t.login('U-menu', '場主'), s = await t.login('U-m1', '店長'), z = await t.login('U-m2', '台主'), kind = id => { const m = L.menus[L.mine[id]]; return m ? m.name.split(' ')[1] : null; };
  const adm = await t.login('U-m3', '管理'); await adm.call('GET', '/me');
  const until = async (id, k) => { for (let i = 0; i < 50 && kind(id) !== k; i++) await new Promise(r => setTimeout(r, 60)); assert.equal(kind(id), k); };
  assert.equal((await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }] })).status, 204);
  await s.call('GET', '/me'); assert.equal((await s.call('POST', '/my/menu')).data.kind ?? null, null); assert.equal(Object.keys(L.menus).length, 0);      // 開發者還沒做好之前，別人打開不會做
  assert.equal((await o.call('PUT', '/members/U-m1', { role: 'staff', stores: ['S0'], edit: false })).status, 204);
  L.flaky = 5;
  assert.deepEqual((await o.call('POST', '/my/menu')).data, { ok: true, made: true, kind: 'book' });
  assert.deepEqual(Object.values(L.menus).map(m => [m.img, m.size.height]), [1416, 1416, 1416, 1686, 1686, 1686, 1686].map(h => ['JFIF', h]));
  assert.equal(L.menus[L.all].name.split(' ')[1], 'zone'); assert.equal(L.menus[L.alias['claw-book']].name.split(' ')[1], 'book-tab'); assert.equal(L.menus[L.alias['claw-staff']].name.split(' ')[1], 'staff-tab'); assert.equal(kind('U-m1'), 'staff');
  // 每張圖的按鈕要剛好鋪滿、不重疊；店長的選單沒有地圖
  for (const m of Object.values(L.menus)) { assert.equal(m.areas.reduce((s, { bounds: b }) => s + b.width * b.height, 0), 2500 * m.size.height - (m.name.includes('-tab') ? 1250 * 270 : 0)); if (m.name.includes('staff')) assert.ok(!JSON.stringify(m.areas).includes('go=map')); }
  assert.equal((await o.call('POST', '/my/menu')).data.made, false); assert.equal(Object.keys(L.menus).length, 7);
  assert.equal((await o.call('PUT', '/members/U-m3', { role: 'admin', stores: [], edit: true })).status, 204); await until('U-m3', 'book');      // 管理員的選單跟開發者一樣
  // 店長綁定成台主 → 有頁籤；取消店長 → 回到台主專區
  const inv = async name => (await o.call('POST', '/tenants/invite', { name })).data.token; await o.call('PUT', '/tenants/add', { name: '小店', rent: 1 });
  await s.call('POST', '/my/bind', { token: await inv('小店') }); await until('U-m1', 'staff-tab');
  assert.equal((await o.call('PUT', '/tenants/unlink', { name: '小店', id: 'U-m1' })).status, 200); await until('U-m1', 'staff');
  assert.equal((await o.call('PUT', '/members/U-m1', { role: 'blocked', stores: [], edit: false })).status, 204); await until('U-m1', null);
  // 只是台主的看預設那張；開發者自己也是台主就有頁籤
  await z.call('POST', '/my/ask', {}); await o.call('POST', '/tenants/match', { id: 'U-m2', name: '小店' }); assert.equal((await z.call('POST', '/my/menu')).data.kind, 'zone'); assert.equal(kind('U-m2'), null);
  await o.call('POST', '/my/bind', { token: await inv('小店') }); await until('U-menu', 'book-tab');
  L.strangers.push('U-menu'); assert.match((await o.call('POST', '/my/menu')).data.why, /好友/); L.strangers.pop();
});

test('每台的狀況：自己的台能報修放照片，別人只看得到回補圖，場主收到通知、按修好', async () => {
  const L = t.line, o = await t.login('U-care', '場主'), a = await t.login('U-ca', '甲'), b = await t.login('U-cb', '乙'), x = await t.login('U-cx', '外人'), at = (id, p) => ({ id, x: p, y: 20, r: 0 });
  assert.equal((await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }] })).status, 204);
  await o.call('PUT', '/floor/S0/layout', { items: [at('F1', 30), at('F2', 80)] });
  for (const [u, name, id] of [[a, '甲甲', 'F1'], [b, '乙乙', 'F2']]) { await o.call('PUT', '/tenants/add', { name, rent: 1000 }); await o.call('PUT', '/tenants/assign', { name, rent: 1000, on: { S0: [id] }, off: {} }); await u.call('POST', '/my/bind', { token: (await o.call('POST', '/tenants/invite', { name })).data.token }); }
  const jpg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(140, n)]), up = (u, id, kind, n) => u.call('POST', `/my/care/S0/${id}/photo?kind=${kind}`, Buffer.concat([jpg(n), jpg(n + 1)]), { 'X-Thumb-Size': '144' }), fx1 = (u, id, d) => u.call('POST', `/my/care/S0/${id}/fix`, Buffer.concat([jpg(5), jpg(6)]), { 'X-Thumb-Size': '144', 'X-Fix': encodeURIComponent(JSON.stringify(d)) }), of = async (u, id) => (await u.call('GET', '/my/home')).data.shops[0].map.items.find(q => q.id === id), pic = (u, id, s = '') => u.call('GET', `/my/care/photo/${id}${s}`);
  assert.equal((await up(a, 'F1', 'fill', 1)).status, 204); assert.equal((await up(a, 'F1', 'face', 3)).status, 204);
  for (const r of [await up(b, 'F1', 'fill', 1), await up(x, 'F1', 'fill', 1), await b.call('POST', '/my/care/S0/F1/fix', { why: '吃錢' })]) assert.equal(r.status, 403);
  assert.equal((await up(a, 'F1', 'other', 1)).status, 400); assert.equal((await a.call('POST', '/my/care/S0/F1/photo?kind=fill', Buffer.alloc(290), { 'X-Thumb-Size': '144' })).status, 400);
  const me = await of(a, 'F1'), him = await of(b, 'F1'); assert.equal(me.fill.length, 1); assert.ok(me.face); assert.equal(him.fill[0].id, me.fill[0].id); assert.equal(him.face, undefined); assert.equal(him.n, '甲'); assert.ok(!JSON.stringify(him).includes('U-ca'));
  assert.equal((await pic(b, me.fill[0].id, '?s=1')).status, 200); assert.equal((await pic(b, me.face.id)).status, 404); assert.equal((await pic(o, me.face.id)).status, 200); assert.equal((await pic(x, me.fill[0].id)).status, 404);
  // 報修：場主收到一則，改內容不再傳；別人只知道在修
  const n = L.pushed.length; assert.equal((await fx1(a, 'F1', { why: '' })).status, 400); assert.equal((await a.call('POST', '/my/care/S0/F1/fix', { why: '吃錢' })).status, 400);      // 沒有維修圖不能報修
  for (const note of ['爪子鬆了', '真的鬆了']) assert.equal((await fx1(a, 'F1', { why: '夾子壞了', note })).status, 204);
  for (let i = 0; i < 40 && L.pushed.length === n; i++) await new Promise(r => setTimeout(r, 50)); assert.equal(L.pushed.length, n + 1); assert.equal(L.pushed[n].to, 'U-care'); assert.equal(L.pushed[n].messages[0].altText, '報修：四維店 1 號 夾子壞了'); const key = /\?fix=S0\.F1\.([0-9a-f-]{36})/.exec(JSON.stringify(L.pushed[n]))[1];
  // 圖卡轉給別人：不用登入，只有那一台和回補圖；場主自己點的去地圖
  { const g = p => fetch(`${t.base}/api/fix/${key}${p ?? ''}`), { map, ...d } = await (await g()).json(); assert.deepEqual(d, { id: 'F1', why: d.why, note: d.note, store: '四維店', no: 1, n: '甲', big: false, quad: false, fill: me.fill, pic: d.pic }); assert.ok(d.why); assert.deepEqual(map.items.filter(x => x.fix).map(x => [x.id, x.n]), [['F1', '甲']]); assert.ok(map.items.every(x => x.fix || x.n === '')); assert.equal((await g(`/photo/${d.pic}`)).status, 200); assert.equal((await g(`/photo/${me.fill[0].id}`)).status, 200); assert.equal((await g(`/photo/${me.face.id}`)).status, 404); for (const k of [key, 'S0.F1']) { const q = (await o.call('GET', `/fix/${k}`)).data; assert.deepEqual([q.why, q.owner.id, q.no, q.map.items.find(y => y.id === 'F1').fix], ['夾子壞了', 'F1', 1, true]); } assert.equal((await b.call('GET', '/fix/S0.F1')).status, 404); assert.equal((await b.call('GET', `/fix/${key}`)).data.owner, undefined); assert.equal((await fetch(`${t.base}/api/fix/${crypto.randomUUID()}`)).status, 404); }
  assert.equal((await a.call('POST', '/my/care/S0/F1/fix', Buffer.concat([jpg(5), jpg(6)]), { 'X-Thumb-Size': '144', 'X-Fix': encodeURIComponent(JSON.stringify({ why: '夾子壞了', note: '真的鬆了' })) })).status, 204); assert.equal((await of(b, 'F1')).fix, true); const fx = (await of(a, 'F1')).fix; assert.equal(fx.note, '真的鬆了'); assert.equal((await pic(b, fx.pic)).status, 404);
  assert.equal((await o.call('GET', '/tenants')).data.care.S0.F1.fix.n, '甲'); assert.equal((await b.call('POST', '/tenants/fixed', { store: 'S0', id: 'F1' })).status, 403);
  assert.equal((await o.call('POST', '/tenants/fixed', { store: 'S0', id: 'F1' })).data.care.S0.F1.fix, undefined); assert.equal((await pic(a, fx.pic)).status, 404); assert.equal((await o.call('POST', '/tenants/fixed', { store: 'S0', id: 'F1' })).status, 409);
  assert.equal((await x.call('GET', `/fix/${key}`)).status, 404);
  { const k = L.pushed.at(-1); assert.deepEqual([k.to, k.messages[0].altText], ['U-ca', '修好了：四維店 1 號 夾子壞了']); assert.match(JSON.stringify(k), /\?t=1/); }      // 修好了通知報修的人
  { const k = L.pushed.length; await fx1(a, 'F1', { why: '吃錢' }); for (let i = 0; i < 40 && L.pushed.length < k + 1; i++) await new Promise(r => setTimeout(r, 50)); assert.equal((await a.call('DELETE', '/my/care/S0/F1/fix')).status, 204); for (let i = 0; i < 40 && L.pushed.length < k + 2; i++) await new Promise(r => setTimeout(r, 50)); assert.deepEqual([L.pushed.length, L.pushed.at(-1).to, L.pushed.at(-1).messages[0].altText], [k + 2, 'U-care', '取消報修：四維店 1 號 吃錢']); }
  // 管理員看得到台主拍的照片，也能幫忙報修；圖卡還是傳給場主
  { const m = await t.login('U-cm', '阿管'); await m.call('GET', '/me'); await o.call('PUT', '/members/U-cm', { role: 'admin', stores: [], edit: true }); assert.equal((await pic(m, me.face.id)).status, 200); const k = L.pushed.length, d = await m.call('POST', '/tenants/fix/S0/F1', Buffer.concat([jpg(5), jpg(6)]), { 'X-Thumb-Size': '144', 'X-Fix': encodeURIComponent(JSON.stringify({ why: '燈不亮' })) }); assert.equal(d.data.care.S0.F1.fix.n, '管理員 阿管');
    for (let i = 0; i < 40 && L.pushed.length < k + 1; i++) await new Promise(r => setTimeout(r, 50)); assert.equal(L.pushed.at(-1).to, 'U-care'); assert.equal((await m.call('POST', '/tenants/fixed', { store: 'S0', id: 'F1' })).data.told, true); assert.equal(L.pushed.at(-1).to, 'U-ca'); }
  // 店長的地圖有最新一張回補圖；門面圖、報修圖還是看不到，沒通過的人都看不到
  { const m = await t.login('U-cs', '店長'); await m.call('GET', '/me'); assert.equal((await pic(m, me.fill[0].id)).status, 404); await o.call('PUT', '/members/U-cs', { role: 'staff', stores: ['S0'], edit: false }); const it = (await m.call('GET', '/vers')).data.shops[0].map.items.find(q => q.id === 'F1'); assert.deepEqual(it.fill, { id: me.fill[0].id, at: me.fill[0].at }); assert.equal((await pic(m, it.fill.id, '?s=1')).status, 200); assert.equal((await pic(m, me.face.id)).status, 404); }
  {      // 管理員、店長幫忙放回補圖：自己放的能刪，台主放的不能刪，換人租就看不到
    const m = await t.login('U-cs', '店長'), put = (u, id, n = 9, s = 'S0') => u.call('POST', `/vers/${s}/${id}/fill`, Buffer.concat([jpg(n), jpg(n + 1)]), { 'X-Thumb-Size': '144' }), rm = (u, id, p) => u.call('DELETE', `/vers/S0/${id}/fill/${p}`), see = async (u, id) => (await u.call('GET', '/vers')).data.shops[0].map.items.find(q => q.id === id).fill, old = (await of(a, 'F1')).fill[0].id;
    assert.equal((await rm(o, 'F1', old)).status, 403); assert.equal((await put(x, 'F1')).status, 403); assert.equal((await put(a, 'F1')).status, 403); assert.equal((await put(m, 'F9')).status, 404); assert.equal((await put(m, 'F1', 9, 'S9')).status, 400);
    assert.equal((await put(m, 'F2')).status, 200); const p = await see(m, 'F2'); assert.equal(p.mine, true); assert.equal((await see(o, 'F2')).mine, undefined); assert.equal((await pic(b, p.id)).status, 200); assert.deepEqual([(await of(b, 'F2')).fill[0].b, (await of(a, 'F2')).fill[0].b], [1, undefined]);
    assert.equal((await put(o, 'F2', 11)).status, 200); const q = await see(o, 'F2'); assert.equal((await rm(m, 'F2', q.id)).status, 403); assert.equal((await rm(o, 'F2', p.id)).status, 200); assert.equal((await rm(o, 'F2', p.id)).status, 404); assert.equal((await see(m, 'F2')).id, q.id);
    assert.equal((await o.call('GET', '/tenants')).data.care.S0.F2.fill.length, 1); assert.equal((await rm(o, 'F2', q.id)).status, 200); assert.equal(await see(o, 'F2'), undefined);
  }
  // 場主幫忙報修：圖卡傳給自己，修好了傳給租那台的人；沒人租的不傳
  { const k = L.pushed.length, rep = (u, id, d = { why: '燈不亮' }) => u.call('POST', `/tenants/fix/S0/${id}`, Buffer.concat([jpg(5), jpg(6)]), { 'X-Thumb-Size': '144', 'X-Fix': encodeURIComponent(JSON.stringify(d)) }), wait = async n => { for (let i = 0; i < 40 && L.pushed.length < n; i++) await new Promise(r => setTimeout(r, 50)); };
    assert.equal((await rep(a, 'F1')).status, 403); assert.equal((await rep(o, 'F9')).status, 404); const d = await rep(o, 'F1'); assert.equal(d.status, 200); assert.equal(d.data.care.S0.F1.fix.n, '場主'); await wait(k + 1); assert.equal(L.pushed.at(-1).to, 'U-care'); assert.equal((await of(a, 'F1')).fix.why, '燈不亮');
    assert.equal((await o.call('POST', '/tenants/fixed', { store: 'S0', id: 'F1' })).data.told, true); assert.equal(L.pushed.at(-1).to, 'U-ca');
    await o.call('PUT', '/floor/S0/layout', { items: [at('F1', 30), at('F2', 80), at('F3', 130)] }); await rep(o, 'F3'); await wait(k + 3); assert.equal((await o.call('POST', '/tenants/fixed', { store: 'S0', id: 'F3' })).data.told, null); assert.equal(L.pushed.length, k + 3); }
  // 回補圖只留最近 6 張；只能刪自己的；換人租就看不到上一個人的
  for (let i = 0; i < 7; i++) await up(a, 'F1', 'fill', 10 + i * 2); let l = (await of(a, 'F1')).fill; assert.equal(l.length, 6); assert.equal((await pic(a, me.fill[0].id)).status, 404);
  { const k = L.pushed.length; assert.equal((await b.call('POST', '/my/care/S0/F2/fix', Buffer.concat([jpg(7), jpg(8)]), { 'X-Thumb-Size': '144', 'X-Fix': encodeURIComponent(JSON.stringify({ why: '吃錢' })) })).status, 204); for (let i = 0; i < 40 && L.pushed.length === k; i++) await new Promise(r => setTimeout(r, 50)); const url = /\/share\/[0-9a-f-]{36}/.exec(JSON.stringify(L.pushed[k]))[0]; assert.equal((await x.call('GET', url)).status, 200); }      // 有照片就放在卡片上
  assert.equal((await b.call('DELETE', `/my/care/S0/F1/photo/${l[0].id}`)).status, 403); assert.equal((await a.call('DELETE', `/my/care/S0/F1/photo/${l[0].id}`)).status, 204); assert.equal((await of(a, 'F1')).fill.length, 5);
  await o.call('PUT', '/tenants/assign', { name: '甲甲', rent: 1000, on: {}, off: { S0: ['F1'] } }); await o.call('PUT', '/tenants/assign', { name: '乙乙', rent: 1000, on: { S0: ['F1'] }, off: {} }); const now = await of(b, 'F1'); assert.equal(now.fill, undefined); assert.equal(now.face, undefined);
});

test('帳怎麼算：提早幾天的租金、第一個完整月、新台主第一張帳單', async () => {
  const { extraOf, joinOf, billsOf, stateOf } = await import('../public/bill.js');
  assert.equal(extraOf(3500, 5), 580); assert.equal(extraOf(3000, 5), 500); assert.equal(extraOf(3500, 0), 0);
  assert.deepEqual(joinOf('2026-12-27', 1), { since: '2027-01', days: 5 }); assert.deepEqual(joinOf('2026-12-10', 15), { since: '2026-12', days: 5 }); assert.deepEqual(joinOf('2026-12-15', 15), { since: '2026-12', days: 0 }); assert.deepEqual(joinOf('2027-02-10', 31), { since: '2027-02', days: 18 });
  // 照場主給的那張帳單：12/27 進來、1 月開始算，租金 3,500＋5 天 580，活動費第 22 版＋預繳 23 版＝5,080
  const x = { id: 'F25', name: '奕昕', rent: 3500, since: '2027-01', from: '2026-12-27', extra: { days: 5, a: 580 } }, d = { items: [x], paid: {}, act: { 22: { F25: [{ n: '奕昕', a: 500 }] }, 23: { F25: [{ n: '奕昕', a: 500, pre: 1 }] } } };
  const [g] = billsOf('奕昕', d, '2026-12', '2026-12'); assert.deepEqual([g.m, g.from, g.owe.rent, g.owe.extra, g.owe.days, g.owe.fee], ['2027-01', '2026-12-27', 3500, 580, 5, 1000]); assert.equal(stateOf(x, d, '2026-12', '2026-12').due, 5080);
  assert.equal(stateOf(x, d, '2026-11', '2026-12').k, 'e');
  d.paid['2027-01'] = { F25: { n: '奕昕', a: 3500, e: 580, at: Date.parse('2026-12-30') } }; for (const v of [22, 23]) d.act[v].F25[0].at = Date.parse('2026-12-30T02:00:00Z');
  assert.deepEqual([stateOf(x, d, '2026-12', '2026-12').k, stateOf(x, d, '2026-12', '2026-12').got, stateOf(x, d, '2027-01', '2027-01').k, stateOf(x, d, '2027-02', '2027-02').due], ['ok', 5080, 'ok', 3500]);
});

test('還沒到收租的日子先算繳了，前 2 天才變沒繳；活動費照收，先繳也可以', async () => {
  const { billsOf, dayOf, opens, rentOf, stateOf } = await import('../public/bill.js'), x = { id: 'F1', name: '甲', rent: 3500 }, d = { items: [x], paid: {}, act: {} }, M = '2027-01', day = n => () => n, k = (t, n, m = M, y = x) => rentOf(y, d, m, M, day(n), t).k;
  assert.deepEqual(['2027-01-01', '2027-01-12', '2027-01-13', '2027-01-15', '2027-01-31'].map(t => k(t, 15)), ['ok', 'ok', 'b', 'b', 'b']); assert.equal(k('2027-01-01', 1), 'b'); assert.equal(k('2026-12-29', 1), 'ok'); assert.equal(k('2026-12-30', 1), 'b');
  assert.deepEqual(opens('2027-02', 31), { at: '2027-02-28', ask: '2027-02-26' }); assert.equal(k('2027-01-20', 15, '2026-12'), 'b'); assert.equal(k('2027-01-20', 15, '2027-02'), 'ok');
  assert.equal(k('2027-01-01', 15, M, { ...x, since: M, from: '2027-01-01' }), 'b'); assert.equal(k('2027-01-01', 15, M, { ...x, rent: 0 }), 'own'); assert.equal(rentOf(x, d, M, M, undefined, '2027-01-01').k, 'b');
  const f = dayOf([{ name: '甲', day: { S1: 3 } }], { day: { S0: 1, S1: 9 } }, 'S1'); assert.deepEqual([f('甲'), f('乙'), dayOf([], {}, 'S0')('甲')], [3, 9, 15]);
  const now = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7), far = '2099-01', e = stateOf(x, d, far, now, day(15)); assert.deepEqual([e.k, e.due, e.got, e.early.a, e.early.at], ['ok', 0, 0, 3500, '2099-01-15']); assert.deepEqual(billsOf('甲', d, far, now, undefined, day(15)), []);
  d.act = { 2: { F1: [{ n: '甲', a: 500 }] } }; { const g = stateOf(x, d, far, far, day(15)); assert.deepEqual([g.k, g.due], ['b', 500]); const [b] = billsOf('甲', d, far, far, undefined, day(15)); assert.deepEqual([b.owe.rent, b.owe.fee, b.ok], [0, 500, null]); }
  d.paid[far] = { F1: { n: '甲', a: 3500, at: 1 } }; assert.equal(stateOf(x, d, far, now, day(15)).got, 3500);
});

test('新台主進來：日期、活動費、開下一版不重複收預繳的，換人就清掉', async () => {
  const o = await t.login('U-ten', '場主2'), put = (w, d) => o.call('PUT', `/tenants/${w}`, d), day = n => new Date(Date.now() + 8 * 3600e3 + n * 864e5).toISOString().slice(0, 10), at = (id, p) => ({ id, x: p, y: 20, r: 0 });
  const st = (await o.call('GET', '/settings/machines')).data?.stores?.[0]?.id ?? 'S0'; await o.call('PUT', `/floor/${st}/layout`, { items: [...((await o.call('GET', `/floor/${st}`)).data?.items ?? []).map(({ id, x, y, r }) => ({ id, x, y, r })), at('F901', 30), at('F902', 80)] });
  await put('add', { name: '新來的', rent: 3500 }); assert.equal((await put('assign', { name: '新來的', rent: 3500, on: { [st]: ['F901'] }, off: {} })).status, 200); await put('cfg', { day: { [st]: 1 } }); await put('act', { store: st, v: '22', skip: true });
  const J = b => put('join', { name: '新來的', at: { [st]: ['F901'] }, from: day(0), acts: { [st]: ['22', '23'] }, ...b });
  for (const b of [{ from: '2020-01-01' }, { from: 'x' }, { from: '2026-02-31' }, { extra: { [st]: -1 } }, { acts: { [st]: ['a'] } }]) assert.equal((await J(b)).status, 400);
  assert.equal((await J({ name: '別人' })).status, 409); const r = await J({}); assert.equal(r.status, 200); const f = r.data.floors[st], x = f.items.find(q => q.id === 'F901'); assert.equal(x.from, day(0)); assert.deepEqual([f.act['22'].F901[0].a, f.act['23'].F901[0].pre], [500, 1]);
  assert.equal((await put('act', { store: st, v: '23' })).data.floors[st].act['23'].F901.length, 1); assert.equal((await put('paid', { name: '新來的', month: day(0).slice(0, 7), paid: true, at: { [st]: ['F901'] } })).status, 200);
  const g = (await o.call('GET', '/tenants')).data.floors[st]; assert.ok(g.paid[x.since].F901.at && g.act['22'].F901[0].at); assert.equal((await J({})).status, 409);
  await put('act', { store: st, v: '24' }); const e = (await put('drop', { name: '新來的' })).data.floors[st]; assert.equal(e.act['24']?.F901, undefined); assert.equal(e.act['22'].F901.length, 1); assert.equal(e.items.find(q => q.id === 'F901').from, undefined);
});

test('做了幾版：管理員和店長在地圖上記，看不到錢；換人租從頭算，上個月的不動', async () => {
  const o = await t.login('U-ver', '場主'), at = (id, x) => ({ id, x, y: 20, r: 0 }), v = (u, m = 'GET', p = '') => u.call(m, `/vers${p}`), cnt = (r, s, id) => r.data.shops.find(q => q.id === s)?.map.items.find(x => x.id === id).vers?.length ?? 0;
await o.call('PUT', '/settings/machines', { list: [{ id: 'A', name: '台', icon: 'x', status: 'active', store: 'S0' }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }, { id: 'S1', name: '亞東店' }] });
  for (const s of ['S0', 'S1']) await o.call('PUT', `/floor/${s}/layout`, { items: [at('F1', 30), at('F2', 80), at('F3', 130)] });
  await o.call('PUT', '/tenants/add', { name: '甲', rent: 3210 }); await o.call('PUT', '/tenants/assign', { name: '甲', rent: 3210, on: { S0: ['F1'], S1: ['F1'] }, off: {} }); await o.call('PUT', '/floor/S0/rent', { ids: ['F2'], name: '公司台', rent: 0 });
  const w = await t.login('U-verw', '等的人'), ad = await t.login('U-vera', '管理'), st = await t.login('U-vers', '店長'), ro = await t.login('U-verr', '只能看');
  for (const u of [w, ad, st, ro]) await u.call('GET', '/me'); const set = (id, d) => o.call('PUT', `/members/${id}`, d).then(r => assert.equal(r.status, 204));
  await set('U-vera', { role: 'admin', stores: [], edit: true }); await set('U-vers', { role: 'staff', stores: ['S0'], edit: true }); await set('U-verr', { role: 'staff', stores: ['S0'], edit: false });
  assert.equal((await v(w)).status, 403);
  let r = await v(ad, 'POST', '/S0/F1'); assert.equal(r.status, 200); r = await v(st, 'POST', '/S0/F1'); assert.equal(cnt(r, 'S0', 'F1'), 2); assert.deepEqual(r.data.shops.map(q => q.id), ['S0']);
  r = await v(ad); assert.equal(cnt(r, 'S0', 'F1'), 2); assert.equal(cnt(r, 'S1', 'F1'), 0); assert.deepEqual(r.data.shops[0].map.items[0].vers.map(x => x.by), ['管理', '店長']);
  assert.ok(!/3210|rent|paid|fee/.test(JSON.stringify(r.data)));      // 看不到錢
  // 店長在地圖上報修：只能報自己那間，公司台和空台也可以，已經在修的不蓋掉；回來的資料還是沒有錢
  { const p = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(140, n)]), rep = (u, s, id, d = { why: '吃錢', note: '卡幣' }) => u.call('POST', `/vers/${s}/${id}/fix`, Buffer.concat([p(1), p(2)]), { 'X-Thumb-Size': '144', 'X-Fix': encodeURIComponent(JSON.stringify(d)) }), of = (d, id) => d.data.shops[0].map.items.find(q => q.id === id).fix;
    assert.equal((await rep(w, 'S0', 'F1')).status, 403); assert.equal((await rep(st, 'S1', 'F1')).status, 403); assert.equal((await rep(st, 'S0', 'F9')).status, 404); assert.equal((await rep(st, 'S0', 'F1', { why: '' })).status, 400);
    const d = await rep(st, 'S0', 'F1'); assert.equal(d.status, 200); assert.deepEqual([of(d, 'F1').why, of(d, 'F1').note, Object.keys(of(d, 'F1')).length], ['吃錢', '卡幣', 3]); assert.ok(!/3210|rent|paid|fee/.test(JSON.stringify(d.data)));
    assert.equal((await rep(st, 'S0', 'F1')).status, 409); for (const id of ['F2', 'F3']) assert.equal((await rep(ro, 'S0', id)).status, 200, id);
    assert.equal((await o.call('GET', '/tenants')).data.care.S0.F1.fix.n, '店長 店長'); for (const q of ['/tenants', '/floor/S0']) assert.equal((await st.call('GET', q)).status, 403);
    for (const id of ['F1', 'F2', 'F3']) assert.equal((await ad.call('POST', '/tenants/fixed', { store: 'S0', id })).status, 200); }
  for (const [u, p, k] of [[st, '/S1/F1', 403], [ro, '/S0/F1', 403], [ad, '/S0/F2', 409], [ad, '/S0/F3', 409], [ad, '/S0/F9', 404], [ad, '/S9/F1', 400]]) assert.equal((await v(u, 'POST', p)).status, k, p);
  assert.equal((await v(ro)).data.edit, false);
  assert.equal((await o.call('PUT', '/tenants/edit', { name: '甲', to: '甲甲', rent: 3210 })).status, 200); assert.equal(cnt(await v(ad), 'S0', 'F1'), 2);      // 改名字，次數還在
  r = await v(ad, 'DELETE', '/S0/F1'); assert.equal(cnt(r, 'S0', 'F1'), 1); await v(ad, 'DELETE', '/S0/F1'); assert.equal((await v(ad, 'DELETE', '/S0/F1')).status, 409);
  await v(ad, 'POST', '/S0/F1'); await o.call('PUT', '/floor/S0/rent', { ids: ['F1'], name: '乙', rent: 100 }); assert.equal(cnt(await v(ad), 'S0', 'F1'), 0);
});

test('換幣：先不傳 LINE，那間店的店長和管理員看得到，兩邊都能回，別人看不到也不能動', async () => {
  const L = t.line, o = await t.login('U-swap', '場主'), a = await t.login('U-sa', '甲'), b = await t.login('U-sb', '乙'), s0 = await t.login('U-ss', '店長四維'), s1 = await t.login('U-st', '店長亞東'), at = (id, x) => ({ id, x, y: 20, r: 0 });
  await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '板橋四維店' }, stores: [{ id: 'S0', name: '板橋四維店' }, { id: 'S1', name: '板橋亞東店' }] });
  for (const s of ['S0', 'S1']) await o.call('PUT', `/floor/${s}/layout`, { items: [at('F1', 30), at('F2', 80)] });
  for (const [u, name, id] of [[a, '甲甲', 'F1'], [b, '乙乙', 'F2']]) { await o.call('PUT', '/tenants/add', { name, rent: 4321 }); await o.call('PUT', '/tenants/assign', { name, rent: 4321, on: { S0: [id] }, off: {} }); await u.call('POST', '/my/bind', { token: (await o.call('POST', '/tenants/invite', { name })).data.token }); }
  const since = () => L.pushed.length, got = n => L.pushed.slice(n).map(p => [p.to, p.messages[0].altText]), q = { a: 5000, note: '晚上方便' }, mine = async u => (await u.call('GET', '/my/home')).data.swaps;
  const n = since(); assert.deepEqual((await a.call('POST', '/my/swap/S0', q)).data, { told: 0, who: [] });
  await a.call('DELETE', `/my/swap/S0/${(await mine(a)).S0.id}`);
  for (const [u, id, st] of [[s0, 'U-ss', 'S0'], [s1, 'U-st', 'S1']]) { await u.call('GET', '/me'); assert.equal((await o.call('PUT', `/members/${id}`, { role: 'staff', stores: [st], edit: false })).status, 204); }
  for (const [d, k] of [[{ ...q, a: 50 }, 400], [{ ...q, a: 1.5 }, 400], [{ ...q, kind: 'coin' }, 400]]) assert.equal((await a.call('POST', '/my/swap/S0', d)).status, k);
  assert.equal((await a.call('POST', '/my/swap/S1', q)).status, 403); assert.equal((await s0.call('POST', '/my/swap/S0', q)).status, 403);
  assert.equal((await a.call('POST', '/my/swap/S0', q)).status, 201);
  assert.equal((await a.call('POST', '/my/swap/S0', q)).status, 409);      // 一次一筆
  assert.deepEqual(await mine(b), {}); assert.equal((await s1.call('GET', '/swaps')).data.swaps.length, 0); assert.equal((await a.call('GET', '/swaps')).status, 403);
  const l = (await s0.call('GET', '/swaps')).data.swaps, id = l[0].id; assert.deepEqual([l.length, l[0].n, l[0].a, l[0].where, l[0].nos, l[1].end], [2, '甲', 5000, '四維店', [1], 'cancel']); assert.ok(!/U-s|4321/.test(JSON.stringify(l)));
  assert.equal((await s1.call('POST', `/swaps/S0/${id}/say`, { t: 'x' })).status, 403); assert.equal((await b.call('POST', `/my/swap/S0/${id}/say`, { t: 'x' })).status, 404); assert.equal((await b.call('DELETE', `/my/swap/S0/${id}`)).status, 404);
  assert.equal((await s0.call('POST', `/swaps/S0/${id}/say`, { t: '好，現在可以' })).data.told, false);
  assert.deepEqual((await a.call('POST', `/my/swap/S0/${id}/say`, { t: '我在店裡' })).data, { told: 0 });
  assert.deepEqual((await mine(a)).S0.says.map(x => [x.n, !!x.me, x.t]), [['店長四維', false, '好，現在可以'], ['甲', true, '我在店裡']]);
  assert.equal((await s0.call('POST', `/swaps/S0/${id}/done`)).data.swaps[0].end, 'done'); assert.equal((await a.call('POST', `/my/swap/S0/${id}/say`, { t: 'x' })).status, 409);
  assert.equal((await o.call('PUT', '/members/U-st', { role: 'admin', stores: [], edit: false })).status, 204); assert.equal((await s1.call('GET', '/swaps')).data.swaps.length, 2);      // 管理員每間都看得到
  assert.deepEqual(got(n).filter(x => x[1].startsWith('換幣') || x[1].startsWith('不用換')), []);      // 一則 LINE 都沒傳
  assert.equal((await s0.call('GET', '/vers')).status, 200); assert.equal((await o.call('GET', '/tenants')).status, 200);
});

test('兌幣機：點鈔票、補幣，算得出剩多少和一天換多少；店長只能記自己的店', async () => {
  // 算法：35000 開始，隔 2 天拿出 6000 補 6000，再隔 1 天拿出 3000 補 1000 → 剩 33000，3 天換 9000，一天 3000
  { const { coinView } = await import('../public/coin-calc.js'), D = 86_400_000, now = Date.UTC(2026, 11, 31, 4), e = (d, x) => ({ at: now - d * D, ...x }), v = coinView([e(3, { t: 'set', a: 35000 }), e(1, { t: 'day', out: 6000, in: 6000 }), e(0, { t: 'day', out: 3000, in: 1000 })], now);
    assert.deepEqual([v.left, v.avg, v.days, v.last, v.today, v.month], [33000, 3000, 3, 11, true, 9000]); assert.deepEqual(v.bars.slice(-3).map(b => b.out), [null, 6000, 3000]); assert.equal(v.bars.at(-1).d, '12-31');
    assert.deepEqual(coinView([e(1, { t: 'set', a: 100 }), e(0, { t: 'set', a: 80 })], now).log[0].diff, -20); assert.equal(coinView([], now).left, null); }
  const o = await t.login('U-coin', '場主'), s = await t.login('U-c1', '店長'), ro = await t.login('U-c2', '只能看'), x = await t.login('U-c3', '外人'), at = (id, p) => ({ id, x: p, y: 20, r: 0 });
  await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }, { id: 'S1', name: '亞東店' }] });
  assert.equal((await o.call('PUT', '/floor/S0/layout', { items: [at('F1', 30), at('C2', 80), at('C1', 130)] })).status, 200);
  for (const u of [s, ro, x]) await u.call('GET', '/me'); for (const [id, edit] of [['U-c1', true], ['U-c2', false]]) assert.equal((await o.call('PUT', `/members/${id}`, { role: 'staff', stores: ['S0'], edit })).status, 204);
  const add = (u, d, p = 'S0/C1') => u.call('POST', `/coins/${p}`, d), m = r => r.data.shops[0].ms[0];
  assert.equal((await x.call('GET', '/coins')).status, 403); assert.deepEqual((await o.call('GET', '/coins')).data.shops.map(q => q.ms.map(k => k.id + k.n)), [['C1兌幣機 1', 'C2兌幣機 2'], ['C1兌幣機']]);
  assert.equal((await add(o, { t: 'day', out: 1, in: 1 })).status, 409); assert.equal(m(await add(o, { t: 'set', a: 35000 })).left, 35000);
  const r = await add(s, { t: 'day', out: 5000, in: 3000 }); assert.deepEqual([m(r).left, m(r).today, m(r).month, m(r).log[0].by, m(r).log[1].by, m(r).log[1].mine], [33000, true, 5000, '店長', '場主', false]);
  for (const [u, d, p, k] of [[s, { t: 'day', out: 1, in: 1 }, 'S1/C1', 403], [ro, { t: 'day', out: 1, in: 1 }, 'S0/C1', 403], [s, { t: 'day', out: 0, in: 0 }, 'S0/C1', 400], [s, { t: 'day', out: -1, in: 0 }, 'S0/C1', 400], [s, { t: 'day', out: 99999, in: 0 }, 'S0/C1', 409], [s, { t: 'set', a: 1.5 }, 'S0/C1', 400], [s, { t: 'set', a: 5 }, 'S0/C9', 404]]) assert.equal((await add(u, d, p)).status, k);
  const [mine, first] = m(r).log; assert.equal((await s.call('DELETE', `/coins/S0/C1/${first.id}`)).status, 403); assert.equal((await o.call('DELETE', `/coins/S0/C1/${first.id}`)).status, 409);
  assert.equal(m(await s.call('DELETE', `/coins/S0/C1/${mine.id}`)).left, 35000); assert.equal((await ro.call('GET', '/coins')).data.edit, false); assert.equal((await o.call('GET', '/records')).data.length, 0);      // 不會變成收入支出
});

test('損益：房租、水電、買貨、公版費分店記，台租收了多少一起給；店長看不到', async () => {
  const o = await t.login('U-cost', '場主'), s = await t.login('U-cost1', '店長'), ad = await t.login('U-cost2', '管理'), x = await t.login('U-cost3', '外人'), at = (id, p) => ({ id, x: p, y: 20, r: 0 }), now = new Date(Date.now() + 288e5).toISOString().slice(0, 7), day = `${now}-01`;
  await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }, { id: 'S1', name: '亞東店' }, { id: 'S2', name: '華興店' }] });
  await o.call('PUT', '/floor/S0/layout', { items: [at('F1', 30), at('F2', 80), at('F3', 130)] }); await o.call('PUT', '/floor/S0/rent', { ids: ['F1', 'F2'], name: '甲', rent: 3500 }); await o.call('PUT', '/floor/S0/rent', { ids: ['F3'], name: '公司台', rent: 0 }); await o.call('PUT', '/floor/S0/paid', { ids: ['F1'], month: now, paid: true });
  for (const u of [s, ad, x]) await u.call('GET', '/me'); await o.call('PUT', '/members/U-cost1', { role: 'staff', stores: ['S0'], edit: true }); await o.call('PUT', '/members/U-cost2', { role: 'admin', stores: [], edit: true });
  await o.call('PUT', '/tenants/cfg', { day: { S0: 1 } });      // 1 號開始算，這個月一定要收
  const add = (u, d) => u.call('POST', '/costs', { stores: ['S0'], k: 'rent', a: 30000, d: day, ...d });
  for (const u of [s, x]) { assert.equal((await u.call('GET', '/costs')).status, 403); assert.equal((await add(u, {})).status, 403); }
  const r = (await add(o, { n: '一月 <b>' })).data; assert.deepEqual([r.m, r.months.length, r.months.at(-1), r.list.length, r.list[0].a, r.list[0].s, r.list[0].n], [now, 6, now, 1, 30000, 'S0', '一月 ＜b＞']);
  assert.deepEqual([r.shops[0].got[now], r.shops[0].due, r.shops[0].own, r.shops[1].got[now]], [{ rent: 3500, act: 0 }, 3500, 1, { rent: 0, act: 0 }]);
  const gg = await add(ad, { stores: ['S0', 'S1', 'S2'], k: 'goods', a: 1000 }); assert.equal(gg.status, 200, JSON.stringify(gg.data)); const g = gg.data.list.filter(e => e.k === 'goods'); assert.deepEqual(['S0', 'S1', 'S2'].map(q => g.find(e => e.s === q).a), [334, 333, 333]); assert.equal(g[0].by, '管理');      // 平分的零頭放第一間
  for (const d of [{ stores: [] }, { stores: ['S9'] }, { stores: ['S0', 'S0'] }, { k: 'x' }, { k: 'constructor' }, { a: 0 }, { a: 1.5 }, { a: -5 }, { d: '2026-02-31' }, { n: 'x'.repeat(61) }]) assert.equal((await add(o, d)).status, 400);
  assert.equal((await ad.call('DELETE', `/costs/${now.slice(0, 4)}/${g[0].id}`)).data.list.length, 3); assert.equal((await o.call('DELETE', `/costs/${now.slice(0, 4)}/${g[0].id}`)).status, 404);
  // 開新的一版：公司台不算版費，也不會自己記；租金 0 的台主照收；以前自動記的也不再算
  const act = (v, more) => o.call('PUT', '/tenants/act', { store: 'S0', v, ...more }), pub = async () => (await o.call('GET', '/costs')).data.list.filter(e => e.k === 'pub');
  await o.call('PUT', '/floor/S0/layout', { items: [at('F1', 30), at('F2', 80), at('F3', 130), at('F4', 180), at('F5', 230)] }); await o.call('PUT', '/floor/S0/rent', { ids: ['F4'], name: '零元', rent: 0 });
  await act('20', { skip: true }); assert.equal((await act('21')).status, 200); const f21 = (await act('22')).data.floors.S0; assert.deepEqual(Object.keys(f21.act['21']).sort(), ['F1', 'F2', 'F4']); assert.equal(f21.act['21'].F4[0].a, 500); assert.deepEqual(await pub(), []);
  assert.equal((await o.call('DELETE', `/costs/${now.slice(0, 4)}/v-S0-22`)).status, 404); await o.call('PUT', '/floor/S0/rent', { ids: ['F4'], name: '', rent: 0 });
  // 換新的一張中獎板：活動費一起開新的一版；版數不對就兩邊都不動
  const gs = [{ a: 1, b: 50, p: '禮券', v: 200 }], nb = (u, id, v) => u.call('PUT', '/boards/S0/new', { id, name: '403刮', groups: gs, act: { v } }), vers = async () => (await o.call('GET', '/tenants')).data.cfg.vers.S0.map(q => q.v);
  const b1 = await nb(o, null, '23'); assert.equal(b1.status, 200, JSON.stringify(b1.data)); assert.equal(b1.data.cur.name, '403刮'); assert.deepEqual((await vers()).slice(-1), ['23']); assert.deepEqual(await pub(), []);
  assert.equal((await o.call('GET', '/costs')).data.shops[0].due, 6500);      // 甲兩台：第 21、22、23 版各 1,000 ＝ 3,000，加一台還沒繳的台租 3,500
  for (const [u, id, v, st] of [[o, b1.data.cur.id, '23', 409], [o, 'old', '24', 409], [o, b1.data.cur.id, 'x', 400], [s, b1.data.cur.id, '24', 403]]) assert.equal((await nb(u, id, v)).status, st); assert.deepEqual([(await o.call('GET', '/boards/S0')).data.cur.id, (await vers()).at(-1)], [b1.data.cur.id, '23']);
  { const q = () => o.call('GET', '/boards/S0'), c = (await q()).data.cur, ed = (ver, id = c.id) => o.call('PUT', '/boards/S0/edit', { id, name: '403刮', groups: gs, ver }); assert.equal(c.ver, '23');      // 板上記著第幾版
    assert.equal((await ed('x')).status, 400); assert.equal((await ed('25')).data.cur.ver, '25'); await ed(''); assert.deepEqual([(await q()).data.cur.ver, (await q()).data.ver], [undefined, '23']); assert.equal((await ed('23')).data.cur.ver, '23'); }
  assert.equal((await s.call('GET', '/records')).data.length, 0);      // 不會跑到店長看得到的紀錄裡
});

test('回報繳費：帳單有帳號可以複製，台主回後五碼或截圖，場主按收到了才算繳了', async () => {
  const L = t.line, o = await t.login('U-pay', '場主'), a = await t.login('U-pa', '甲'), b = await t.login('U-pb', '乙'), s = await t.login('U-ps', '店長'), ad = await t.login('U-pm', '管理'), at = (id, x) => ({ id, x, y: 20, r: 0 }), mm = new Date(Date.now() + 288e5).toISOString().slice(0, 7);
  await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }, { id: 'S1', name: '亞東店' }] });
  for (const q of ['S0', 'S1']) await o.call('PUT', `/floor/${q}/layout`, { items: [at('F1', 30), at('F2', 80)] });
  for (const [u, name, on] of [[a, '甲甲', { S0: ['F1'], S1: ['F1'] }], [b, '乙乙', { S0: ['F2'] }]]) { await o.call('PUT', '/tenants/add', { name, rent: 3500 }); await o.call('PUT', '/tenants/assign', { name, rent: 3500, on, off: {} }); await u.call('POST', '/my/bind', { token: (await o.call('POST', '/tenants/invite', { name })).data.token }); }
  for (const u of [s, ad]) await u.call('GET', '/me'); await o.call('PUT', '/members/U-ps', { role: 'staff', stores: ['S0'], edit: true }); await o.call('PUT', '/members/U-pm', { role: 'admin', stores: [], edit: true });
  await o.call('PUT', '/tenants/cfg', { day: { S0: 1, S1: 1 } });
  // 帳號：只能是數字；一間店一個；店長不能改；帳單有複製和回報，沒寫帳號的店就沒有複製
  const cfg = (u, bank) => u.call('PUT', '/tenants/cfg', { bank }), acc = { b: '測試銀行 000', a: '0000-1111-2222', h: '測試' };
  for (const x of [{ ...acc, a: 'abc12345' }, { ...acc, a: '12' }, { a: '123456' }, null]) assert.equal((await cfg(o, { S0: x })).status, 400); assert.equal((await cfg(o, { S9: acc })).status, 400); assert.equal((await cfg(s, { S0: acc })).status, 403); assert.equal((await cfg(o, { S0: acc })).status, 200);
  const bill = store => o.call('POST', '/tenants/send', { name: '甲甲', store, month: mm, url: `/api/share/${crypto.randomUUID()}`, w: 1080, h: 1400, alt: '帳單' }), btn = () => L.pushed.at(-1).messages[0].contents.footer.contents.map(x => x.action);
  await bill('S0'); assert.deepEqual(btn().map(x => x.type), ['clipboard', 'uri', 'uri']); assert.equal(btn()[0].clipboardText, '000011112222'); assert.match(btn()[1].uri, /\?t=5&b=S0$/); assert.equal(L.pushed.at(-1).messages[0].contents.size, 'mega'); await bill('S1'); assert.deepEqual(btn().map(x => x.type), ['uri', 'uri']);
  const home = async u => (await u.call('GET', '/my/home')).data; assert.deepEqual((await home(a)).bank, { S0: acc });
  const jpg = n => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(140, n)]), say = (u, d, shot) => u.call('POST', '/my/pay', shot ? Buffer.concat([jpg(1), jpg(2)]) : undefined, { 'X-Pay': encodeURIComponent(JSON.stringify(d)), ...(shot && { 'X-Thumb-Size': '144' }) }), S0 = { s: 'S0', m: mm }, S1 = { s: 'S1', m: mm };
  for (const [u, d, k] of [[a, { list: [S0] }, 400], [a, { list: [S0], five: '1234' }, 400], [a, { list: [], five: '12345' }, 400], [a, { list: [{ s: 'S0', m: 'x' }], five: '12345' }, 400], [b, { list: [S1], five: '12345' }, 409], [s, { list: [S0], five: '12345' }, 403]]) assert.equal((await say(u, d)).status, k);
  const n = L.pushed.length; assert.equal((await say(a, { list: [S0, S1], five: '12345' })).status, 204); assert.equal((await say(a, { list: [S0], five: '54321' }, true)).status, 204); assert.equal(L.pushed.length, n);      // 同一筆再回報就換成新的；不傳 LINE
  const list = async u => (await u.call('GET', '/tenants')).data.pays, l = await list(ad); assert.deepEqual(l.map(x => [x.store, x.name, x.a, x.five, !!x.pic]), [['S1', '甲甲', 3500, '12345', false], ['S0', '甲甲', 3500, '54321', true]]); assert.equal((await s.call('GET', '/tenants')).status, 403);
  // 截圖只有自己和場主、管理員看得到；別的台主看不到回報
  const r0 = l[1], pic = u => u.call('GET', `/my/care/photo/${r0.pic}`).then(r => r.status); assert.deepEqual([await pic(a), await pic(o), await pic(ad), await pic(b), await pic(s)], [200, 200, 200, 404, 404]); assert.equal((await home(a)).pays.S0[mm].five, '54321'); assert.deepEqual((await home(b)).pays.S0, {}); assert.ok(!/54321/.test(JSON.stringify((await s.call('GET', '/vers')).data)));
  const ans = (u, r, ok) => u.call('POST', `/tenants/pay/${r.store}/${r.id}`, { ok }); assert.equal((await ans(s, r0, true)).status, 403);
  const no = await ans(ad, l[0], false); assert.equal(no.status, 200); assert.equal((await home(a)).pays.S1[mm].end, 'no'); assert.ok(no.data.pays.every(x => x.store !== 'S1'));
  const yes = await ans(ad, r0, true); assert.deepEqual(yes.data.checked.map(x => [x.store, x.end, x.five, x.who]), [['S0', 'ok', '54321', '管理'], ['S1', 'no', '12345', '管理']]); assert.deepEqual([yes.data.pays.length, yes.data.floors.S0.paid[mm].F1.by, yes.data.floors.S1.paid[mm]?.F1], [0, '管理', undefined]); assert.equal((await ans(ad, r0, true)).status, 409); assert.ok(!(await home(a)).months[0].list.find(q => q.sid === 'S0').owe);
  // 自己一項一項按繳了，回報也結束；金額變了就不能一鍵收
  await say(b, { list: [S0], five: '11111' }); await o.call('PUT', '/tenants/act', { store: 'S0', v: '20' }); assert.equal((await ans(o, (await list(o))[0], true)).status, 409);
  await o.call('PUT', '/floor/S0/paid', { ids: ['F2'], month: mm, paid: true, what: 'all' }); await o.call('PUT', '/tenants/act', { store: 'S0', v: '21' }); assert.deepEqual(await list(o), []);
  // 活動費帳單：只回報活動費，收到了只有活動費變成繳了，台租還是沒繳
  const A = { s: 'S1', m: mm, w: 'act' }, o1 = async () => (await home(a)).months[0].list.find(q => q.sid === 'S1').owe; assert.equal((await say(a, { list: [A], five: '22222' })).status, 409); await o.call('PUT', '/tenants/act', { store: 'S1', v: '7' });
  assert.equal((await say(a, { list: [{ ...A, w: 'x' }], five: '22222' })).status, 400); assert.equal((await say(a, { list: [A], five: '22222' })).status, 204); assert.equal((await home(a)).pays.S1[`${mm}|act`].five, '22222'); const la = (await list(o)).filter(x => x.w); assert.deepEqual(la.map(x => [x.store, x.a, x.due, x.five]), [['S1', 500, 500, '22222']]);
  await o.call('PUT', '/tenants/act', { store: 'S1', v: '8' }); assert.equal((await ans(o, la[0], true)).status, 409); assert.equal((await say(a, { list: [A], five: '33333' })).status, 204); const lb = (await list(o)).filter(x => x.w); assert.deepEqual(lb.map(x => [x.a, x.five]), [[1000, '33333']]);
  assert.equal((await ans(o, lb[0], true)).status, 200); const left = await o1(); assert.deepEqual([left.rent, left.fee], [3500, 0]); assert.deepEqual((await list(o)).filter(x => x.w), []);
  // 管理員看某個台主的畫面
  assert.equal((await ad.call('GET', '/my/home', undefined, { 'X-View-Tenant': encodeURIComponent('甲甲') })).data.name, '甲甲'); assert.notEqual((await s.call('GET', '/my/home', undefined, { 'X-View-Tenant': encodeURIComponent('甲甲') })).data.name, '甲甲');
});

test('摸彩券：印過的號碼不能再印，沒印到的可以放掉；沒有登入憑鑰匙，只碰得到號碼', async () => {
  const o = await t.login('U-raffle', '場主'), s = await t.login('U-raf1', '店長'), ad = await t.login('U-raf2', '管理'), key = (await o.call('GET', '/raffle-key')).data.key, p = `/raffle/${key}`;
  await o.call('PUT', '/settings/machines', { list: [{ id: 'M1', name: '1', icon: '🎰', status: 'active', store: 'S0', totalHoles: 80 }], shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }] });
  for (const u of [s, ad]) await u.call('GET', '/me'); await o.call('PUT', '/members/U-raf1', { role: 'staff', stores: ['S0'], edit: true }); await o.call('PUT', '/members/U-raf2', { role: 'admin', stores: [], edit: true });
  assert.match(key, /^[\w-]{22}$/); assert.equal((await o.call('GET', '/raffle-key')).data.key, key); assert.equal((await ad.call('GET', '/raffle-key')).data.key, key); assert.equal((await s.call('GET', '/raffle-key')).status, 403);
  const raw = async (m, path, body, h = { 'X-Requested-With': 'claw' }) => { const r = await fetch(`${t.base}/api${path}`, { method: m, headers: { ...h, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  const put = (a, b, more) => raw('POST', p, { act: '月月抽|2027-1', sets: [{ p: '', a, b }], ...more });
  assert.deepEqual((await raw('GET', p)).data, { log: [] }); assert.equal((await raw('GET', '/raffle/aaaaaaaaaaaaaaaaaaaaaa')).status, 404); assert.equal((await raw('GET', '/raffle/x')).status, 404); assert.equal((await raw('GET', '/raffle-key')).status, 401);
  const a = await put(1, 100); assert.equal(a.status, 201); assert.equal((await put(1, 100)).data.error, '0001 到 0100 已經做過 PDF 了，要重做請先按取消'); assert.equal((await put(100, 109)).status, 409); assert.equal((await put(101, 110)).status, 201);
  // 別的月份、別的開頭各算各的；每間店分開只要一間撞到就整批不行
  assert.equal((await put(1, 100, { act: '月月抽|2027-2' })).status, 201); const abc = (x, y) => put(0, 0, { sets: ['A', 'B', 'C'].map((k, i) => ({ p: k, a: i === 2 ? y : x, b: 200 })) });
  assert.equal((await abc(101, 101)).status, 201); assert.equal((await put(0, 0, { sets: [{ p: 'A', a: 1, b: 100 }, { p: 'B', a: 1, b: 101 }] })).status, 409); assert.equal((await put(0, 0, { sets: [{ p: 'A', a: 1, b: 100 }] })).status, 201);
  assert.equal((await put(1, 100, { sets: [{ p: '11601', a: 1, b: 100 }] })).status, 201); assert.equal((await put(1, 100, { sets: [{ p: '11601', a: 100, b: 109 }] })).data.error, '11601001 到 11601100 已經做過 PDF 了，要重做請先按取消');
  // 兩支手機同時按，只有一支成功
  assert.deepEqual((await Promise.all([put(501, 600), put(551, 650)])).map(r => r.status).sort(), [201, 409]);
  for (const x of [{ sets: [] }, { sets: [{ p: '', a: 5, b: 1 }] }, { sets: [{ p: '', a: -1, b: 1 }] }, { sets: [{ p: '<b>', a: 1, b: 2 }] }, { act: '' }, { sets: [{ p: 'A', a: 900, b: 901 }, { p: 'A', a: 900, b: 901 }] }]) assert.equal((await put(900, 901, x)).status, 400);
  // 按了印過了就鎖死：不能取消、不能再印；沒有的編號、別把鑰匙都不行
  const z = await put(2001, 2100), lk = await raw('POST', `${p}/${z.data.id}`); assert.equal(lk.status, 200); const at = lk.data.log.find(e => e.id === z.data.id).ok; assert.ok(at > 0); assert.equal((await raw('POST', `${p}/${z.data.id}`)).data.log.find(e => e.id === z.data.id).ok, at);
  assert.equal((await raw('DELETE', `${p}/${z.data.id}`)).data.error, '這批印過了，已經鎖住，不能取消'); assert.equal((await put(2100, 2200)).data.error, '2001 到 2100 已經印過了，不能再印'); assert.equal((await raw('POST', `${p}/nope`)).status, 404); assert.equal((await raw('POST', `/raffle/aaaaaaaaaaaaaaaaaaaaaa/${z.data.id}`)).status, 404); assert.equal((await raw('POST', `${p}/${a.data.id}`, undefined, {})).status, 403);
  const old = await put(3001, 3100, { ok: true }); assert.equal(old.status, 201); assert.equal((await raw('DELETE', `${p}/${old.data.id}`)).status, 409);
  assert.equal((await raw('POST', p, {}, {})).status, 403); assert.equal((await raw('DELETE', `${p}/${a.data.id}`)).status, 200); assert.equal((await raw('DELETE', `${p}/${a.data.id}`)).status, 404); assert.equal((await put(1, 100)).status, 201);
});

test('機台：台號只收 1 到 999，順序照存的；店長改名稱照片不會動到台號和順序', async () => {
  const o = await t.login('U-raffle', '場主'), s = await t.login('U-raf1', '店長'), M = (id, no, x) => ({ id, name: id, no, icon: '🎰', status: 'active', store: 'S0', totalHoles: 80, ...x }), put = list => o.call('PUT', '/settings/machines', { list, shop: { name: '再夾', branch: '四維店' }, stores: [{ id: 'S0', name: '四維店' }] });
  for (const no of [0, 1000, 1.5, '3', -1]) assert.equal((await put([M('M1', no)])).status, 400);
  assert.equal((await put([M('M2', 12), M('M1', 3), M('M3', null)])).status, 204); const got = async u => (await u.call('GET', '/settings/machines')).data.list.map(m => [m.id, m.no, m.name]);
  assert.deepEqual(await got(o), [['M2', 12, 'M2'], ['M1', 3, 'M1'], ['M3', null, 'M3']]);
  await o.call('PUT', '/members/U-raf1', { role: 'staff', stores: ['S0'], edit: true }); assert.equal((await s.call('PUT', '/machines/look', [{ id: 'M1', name: '捏捏樂' }])).status, 204); assert.deepEqual(await got(s), [['M2', 12, 'M2'], ['M1', 3, '捏捏樂'], ['M3', null, 'M3']]);
});

test('誰上套：店長可以記，太長或不是文字不收', async () => {
  const o = await t.login('U-raffle', '場主'), s = await t.login('U-raf1', '店長'), add = (u, who) => u.call('POST', '/records/batch', { ops: [{ op: 'add', data: { machineId: 'M1', type: 'scratch_start', amount: 0, date: '2027-01-01', timestamp: 1, prizeIds: [], who } }] });
  assert.equal((await add(s, '阿明')).status, 200); assert.equal((await add(s, 'x'.repeat(21))).status, 400); assert.equal((await add(s, 5)).status, 400);
  const pic = v => s.call('POST', '/records/batch', { ops: [{ op: 'add', data: { machineId: 'M1', type: 'scratch_start', amount: 0, date: '2027-01-01', timestamp: 1, prizeIds: [], whoPic: v } }] }).then(r => r.status);
  assert.deepEqual([await pic('https://profile.line-scdn.net/0hAb_c-1'), await pic('')], [200, 200]); for (const v of ['http://profile.line-scdn.net/a', 'https://evil.com/a.line-scdn.net/b', 'https://x.line-scdn.net.evil.com/a', 'https://profile.line-scdn.net/a" onerror="x', 5]) assert.equal(await pic(v), 400);
  const id = (await add(o, '<b>小美')).data.ids[0]; assert.equal((await s.call('POST', '/records/batch', { ops: [{ op: 'update', id, data: { who: '阿明' } }] })).status, 200);
  const l = (await o.call('GET', '/records')).data.flatMap(p => Object.values(p)); assert.deepEqual(l.filter(x => x.who).map(x => x.who), ['阿明', '阿明']);
});
