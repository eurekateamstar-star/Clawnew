import { randomUUID } from 'node:crypto';
import { hash } from './auth.js';
import { HttpError } from './firestore.js';
import { LIFF_URL } from './liff.js';
import { bot, boundTo, isFriend, shopsOf } from './tenant.js';

/* ── 換幣：台主說大約要換多少，通知那間店的店長；店長回覆，台主也能再回。只是聯絡用，不記帳 ──
   存在每間店的 care 裡的 swap：[{ id, at, by, n, p, kind, a, note, to 通知了誰, says: [{ at, by, n, me 台主說的, t }], end, endAt }] */
// 只收硬幣換鈔票；coin 留著給以前填過的顯示
export const KIND = { bill: '硬幣換鈔票', coin: '鈔票換硬幣' };
const DAY = 86_400_000, KEEP = 40, SAYS = 20, PER_DAY = 5, money = n => `$${n.toLocaleString('en-US')}`, short = s => (s || '').replace(/^.*?(?=..店$)/, '');
const text = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) : '', body = async c => { const d = await c.req.json().catch(() => null); if (!d || typeof d !== 'object') throw new HttpError(400, '資料格式不正確'); return d; };
/** 三天沒處理就當作結束，不會一直掛著 */
const live = q => !q.end && Date.now() - q.at < 3 * DAY;
/** 給畫面的，不給 LINE 編號 */
const view = q => ({ id: q.id, at: q.at, kind: q.kind, a: q.a, note: q.note, told: q.to.length, who: q.toN ?? [], says: q.says.map(({ at, n, me, t }) => ({ at, n, me, t })), ...(q.end ? { end: q.end } : live(q) ? {} : { end: 'late' }) });
export const mySwaps = (raw, id) => { const q = (raw?.swap ?? []).findLast(x => x.by === id && Date.now() - x.at < 7 * DAY); return q && view(q); };

/** 傳一張小卡。沒加好友、則數用完就回 false，不擋流程 */
async function push(c, to, { alt, head, bg, where, rows, face, name, label, uri }) {
  if (!c.var.swapLine || !c.var.bot.token || !to || await isFriend(c, to) === false) return false;
  const T = (t, o) => ({ type: 'text', text: t, wrap: true, ...o }), d = new Date(Date.now() + 8 * 3_600_000), two = n => String(n).padStart(2, '0');
  const pic = /^https:\/\//.test(face ?? '') ? [{ type: 'box', layout: 'vertical', width: '30px', height: '30px', cornerRadius: '15px', flex: 0, contents: [{ type: 'image', url: face, size: 'full', aspectMode: 'cover' }] }] : [];
  const contents = { type: 'bubble', size: 'mega', header: { type: 'box', layout: 'horizontal', backgroundColor: bg, paddingAll: '16px', alignItems: 'center', contents: [T(head, { size: 'xl', weight: 'bold', color: '#FFFFFF', flex: 1 }), T(where, { size: 'md', color: '#FFFFFF', align: 'end', flex: 0, wrap: false })] },
    body: { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', contents: [...rows.map(([t, o]) => T(t, o)), { type: 'box', layout: 'horizontal', spacing: 'md', alignItems: 'center', contents: [...pic, T(name, { size: 'sm', color: '#4A4F85', wrap: false, flex: 1 }), T(`${d.getUTCMonth() + 1}/${d.getUTCDate()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`, { size: 'sm', color: '#4A4F85', wrap: false, flex: 0 })] }] },
    footer: { type: 'box', layout: 'vertical', paddingAll: '14px', contents: [{ type: 'button', style: 'primary', color: '#1C7358', action: { type: 'uri', label, uri } }] } };
  try { const r = await bot(c, '/v2/bot/message/push', { method: 'POST', body: JSON.stringify({ to, messages: [{ type: 'flex', altText: alt, contents }] }) }); if (!r.ok) console.error('換幣通知沒傳到', r.status, (await r.text()).slice(0, 300)); return r.ok; } catch (e) { console.error('換幣通知沒傳到', e.message); return false; }
}
const sendAll = async (c, ids, card) => { const ok = await Promise.all(ids.map(id => push(c, id, card))); return ids.filter((_, i) => ok[i]); };
const big = { size: 'xxl', weight: 'bold', color: '#171A4D' }, mid = { size: 'lg', weight: 'bold', color: '#171A4D' }, sub = { size: 'md', color: '#4A4F85' };
const STAFF = `${LIFF_URL}?go=swap`, MINE = `${LIFF_URL}?t=4`;
/** 給人看的稱呼：店長 小美、管理員 阿管；其他就是場主 */
const called = (all, id) => { const m = all.find(x => x.id === id), r = { staff: '店長', admin: '管理員' }[m?.role]; return r ? `${r} ${m.name}` : '場主'; };
/** 通知誰：那間店的店長；沒有店長或都沒加好友，就找管理員，再沒有就找場主 */
async function notify(c, owner, store, card) {
  const all = await c.var.store.members(owner), staff = all.filter(m => m.role === 'staff' && m.stores?.includes(store)).map(m => m.id), admin = all.filter(m => m.role === 'admin').map(m => m.id);
  for (const ids of [staff, admin, [owner]]) { const ok = ids.length ? await sendAll(c, ids, card) : []; if (ok.length) return { to: ok, toN: ok.map(id => called(all, id)) }; }
  return { to: [], toN: [] };
}
const find = (d, id) => { const q = (d.swap ?? []).find(x => x.id === id); if (!q) throw new HttpError(404, '找不到這一筆換幣'); if (!live(q)) throw new HttpError(409, '這一筆已經結束了'); return q; };
const add = (q, s) => { if (q.says.length >= SAYS) throw new HttpError(409, '這一筆講太多了，直接打電話比較快'); q.says.push({ at: Date.now(), ...s }); };

/** 台主這邊 */
export function swapRoutes(my) {
  const mine = async c => {
    const store = c.req.param('store'), u = c.var.login, st = c.var.store, owner = (await st.tenantIndex(u.id))?.owner; if (!owner) throw new HttpError(403, '還沒綁定台主');
    const at = /^[\w-]{1,40}$/.test(store) && (await shopsOf(st, owner)).stores.find(s => s.id === store); if (!at) throw new HttpError(404, '找不到這間店');
    const { men, floors } = await st.tenants(owner, [store]), man = boundTo(men, u.id), xs = man ? (floors[store]?.items ?? []).filter(x => x.name === man.name) : []; if (!xs.length) throw new HttpError(403, '你在這間店沒有租台');
    return { owner, store, u, where: short(at.name), nos: xs.map(x => x.no ?? Number(x.id.slice(1))).sort((a, b) => a - b).join('、') };
  };
  my.post('/swap/:store', async c => {
    const m = await mine(c), d = await body(c), note = text(d.note, 100); if ((d.kind ?? 'bill') !== 'bill') throw new HttpError(400, '只有硬幣換鈔票'); if (!Number.isInteger(d.a) || d.a < 100 || d.a > 1_000_000) throw new HttpError(400, '金額請填 100 到 1,000,000');
    const q = { id: randomUUID(), at: Date.now(), by: m.u.id, n: m.u.name, p: m.u.picture, kind: 'bill', a: d.a, note, to: [], says: [] };
    await c.var.store.editCare(m.owner, m.store, x => { const l = x.swap ?? [], me = l.filter(s => s.by === m.u.id); if (me.some(live)) throw new HttpError(409, '你還有一筆在等，先等店長回覆或取消'); if (me.filter(s => Date.now() - s.at < DAY).length >= PER_DAY) throw new HttpError(429, '今天通知太多次了，直接打電話比較快'); x.swap = [...l, q].slice(-KEEP); return {}; });
    const { to, toN } = await notify(c, m.owner, m.store, { alt: `換幣：${m.where} ${m.u.name} 大約 ${money(d.a)}`, head: '要換幣', bg: '#20249A', where: m.where, rows: [[`大約 ${money(d.a)}`, big], [KIND.bill, mid], ...(note ? [[note, sub]] : [])], face: m.u.picture, name: `${m.u.name}（${m.nos} 號）`, label: '回覆他', uri: STAFF });
    if (to.length) await c.var.store.editCare(m.owner, m.store, x => { const s = x.swap?.find(y => y.id === q.id); if (s) Object.assign(s, { to, toN }); return {}; });
    return c.json({ told: to.length, who: toN }, 201);
  });
  my.post('/swap/:store/:id/say', async c => {
    const m = await mine(c), t = text((await body(c)).t, 100), id = c.req.param('id'); if (!t) throw new HttpError(400, '還沒寫字'); let q;
    await c.var.store.editCare(m.owner, m.store, x => { q = find(x, id); if (q.by !== m.u.id) throw new HttpError(404, '找不到這一筆換幣'); add(q, { by: m.u.id, n: m.u.name, me: true, t }); return {}; });
    const last = q.says.findLast(s => !s.me)?.by, card = { alt: `換幣：${m.u.name}：${t}`, head: '換幣回覆', bg: '#20249A', where: m.where, rows: [[t, mid], [`大約 ${money(q.a)}・${KIND[q.kind]}`, sub]], face: m.u.picture, name: m.u.name, label: '回覆他', uri: STAFF };      // 有人回過就只傳給他，省則數
    return c.json({ told: (await sendAll(c, last ? [last] : q.to, card)).length });
  });
  my.delete('/swap/:store/:id', async c => {
    const m = await mine(c), id = c.req.param('id'); let q;
    await c.var.store.editCare(m.owner, m.store, x => { q = find(x, id); if (q.by !== m.u.id) throw new HttpError(404, '找不到這一筆換幣'); q.end = 'cancel'; q.endAt = Date.now(); return {}; });
    const last = q.says.findLast(s => !s.me)?.by; await sendAll(c, last ? [last] : q.to, { alt: `不用換幣了：${m.where} ${m.u.name}`, head: '不用換了', bg: '#4A4F85', where: m.where, rows: [[`大約 ${money(q.a)}・${KIND[q.kind]}`, mid]], face: m.u.picture, name: m.u.name, label: '看換幣', uri: STAFF });
    return c.body(null, 204);
  });
  return my;
}

/** 店長、管理員、場主這邊 */
export function swapStaff(api, hidden) {
  const shops = async c => { const u = c.var.user; return (await shopsOf(c.var.store, u.ledger)).stores.filter(s => u.role !== 'staff' || u.stores.includes(s.id)); };
  const list = async c => {
    const u = c.var.user, l = await shops(c), ids = l.map(s => s.id), [{ men, floors }, care, all] = await Promise.all([c.var.store.tenants(u.ledger, ids), c.var.store.care(u.ledger, ids), c.var.store.members(u.ledger)]);
    return { me: hash(u.id).slice(0, 6), swaps: l.flatMap(s => (care[s.id]?.swap ?? []).filter(q => live(q) || Date.now() - (q.endAt ?? q.at) < 7 * DAY).map(q => ({ ...view(q), who: q.toN ?? q.to.map(id => called(all, id)), n: q.n, p: q.p, store: s.id, where: short(s.name), nos: (floors[s.id]?.items ?? []).filter(x => x.name && x.name === boundTo(men, q.by)?.name).map(x => x.no ?? Number(x.id.slice(1))).sort((a, b) => a - b) }))).sort((a, b) => !!a.end - !!b.end || b.at - a.at) };
  };
  const at = async c => { const s = (await shops(c)).find(x => x.id === c.req.param('store')); if (!s) throw new HttpError(403, '你不能看這間店'); return s; };
  api.get('/swaps', async c => hidden(c, await list(c)));
  api.post('/swaps/:store/:id/say', async c => {
    const s = await at(c), u = c.var.user, t = text((await body(c)).t, 100), n = u.role === 'dev' ? '場主' : u.name; if (!t) throw new HttpError(400, '還沒寫字'); let q;
    await c.var.store.editCare(u.ledger, s.id, x => { q = find(x, c.req.param('id')); add(q, { by: u.id, n, t }); return {}; });
    const told = await push(c, q.by, { alt: `換幣：${n}：${t}`, head: '換幣有回覆', bg: '#1C7358', where: short(s.name), rows: [[t, { ...big, size: 'xl' }], [`大約 ${money(q.a)}・${KIND[q.kind]}`, sub]], face: u.role === 'dev' ? null : u.picture, name: n, label: '看回覆', uri: MINE });
    return hidden(c, { ...await list(c), told });
  });
  api.post('/swaps/:store/:id/done', async c => {
    const s = await at(c); await c.var.store.editCare(c.var.user.ledger, s.id, x => { const q = find(x, c.req.param('id')); q.end = 'done'; q.endAt = Date.now(); return {}; });
    return hidden(c, await list(c));
  });
}
