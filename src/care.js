import { randomUUID } from 'node:crypto';
import { hash } from './auth.js';
import { HttpError } from './firestore.js';
import { mimeOf, readBody } from './api.js';
import { LIFF_URL, bot, boundTo } from './tenant.js';

/* ── 每一台的狀況：台主報修、放圖面和回補圖。回補圖大家都看得到，圖面和報修內容只有自己和場主 ── */
const KIND = ['face', 'fill', 'fix'], KEEP = 6, HOUR = 3_600_000, ID = /^[0-9a-f-]{36}$/;
const text = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) : '';

/** 這台是不是他租的 */
async function mine(c) {
  const { store, id } = c.req.param(), u = c.var.login, st = c.var.store, idx = await st.tenantIndex(u.id);
  if (!/^[\w-]{1,40}$/.test(store) || !/^F\d{1,6}$/.test(id)) throw new HttpError(404, '找不到這台');
  if (!idx?.owner) throw new HttpError(403, '還沒綁定台主');
  const s = await st.machines(idx.owner), at = s?.stores?.find(x => x.id === store) ?? (store === 'S0' ? { name: s?.shop?.branch ?? '' } : null); if (!at) throw new HttpError(404, '找不到這間店');
  const { men, floors } = await st.tenants(idx.owner, [store]), man = boundTo(men, u.id), x = floors[store]?.items.find(q => q.id === id);
  if (!man || !x || x.name !== man.name) throw new HttpError(403, '這台不是你租的');
  return { owner: idx.owner, store, id, by: u.id, n: u.name, at, no: x.no ?? Number(id.slice(1)) };
}
async function tell(c, m, why, note) {
  if (!c.var.bot.token) return;
  const r = await bot(c, '/v2/bot/message/push', { method: 'POST', body: JSON.stringify({ to: m.owner, messages: [{ type: 'text', text: `【報修】${m.at.name || ''} ${m.no} 號台\n${m.n}：${why}${note ? `\n${note}` : ''}\n\n打開「地圖」看：${LIFF_URL}` }] }) });
  if (!r.ok) console.error('報修通知沒傳到', r.status);
}

export function careRoutes(my) {
  my.get('/care/photo/:id', async c => {
    const id = c.req.param('id'), u = c.var.login, dev = c.var.owners.includes(hash(u.id)), owner = (await c.var.store.tenantIndex(u.id))?.owner ?? (dev ? u.id : null);
    if (!ID.test(id) || !owner) throw new HttpError(404, '找不到照片');
    const d = await c.var.store.carePic(owner, id, !!c.req.query('s'));
    if (d.kind !== 'fill' && d.by !== u.id && owner !== u.id) throw new HttpError(404, '找不到照片');
    return c.body(d.data, 200, { 'Content-Type': d.mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
  });
  my.post('/care/:store/:id/photo', async c => {
    const kind = c.req.query('kind'), cut = Number(c.req.header('X-Thumb-Size')), m = await mine(c), b = await readBody(c, 900_000);
    if (!KIND.includes(kind) || !Number.isInteger(cut) || cut <= 0 || cut >= b.length) throw new HttpError(400, '照片格式不正確');
    const thumb = b.subarray(0, cut), full = b.subarray(cut), mime = mimeOf(full); if (!mime || mimeOf(thumb) !== mime) throw new HttpError(400, '照片格式不支援，請改用 JPG 或 PNG');
    const pic = { id: randomUUID(), at: Date.now(), by: m.by, n: m.n };
    await c.var.store.editCare(m.owner, m.store, d => {
      const q = d[m.id] ??= {}, del = [];
      if (kind === 'fill') { q.fill = [pic, ...q.fill ?? []]; del.push(...q.fill.splice(KEEP)); }
      else if (kind === 'face') { if (q.face) del.push(q.face); q.face = pic; }
      else { if (!q.fix) throw new HttpError(409, '這台沒有在報修'); if (q.fix.pic) del.push({ id: q.fix.pic }); q.fix.pic = pic.id; }
      return { add: { id: pic.id, mime, thumb, full, kind, by: m.by }, del: del.map(x => x.id) };
    });
    return c.body(null, 204);
  });
  my.delete('/care/:store/:id/photo/:pic', async c => {
    const m = await mine(c), pic = c.req.param('pic');
    await c.var.store.editCare(m.owner, m.store, d => {
      const q = d[m.id] ?? {}, x = [q.face, ...q.fill ?? []].find(p => p?.id === pic && p.by === m.by); if (!x) throw new HttpError(404, '這張已經刪掉了');
      if (q.face === x) delete q.face; else q.fill = q.fill.filter(p => p !== x);
      return { del: [pic] };
    });
    return c.body(null, 204);
  });
  /** 報修：同一台一小時內只通知場主一次 */
  my.post('/care/:store/:id/fix', async c => {
    const m = await mine(c), b = await c.req.json().catch(() => ({})), why = text(b?.why, 20), note = text(b?.note, 200); if (!why) throw new HttpError(400, '請選哪裡壞了');
    let ring = false;
    await c.var.store.editCare(m.owner, m.store, d => { const q = d[m.id] ??= {}; ring = !q.fix && !(Date.now() - q.rang < HOUR); if (ring) q.rang = Date.now(); q.fix = { ...q.fix, why, note, at: q.fix?.at ?? Date.now(), by: m.by, n: m.n }; return {}; });
    if (ring) c.executionCtx.waitUntil(tell(c, m, why, note).catch(e => console.error(e.message)));
    return c.body(null, 204);
  });
  my.delete('/care/:store/:id/fix', async c => { const m = await mine(c); await c.var.store.editCare(m.owner, m.store, d => fixed(d, m.id)); return c.body(null, 204); });
  return my;
}
/** 修好了（或不報了）：記下時間，照片刪掉 */
export function fixed(d, id) {
  const q = d[id]; if (!q?.fix) throw new HttpError(409, '這台已經沒有在報修了，請重新打開');
  const pic = q.fix.pic; delete q.fix; q.done = Date.now(); return { del: pic ? [pic] : [] };
}
