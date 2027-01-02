import { Hono } from 'hono';
import { DEV, hash, requireMember } from './auth.js';
import { HttpError } from './firestore.js';
import { addFill, fixed, report, tell } from './care.js';
import { actsOwed, effMonth, extraOf, joinOf, monthOf, stateOf } from '../public/bill.js';
import { coinRoutes } from './coins.js';
import { costRoutes } from './costs.js';
import { newKey } from './raffle.js';
import { syncLater } from './menu.js';
import { checked, dueOf, settle, waiting } from './pay.js';
import { swapStaff } from './swap.js';
import { botState, careFor, feeOf, newToken, sendBill } from './tenant.js';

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
  who: str(20), whoPic: v => v === '' || (typeof v === 'string' && v.length <= 300 && /^https:\/\/[a-z-]+\.line-scdn\.net\/[\w\-./=]+$/.test(v)),      // 這一板是誰上套的：登入的人的 LINE 名字和大頭貼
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
    && (m.img == null || FIELDS.img(m.img)) && (m.no == null || (Number.isInteger(m.no) && m.no >= 1 && m.no <= 999)) && (m.store == null || stores.some(x => x.id === m.store))
    && Object.keys(m).every(k => ['id', 'name', 'no', 'icon', 'img', 'store', 'status', 'createdDate', 'retiredDate', 'totalHoles'].includes(k)), 300)(d.list)
    && d.list.length > 0 && new Set(d.list.map(m => m.id)).size === d.list.length;
  if (!ok) throw bad('機台設定不正確，至少要保留一台');
  return clean(d);
}
export function mimeOf(b) {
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
export async function readBody(c, max) {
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
/* 以前登記的還留著開發者的名字，送出去之前拿掉（資料庫不動） */
const J = JSON.stringify, swap = (s, key, name) => s.replaceAll(`"${key}":${J(name)}`, `"${key}":""`);
/** 開發者只是檢查，動到什麼都不留名字 */
const signer = u => u.role === 'dev' ? '' : clean(u.name);
/** 紀錄：用登記人編號認，順便收集他用過的名字，再換掉「誰改過」 */
function hideInRecords(s, ledger) {
  const names = new Set([DEV]), id = `"byId":"${hash(ledger).slice(0, 6)}"`;
  s = s.replace(/"by":("(?:[^"\\]|\\.)*"),("byId":"[0-9a-f]{6}")/g, (all, n, who) => { if (who !== id) return all; names.add(JSON.parse(n)); return `"by":"",${who}`; });
  for (const n of names) s = swap(s, 'editBy', n);
  return s;
}
/** 場地圖和台主名單：只記了名字 */
async function hidden(c, data) {
  const u = c.var.user, name = u.lineName ?? await c.var.store.lineName(u.ledger);
  const s = swap(J(data), 'by', DEV);
  return c.body(name ? swap(s, 'by', clean(name)) : s, 200, { 'Content-Type': 'application/json; charset=utf-8' });
}
const canEdit = async (c, next) => { if (!c.var.user.edit) throw new HttpError(403, '你的權限只能看，不能記帳'); await next(); };
const boss = async (c, next) => { if (c.var.user.role === 'staff') throw new HttpError(403, '只有管理員可以改設定'); await next(); };
/** 場地圖、台主名單、收費：開發者和管理員，店長看不到 */
const floorOk = async (c, next) => { if (!['dev', 'admin'].includes(c.var.user.role)) throw new HttpError(403, '只有管理員可以看場地圖'); await next(); };
const checker = async (c, next) => { if (!['dev', 'admin'].includes(c.var.user.role)) throw new HttpError(403, '只有管理員可以審核'); await next(); };
/* 中獎登記的板：groups 是獎項 [{a 從幾號, b 到幾號, p 獎品, v 價值}]，hits 是中獎的號碼 → {w 誰, ok 領了沒, at, by, byId} */
function boardData(d) {
  const no = v => Number.isInteger(v) && v >= 1 && v <= 9999, g = d.groups;
  if (!str(30)(d.name) || !d.name.trim()) throw bad('請填這張板的名稱');
  if (!list(x => x && typeof x === 'object' && no(x.a) && no(x.b) && x.b >= x.a && str(30)(x.p) && !!x.p.trim() && Number.isInteger(x.v) && x.v >= 0 && x.v <= 9_999_999, 12)(g) || !g.length) throw bad('獎項的號碼、獎品或價值不正確');
  const s = [...g].sort((x, y) => x.a - y.a);
  if (s.some((x, i) => i && x.a <= s[i - 1].b)) throw bad('獎項的號碼重複了');
  if (g.reduce((t, x) => t + x.b - x.a + 1, 0) > 300) throw bad('中獎號碼最多 300 個');
  if (d.ver && !VER(d.ver)) throw bad('第幾版要寫數字');
  return { name: clean(d.name.trim()), ...(d.ver !== undefined && { ver: d.ver || undefined }), groups: g.map(({ a, b, p, v }) => ({ a, b, p: clean(p.trim()), v })) };
}
const inBoard = (groups, n) => groups.some(g => n >= g.a && n <= g.b);
const boardNow = (b, d) => { if (!b.cur || b.cur.id !== d.id) throw new HttpError(409, '這張板剛剛換過了，請重新打開'); return b.cur; };
const boardEdit = {
  new(b, d, who) {
    const x = boardData(d), at = Date.now(), nums = d.hits ?? [];
    if ((b.cur?.id ?? null) !== (d.id ?? null)) throw new HttpError(409, '這張板剛剛換過了，請重新打開');
    if (!list(n => Number.isInteger(n) && inBoard(x.groups, n), 300)(nums)) throw bad('已經中的號碼不在獎項裡');
    if (b.cur) b.past = [{ ...b.cur, end: at }, ...b.past].slice(0, 12);
    b.cur = { id: at.toString(36), start: at, ...x, hits: Object.fromEntries(nums.map(n => [n, { w: '', ok: true, at, by: who.by, byId: who.byId }])) };
  },
  edit(b, d) {
    const cur = boardNow(b, d), x = boardData(d);
    if (Object.keys(cur.hits).some(n => !inBoard(x.groups, +n))) throw new HttpError(409, '已經有人中的號碼不能拿掉');
    Object.assign(cur, x);
  },
  /** more 是同一個人的其他號碼 [{n, at}]，名字和領了沒一起記；有一個不對就全部不存 */
  hit(b, d, who) {
    const cur = boardNow(b, d), more = d.more ?? [];
    if (!Array.isArray(more) || more.length > 100 || !str(30)(d.w) || !bool(d.ok)) throw bad('中獎的資料不正確');
    const all = [d, ...more];
    if (all.some(x => !Number.isInteger(x?.n) || !inBoard(cur.groups, x.n)) || new Set(all.map(x => x.n)).size !== all.length) throw bad('中獎的資料不正確');
    for (const x of all) if ((cur.hits[x.n]?.at ?? 0) !== (x.at ?? 0)) throw new HttpError(409, `${x.n} 號剛剛有人登記過了，請重新打開看看`);
    for (const { n } of all) { const old = cur.hits[n]; cur.hits[n] = { w: clean(d.w.trim()), ok: d.ok, at: old?.at ?? Date.now(), by: old?.by ?? who.by, byId: old?.byId ?? who.byId }; }
  },
  /** 活動公告的小卡：照片和文字記下來，下次打開還在 */
  post(b, d) {
    const cur = boardNow(b, d), px = v => Number.isInteger(v) && v > 0 && v <= 4000;
    if (!str(60)(d.t) || !str(1200)(d.x) || !(typeof d.img === 'string' && d.img.startsWith('/api/share/') && UUID.test(d.img.slice(11))) || !px(d.w) || !px(d.h)) throw bad('公告的照片或文字不正確');
    b.post = { id: cur.id, t: clean(d.t), x: clean(d.x), img: d.img, w: d.w, h: d.h };
  },
  drop(b, d, who) {
    const cur = boardNow(b, d), old = cur.hits[d.n];
    if (!old) return;
    if (who.staff && old.byId !== who.byId) throw new HttpError(403, '只能取消自己登記的，要取消請找管理員');
    delete cur.hits[d.n];
  },
};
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
// 牌子上的號碼：沒改過就是編號的數字，改過存在 no；編號不變，租客和繳錢紀錄才不會跑掉
const NUM = int(1, 9999), numOf = x => x.no ?? Number(x.id.slice(1)), setNum = (x, n) => { if (n === Number(x.id.slice(1))) delete x.no; else x.no = n; };
const floorEdit = {
  layout(d, { items, walls, doors, w, h }) {
    const X = int(0, 880), Y = int(0, 990), LEN = int(8, 990);
    if (!list(x => x && (FLOOR_ID(x.id) || COIN_ID(x.id)) && ['big', 'quad', 'white'].every(k => x[k] === undefined || typeof x[k] === 'boolean') && !(x.big && x.quad) && (x.no === undefined || NUM(x.no)) && X(x.x) && Y(x.y) && int(0, 3)(x.r), 150)(items) || new Set(items.map(x => x.id)).size !== items.length) throw bad('機台位置不正確');
    if (walls !== undefined && !list(x => x && X(x.x) && Y(x.y) && LEN(x.len) && int(0, 1)(x.v) && (x.t === undefined || int(8, 88)(x.t)), 80)(walls)) throw bad('牆的位置不正確');
    if (doors !== undefined && !list(x => x && int(0, 3)(x.s) && Y(x.p) && int(44, 990)(x.len), 4)(doors)) throw bad('門口的位置不正確');
    if (w !== undefined && !(int(176, 880)(w) && int(176, 990)(h))) throw bad('場地大小不正確');
    const old = new Map(d.items.map(x => [x.id, x]));
    // 新的機台編號一定要比用過的大，拿掉的號碼不重複用，才不會接到以前租客的紀錄
    if (items.some(x => FLOOR_ID(x.id) && !old.has(x.id) && Number(x.id.slice(1)) < d.next)) throw new HttpError(409, '有別人剛改過場地圖，請重新打開再改一次');
    d.items = items.map(({ id, x, y, r, big, quad, white, no }) => { const o = { ...old.get(id), id, x, y, r }; if (no && !old.has(id) && FLOOR_ID(id)) setNum(o, no); for (const [k, v] of [['big', big], ['quad', quad]]) if (v && FLOOR_ID(id)) o[k] = true; else if (v === false) delete o[k]; if (COIN_ID(id)) { if (white) o.white = true; else if (white === false) delete o.white; } return o; });      // white：兌幣機是白色那種
    if (walls) d.walls = walls.map(({ x, y, len, v, t = 8 }) => ({ x, y, len, v, t }));
    if (doors) d.doors = doors.map(({ s, p, len }) => ({ s, p, len }));
    if (w) Object.assign(d, { w, h });
    d.v = 5;      // 畫面換過台子大小，舊的位置由畫面換算
    d.next = Math.max(d.next, ...items.filter(x => FLOOR_ID(x.id)).map(x => Number(x.id.slice(1)) + 1));
  },
  /** 改號碼；已經有別台用這個號碼就兩台對調，swap 是畫面上問過的那一台 */
  no(d, { id, no, swap }) {
    if (!NUM(no)) throw bad('號碼要 1 到 9999');
    const [x] = pick(d, [id]), y = d.items.find(q => q !== x && FLOOR_ID(q.id) && numOf(q) === no);
    if (y?.id !== swap) throw new HttpError(409, y ? `${no} 號已經有別台在用，請再按一次` : '有別人剛改過號碼，請重新打開');
    if (y) setNum(y, numOf(x));
    setNum(x, no);
  },
  rent(d, { ids, name, rent }) {
    if (!str(20)(name) || !int(0, 1_000_000)(rent)) throw bad('租客或租金不正確');
    const n = clean(name.trim());
    for (const x of pick(d, ids)) {
      if (x.name !== n) leave(d, x);
      if (n && !x.name) x.since = monthNow();       // 換人就從這個月開始算，不會欠到上一個人的
      if (n) Object.assign(x, { name: n, rent });
    }
  },
  /** what：all 全部、rent 只有台租、act 只有活動費（v 是哪一版，沒寫就每一版）。活動費只有看這個月的時候能記 */
  paid(d, { ids, month, paid, what = 'all', v }, by) {
    if (!MONTH(month) || typeof paid !== 'boolean' || !['all', 'rent', 'act'].includes(what) || (v !== undefined && !VER(v))) throw bad('月份不正確');
    const at = Date.now(), now = monthNow();
    for (const x of pick(d, ids)) {
      if (what !== 'act') {
        const e = effMonth(x, month), m = d.paid[e] ??= {};
        if (!paid) delete m[x.id]; else if (x.name && x.rent && m[x.id]?.n !== x.name) m[x.id] = { n: x.name, a: x.rent, ...(x.extra?.a && e === x.since && { e: x.extra.a }), by, at };
        if (!Object.keys(m).length) delete d.paid[e];
      }
      if (what !== 'rent' && month === now) for (const [k, o] of Object.entries(d.act ?? {})) if (v === undefined || k === v) for (const q of o[x.id] ?? []) if (q.n === x.name) { if (paid && !q.at) Object.assign(q, { at, by }); else if (!paid && q.at && monthOf(q.at) === now) { delete q.at; delete q.by; } }
    }
    for (const k of Object.keys(d.paid).sort().slice(0, -36)) delete d.paid[k];      // 留三年
  },
};
/** 這台換人或變空台：租客、進來那天、沒繳的活動費都拿掉，繳過的留著 */
function leave(d, x) {
  for (const o of Object.values(d.act ?? {})) if (o[x.id]) { o[x.id] = o[x.id].filter(q => q.at || q.n !== x.name); if (!o[x.id].length) delete o[x.id]; }
  for (const k of ['name', 'rent', 'since', 'from', 'extra']) delete x[k];
}
const VER = v => typeof v === 'string' && /^[1-9]\d{0,3}$/.test(v);
/** 這台要繳第 v 版活動費；已經有了就不重複 */
function owe(d, x, v, a, pre) { const l = ((d.act ??= {})[v] ??= {})[x.id] ??= []; if (!l.some(q => q.n === x.name)) l.push({ n: x.name, a, ...(pre && { pre: 1 }) }); }
function pick(d, ids) {
  if (!list(FLOOR_ID, 150)(ids) || !ids.length) throw bad('沒有選到機台');
  const got = d.items.filter(x => ids.includes(x.id));
  if (got.length !== new Set(ids).size) throw new HttpError(404, '找不到這台，場地圖可能剛被改過，請重新打開');
  return got;
}

/* ── 台主名單：at 是 { 分店: [機台編號] } ── */
const OWN = ['公司台', '我的台', '空台'];
const person = v => { const n = str(20)(v) ? clean(v.trim()) : ''; if (!n) throw bad('請寫台主的名字'); if (OWN.includes(n)) throw bad(`「${n}」不能當台主的名字`); return n; };
function places(floors, at, some) {
  const all = at && typeof at === 'object' && !Array.isArray(at) ? Object.entries(at).filter(([, ids]) => !Array.isArray(ids) || ids.length) : null;
  if (!all || (some && !all.length)) throw bad('沒有選到機台');
  return all.map(([s, ids]) => {
    if (!Object.hasOwn(floors, s)) throw new HttpError(404, '找不到這間分店');
    return [floors[s] ?? { items: [] }, ids];
  }).flatMap(([d, ids]) => pick(d, ids).map(x => ({ d, x })));
}
const changed = () => new HttpError(409, '有別人剛改過這個台主的機台，請重新打開再按一次');
const listed = (men, name, rent) => { const m = men.find(x => x.name === name); if (m) m.rent = rent; else if (men.length >= 500) throw bad('台主名單最多 500 人'); else men.push({ name, rent }); };
const tenantEdit = {
  add({ men, floors }, d) {
    const name = person(d.name); if (!int(0, 1_000_000)(d.rent)) throw bad('租金不正確');
    if (men.some(x => x.name === name) || Object.values(floors).some(f => f?.items.some(x => x.name === name))) throw new HttpError(409, '名單裡已經有這個人了');
    listed(men, name, d.rent);
  },
  /** 選他租哪幾台：on 加上去、off 拿掉；別人在租的不能直接蓋掉 */
  assign({ men, floors }, d) {
    const name = person(d.name); if (!int(0, 1_000_000)(d.rent)) throw bad('租金不正確');
    for (const { d: f, x } of places(floors, d.off)) { if (x.name !== name) throw changed(); leave(f, x); }
    for (const { d: f, x } of places(floors, d.on)) {
      if (x.name === name) continue;
      if (x.name && !OWN.includes(x.name)) throw new HttpError(409, `${numOf(x)} 號台現在是 ${x.name} 在租，先把那台變空台`);
      leave(f, x); Object.assign(x, { name, rent: d.rent, since: monthNow() });
    }
    listed(men, name, d.rent);
  },
  /** 剛進來的新台主：from 哪天進來；提早的天數多收 extra[店]（沒帶就照公式）；acts[店] 要收哪幾版活動費（可以預繳還沒開的下一版） */
  join({ men, floors, cfg }, d) {
    const name = person(d.name), all = places(floors, d.at, true), t = Date.parse(`${d.from}T00:00:00+08:00`); if (all.some(({ x }) => x.name !== name)) throw changed();
    if (typeof d.from !== 'string' || !/^20\d{2}-\d{2}-\d{2}$/.test(d.from) || !(Math.abs(t - Date.now()) < 92 * 86_400_000) || new Date(`${d.from}T00:00:00Z`).toISOString().slice(0, 10) !== d.from) throw bad('日期不正確，只能選前後三個月');
    for (const { d: f, x } of all) {
      const s = Object.keys(floors).find(k => floors[k] === f), j = joinOf(d.from, men.find(m => m.name === name)?.day?.[s] ?? cfg.day?.[s] ?? 15), a = d.extra?.[s] ?? extraOf(x.rent, j.days), vs = d.acts?.[s] ?? [], known = cfg.vers?.[s] ?? [];
      if (!int(0, 1_000_000)(a) || !list(VER, 5)(vs)) throw bad('資料格式不正確');
      if (f.paid[j.since]?.[x.id]?.n === name) throw new HttpError(409, `${numOf(x)} 號台已經繳過了，先改回沒繳再改日期`);
      x.since = j.since; x.from = d.from; if (j.days && a) x.extra = { days: j.days, a }; else delete x.extra;
      for (const v of vs) owe(f, x, v, known.find(q => q.v === v)?.fee ?? feeOf(cfg, s), !known.some(q => q.v === v));
    }
  },
  /** 開新的一版活動費：有人租的每台都收一次（租金 0 的也要），公司台和空台不收，預繳過的不重複。skip：只記現在第幾版，不收錢。undo：拿掉最新那一版 */
  act(all, d, by) {
    const { floors, cfg } = all, s = d.store, f = Object.hasOwn(floors, s) && floors[s]; if (!f) throw new HttpError(404, '這間店還沒有場地圖');
    if (!VER(d.v)) throw bad('版數要寫數字'); const l = (cfg.vers ??= {})[s] ??= [];
    if (d.undo) {
      if (l.at(-1)?.v !== d.v) throw new HttpError(409, '只能拿掉最新的那一版，請重新打開'); const o = f.act?.[d.v] ?? {};
      if (Object.values(o).flat().some(q => q.at && !q.pre)) throw new HttpError(409, '這一版已經有人繳了，不能拿掉');
      for (const id of Object.keys(o)) { o[id] = o[id].filter(q => q.pre); if (!o[id].length) delete o[id]; } if (f.act && !Object.keys(o).length) delete f.act[d.v];
      l.pop(); return;
    }
    if (l.some(q => Number(q.v) >= Number(d.v))) throw new HttpError(409, `已經到第 ${l.at(-1).v} 版了，新的要比它大`);
    const fee = d.fee ?? feeOf(cfg, s); if (!int(0, 1_000_000)(fee)) throw bad('活動費不正確');
    // 公司台不算版費，要記就自己到「記支出」記公版費
    l.push({ v: d.v, fee, at: Date.now() }); cfg.vers[s] = l.slice(-60);
    if (!d.skip && fee) { for (const x of f.items) if (x.name && !OWN.includes(x.name)) owe(f, x, d.v, fee); if (cfg.sent) delete cfg.sent[monthNow()]; if (cfg.sentAt?.[monthNow()]) delete cfg.sentAt[monthNow()][s]; }      // 多了一筆，帳單可以再傳一次
    for (const k of Object.keys(f.act ?? {}).sort((a, b) => a - b).slice(0, -60)) delete f.act[k];
  },
  paid({ floors }, d, by) {
    const name = person(d.name), all = places(floors, d.at, true);
    if (all.some(({ x }) => x.name !== name)) throw changed();
    if (!d.paid && all.some(({ d: f, x }) => { const p = f.paid[effMonth(x, d.month)]?.[x.id]; return p && p.n !== name; })) throw changed();
    for (const f of new Set(all.map(q => q.d))) floorEdit.paid(f, { ids: all.filter(q => q.d === f).map(q => q.x.id), month: d.month, paid: d.paid, what: d.what }, by);
  },
  /** 改名字或租金：每一間店一起改，繳過的紀錄也跟著改名字；租金沒帶就不動 */
  edit(all, d) {
    const name = person(d.name), to = person(d.to); if (d.rent !== undefined && !int(0, 1_000_000)(d.rent)) throw bad('租金不正確');
    let rent = all.men.find(x => x.name === to)?.rent ?? all.men.find(x => x.name === name)?.rent;
    for (const f of Object.values(all.floors)) if (f) {
      for (const x of f.items) if (x.name === name) { x.name = to; if (d.rent !== undefined) x.rent = d.rent; rent ??= x.rent; }
      if (to !== name) for (const m of Object.values(f.paid)) for (const p of Object.values(m)) if (p.n === name) p.n = to;
      if (to !== name) for (const o of Object.values(f.act ?? {})) for (const l of Object.values(o)) for (const q of l) if (q.n === name) q.n = to;
    }
    if (rent === undefined && d.rent === undefined) throw new HttpError(404, '找不到這個台主');
    const was = all.men.find(x => x.name === name);
    if (to !== name) all.men = all.men.filter(x => x.name !== name);
    listed(all.men, to, d.rent ?? rent);
    // 綁定的 LINE 和計費日跟著人走
    if (to !== name && was) { const now = all.men.find(x => x.name === to); if (was.links) now.links = [...(now.links ?? []), ...was.links]; if (was.day) now.day = { ...was.day, ...now.day }; }
  },
  drop(all, d) {
    const name = person(d.name); all.gone.push(...(all.men.find(x => x.name === name)?.links ?? []).map(l => l.id)); all.men = all.men.filter(x => x.name !== name);
    for (const f of Object.values(all.floors)) for (const x of f?.items ?? []) if (x.name === name) leave(f, x);
  },
  /** 每間店的活動費（每台）、第幾版、幾號開始算 */
  cfg({ cfg, floors }, d) {
    for (const [k, ok] of [['fee', int(0, 1_000_000)], ['ver', str(10)], ['day', int(1, 31)]]) if (d[k] !== undefined) {
      if (!d[k] || typeof d[k] !== 'object' || !Object.entries(d[k]).every(([s, v]) => Object.hasOwn(floors, s) && ok(v))) throw bad('收費設定不正確');
      cfg[k] = { ...cfg[k], ...Object.fromEntries(Object.entries(d[k]).map(([s, v]) => [s, typeof v === 'string' ? clean(v.trim()) : v])) };
    }
    // 匯款帳號：每間店可以不一樣。b 銀行、a 帳號、h 戶名；帳號清空就是不放
    if (d.bank !== undefined) {
      if (!d.bank || typeof d.bank !== 'object' || !Object.entries(d.bank).every(([s, v]) => Object.hasOwn(floors, s) && v && str(20)(v.b) && str(20)(v.h) && str(24)(v.a) && (!v.a.trim() || /^\d[\d -]{4,22}\d$/.test(v.a.trim())))) throw bad('匯款帳號不正確，帳號只能是數字');
      cfg.bank = { ...cfg.bank }; for (const [s, v] of Object.entries(d.bank)) if (v.a.trim()) cfg.bank[s] = { b: clean(v.b.trim()), a: v.a.trim(), h: clean(v.h.trim()) }; else delete cfg.bank[s];
    }
  },
  /** 某個人在某間店的計費日和大家不一樣 */
  day({ men, floors }, d) {
    const m = men.find(x => x.name === d.name); if (!m) throw new HttpError(404, '找不到這個台主');
    if (!d.day || typeof d.day !== 'object' || !Object.entries(d.day).every(([s, v]) => Object.hasOwn(floors, s) && int(1, 31)(v))) throw bad('日期不正確');
    m.day = { ...m.day, ...d.day };
  },
  unlink(all, d) {
    const m = all.men.find(x => x.name === d.name), l = m?.links?.find(x => x.id === d.id); if (!l) throw new HttpError(404, '這個 LINE 已經取消綁定了');
    m.links = m.links.filter(x => x !== l); if (!m.links.length) delete m.links; all.gone.push(l.id);
  },
};

export function createApi() {
  const api = new Hono();

  api.get('/me', async c => { const { id, name, picture, role, edit, code } = c.var.user; return c.json({ name, picture, role, edit, code, tenant: !!(await c.var.store.tenantIndex(id))?.owner }); });
  api.post('/join', c => c.body(null, 204));      // 台主要申請記帳：走到這裡就已經變成等審核了
  api.post('/reapply', async c => { await c.var.store.reapply(c.var.user.id); return c.body(null, 204); });
  api.use('*', requireMember);

  /* ── 人員審核：開發者和管理員。兩種權限一樣，只是不能改自己的；開發者不在名單裡，誰都動不到 ── */
  api.get('/members', checker, async c => c.json((await c.var.store.members(c.var.user.ledger)).map(({ owner, ...m }) => ({ ...m, code: hash(m.id).slice(0, 6) }))));
  api.put('/members/:id', checker, async c => {
    const { ledger } = c.var.user, id = c.req.param('id'), s = await c.var.store.machines(ledger);
    if (!/^[\w-]{1,64}$/.test(id)) throw new HttpError(404, '找不到這個人');
    const d = memberData(await readJson(c), s?.stores?.length ? s.stores.map(x => x.id) : ['S0']);
    if (id === c.var.user.id) throw new HttpError(403, '不能改自己的權限');
    await c.var.store.setMember(ledger, id, d); syncLater(c, [id], hash);
    return c.body(null, 204);
  });

  api.get('/records', async c => {
    const allow = c.var.user.role === 'staff' && (await scope(c)).allow, id = c.var.user.ledger;
    const json = allow ? J((await c.var.store.records(id)).map(p => Object.fromEntries(Object.entries(p).filter(([, r]) => allow(r))))) : await c.var.store.recordsJson(id);
    return c.body(hideInRecords(json, id), 200, { 'Content-Type': 'application/json; charset=utf-8' });
  });
  api.post('/records/batch', canEdit, async c => {
    const { ledger, role, code } = c.var.user, by = signer(c.var.user), ops = checkOps((await readJson(c))?.ops);
    for (const o of ops) if (o.op === 'add') Object.assign(o.data, { by, byId: code });      // 誰登記的由伺服器寫，不能冒名
    // 改過金額、洞數或名稱的，記下是誰改的
    if (by) for (const o of ops) if (o.op === 'update' && ['amount', 'holes', 'desc'].some(k => k in o.data)) o.data.editBy = by;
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

  /* ── 貨的清單：能記帳的都能新增、改價格；改名和刪除只有管理員 ── */
  api.get('/goods', async c => c.json(await c.var.store.goods(c.var.user.ledger)));
  api.put('/goods', canEdit, async c => {
    const d = await readJson(c), name = v => str(40)(v) && !!v.trim();
    if (!d || !name(d.n) || !(d.was === undefined || name(d.was)) || !Number.isInteger(d.a) || d.a < 0 || d.a > 9_999_999 || !FIELDS.img(d.img)) throw bad('貨的名稱、價格或照片不正確');
    const n = clean(d.n.trim()), was = d.was === undefined ? n : clean(d.was.trim()), at = Date.now();
    if (was !== n && c.var.user.role === 'staff') throw new HttpError(403, '只有管理員可以改貨的名稱');
    return c.json(await c.var.store.editGoods(c.var.user.ledger, l => {
      if (was !== n && l.some(g => g.n === n && !g.off)) throw new HttpError(409, '已經有同名的貨');
      const rest = l.filter(g => g.n !== n && g.n !== was);
      l.splice(0, l.length, ...rest, ...(was !== n ? [{ n: was, off: true, at }] : []), { n, a: d.a, img: d.img, at });
    }));
  });
  api.put('/goods/drop', canEdit, boss, async c => {
    const d = await readJson(c);
    if (!d || !str(200)(d.n) || !d.n.trim()) throw bad('貨的名稱不正確');
    const n = clean(d.n);
    return c.json(await c.var.store.editGoods(c.var.user.ledger, l => { l.splice(0, l.length, ...l.filter(g => g.n !== n), { n, off: true, at: Date.now() }); }));
  });

  /* ── 中獎登記：能記帳的都能登記自己那間店；開新的一張、改獎項只有管理員 ── */
  const boardStore = async c => {
    const { role, stores } = c.var.user, id = await floorStore(c);
    if (role === 'staff' && !stores.includes(id)) throw new HttpError(403, '你不能看這間店');
    return id;
  };
  /* 中獎登記：店長只能用自己的店，可以登記中獎；開新的板、改獎項要管理員 */
  api.get('/boards/:store', async c => {
    const s = await boardStore(c), b = await c.var.store.board(c.var.user.ledger, s);
    // 以前開的板沒有記第幾版，就看活動費現在開到第幾版
    if (b.cur && !b.cur.ver) { const v = (await c.var.store.tenants(c.var.user.ledger, [s])).cfg?.vers?.[s]?.at(-1)?.v; if (v) b.ver = v; }
    return c.json(b);
  });
  api.post('/boards/:store/share', canEdit, async c => {
    const store = await boardStore(c), b = await readBody(c, 900_000);
    if (mimeOf(b) !== 'image/jpeg') throw bad('圖片格式不正確');
    return c.json({ url: `/api/share/${await c.var.store.addShare(c.var.user.ledger, store, 'image/jpeg', b)}` }, 201);
  });
  api.put('/boards/:store/:what', canEdit, async c => {
    const what = c.req.param('what'), d = await readJson(c), u = c.var.user;
    if (!Object.hasOwn(boardEdit, what) || !d || typeof d !== 'object') throw bad('資料格式不正確');
    if (['new', 'edit'].includes(what) && u.role === 'staff') throw new HttpError(403, '只有管理員可以開新的一張或改獎項');
    // 換新的一張，活動費跟著開新的一版：台主每台收一次，公司台不算
    if (what === 'new' && d.act) {
      const s = await boardStore(c), v = d.act.v; if (!VER(v)) throw bad('活動費要寫第幾版');
      return c.json((await c.var.store.editTenants(u.ledger, [s], all => { const o = all.board.cur; if (o && !o.ver) o.ver = all.cfg.vers?.[s]?.at(-1)?.v; boardEdit.new(all.board, { ...d, ver: v }, { by: signer(u), byId: u.code }); tenantEdit.act(all, { store: s, v }, signer(u)); }, s)).board);
    }
    return c.json(await c.var.store.editBoard(u.ledger, await boardStore(c), b => boardEdit[what](b, d, { by: signer(u), byId: u.code, staff: u.role === 'staff' })));
  });

  /* ── 場地圖：誰租哪一台、繳錢了沒，開發者和管理員看得到 ── */
  const floorStore = async c => {
    const id = c.req.param('store'), s = await c.var.store.machines(c.var.user.ledger);
    if (!(s?.stores?.length ? s.stores.map(x => x.id) : ['S0']).includes(id)) throw new HttpError(404, '找不到這間分店');
    return id;
  };
  api.get('/floor/:store', floorOk, async c => hidden(c, await c.var.store.floor(c.var.user.ledger, await floorStore(c))));
  api.put('/floor/:store/:what', floorOk, async c => {
    const what = c.req.param('what'), d = await readJson(c), id = await floorStore(c);
    if (!Object.hasOwn(floorEdit, what) || !d || typeof d !== 'object') throw bad('資料格式不正確');
    const f = await c.var.store.editFloor(c.var.user.ledger, id, f => floorEdit[what](f, d, signer(c.var.user))); if (what === 'paid' && d.paid) await settle(c, c.var.user.ledger, [id]);
    return hidden(c, f);
  });

  const storeIds = async c => { const s = await c.var.store.machines(c.var.user.ledger); return s?.stores?.length ? s.stores.map(x => x.id) : ['S0']; };
  const tenantsAll = async c => { const s = await storeIds(c), [all, asks, care] = await Promise.all([c.var.store.tenants(c.var.user.ledger, s), c.var.store.tenantAsks(), c.var.store.care(c.var.user.ledger, s)]); return { ...all, asks, care: careFor(all, care), pays: waiting(all, care), checked: checked(all, care) }; };
  /* ── 每一台這個月做了幾版：管理員、店長（只有自己的店）在地圖上點一台記。只給名字和次數，不給租金和繳費 ── */
  const COMPANY = '公司台';
  const fillOf = (p, me) => p && { id: p.id, at: p.at, ...(p.b === me && { mine: true }) };
  const fixOf = f => f && { why: f.why, note: f.note, at: f.at };
  const versAll = async c => {
    const u = c.var.user, s = await c.var.store.machines(u.ledger), list = (s?.stores?.length ? s.stores : [{ id: 'S0', name: s?.shop?.branch ?? '' }]).filter(x => u.role !== 'staff' || u.stores.includes(x.id)), ids = list.map(x => x.id);
    const [all, raw] = await Promise.all([c.var.store.tenants(u.ledger, ids), c.var.store.care(u.ledger, ids)]), care = careFor(all, raw), shown = n => all.men.find(m => m.name === n)?.links?.[0]?.n ?? n;
    return { now: monthNow(), edit: u.role === 'dev' || !!u.edit, shops: list.map(x => { const f = all.floors[x.id]; return { id: x.id, name: x.name || '', ...(f?.v >= 4 && { map: { v: f.v, w: f.w, h: f.h, walls: f.walls, doors: f.doors, items: f.items.map(q => ({ id: q.id, no: q.no, x: q.x, y: q.y, r: q.r, big: q.big || undefined, quad: q.quad || undefined, white: q.white, n: q.name ? shown(q.name) : undefined, t: (q.name && q.name !== COMPANY) || undefined, vers: care[x.id]?.[q.id]?.vers, fix: fixOf(care[x.id]?.[q.id]?.fix), fill: fillOf(care[x.id]?.[q.id]?.fill?.[0], u.code) })) } }) }; }) };
  };
  /** 不是台主自己報的：算場主這邊報的，修好了會通知租那台的人 */
  const bossReport = async (c, store, id) => {
    const u = c.var.user, [s, { floors }] = await Promise.all([c.var.store.machines(u.ledger), c.var.store.tenants(u.ledger, [store])]), x = floors[store]?.items.find(q => q.id === id); if (!x) throw new HttpError(404, '找不到這台');
    await report(c, { owner: u.ledger, store, id, by: u.ledger, n: u.role === 'dev' ? '場主' : `${u.role === 'admin' ? '管理員' : '店長'} ${u.name}`, p: null, at: s?.stores?.find(q => q.id === store) ?? { name: s?.shop?.branch ?? '' }, no: x.no ?? Number(id.slice(1)) });
  };
  const versEdit = make => async c => {
    const { store, id } = c.req.param(), u = c.var.user; if (!(await storeIds(c)).includes(store) || !/^F\d{1,6}$/.test(id)) throw bad('資料格式不正確');
    if (u.role === 'staff' && !u.stores.includes(store)) throw new HttpError(403, '你不能看這間店');
    const x = (await c.var.store.tenants(u.ledger, [store])).floors[store]?.items.find(q => q.id === id); if (!x) throw new HttpError(404, '找不到這台');
    if (!x.name || x.name === COMPANY) throw new HttpError(409, x.name ? '公司台在「結算」記' : '這台還沒有人租');
    await c.var.store.editCare(u.ledger, store, d => { const q = d[id] ??= {}; q.vers = make(q.vers ?? [], x.name, signer(u)); return {}; });
    return hidden(c, await versAll(c));
  };
  swapStaff(api, hidden);
  coinRoutes(api, { canEdit, signer });
  api.get('/raffle-key', boss, async c => c.json({ key: await c.var.store.raffleKey(c.var.user.ledger, newKey()) }));
  costRoutes(api, { canEdit, signer, boss, clean, feeOf, mine: OWN.slice(0, 2) });
  api.get('/vers', async c => hidden(c, await versAll(c)));
  api.post('/vers/:store/:id', canEdit, versEdit((l, n, by) => [...l, { at: Date.now(), n, by }].slice(-60)));
  /** 店長在自己店的地圖上報修，哪一台都可以；只能看的店長也能報。已經在修的不蓋掉 */
  api.post('/vers/:store/:id/fix', async c => {
    const { store, id } = c.req.param(), u = c.var.user; if (!(await storeIds(c)).includes(store) || !/^F\d{1,6}$/.test(id)) throw bad('資料格式不正確');
    if (u.role === 'staff' && !u.stores.includes(store)) throw new HttpError(403, '你不能看這間店');
    if ((await c.var.store.care(u.ledger, [store]))[store]?.[id]?.fix) throw new HttpError(409, '這台已經在報修了');
    await bossReport(c, store, id); return hidden(c, await versAll(c));
  });
  /** 回補圖：管理員、店長幫哪一台放都可以（店長只有自己的店）。自己放的能刪，管理員也能刪店長放的，台主放的只有台主能刪 */
  const fillAt = async c => {
    const { store, id } = c.req.param(), u = c.var.user; if (!(await storeIds(c)).includes(store) || !/^F\d{1,6}$/.test(id)) throw bad('資料格式不正確');
    if (u.role === 'staff' && !u.stores.includes(store)) throw new HttpError(403, '你不能看這間店');
    return { store, id, u };
  };
  api.post('/vers/:store/:id/fill', async c => {
    const { store, id, u } = await fillAt(c), x = (await c.var.store.tenants(u.ledger, [store])).floors[store]?.items.find(q => q.id === id); if (!x) throw new HttpError(404, '找不到這台');
    if (!x.name) throw new HttpError(409, '這台是空台，不用放回補圖');
    await addFill(c, u.ledger, store, id, { by: u.code, n: signer(u), o: x.name }); return hidden(c, await versAll(c));
  });
  api.delete('/vers/:store/:id/fill/:pic', async c => {
    const { store, id, u } = await fillAt(c), pic = c.req.param('pic');
    await c.var.store.editCare(u.ledger, store, d => {
      const q = d[id] ?? {}, x = (q.fill ?? []).find(p => p.id === pic); if (!x) throw new HttpError(404, '這張已經刪掉了');
      if (!x.o || (u.role === 'staff' && x.by !== u.code)) throw new HttpError(403, x.o ? '只能刪自己放的' : '這張是台主放的，要請他自己刪');
      q.fill = q.fill.filter(p => p !== x); return { del: [pic] };
    });
    return hidden(c, await versAll(c));
  });
  /** 記錯了：拿掉這個月最後一次，以前的月份不動 */
  api.delete('/vers/:store/:id', canEdit, versEdit((l, n) => { const i = l.findLastIndex(v => v.n === n && monthOf(v.at) === monthNow()); if (i < 0) throw new HttpError(409, '這個月沒有可以減的'); return l.filter((_, k) => k !== i); }));

  api.get('/tenants', floorOk, async c => hidden(c, await tenantsAll(c)));
  api.get('/tenants/bot', floorOk, async c => c.json(await botState(c)));
  /** 綁定連結：14 天內有效，用一次就沒了 */
  api.post('/tenants/invite', floorOk, async c => {
    const name = person((await readJson(c))?.name), u = c.var.user, ids = await storeIds(c), all = await c.var.store.tenants(u.ledger, ids);
    if (!all.men.some(x => x.name === name)) {      // 只在地圖上有名字的，先補進名單
      const x = Object.values(all.floors).flatMap(f => f?.items ?? []).find(q => q.name === name); if (!x) throw new HttpError(404, '找不到這個台主');
      await c.var.store.editTenants(u.ledger, ids, q => { if (!q.men.some(y => y.name === name)) listed(q.men, name, x.rent ?? 0); });
    }
    const token = newToken(); await c.var.store.invite(u.ledger, name, hash(token));
    return c.json({ token }, 201);
  });
  api.post('/tenants/match', floorOk, async c => {
    const d = await readJson(c), u = c.var.user; if (!d || !/^[\w-]{1,64}$/.test(d.id)) throw bad('資料格式不正確');
    await c.var.store.matchTenant(u.ledger, d.id, d.name === null ? null : person(d.name)); syncLater(c, [d.id], hash);
    return hidden(c, await tenantsAll(c));
  });
  /** 場主幫忙報修：任何一台都可以，圖卡傳給場主自己，再轉給維修的人 */
  api.post('/tenants/fix/:store/:id', floorOk, async c => {
    const { store, id } = c.req.param(); if (!(await storeIds(c)).includes(store) || !/^F\d{1,6}$/.test(id)) throw bad('資料格式不正確');
    await bossReport(c, store, id);
    return hidden(c, await tenantsAll(c));
  });
  api.post('/tenants/fixed', floorOk, async c => {
    const d = await readJson(c), ids = await storeIds(c); if (!ids.includes(d?.store) || !/^F\d{1,6}$/.test(d.id)) throw bad('資料格式不正確');
    let was; await c.var.store.editCare(c.var.user.ledger, d.store, q => { was = q[d.id]?.fix; return fixed(q, d.id); });
    // 修好了，傳圖卡給報修的那個人；場主自己報的，就傳給租那台的人（沒綁定或公司台就不傳，told 是 null）
    const [all, s] = await Promise.all([tenantsAll(c), c.var.store.machines(c.var.user.ledger)]), x = all.floors[d.store]?.items.find(q => q.id === d.id), at = s?.stores?.find(q => q.id === d.store) ?? { name: s?.shop?.branch ?? '' };
    const to = was.by === c.var.user.ledger && !all.men.some(m => m.name === x?.name && m.links?.some(l => l.id === was.by)) ? (all.men.find(m => m.name === x?.name)?.links ?? []).map(l => l.id) : [was.by];
    const sent = await Promise.all(to.map(id => tell(c, 'done', id, { store: d.store, id: d.id, at, no: x?.no ?? Number(d.id.slice(1)), n: (s?.shop?.name || '再夾5分鐘').replace(/^在夾/, '再夾') }, was.why, '修好了，現在可以正常使用').catch(e => { console.error(e.message); return false; }))), told = to.length ? sent.some(Boolean) : null;
    return hidden(c, { ...all, told });
  });
  /** 台主回報繳費：看過後五碼或截圖，按收到了（那個月的全部登記繳了）或沒收到 */
  api.post('/tenants/pay/:store/:id', floorOk, async c => {
    const { store, id } = c.req.param(), u = c.var.user, ids = await storeIds(c), yes = (await readJson(c))?.ok; if (!ids.includes(store) || typeof yes !== 'boolean') throw bad('資料格式不正確');
    const r = (await tenantsAll(c)).pays.find(q => q.store === store && q.id === id); if (!r) throw new HttpError(409, '這筆已經處理過了，或他已經沒有欠了');
    if (yes) {
      if (r.due !== r.a) throw new HttpError(409, `他回報的時候是 ${r.a.toLocaleString('en-US')}，現在欠 ${r.due.toLocaleString('en-US')}，金額不一樣了。點地圖上他那台，一項一項按繳了`);
      await c.var.store.editTenants(u.ledger, ids, all => { const f = all.floors[store], at = f.items.filter(x => x.name === r.name && (r.w === 'act' ? actsOwed(x, f).length : stateOf(x, f, r.m, monthNow()).k === 'b')).map(x => x.id); if (!at.length || dueOf(r.name, f, r.m, r.w) !== r.a) throw new HttpError(409, '剛剛有人改過，重新打開再看一次'); tenantEdit.paid(all, { name: r.name, month: r.w === 'act' ? monthNow() : r.m, paid: true, what: r.w ?? 'all', at: { [store]: at } }, signer(u)); });
    }
    await c.var.store.editCare(u.ledger, store, d => { const q = d.pay?.find(x => x.id === id); if (q) { q.end = yes ? 'ok' : 'no'; q.endAt = Date.now(); q.who = signer(u); } return {}; });
    return hidden(c, await tenantsAll(c));
  });
  api.post('/tenants/send', floorOk, async c => {
    const d = await readJson(c), u = c.var.user, name = person(d?.name);
    if (!MONTH(d.month) || !/^\/api\/share\/[0-9a-f-]{36}$/.test(d.url) || !int(1, 4000)(d.w) || !int(1, 6000)(d.h) || !str(380)(d.alt) || !d.alt) throw bad('帳單資料不正確');
    const ids = await storeIds(c), all = await c.var.store.tenants(u.ledger, ids), man = all.men.find(x => x.name === name); if (d.store !== undefined && !ids.includes(d.store)) throw new HttpError(404, '找不到這間分店');
    if (!man?.links?.length) throw new HttpError(409, `${name} 還沒綁定`);
    const out = await sendBill(c, man.links, { ...d, bank: all.cfg.bank?.[d.store] });
    if (out.some(x => !x.why)) await c.var.store.editTenants(u.ledger, ids, ({ cfg }) => { const s = cfg[d.store ? 'sentAt' : 'sent'] ??= {}, m = s[d.month] ??= {}; (d.store ? m[d.store] ??= {} : m)[name] = Date.now();      // 帳單一間店一張，各自記傳過了沒
      for (const k of Object.keys(s).sort().slice(0, -6)) delete s[k]; });
    return c.json(out);
  });
  api.put('/tenants/:what', floorOk, async c => {
    const what = c.req.param('what'), d = await readJson(c);
    if (!Object.hasOwn(tenantEdit, what) || !d || typeof d !== 'object') throw bad('資料格式不正確');
    let gone = [];
    const now = await c.var.store.editTenants(c.var.user.ledger, await storeIds(c), all => { tenantEdit[what](all, d, signer(c.var.user)); gone = [...all.gone]; });
    if (what === 'edit') { const from = person(d.name), to = person(d.to); if (from !== to) for (const s of await storeIds(c)) if (Object.values((await c.var.store.care(c.var.user.ledger, [s]))[s] ?? {}).some(q => q.vers?.some(v => v.n === from))) await c.var.store.editCare(c.var.user.ledger, s, q => { for (const x of Object.values(q)) for (const v of x.vers ?? []) if (v.n === from) v.n = to; return {}; }); }      // 做了幾版也跟著改名字
    if (gone.length) syncLater(c, gone, hash); if (what === 'paid' && d.paid) await settle(c, c.var.user.ledger, Object.keys(d.at ?? {}));
    return hidden(c, now);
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

/** 不用登入就看得到的分享圖，只有號碼，沒有中獎人的名字 */
export async function sharedImage(c) {
  const id = c.req.param('id');
  if (!UUID.test(id)) throw new HttpError(404, '找不到這張圖');
  const { mime, data } = await c.var.store.share(id);
  return c.body(data, 200, { 'Content-Type': mime, 'Cache-Control': 'public, max-age=31536000, immutable' });
}
