import { randomUUID } from 'node:crypto';
import { hash, loginOf } from './auth.js';
import { HttpError } from './firestore.js';
import { mimeOf, readBody } from './api.js';
import { LIFF_URL } from './liff.js';
import { bot, boundTo, careFor } from './tenant.js';

/* ── 每一台的狀況：台主報修、放圖面和回補圖。回補圖大家都看得到，圖面和報修內容只有自己和場主 ── */
const KIND = ['face', 'fill'], KEEP = 6, HOUR = 3_600_000, ID = /^[0-9a-f-]{36}$/;
const text = (v, n) => typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, n) : '';

/** 這台是不是他租的 */
async function mine(c) {
  const { store, id } = c.req.param(), u = c.var.login, st = c.var.store, idx = await st.tenantIndex(u.id);
  if (!/^[\w-]{1,40}$/.test(store) || !/^F\d{1,6}$/.test(id)) throw new HttpError(404, '找不到這台');
  if (!idx?.owner) throw new HttpError(403, '還沒綁定台主');
  const s = await st.machines(idx.owner), at = s?.stores?.find(x => x.id === store) ?? (store === 'S0' ? { name: s?.shop?.branch ?? '' } : null); if (!at) throw new HttpError(404, '找不到這間店');
  const { men, floors } = await st.tenants(idx.owner, [store]), man = boundTo(men, u.id), x = floors[store]?.items.find(q => q.id === id);
  if (!man || !x || x.name !== man.name) throw new HttpError(403, '這台不是你租的');
  return { owner: idx.owner, store, id, by: u.id, n: u.name, p: u.picture, at, no: x.no ?? Number(id.slice(1)) };
}
const CARD = {
  open: { img: '/fix-card.png', alt: '報修', ink: '#A81E48', bg: '#FCE1E9' },
  cancel: { img: '/fix-cancel.png', alt: '取消報修', ink: '#4A4F85', bg: '#EDF1FC' },
  done: { img: '/fix-done.png', alt: '修好了', ink: '#155C46', bg: '#DDF1E9' },
};
/** 報修的圖卡。open 報修、cancel 取消，傳給場主，點下去直接打開那一台；done 修好了，傳給報修的台主。回傳有沒有傳到 */
export async function tell(c, kind, to, m, why, note, pic) {
  if (!c.var.bot.token || !to) return false; const K = CARD[kind];
  const at = p => new URL(p, c.req.url).href.replace(/^http:/, 'https:'), T = (text, o) => ({ type: 'text', text, wrap: true, ...o }), where = `${(m.at.name || '').replace(/^.*?(?=..店$)/, '')} ${m.no} 號`.trim(), action = kind === 'cancel' ? null : kind === 'done' ? { type: 'uri', label: '看我的台', uri: `${LIFF_URL}?t=1` } : { type: 'uri', label: '看是哪一台', uri: `${LIFF_URL}?fix=${m.store}.${m.id}${m.key ? `.${m.key}` : ''}` };
  const photo = pic && at(`/api/share/${await c.var.store.addShare(m.owner, 'fix', pic.mime, pic.full)}`), when = new Date(Date.now() + 8 * HOUR), two = n => String(n).padStart(2, '0');
  const face = /^https:\/\//.test(m.p ?? '') ? [{ type: 'box', layout: 'vertical', width: '30px', height: '30px', cornerRadius: '15px', flex: 0, contents: [{ type: 'image', url: m.p, size: 'full', aspectMode: 'cover' }] }] : [];
  const contents = { type: 'bubble', size: 'mega', body: { type: 'box', layout: 'vertical', paddingAll: '0px', ...(action && { action }), contents: [
    { type: 'image', url: at(K.img), size: 'full', aspectRatio: '1000:360', aspectMode: 'cover' },
    ...(photo ? [{ type: 'image', url: photo, size: 'full', aspectRatio: '4:3', aspectMode: 'cover' }] : []),
    { type: 'box', layout: 'vertical', spacing: 'md', paddingAll: '18px', paddingBottom: '8px', contents: [
      T(where, { size: 'xxl', weight: 'bold', color: '#171A4D' }),
      { type: 'box', layout: 'vertical', backgroundColor: K.bg, cornerRadius: '12px', paddingAll: '11px', contents: [T(why, { size: 'xl', weight: 'bold', color: K.ink })] },
      ...(note ? [T(note, { size: 'md', color: '#171A4D' })] : []),
      { type: 'box', layout: 'horizontal', spacing: 'md', alignItems: 'center', contents: [...face, T(m.n || '台主', { size: 'sm', color: '#4A4F85', wrap: false, flex: 1 }), T(`${when.getUTCMonth() + 1}/${when.getUTCDate()} ${two(when.getUTCHours())}:${two(when.getUTCMinutes())}`, { size: 'sm', color: '#4A4F85', wrap: false, flex: 0 })] },
    ] },
  ] }, ...(action && { footer: { type: 'box', layout: 'vertical', paddingAll: '14px', contents: [{ type: 'button', style: 'primary', color: '#1C7358', action }] } }) };
  const alt = `${K.alt}：${where} ${why}`, push = msg => bot(c, '/v2/bot/message/push', { method: 'POST', body: JSON.stringify({ to, messages: [msg] }) });
  let r = await push({ type: 'flex', altText: alt, contents });
  if (r.status === 400) { console.error('報修圖卡沒收下', (await r.text()).slice(0, 300)); r = await push({ type: 'text', text: `【${K.alt}】${where}\n${m.n}：${why}${note ? `\n${note}` : ''}${action ? `\n${action.uri}` : ''}` }); }      // 圖卡有問題就改傳文字，不要漏掉
  if (!r.ok) console.error('報修通知沒傳到', r.status);
  return r.ok;
}
/** 縮圖接著大圖，X-Thumb-Size 是縮圖的長度 */
export async function readPic(c) {
  const cut = Number(c.req.header('X-Thumb-Size')), b = await readBody(c, 900_000); if (!Number.isInteger(cut) || cut <= 0 || cut >= b.length) throw new HttpError(400, '照片格式不正確');
  const thumb = b.subarray(0, cut), full = b.subarray(cut), mime = mimeOf(full); if (!mime || mimeOf(thumb) !== mime) throw new HttpError(400, '照片格式不支援，請改用 JPG 或 PNG');
  return { id: randomUUID(), mime, thumb, full };
}

/** 放一張回補圖，最多留 6 張，舊的刪掉。m：{ by 誰, n 名字, o 管理員或店長放的時候是誰租 } */
export async function addFill(c, owner, store, id, m) {
  const { id: pid, mime, thumb, full } = await readPic(c);
  await c.var.store.editCare(owner, store, d => { const q = d[id] ??= {}; q.fill = [{ id: pid, at: Date.now(), ...m }, ...q.fill ?? []]; return { add: { id: pid, mime, thumb, full, kind: 'fill', by: m.by }, del: q.fill.splice(KEEP).map(x => x.id) }; });
}
export function careRoutes(my) {
  my.get('/care/photo/:id', async c => {
    const id = c.req.param('id'), u = c.var.login, m = await c.var.store.member(u.id), boss = c.var.owners.includes(hash(u.id)) ? u.id : m?.role === 'admin' ? m.owner : null, owner = boss ?? (m?.role === 'staff' ? m.owner : null) ?? (await c.var.store.tenantIndex(u.id))?.owner;      // 店長只看得到回補圖
    if (!ID.test(id) || !owner) throw new HttpError(404, '找不到照片');
    const d = await c.var.store.carePic(owner, id, !!c.req.query('s'));
    if (d.kind !== 'fill' && d.by !== u.id && !boss) throw new HttpError(404, '找不到照片');
    return c.body(d.data, 200, { 'Content-Type': d.mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
  });
  my.post('/care/:store/:id/photo', async c => {
    const kind = c.req.query('kind'), m = await mine(c); if (!KIND.includes(kind)) throw new HttpError(400, '照片格式不正確');
    if (kind === 'fill') { await addFill(c, m.owner, m.store, m.id, { by: m.by, n: m.n }); return c.body(null, 204); }
    const { id, mime, thumb, full } = await readPic(c), pic = { id, at: Date.now(), by: m.by, n: m.n };
    await c.var.store.editCare(m.owner, m.store, d => {
      const q = d[m.id] ??= {}, del = [];
      if (q.face) del.push(q.face); q.face = pic;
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
  /** 報修：一定要有維修圖，一起傳過來，文字放在 X-Fix。同一台一小時內最多通知場主 5 次 */
  my.post('/care/:store/:id/fix', async c => report(c, await mine(c)));
  my.delete('/care/:store/:id/fix', async c => { const m = await mine(c); let was; await c.var.store.editCare(m.owner, m.store, d => { was = d[m.id]?.fix; return fixed(d, m.id); });
    if (was.told !== false) c.executionCtx.waitUntil(tell(c, 'cancel', m.owner, m, was.why, '他說好了，不用修了').catch(e => console.error(e.message)));
    return c.body(null, 204); });
  return my;
}
/** 報修：台主報自己的台，或場主幫忙報任何一台 */
export async function report(c, m) {
  const head = c.req.header('X-Fix'); let b = {}; try { b = head ? JSON.parse(decodeURIComponent(head)) : await c.req.json(); } catch {}
  const why = text(b?.why, 20), note = text(b?.note, 200); if (!why) throw new HttpError(400, '請選哪裡壞了');
  if (!head) throw new HttpError(400, '要放維修圖才能報修。沒看到放圖的地方，把畫面關掉再打開一次');
  const pic = await readPic(c);
  let ring = false, key;
  await c.var.store.editCare(m.owner, m.store, d => { const q = d[m.id] ??= {}; const rang = [q.rang ?? []].flat().filter(x => Date.now() - x < HOUR); ring = !q.fix && rang.length < 5; q.rang = ring ? [...rang, Date.now()] : rang; const was = q.fix?.pic; q.fix = { ...q.fix, why, note, at: q.fix?.at ?? Date.now(), by: m.by, n: m.n, told: ring || !!q.fix?.told, key: q.fix?.key ?? randomUUID(), pic: pic.id }; key = q.fix.key;
    return { open: { key, owner: m.owner, store: m.store, id: m.id }, add: { ...pic, kind: 'fix', by: m.by }, del: was ? [was] : [] }; });
  if (ring) c.executionCtx.waitUntil(tell(c, 'open', m.owner, { ...m, key }, why, note, pic).catch(e => console.error(e.message)));
  return c.body(null, 204);
}
/** 修好了（或不報了）：記下時間，照片刪掉 */
export function fixed(d, id) {
  const q = d[id]; if (!q?.fix) throw new HttpError(409, '這台已經沒有在報修了，請重新打開');
  const { pic, key } = q.fix; delete q.fix; q.done = Date.now(); return { del: pic ? [pic] : [], shut: key };
}
/** 報修圖卡的連結：不用登入，憑連結裡的亂碼。只給那一台和回補圖，修好或取消就失效 */
async function byKey(c) {
  const key = c.req.param('key'), st = c.var.store, u = await loginOf(c), dev = !!u && c.var.owners.includes(hash(u.id)), old = dev && /^([\w-]{1,40})\.(F\d{1,6})$/.exec(key);      // 舊的圖卡沒有亂碼，只有場主打得開
  const d = old ? { owner: u.id, store: old[1], id: old[2] } : ID.test(key) && await st.fixLink(key); if (!d) throw new HttpError(404, '這台已經修好了，或報修取消了');
  const [s, all, care] = await Promise.all([st.machines(d.owner), st.tenants(d.owner, [d.store]), st.care(d.owner, [d.store])]), x = all.floors[d.store]?.items.find(q => q.id === d.id); if (!x) throw new HttpError(404, '這台已經不在了');
  const cares = careFor(all, care)[d.store] ?? {}, now = cares[d.id] ?? {}; if (!now.fix) throw new HttpError(404, '這台已經修好了，或報修取消了');
  return { ...d, x, now, cares, all, f: all.floors[d.store], mine: dev && u.id === d.owner, name: (s?.stores?.find(q => q.id === d.store)?.name ?? s?.shop?.branch ?? '').replace(/^.*?(?=..店$)/, ''), n: all.men.find(m => m.name === x.name)?.links?.[0]?.n ?? x.name ?? '空台', fill: now.fill ?? [] };
}
export async function fixCard(c) {
  const d = await byKey(c), { why, note, at, n, pic } = d.now.fix, f = d.f, shown = q => d.all.men.find(m => m.name === q)?.links?.[0]?.n ?? q;
  // 平面圖：場主看得到每台的名字和這間店所有在修的台；其他人只標出這一台，別台只有號碼
  const map = f.v >= 4 && { v: f.v, w: f.w, h: f.h, walls: f.walls, doors: f.doors, items: f.items.map(x => { const bad = x.id === d.id || d.mine && !!d.cares[x.id]?.fix; return { id: x.id, no: x.no, x: x.x, y: x.y, r: x.r, big: x.big || undefined, quad: x.quad || undefined, white: x.white, n: bad || d.mine ? x.name ? shown(x.name) : undefined : '', ...(bad && { fix: true, me: 'b' }) }; }) };
  return c.json({ ...(d.mine && { owner: { store: d.store, id: d.id, at, n } }), id: d.id, why, note, ...(map && { map }), pic, store: d.name, no: d.x.no ?? Number(d.id.slice(1)), n: d.n, big: !!d.x.big, quad: !!d.x.quad, fill: d.fill.map(({ id, at }) => ({ id, at })) });
}
export async function fixPhoto(c) {
  const d = await byKey(c), id = c.req.param('id'); if (id !== d.now.fix.pic && !d.fill.some(p => p.id === id)) throw new HttpError(404, '找不到照片');
  const p = await c.var.store.carePic(d.owner, id, !!c.req.query('s')); return c.body(p.data, 200, { 'Content-Type': p.mime, 'Cache-Control': 'private, max-age=3600' });
}
