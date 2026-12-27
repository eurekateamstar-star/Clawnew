import { gzipSync } from 'node:zlib';
import express, { Router } from 'express';
import { HttpError } from './store.js';

const bad = msg => new HttpError(400, msg);

/* ── 欄位檢查：只收小抓抓用得到的欄位 ── */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const REC_ID = /^\d{1,5}-[0-9a-f]{16}$/;
const TYPES = ['income', 'sell_income', 'rent', 'expense', 'cost', 'scratch_normal', 'scratch_start', 'scratch_reset'];
const str = max => v => typeof v === 'string' && v.length <= max;
const num = v => Number.isFinite(v) && Math.abs(v) <= 1e9;
const ts = v => Number.isSafeInteger(v) && v >= 0;
const bool = v => typeof v === 'boolean';
const list = (item, max = 500) => v => Array.isArray(v) && v.length <= max && v.every(item);
const recId = v => typeof v === 'string' && REC_ID.test(v);
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const FIELDS = {
  machineId: v => typeof v === 'string' && /^\w{1,40}$/.test(v), type: v => TYPES.includes(v),
  date, usedDate: date, timestamp: ts, usedTimestamp: ts,
  amount: num, income: num, cost: num, profit: num, holes: v => Number.isInteger(v) && v >= 0 && v <= 1e6,
  desc: str(5000), location: str(100), patrolId: str(40),
  img: v => v === '' || (typeof v === 'string' && v.startsWith('/api/images/') && UUID.test(v.slice(12))),
  isPrize: bool, isUsed: bool, isSold: bool,
  prizeIds: list(recId), oldPrizeIds: list(recId), prizeNames: list(str(200)), oldPrizeNames: list(str(200)),
};
function fields(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw bad('資料格式不正確');
  for (const [k, v] of Object.entries(d)) if (!Object.hasOwn(FIELDS, k) || !FIELDS[k](v)) throw bad(`「${k}」的內容不正確`);
  return d;
}
function machines(d) {
  const ok = d && Object.keys(d).length === 1 && list(m => m && typeof m === 'object'
    && FIELDS.machineId(m.id) && str(50)(m.name) && str(20)(m.icon) && ['active', 'retired'].includes(m.status)
    && [m.createdDate, m.retiredDate].every(x => x == null || date(x)) && (m.totalHoles == null || (num(m.totalHoles) && m.totalHoles >= 0))
    && Object.keys(m).every(k => ['id', 'name', 'icon', 'status', 'createdDate', 'retiredDate', 'totalHoles'].includes(k)), 300)(d.list)
    && d.list.length > 0 && new Set(d.list.map(m => m.id)).size === d.list.length;
  if (!ok) throw bad('機台設定不正確，至少要保留一台');
  return d;
}
function mimeOf(b) {
  if (b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 100 && b.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n') return 'image/png';
  return null;
}

/** 整批先檢查完才開始寫入 */
function checkOps(ops) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 600) throw bad('資料格式不正確');
  return ops.map(o => {
    if (o?.op === 'add') {
      const d = fields(o.data);
      if (!d.type || !d.date || d.timestamp === undefined || !d.machineId) throw bad('紀錄缺少必要欄位');
      return { op: 'add', data: d };
    }
    if (!['update', 'delete'].includes(o?.op)) throw bad('資料格式不正確');
    if (!recId(o.id)) throw new HttpError(404, '找不到這筆資料');
    if (o.op === 'delete') return { op: 'delete', id: o.id };
    if (Object.hasOwn(fields(o.data), 'img')) throw bad('照片只能在入庫時設定');
    return { op: 'update', id: o.id, data: o.data };
  });
}

export function createApi(store) {
  const api = Router();
  const json = express.json({ limit: '500kb' });

  api.get('/me', (req, res) => res.json({ name: req.user.name, picture: req.user.picture }));

  api.get('/records', async (req, res) => {
    const body = JSON.stringify(await store.records(req.user.id));
    res.type('json');
    if (body.length > 2000 && req.acceptsEncodings('gzip')) res.set('Content-Encoding', 'gzip').send(gzipSync(body));
    else res.send(body);
  });
  api.post('/records/batch', json, async (req, res) => {
    res.json({ ids: await store.batch(req.user.id, checkOps(req.body?.ops)) });
  });

  api.get('/settings/machines', async (req, res) => res.json(await store.machines(req.user.id)));
  api.put('/settings/machines', json, async (req, res) => {
    await store.saveMachines(req.user.id, machines(req.body));
    res.status(204).end();
  });

  /** 內容＝縮圖接著大圖，X-Thumb-Size 是縮圖的長度。Firestore 單筆上限 1 MB */
  api.post('/images', express.raw({ type: 'application/octet-stream', limit: '900kb' }), async (req, res) => {
    const cut = Number(req.get('X-Thumb-Size')), b = req.body;
    if (!Buffer.isBuffer(b) || !Number.isInteger(cut) || cut <= 0 || cut >= b.length) throw bad('照片格式不正確');
    const thumb = b.subarray(0, cut), full = b.subarray(cut), mime = mimeOf(full);
    if (!mime || mimeOf(thumb) !== mime) throw bad('照片格式不支援，請改用 JPG 或 PNG');
    res.status(201).json({ url: `/api/images/${await store.addImage(req.user.id, mime, thumb, full)}` });
  });
  api.get('/images/:id', async (req, res) => {
    if (!UUID.test(req.params.id)) throw new HttpError(404, '找不到照片');
    const { mime, data } = await store.image(req.user.id, req.params.id, !!req.query.s);
    res.set({ 'Content-Type': mime, 'Cache-Control': 'private, max-age=31536000, immutable' }).send(Buffer.from(data));
  });

  return api;
}
