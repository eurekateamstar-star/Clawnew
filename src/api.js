import express, { Router } from 'express';
import { tx } from './db.js';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = msg => new HttpError(400, msg);
const LIMIT = { records: 50_000, images: 1000 };

/* ── 欄位檢查：只收小抓抓用得到的欄位 ── */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TYPES = ['income', 'sell_income', 'rent', 'expense', 'cost', 'scratch_normal', 'scratch_start', 'scratch_reset'];
const str = max => v => typeof v === 'string' && v.length <= max;
const num = v => Number.isFinite(v) && Math.abs(v) <= 1e9;
const ts = v => Number.isSafeInteger(v) && v >= 0;
const bool = v => typeof v === 'boolean';
const list = (item, max = 500) => v => Array.isArray(v) && v.length <= max && v.every(item);
const uuid = v => typeof v === 'string' && UUID.test(v);
const date = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const FIELDS = {
  machineId: v => typeof v === 'string' && /^\w{1,40}$/.test(v), type: v => TYPES.includes(v),
  date, usedDate: date, timestamp: ts, usedTimestamp: ts,
  amount: num, income: num, cost: num, profit: num, holes: v => Number.isInteger(v) && v >= 0 && v <= 1e6,
  desc: str(5000), location: str(100), patrolId: str(40),
  img: v => v === '' || (typeof v === 'string' && v.startsWith('/api/images/') && UUID.test(v.slice(12))),
  isPrize: bool, isUsed: bool, isSold: bool,
  prizeIds: list(uuid), oldPrizeIds: list(uuid), prizeNames: list(str(200)), oldPrizeNames: list(str(200)),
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
const id = v => { if (!uuid(v)) throw new HttpError(404, '找不到這筆資料'); return v; };
function mimeOf(b) {
  if (b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 100 && b.subarray(0, 8).toString('latin1') === '\x89PNG\r\n\x1a\n') return 'image/png';
  return null;
}

export function createApi(pool) {
  const api = Router();
  const json = express.json({ limit: '500kb' });

  api.get('/me', (req, res) => res.json({ name: req.user.display_name, picture: req.user.picture_url }));

  api.get('/records', async (req, res) => {
    const { rows } = await pool.query(
      `SELECT id, data FROM claw.records WHERE user_id = $1 ORDER BY (data->>'timestamp')::numeric, seq`, [req.user.id]);
    res.json(rows);
  });

  /** 一次寫入多筆，全部成功或全部不寫 */
  api.post('/records/batch', json, async (req, res) => {
    const ops = req.body?.ops;
    if (!Array.isArray(ops) || !ops.length || ops.length > 600) throw bad('資料格式不正確');
    const out = await tx(pool, async c => {
      // 鎖住這個帳號，讓上限檢查和照片清理不會互相搶
      await c.query('SELECT 1 FROM claw.users WHERE id = $1 FOR UPDATE', [req.user.id]);
      const ids = [];
      for (const o of ops) {
        if (o?.op === 'add') {
          const d = fields(o.data);
          if (!d.type || !d.date || d.timestamp === undefined || !d.machineId) throw bad('紀錄缺少必要欄位');
          ids.push((await c.query('INSERT INTO claw.records (user_id, data) VALUES ($1, $2) RETURNING id', [req.user.id, d])).rows[0].id);
        } else if (o?.op === 'update') {
          const r = await c.query('UPDATE claw.records SET data = data || $3::jsonb, updated_at = now() WHERE id = $1 AND user_id = $2', [id(o.id), req.user.id, fields(o.data)]);
          if (!r.rowCount) throw new HttpError(404, '找不到這筆資料');
          ids.push(o.id);
        } else if (o?.op === 'delete') {
          const { rows: [r] } = await c.query('DELETE FROM claw.records WHERE id = $1 AND user_id = $2 RETURNING data', [id(o.id), req.user.id]);
          // 沒有其他獎品用到同一張照片時，照片一起刪
          if (r?.data.img) await c.query(`DELETE FROM claw.images WHERE id = $1 AND user_id = $2
            AND NOT EXISTS (SELECT 1 FROM claw.records WHERE user_id = $2 AND data->>'img' = $3)`, [r.data.img.slice(12), req.user.id, r.data.img]);
          ids.push(o.id);
        } else throw bad('資料格式不正確');
      }
      const { rows: [{ n }] } = await c.query('SELECT COUNT(*) AS n FROM claw.records WHERE user_id = $1', [req.user.id]);
      if (n > LIMIT.records && ops.some(o => o.op === 'add')) throw new HttpError(409, '紀錄數量已達上限');
      return ids;
    });
    res.json({ ids: out });
  });

  api.get('/settings/machines', async (req, res) => {
    const { rows: [r] } = await pool.query(`SELECT data FROM claw.settings WHERE user_id = $1 AND key = 'machines'`, [req.user.id]);
    res.json(r?.data ?? null);
  });
  api.put('/settings/machines', json, async (req, res) => {
    await pool.query(`INSERT INTO claw.settings VALUES ($1, 'machines', $2)
      ON CONFLICT (user_id, key) DO UPDATE SET data = EXCLUDED.data`, [req.user.id, machines(req.body)]);
    res.status(204).end();
  });

  /** 內容＝縮圖接著大圖，X-Thumb-Size 是縮圖的長度 */
  api.post('/images', express.raw({ type: 'application/octet-stream', limit: '1500kb' }), async (req, res) => {
    const cut = Number(req.get('X-Thumb-Size')), b = req.body;
    if (!Buffer.isBuffer(b) || !Number.isInteger(cut) || cut <= 0 || cut >= b.length) throw bad('照片格式不正確');
    const thumb = b.subarray(0, cut), full = b.subarray(cut), mime = mimeOf(full);
    if (!mime || mimeOf(thumb) !== mime) throw bad('照片格式不支援，請改用 JPG 或 PNG');
    const { rows: [r] } = await pool.query(`INSERT INTO claw.images (user_id, mime, full_img, thumb)
      SELECT $1, $2, $3, $4 WHERE (SELECT COUNT(*) FROM claw.images WHERE user_id = $1) < $5 RETURNING id`, [req.user.id, mime, full, thumb, LIMIT.images]);
    if (!r) throw new HttpError(409, '照片數量已達上限');
    res.status(201).json({ url: `/api/images/${r.id}` });
  });
  api.get('/images/:id', async (req, res) => {
    const col = req.query.s ? 'thumb' : 'full_img';
    const { rows: [r] } = await pool.query(`SELECT mime, ${col} AS img FROM claw.images WHERE id = $1 AND user_id = $2`, [id(req.params.id), req.user.id]);
    if (!r) throw new HttpError(404, '找不到照片');
    res.set({ 'Content-Type': r.mime, 'Cache-Control': 'private, max-age=31536000, immutable' }).send(r.img);
  });

  return api;
}
