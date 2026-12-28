import { Hono } from 'hono';
import { requireMember } from './auth.js';
import { HttpError } from './firestore.js';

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
const count = v => Number.isInteger(v) && v >= 0 && v <= 99_999_999;
const FIELDS = {
  machineId: v => typeof v === 'string' && /^\w{1,40}$/.test(v), type: v => TYPES.includes(v),
  date, usedDate: date, timestamp: ts, usedTimestamp: ts,
  amount: num, income: num, cost: num, profit: num, holes: v => Number.isInteger(v) && v >= 0 && v <= 1e6,
  counter: count, counterPrev: count, counterAt: ts, counterInc: num, coin: v => Number.isInteger(v) && v > 0 && v <= 1000,   // 計數器號碼、上次號碼、每跳多少錢
  desc: str(5000), location: str(100), patrolId: str(40),
  img: v => v === '' || (typeof v === 'string' && v.startsWith('/api/images/') && UUID.test(v.slice(12))),
  isPrize: bool, isUsed: bool, isSold: bool,
  prizeIds: list(recId), oldPrizeIds: list(recId), prizeNames: list(str(200)), oldPrizeNames: list(str(200)),
};
/** 店長也能打名稱和說明，把能組成網頁標籤的符號換成全形，別人打開時才不會被當成程式執行 */
const WIDE = { '<': '＜', '>': '＞', '"': '＂', "'": '’', '`': '｀' };
const clean = v => typeof v === 'string' ? v.replace(/[<>"'`]/g, x => WIDE[x])
  : Array.isArray(v) ? v.map(clean) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v;
function fields(d) {
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw bad('資料格式不正確');
  for (const [k, v] of Object.entries(d)) if (!Object.hasOwn(FIELDS, k) || !FIELDS[k](v)) throw bad(`「${k}」的內容不正確`);
  return d;
}
function machines(d) {
  const shop = d?.shop ?? {}, stores = d?.stores ?? [];
  // 分店：[{id, name}]；機台的 store 指到其中一間
  if (!list(x => x && typeof x === 'object' && FIELDS.machineId(x.id) && str(20)(x.name) && Object.keys(x).every(k => ['id', 'name'].includes(k)), 50)(stores)
    || new Set(stores.map(x => x.id)).size !== stores.length) throw bad('分店設定不正確');
  const ok = d && Object.keys(d).every(k => ['list', 'shop', 'stores'].includes(k))
    && typeof shop === 'object' && Object.entries(shop).every(([k, v]) => ['name', 'branch'].includes(k) && str(20)(v)) && list(m => m && typeof m === 'object'
    && FIELDS.machineId(m.id) && str(50)(m.name) && str(20)(m.icon) && ['active', 'retired'].includes(m.status)
    && [m.createdDate, m.retiredDate].every(x => x == null || date(x)) && (m.totalHoles == null || (num(m.totalHoles) && m.totalHoles >= 0))
    && (m.img == null || FIELDS.img(m.img)) && (m.store == null || stores.some(x => x.id === m.store))
    && Object.keys(m).every(k => ['id', 'name', 'icon', 'img', 'store', 'status', 'createdDate', 'retiredDate', 'totalHoles'].includes(k)), 300)(d.list)
    && d.list.length > 0 && new Set(d.list.map(m => m.id)).size === d.list.length;
  if (!ok) throw bad('機台設定不正確，至少要保留一台');
  return clean(d);
}
function mimeOf(b) {
  if (b.length > 100 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 100 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x)) return 'image/png';
  return null;
}

/** 整批先檢查完才開始寫入 */
function checkOps(ops) {
  if (!Array.isArray(ops) || !ops.length || ops.length > 600) throw bad('資料格式不正確');
  // prizeIds、oldPrizeIds 可以寫「@0」，代表同一批裡第 0 筆剛新增的紀錄（獎品和開板、結算一起存）
  const notRef = i => x => !(/^@\d{1,3}$/.test(x) && Number(x.slice(1)) < i && ops[Number(x.slice(1))].op === 'add');
  const checked = (d, i) => {
    const plain = { ...d };
    for (const k of ['prizeIds', 'oldPrizeIds']) if (Array.isArray(plain[k])) plain[k] = plain[k].filter(notRef(i));
    fields(d && typeof d === 'object' && !Array.isArray(d) ? plain : d);
    return d;
  };
  return ops.map((o, i) => {
    if (o?.op === 'add') {
      const d = checked(o.data, i);
      if (!d.type || !d.date || d.timestamp === undefined || !d.machineId) throw bad('紀錄缺少必要欄位');
      return { op: 'add', data: clean(d) };
    }
    if (!['update', 'delete'].includes(o?.op)) throw bad('資料格式不正確');
    if (!recId(o.id)) throw new HttpError(404, '找不到這筆資料');
    if (o.op === 'delete') return { op: 'delete', id: o.id };
    if (Object.hasOwn(checked(o.data, i), 'img')) throw bad('照片只能在入庫時設定');
    return { op: 'update', id: o.id, data: clean(o.data) };
  });
}

/** 讀取請求內容，超過上限就拒絕 */
async function readBody(c, max) {
  if (Number(c.req.header('Content-Length')) > max) throw new HttpError(413, '資料太大');
  const b = new Uint8Array(await c.req.arrayBuffer());
  if (b.length > max) throw new HttpError(413, '資料太大');
  return b;
}
async function readJson(c) {
  const b = await readBody(c, 500_000);
  try { return JSON.parse(new TextDecoder().decode(b)); } catch { throw bad('資料格式不正確'); }
}

/** 店長看得到的範圍：設定只留他的分店，紀錄用同一套規則判斷屬於哪一間 */
async function scope(c) {
  const { role, stores: mine, ledger } = c.var.user, all = await c.var.store.machines(ledger);
  if (role !== 'staff') return { settings: all, allow: undefined };
  const stores = all?.stores?.length ? all.stores : [{ id: 'S0', name: all?.shop?.branch ?? '' }], first = stores[0].id;
  const list = (all?.list ?? []).map(m => ({ ...m, store: m.store || first })), ok = stores.filter(x => mine.includes(x.id));
  if (!ok.length) throw new HttpError(403, '你還沒有可以看的分店，請找管理員設定');
  const keys = xs => new Set([...list.filter(m => xs.some(x => x.id === m.store)).map(m => m.id), ...xs.map(x => x.id === first ? 'SHOP' : `SHOP_${x.id}`)]);
  const can = keys(ok), known = keys(stores), hasFirst = ok.some(x => x.id === first);
  return {
    settings: { list: list.filter(m => mine.includes(m.store)), shop: { name: all?.shop?.name ?? '', branch: ok[0].name }, stores: ok, first },
    allow: r => can.has(r.machineId) || (hasFirst && !known.has(r.machineId)),
  };
}
const canEdit = async (c, next) => { if (!c.var.user.edit) throw new HttpError(403, '你的權限只能看，不能記帳'); await next(); };
const boss = async (c, next) => { if (c.var.user.role === 'staff') throw new HttpError(403, '只有管理員可以改設定'); await next(); };
const dev = async (c, next) => { if (c.var.user.role !== 'dev') throw new HttpError(403, '只有開發者可以審核'); await next(); };
function memberData(d, stores) {
  if (!d || !['admin', 'staff', 'blocked'].includes(d.role) || !Array.isArray(d.stores) || typeof d.edit !== 'boolean') throw bad('權限設定不正確');
  if (d.role !== 'staff') return { role: d.role, stores: [], edit: d.role === 'admin' };
  if (!d.stores.length || new Set(d.stores).size !== d.stores.length || !d.stores.every(x => stores.includes(x))) throw bad('請至少選一間分店');
  return { role: 'staff', stores: d.stores, edit: d.edit };
}

/* ── 場地圖：w × h 是場地大小（一台＝44），r 是正面朝哪（0 下、1 右、2 上、3 左），牆的 v 是 1 直的、0 橫的，門口的 s 是在哪一邊（0 下、1 右、2 上、3 左） ── */
const FLOOR_ID = v => typeof v === 'string' && /^F[1-9]\d{0,4}$/.test(v), int = (a, b) => v => Number.isInteger(v) && v >= a && v <= b;
const MONTH = v => typeof v === 'string' && /^20\d{2}-(0[1-9]|1[0-2])$/.test(v), monthNow = () => new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 7);
const COIN_ID = v => typeof v === 'string' && /^C[1-9]\d{0,2}$/.test(v);      // 兌幣機：只佔位置，不能租、不算台數
const floorEdit = {
  layout(d, { items, walls, doors, w, h }) {
    const X = int(0, 880), Y = int(0, 990), LEN = int(8, 990);
    if (!list(x => x && (FLOOR_ID(x.id) || COIN_ID(x.id)) && (x.big === undefined || typeof x.big === 'boolean') && X(x.x) && Y(x.y) && int(0, 3)(x.r), 150)(items) || new Set(items.map(x => x.id)).size !== items.length) throw bad('機台位置不正確');
    if (walls !== undefined && !list(x => x && X(x.x) && Y(x.y) && LEN(x.len) && int(0, 1)(x.v) && (x.t === undefined || int(8, 88)(x.t)), 80)(walls)) throw bad('牆的位置不正確');
    if (doors !== undefined && !list(x => x && int(0, 3)(x.s) && Y(x.p) && int(44, 990)(x.len), 4)(doors)) throw bad('門口的位置不正確');
    if (w !== undefined && !(int(176, 880)(w) && int(176, 990)(h))) throw bad('場地大小不正確');
    const old = new Map(d.items.map(x => [x.id, x]));
    // 新的機台編號一定要比用過的大，拿掉的號碼不重複用，才不會接到以前租客的紀錄
    if (items.some(x => FLOOR_ID(x.id) && !old.has(x.id) && Number(x.id.slice(1)) < d.next)) throw new HttpError(409, '有別人剛改過場地圖，請重新打開再改一次');
    d.items = items.map(({ id, x, y, r, big }) => { const o = { ...old.get(id), id, x, y, r }; if (big && FLOOR_ID(id)) o.big = true; else if (big === false) delete o.big; return o; });
    if (walls) d.walls = walls.map(({ x, y, len, v, t = 8 }) => ({ x, y, len, v, t }));
    if (doors) d.doors = doors.map(({ s, p, len }) => ({ s, p, len }));
    if (w) Object.assign(d, { w, h });
    d.v = 5;      // 畫面換過台子大小，舊的位置由畫面換算
    d.next = Math.max(d.next, ...items.filter(x => FLOOR_ID(x.id)).map(x => Number(x.id.slice(1)) + 1));
  },
  rent(d, { ids, name, rent }) {
    if (!str(20)(name) || !int(0, 1_000_000)(rent)) throw bad('租客或租金不正確');
    const n = clean(name.trim());
    for (const x of pick(d, ids)) {
      if (n && x.name !== n) x.since = monthNow();       // 換人就從這個月開始算，不會欠到上一個人的
      if (n) Object.assign(x, { name: n, rent }); else { delete x.name; delete x.rent; delete x.since; }
    }
  },
  paid(d, { ids, month, paid }, by) {
    if (!MONTH(month) || typeof paid !== 'boolean') throw bad('月份不正確');
    const m = d.paid[month] ??= {};
    for (const x of pick(d, ids)) {
      if (!paid) delete m[x.id];
      else if (x.name && x.rent) m[x.id] = { n: x.name, a: x.rent, by, at: Date.now() };
    }
    if (!Object.keys(m).length) delete d.paid[month];
    for (const k of Object.keys(d.paid).sort().slice(0, -36)) delete d.paid[k];      // 留三年
  },
};
function pick(d, ids) {
  if (!list(FLOOR_ID, 150)(ids) || !ids.length) throw bad('沒有選到機台');
  const got = d.items.filter(x => ids.includes(x.id));
  if (got.length !== new Set(ids).size) throw new HttpError(404, '找不到這台，場地圖可能剛被改過，請重新打開');
  return got;
}

export function createApi() {
  const api = new Hono();

  api.get('/me', c => c.json((({ name, picture, role, edit, code }) => ({ name, picture, role, edit, code }))(c.var.user)));
  api.use('*', requireMember);

  /* ── 人員審核：只有開發者 ── */
  api.get('/members', dev, async c => c.json((await c.var.store.members(c.var.user.id)).map(({ owner, ...m }) => m)));
  api.put('/members/:id', dev, async c => {
    const id = c.req.param('id'), s = await c.var.store.machines(c.var.user.id);
    if (!/^[\w-]{1,64}$/.test(id)) throw new HttpError(404, '找不到這個人');
    await c.var.store.setMember(c.var.user.id, id, memberData(await readJson(c), s?.stores?.length ? s.stores.map(x => x.id) : ['S0']));
    return c.body(null, 204);
  });

  api.get('/records', async c => {
    const allow = c.var.user.role === 'staff' && (await scope(c)).allow, id = c.var.user.ledger;
    if (allow) return c.json((await c.var.store.records(id)).map(p => Object.fromEntries(Object.entries(p).filter(([, r]) => allow(r)))));
    return c.body(await c.var.store.recordsJson(id), 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });
  api.post('/records/batch', canEdit, async c => {
    const { ledger, role, name, code } = c.var.user, ops = checkOps((await readJson(c))?.ops);
    for (const o of ops) if (o.op === 'add') Object.assign(o.data, { by: clean(name), byId: code });      // 誰登記的由伺服器寫，不能冒名
    // 改過金額、洞數或名稱的，記下是誰改的
    for (const o of ops) if (o.op === 'update' && ['amount', 'holes', 'desc'].some(k => k in o.data)) o.data.editBy = clean(name);
    const lim = role === 'staff' ? [(await scope(c)).allow, r => r.byId === code] : [];
    return c.json({ ids: await c.var.store.batch(ledger, ops, ...lim) });
  });

  api.get('/settings/machines', async c => c.json((await scope(c)).settings));
  api.put('/settings/machines', boss, async c => {
    const d = machines(await readJson(c));
    await c.var.store.saveMachines(c.var.user.ledger, () => d);
    return c.body(null, 204);
  });
  /** 店長只能改自己分店的機台名稱和照片；退租、新增、刪除、洞數都不會動到 */
  api.put('/machines/look', canEdit, async c => {
    const d = await readJson(c), { settings } = await scope(c), mine = new Set((settings?.list ?? []).map(m => m.id));
    if (!list(x => x && typeof x === 'object' && mine.has(x.id) && str(50)(x.name) && x.name.trim() && (x.img == null || FIELDS.img(x.img)), 300)(d)) throw bad('機台名稱或照片不正確');
    const by = new Map(clean(d).map(x => [x.id, x]));
    await c.var.store.saveMachines(c.var.user.ledger, all => ({ ...all, list: all.list.map(m => {
      const x = by.get(m.id);
      return x ? { ...m, name: x.name.trim(), ...(x.img != null && { img: x.img }) } : m;
    }) }));
    return c.body(null, 204);
  });

  /* ── 場地圖：誰租哪一台、繳錢了沒，只有開發者和管理員看得到 ── */
  const floorStore = async c => {
    const id = c.req.param('store'), s = await c.var.store.machines(c.var.user.ledger);
    if (!(s?.stores?.length ? s.stores.map(x => x.id) : ['S0']).includes(id)) throw new HttpError(404, '找不到這間分店');
    return id;
  };
  api.get('/floor/:store', boss, async c => c.json(await c.var.store.floor(c.var.user.ledger, await floorStore(c))));
  api.put('/floor/:store/:what', boss, async c => {
    const what = c.req.param('what'), d = await readJson(c), id = await floorStore(c);
    if (!Object.hasOwn(floorEdit, what) || !d || typeof d !== 'object') throw bad('資料格式不正確');
    return c.json(await c.var.store.editFloor(c.var.user.ledger, id, f => floorEdit[what](f, d, clean(c.var.user.name))));
  });

  /** 內容＝縮圖接著大圖，X-Thumb-Size 是縮圖的長度。Firestore 單筆上限 1 MB */
  api.post('/images', canEdit, async c => {
    const cut = Number(c.req.header('X-Thumb-Size')), b = await readBody(c, 900_000);
    if (!Number.isInteger(cut) || cut <= 0 || cut >= b.length) throw bad('照片格式不正確');
    const thumb = b.subarray(0, cut), full = b.subarray(cut), mime = mimeOf(full);
    if (!mime || mimeOf(thumb) !== mime) throw bad('照片格式不支援，請改用 JPG 或 PNG');
    return c.json({ url: `/api/images/${await c.var.store.addImage(c.var.user.ledger, mime, thumb, full)}` }, 201);
  });
  api.get('/images/:id', async c => {
    if (!UUID.test(c.req.param('id'))) throw new HttpError(404, '找不到照片');
    const { mime, data } = await c.var.store.image(c.var.user.ledger, c.req.param('id'), !!c.req.query('s'));
    return c.body(data, 200, { 'Content-Type': mime, 'Cache-Control': 'private, max-age=31536000, immutable' });
  });

  return api;
}
