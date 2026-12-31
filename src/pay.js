import { randomUUID } from 'node:crypto';
import { billsOf } from '../public/bill.js';
import { readPic } from './care.js';
import { HttpError } from './firestore.js';
import { boundTo, monthNow, shopsOf } from './tenant.js';

/* ── 台主回報繳費：匯款後五碼或轉帳截圖（LINE Pay 也可以）。場主看過按「收到了」才算繳了，回報本身不會改到帳 ──
   存在每間店 care 裡的 pay：[{ id, at, by, n, m 哪個月的帳, a 回報時欠多少, five 後五碼, w 是 act 就只有活動費（沒寫就是全部）, pic 截圖, end: ok 收到了 / no 沒收到 }] */
const KEEP = 60, DAY = 86_400_000, PER_DAY = 20, total = g => g ? g.rent + g.extra + g.fee : 0;
/** w 是 act：只算活動費，沒繳的一直掛著，所以都看這個月 */
export const dueOf = (name, d, m, w) => !d ? 0 : w === 'act' ? billsOf(name, d, monthNow(), monthNow()).reduce((t, g) => t + (g.owe?.fee || 0), 0) : billsOf(name, d, m, monthNow()).reduce((t, g) => t + total(g.owe), 0);
/** 台主自己看的：每一筆欠款最後一次回報現在怎樣。截圖只給傳的那個人 */
export function myPays(raw, man, id) {
  const ids = new Set((man.links ?? []).map(l => l.id)), out = {};
  for (const r of raw?.pay ?? []) if (ids.has(r.by)) out[r.w ? `${r.m}|${r.w}` : r.m] = { at: r.at, a: r.a, five: r.five, ...(r.pic && { shot: true, ...(r.by === id && { pic: r.pic }) }), ...(r.end && { end: r.end }) };
  return out;
}
/** 場主、管理員看的：還沒處理、而且真的還欠的 */
export const waiting = ({ men, floors }, care) => Object.entries(care).flatMap(([store, q]) => (q?.pay ?? []).filter(r => !r.end).map(r => { const name = boundTo(men, r.by)?.name, due = name ? dueOf(name, floors[store], r.m, r.w) : 0; return due ? { id: r.id, store, name, n: r.n, at: r.at, m: r.m, ...(r.w && { w: r.w }), a: r.a, due, five: r.five, pic: r.pic } : null; })).filter(Boolean).sort((a, b) => a.at - b.at);
/** 對過的：最近 45 天，收到了或沒收到 */
export const checked = ({ men }, care) => Object.entries(care).flatMap(([store, q]) => (q?.pay ?? []).filter(r => r.end && Date.now() - r.endAt < 45 * DAY).map(r => ({ id: r.id, store, n: boundTo(men, r.by)?.links.find(l => l.id === r.by)?.n ?? r.n, at: r.at, m: r.m, ...(r.w && { w: r.w }), a: r.a, five: r.five, pic: r.pic, end: r.end, endAt: r.endAt, who: r.who }))).sort((a, b) => b.endAt - a.endAt).slice(0, 120);
/** 一台一台按「繳了」把錢收齊的，回報也跟著結束，不然同一個月開新的一版又會跑出來 */
export async function settle(c, ledger, ids) {
  const [{ men, floors }, care] = await Promise.all([c.var.store.tenants(ledger, ids), c.var.store.care(ledger, ids)]), gone = (s, r) => !r.end && (n => n && !dueOf(n, floors[s], r.m, r.w))(boundTo(men, r.by)?.name);
  for (const s of ids) if (care[s]?.pay?.some(r => gone(s, r))) await c.var.store.editCare(ledger, s, d => { for (const r of d.pay ?? []) if (gone(s, r)) { r.end = 'ok'; r.endAt = Date.now(); } return {}; });
}

export function payRoutes(my) {
  my.post('/pay', async c => {
    const u = c.var.login, st = c.var.store, owner = (await st.tenantIndex(u.id))?.owner; if (!owner) throw new HttpError(403, '還沒綁定台主');
    let q = {}; try { q = JSON.parse(decodeURIComponent(c.req.header('X-Pay') ?? '')); } catch {} const five = q?.five || '', list = Array.isArray(q?.list) ? q.list : [];
    if (!list.length || list.length > 24 || !list.every(x => /^[\w-]{1,40}$/.test(x?.s) && /^\d{4}-(0[1-9]|1[0-2])$/.test(x?.m) && (x.w === undefined || x.w === 'act'))) throw new HttpError(400, '先選繳了哪一筆');
    if (typeof five !== 'string' || five && !/^\d{5}$/.test(five)) throw new HttpError(400, '後五碼要剛好 5 個數字');
    const pic = c.req.header('X-Thumb-Size') ? await readPic(c) : null; if (!five && !pic) throw new HttpError(400, '寫後五碼，或放轉帳截圖');
    const all = (await shopsOf(st, owner)).stores.map(s => s.id), ids = [...new Set(list.map(x => x.s))]; if (!ids.every(s => all.includes(s))) throw new HttpError(404, '找不到這間店');
    const { men, floors } = await st.tenants(owner, ids), man = boundTo(men, u.id); if (!man) throw new HttpError(403, '還沒綁定台主'); const mates = new Set(man.links.map(l => l.id));
    const rows = list.map(x => ({ ...x, a: dueOf(man.name, floors[x.s], x.m, x.w) })); if (rows.some(x => !x.a)) throw new HttpError(409, '有一筆已經登記繳了，重新打開再看一次');
    for (const s of ids) await st.editCare(owner, s, d => {
      const mine = rows.filter(x => x.s === s), l = d.pay ?? []; if (l.filter(r => r.by === u.id && Date.now() - r.at < DAY).length + mine.length > PER_DAY) throw new HttpError(429, '今天回報太多次了，直接跟場主說比較快');
      // 同一筆再回報一次就換成新的；一間店的幾筆共用一張截圖
      const id = pic && randomUUID(), again = r => mates.has(r.by) && !r.end && mine.some(x => x.m === r.m), next = [...l.filter(r => !again(r)), ...mine.map(x => ({ id: randomUUID(), at: Date.now(), by: u.id, n: u.name, m: x.m, ...(x.w && { w: x.w }), a: x.a, five, ...(id && { pic: id }) }))].slice(-KEEP), used = new Set(next.map(r => r.pic));
      d.pay = next; return { ...(id && { add: { ...pic, id, kind: 'pay', by: u.id } }), del: [...new Set(l.map(r => r.pic).filter(p => p && !used.has(p)))] };
    });
    return c.body(null, 204);
  });
  return my;
}
