import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './firestore.js';

/* ── 摸彩券印過哪些號碼：同一個活動、同一個開頭，印過的不能再印。
   做成 PDF 先把號碼佔住，還沒印可以取消；按了「印過了」（ok）就鎖死，不能取消。
   做券的那一頁在外面的瀏覽器開，沒有登入，所以網址帶一把猜不到的鑰匙，只能看和記號碼，碰不到帳 ── */
const KEY = /^[\w-]{22}$/, KEEP = 1500, TOP = 99_999_999, bad = m => new HttpError(400, m);
const text = (v, max) => typeof v === 'string' && v.length <= max && !/[\u0000-\u001f<>]/.test(v), int = v => Number.isInteger(v) && v >= 0 && v <= TOP;
const no = (p, n) => p + String(n).padStart(/\d{5}$/.test(p) ? 3 : 4, '0')      // 月月抽是民國年月開頭：11601001;
const open = async c => { const k = c.req.param('key'), d = KEY.test(k) && await c.var.store.raffle(k); if (!d) throw new HttpError(404, '這個連結不能用了，請從記帳系統的場地圖重新打開摸彩券'); return [k, d]; };
export const newKey = () => randomBytes(16).toString('base64url');
export async function raffleLog(c) { const [, d] = await open(c); return c.json({ log: d.log }); }
export async function rafflePrint(c) {
  const [k] = await open(c), d = await c.req.json().catch(() => null), s = d?.sets;
  if (!d || !text(d.act, 80) || !d.act || !Array.isArray(s) || !s.length || s.length > 12 || !s.every(x => x && text(x.p, 10) && int(x.a) && int(x.b) && x.a <= x.b && x.b - x.a < 6000) || new Set(s.map(x => x.p)).size !== s.length) throw bad('號碼不正確');
  const id = randomUUID(), sets = s.map(x => ({ p: x.p, a: x.a, b: x.b }));
  // 在同一次交易裡比對和寫入：兩支手機同時按，只有一支會成功
  const r = await c.var.store.editRaffle(k, l => {
    for (const x of sets) for (const e of l) if (e.act === d.act) for (const q of e.sets) if (q.p === x.p && q.a <= x.b && x.a <= q.b) throw new HttpError(409, `${no(q.p, q.a)} 到 ${no(q.p, q.b)} ${e.ok ? '已經印過了，不能再印' : '已經做過 PDF 了，要重做請先按取消'}`);
    l.push({ id, at: Date.now(), act: d.act, sets, ...(d.ok === true && { ok: Date.now() }) }); if (l.length > KEEP) l.splice(0, l.length - KEEP);
  });
  return c.json({ id, log: r.log }, 201);
}
/** 真的印出來了：鎖住 */
export async function raffleLock(c) {
  const [k] = await open(c), id = c.req.param('id');
  const r = await c.var.store.editRaffle(k, l => { const e = l.find(x => x.id === id); if (!e) throw new HttpError(404, '這筆已經取消了'); e.ok ||= Date.now(); });
  return c.json({ log: r.log });
}
/** 還沒印：取消，號碼可以再用。印過的不行 */
export async function raffleUndo(c) {
  const [k] = await open(c), id = c.req.param('id');
  const r = await c.var.store.editRaffle(k, l => { const i = l.findIndex(e => e.id === id); if (i < 0) throw new HttpError(404, '這筆已經取消了'); if (l[i].ok) throw new HttpError(409, '這批印過了，已經鎖住，不能取消'); l.splice(i, 1); });
  return c.json({ log: r.log });
}
