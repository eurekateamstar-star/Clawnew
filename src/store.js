import { randomBytes, randomUUID } from 'node:crypto';
import { HttpError } from './firestore.js';

const missing = () => new HttpError(404, '找不到這筆資料');
const LIMIT = { records: 20_000, images: 1000, packRecords: 300, packBytes: 400_000, packMax: 900_000 };
const BOOKED = ['income', 'scratch_normal', 'expense', 'rent', 'sell_income'];    // 人登記的帳；獎品和結算由程式更新
const NEW_META = { pack: 1, count: 0, images: {} };

/** 把一個 LINE 綁到名單上的人；一個 LINE 只能是一個台主 */
function linkTo(men, name, link) {
  const man = men.find(x => x.name === name), other = men.find(x => x.links?.some(l => l.id === link.id));
  if (!man) throw new HttpError(404, '名單上找不到這個台主，請跟場主再要一次連結');
  if (other && other !== man) throw new HttpError(409, `你已經綁定成「${other.name}」了，要換請找場主`);
  if (other) return;
  if ((man.links?.length ?? 0) >= 5) throw new HttpError(409, '這個台主綁定太多人了，請找場主');
  (man.links ??= []).push({ ...link, at: Date.now() });
}

/*
  Firestore 的資料位置（名稱都以 claw 開頭，不會碰到舊版的 records、settings）
    clawSessions/{雜湊}              登入狀態
    clawUsers/{LINE 使用者 ID}       名稱、大頭貼
      ledger/{包號}                  紀錄，每包最多 300 筆
      settings/machines              機台設定、分店
      settings/meta                  目前包號、總筆數、每張照片被幾筆紀錄使用
      floors/{分店}                  場地圖：每台的位置、方向、租客、每個月繳了沒
      settings/tenants               台主名單：名字、一台的月租、綁定的 LINE（links）
      settings/rent                  活動費、第幾版、幾號開始算、帳單傳過了沒
    clawTenants/{LINE 使用者 ID}     這個人是哪一本帳的台主；還沒配對的是申請
    clawInvites/{雜湊}               綁定連結，用一次就刪
    clawRaffles/{鑰匙}               摸彩券印過的號碼；鑰匙記在 settings/raffle
      images/{id}、photos/{id}       縮圖、大圖
    clawMembers/{LINE 使用者 ID}     審核狀態：身分、可以看哪幾間、能不能記帳、帳本是誰的

  為什麼要打包：Firestore 依讀取的文件數計費，而介面每次更新都會讀全部紀錄。
  打包後 3000 筆只要讀 10 次左右，不打包就要 3000 次。
  紀錄 id 的格式是「包號-亂數」，看 id 就知道在哪一包。
*/
export function createStore(db) {
  const user = uid => `clawUsers/${uid}`;
  const parse = (d, empty) => d ? JSON.parse(d.json) : structuredClone(empty);

  return {
    ping: () => db.get('clawSessions/ping'),

    /* ── 使用者與登入 ── */
    async login({ id, name, picture }, tokenHash, days, quiet) {
      const old = await db.before('clawSessions', 'expiresAt', 50);
      await db.commit([
        ...old.map(db.delete),
        db.set(user(id), { name, picture, ...(!quiet && { lastLoginAt: new Date() }) }),
        db.set(`clawSessions/${tokenHash}`, { userId: id, name, picture, expiresAt: new Date(Date.now() + days * 86_400_000) }),
      ]);
    },
    async session(tokenHash) {
      const s = await db.get(`clawSessions/${tokenHash}`);
      return s && s.expiresAt > new Date() ? { id: s.userId, name: s.name, picture: s.picture } : null;
    },
    lineName: async uid => (await db.get(user(uid)))?.name,
    logout: tokenHash => db.commit([db.delete(`clawSessions/${tokenHash}`)]),

    /* ── 人員 ── */
    member: async uid => parse(await db.get(`clawMembers/${uid}`), null),
    /** 第一次進來就建立一筆等審核；之後只更新名稱和大頭貼，不動權限 */
    askJoin({ id, name, picture }) {
      const path = `clawMembers/${id}`;
      return db.transaction(async read => {
        const m = { ...parse((await read([path]))[0], { role: 'pending', stores: [], edit: false, owner: null, askedAt: Date.now() }), name, picture };
        return { writes: [db.set(path, { json: JSON.stringify(m) })], result: m };
      });
    },
    /** 被踢掉的人自己重新申請：回到等審核，權限要重新給 */
    reapply(id) {
      const path = `clawMembers/${id}`;
      return db.transaction(async read => {
        const m = parse((await read([path]))[0], null);
        if (m?.role !== 'blocked') return { writes: [] };
        return { writes: [db.set(path, { json: JSON.stringify({ ...m, role: 'pending', stores: [], edit: false, askedAt: Date.now() }) })] };
      });
    },
    async members(owner) {
      return (await db.list('clawMembers')).map(d => ({ id: d.id, ...JSON.parse(d.data.json) })).filter(m => !m.owner || m.owner === owner);
    },
    setMember(owner, id, { role, stores, edit }) {
      const path = `clawMembers/${id}`;
      return db.transaction(async read => {
        const m = parse((await read([path]))[0], null);
        if (!m || (m.owner && m.owner !== owner)) throw new HttpError(404, '找不到這個人');
        return { writes: [db.set(path, { json: JSON.stringify({ ...m, role, stores, edit, owner }) })] };
      });
    },

    /* ── 紀錄 ── */
    /** 直接回傳每一包的原始 JSON，由瀏覽器攤平排序，節省伺服器運算時間 */
    async recordsJson(uid) { return `[${(await db.list(`${user(uid)}/ledger`)).map(d => d.data.json).join(',')}]`; },

    async records(uid) { return (await db.list(`${user(uid)}/ledger`)).map(d => JSON.parse(d.data.json)); },

    /** 多筆一起寫入：全部成功或全部不寫。allow 決定這個人能不能碰某一筆（店長只能動自己的分店），mine 決定能不能刪或改這筆帳 */
    batch(uid, ops, allow = () => true, mine = () => true) {
      const metaPath = `${user(uid)}/settings/meta`, packPath = n => `${user(uid)}/ledger/${n}`;
      return db.transaction(async read => {
        const meta = parse((await read([metaPath]))[0], NEW_META);
        const packOf = id => Number(id.split('-')[0]);
        const need = new Set(ops.filter(o => o.id).map(o => packOf(o.id)));
        if (ops.some(o => o.op === 'add')) need.add(meta.pack);
        const packs = new Map();
        const nums = [...need];
        (await read(nums.map(packPath))).forEach((d, i) => packs.set(nums[i], parse(d, {})));

        const changed = new Set(), ids = [], dropped = [];
        const size = new Map([...packs].map(([n, p]) => [n, Buffer.byteLength(JSON.stringify(p))]));
        // 「@0」換成同一批第 0 筆真正的編號
        const real = d => {
          const out = { ...d };
          for (const k of ['prizeIds', 'oldPrizeIds']) if (out[k]) out[k] = out[k].map(x => x[0] === '@' ? ids[x.slice(1)] : x);
          return out;
        };
        for (const o of ops) {
          if (o.op === 'add') {
            if (!allow(o.data)) throw new HttpError(403, '你沒有這間分店的權限');
            if (o.data.img) {
              const key = o.data.img.slice(12);
              if (!Object.hasOwn(meta.images, key)) throw new HttpError(400, '找不到這張照片，請重新上傳');
              meta.images[key]++;
            }
            if (Object.keys(packs.get(meta.pack)).length >= LIMIT.packRecords || size.get(meta.pack) > LIMIT.packBytes) {
              packs.set(++meta.pack, {}); size.set(meta.pack, 2);
            }
            const id = `${meta.pack}-${randomBytes(8).toString('hex')}`;
            packs.get(meta.pack)[id] = real(o.data);
            size.set(meta.pack, size.get(meta.pack) + Buffer.byteLength(JSON.stringify(o.data)) + 40);
            changed.add(meta.pack); ids.push(id);
            meta.count++;
          } else {
            const n = packOf(o.id), pack = packs.get(n);
            const rec = Object.hasOwn(pack, o.id) ? pack[o.id] : null;
            if (rec && !allow(rec)) throw missing();
            ids.push(o.id);
            if (o.op === 'update') {
              if (!rec) throw missing();
              if (BOOKED.includes(rec.type) && !mine(rec)) throw new HttpError(403, '只能改自己登記的紀錄');
              Object.assign(rec, real(o.data));
              if (!allow(rec)) throw new HttpError(403, '你沒有這間分店的權限');
              changed.add(n);
            } else if (rec) {
              if (!mine(rec)) throw new HttpError(403, '只能刪除自己登記的紀錄');
              delete pack[o.id];
              changed.add(n);
              meta.count--;
              const key = rec.img?.slice(12);
              if (key && --meta.images[key] <= 0) { delete meta.images[key]; dropped.push(key); }   // 沒有獎品再用到的照片一起刪
            }
          }
        }
        if (meta.count > LIMIT.records && ops.some(o => o.op === 'add')) throw new HttpError(409, '紀錄數量已達上限');
        const writes = [];
        for (const n of changed) {
          const json = JSON.stringify(packs.get(n));
          if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去');
          writes.push(db.set(packPath(n), { json }));
        }
        for (const key of dropped) writes.push(db.delete(`${user(uid)}/images/${key}`), db.delete(`${user(uid)}/photos/${key}`));
        writes.push(db.set(metaPath, { json: JSON.stringify(meta) }));
        return { writes, result: ids };
      });
    },

    /* ── 機台設定 ── */
    machines: async uid => parse(await db.get(`${user(uid)}/settings/machines`), null),
    /** 機台照片和獎品照片共用同一份使用次數，換掉的照片沒有別處用到就刪除。make 拿到目前的設定，回傳要存的設定 */
    saveMachines(uid, make) {
      const path = `${user(uid)}/settings/machines`, metaPath = `${user(uid)}/settings/meta`;
      const keys = d => (d?.list ?? []).filter(m => m.img).map(m => m.img.slice(12));
      return db.transaction(async read => {
        const [old, m] = await read([path, metaPath]);
        const data = make(parse(old, null));
        const meta = parse(m, NEW_META), was = keys(parse(old, null)), now = keys(data), dropped = [];
        const writes = [db.set(path, { json: JSON.stringify(data) })];
        if (was.length || now.length) {
          for (const k of now) {
            if (!Object.hasOwn(meta.images, k)) throw new HttpError(400, '找不到這張照片，請重新上傳');
            meta.images[k]++;
          }
          for (const k of was) if (Object.hasOwn(meta.images, k) && --meta.images[k] <= 0) { delete meta.images[k]; dropped.push(k); }
          writes.push(db.set(metaPath, { json: JSON.stringify(meta) }), ...dropped.flatMap(k => [db.delete(`${user(uid)}/images/${k}`), db.delete(`${user(uid)}/photos/${k}`)]));
        }
        return { writes };
      });
    },

    /* ── 貨的清單：先建好、上獎時直接點。拿掉的留一筆 off，以前上過的獎才不會又跑出來 ── */
    goods: async uid => parse(await db.get(`${user(uid)}/settings/goods`), []),
    /** make 直接改清單；照片跟紀錄、機台共用同一份使用次數 */
    editGoods(uid, make) {
      const path = `${user(uid)}/settings/goods`, metaPath = `${user(uid)}/settings/meta`, keys = l => l.filter(g => g.img).map(g => g.img.slice(12));
      return db.transaction(async read => {
        const [old, m] = await read([path, metaPath]);
        const list = parse(old, []), meta = parse(m, NEW_META), was = keys(list), dropped = [];
        make(list);
        if (list.length > 500) throw new HttpError(409, '貨太多了，最多 500 種');
        const now = keys(list), writes = [db.set(path, { json: JSON.stringify(list) })];
        if (was.join() !== now.join()) {
          for (const k of now) {
            if (!Object.hasOwn(meta.images, k)) throw new HttpError(400, '找不到這張照片，請重新上傳');
            meta.images[k]++;
          }
          for (const k of was) if (Object.hasOwn(meta.images, k) && --meta.images[k] <= 0) { delete meta.images[k]; dropped.push(k); }
          writes.push(db.set(metaPath, { json: JSON.stringify(meta) }), ...dropped.flatMap(k => [db.delete(`${user(uid)}/images/${k}`), db.delete(`${user(uid)}/photos/${k}`)]));
        }
        return { writes, result: list };
      });
    },

    /* ── 中獎登記：每間店一張刮刮樂的板，換新的一張時舊的留著 ── */
    board: async (uid, store) => parse(await db.get(`${user(uid)}/boards/${store}`), { cur: null, past: [] }),
    editBoard(uid, store, make) {
      const path = `${user(uid)}/boards/${store}`;
      return db.transaction(async read => {
        const d = parse((await read([path]))[0], { cur: null, past: [] });
        make(d);
        const json = JSON.stringify(d);
        if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去');
        return { writes: [db.set(path, { json })], result: d };
      });
    },

    /* ── 兌幣機：每間店一份，{ C1: [紀錄] } ── */
    coins: async (uid, store) => parse(await db.get(`${user(uid)}/coins/${store}`), {}),
    editCoins(uid, store, make) {
      const path = `${user(uid)}/coins/${store}`;
      return db.transaction(async read => {
        const d = parse((await read([path]))[0], {}); make(d); const json = JSON.stringify(d);
        if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去'); return { writes: [db.set(path, { json })], result: d };
      });
    },

    /* ── 房租、水電、買貨、公版費：一年一份，全部分店放一起 ── */
    costs: async (uid, year) => parse(await db.get(`${user(uid)}/costs/${year}`), []),
    editCosts(uid, year, make) {
      const path = `${user(uid)}/costs/${year}`;
      return db.transaction(async read => {
        const l = parse((await read([path]))[0], []); make(l); const json = JSON.stringify(l);
        if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '這一年的支出太多筆了，存不進去'); return { writes: [db.set(path, { json })], result: l };
      });
    },

    /* ── 摸彩券印過的號碼：一本帳一把鑰匙，第一次打開才產生 ── */
    raffleKey(uid, fresh) {
      const path = `${user(uid)}/settings/raffle`;
      return db.transaction(async read => {
        const old = parse((await read([path]))[0], null); if (old) return { writes: [], result: old.key };
        return { writes: [db.set(path, { json: JSON.stringify({ key: fresh }) }), db.set(`clawRaffles/${fresh}`, { json: JSON.stringify({ log: [] }) })], result: fresh };
      });
    },
    raffle: async key => parse(await db.get(`clawRaffles/${key}`), null),
    editRaffle(key, make) {
      const path = `clawRaffles/${key}`;
      return db.transaction(async read => {
        const d = parse((await read([path]))[0], { log: [] }); make(d.log); const json = JSON.stringify(d);
        if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '印過的紀錄太多了，存不進去'); return { writes: [db.set(path, { json })], result: d };
      });
    },

    /** 分享到 LINE 的圖：收到的人沒有登入也要看得到，所以網址是猜不到的亂碼。每間店留最近 200 張（小卡一次用兩張） */
    addShare(uid, store, mime, data) {
      const path = `${user(uid)}/boards/${store}-share`, id = randomUUID();
      return db.transaction(async read => {
        const ids = [id, ...parse((await read([path]))[0], [])];
        return { result: id, writes: [db.set(`clawShares/${id}`, { mime, data }), db.set(path, { json: JSON.stringify(ids.slice(0, 200)) }), ...ids.slice(200).map(x => db.delete(`clawShares/${x}`))] };
      });
    },
    async share(id) {
      const d = await db.get(`clawShares/${id}`);
      if (!d) throw new HttpError(404, '找不到這張圖');
      return d;
    },

    /* ── 場地圖 ── */
    floor: async (uid, store) => parse(await db.get(`${user(uid)}/floors/${store}`), null),
    /** make 直接改目前的資料；搬位置、改租客、記繳錢各改各的，兩個人同時用不會互相蓋掉 */
    editFloor(uid, store, make) {
      const path = `${user(uid)}/floors/${store}`;
      return db.transaction(async read => {
        const d = parse((await read([path]))[0], { items: [], paid: {}, next: 1 });
        make(d);
        const json = JSON.stringify(d);
        if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去');
        return { writes: [db.set(path, { json })], result: d };
      });
    },

    /* ── 台主名單：同一個人在每一間店的台一起處理，全部成功或全部不寫 ── */
    async tenants(uid, stores) {
      const [men, cfg, ...docs] = await Promise.all([`settings/tenants`, `settings/rent`, ...stores.map(s => `floors/${s}`)].map(p => db.get(`${user(uid)}/${p}`)));
      return { men: parse(men, []), cfg: parse(cfg, {}), floors: Object.fromEntries(stores.map((s, i) => [s, parse(docs[i], null)])) };
    },
    /** board：同時要換的那張中獎板（換新的一張就開新的一版活動費），兩邊一起成功或一起沒動 */
    editTenants(uid, stores, make, board) {
      const paths = [`settings/tenants`, `settings/rent`, ...stores.map(s => `floors/${s}`), ...(board ? [`boards/${board}`] : [])].map(p => `${user(uid)}/${p}`);
      return db.transaction(async read => {
        const old = (await read(paths)).map(d => d?.json ?? null), [men, cfg, ...docs] = old.map((j, i) => j ? JSON.parse(j) : [[], {}][i] ?? null);
        const all = { men, cfg, gone: [], floors: Object.fromEntries(stores.map((s, i) => [s, docs[i]])), ...(board && { board: docs[stores.length] ?? { cur: null, past: [] } }) };
        make(all);
        const writes = [];
        for (const id of all.gone) writes.push(db.delete(`clawTenants/${id}`));      // 刪掉台主，綁定一起取消
        delete all.gone;
        [all.men, all.cfg, ...stores.map(s => all.floors[s]), ...(board ? [all.board] : [])].forEach((d, i) => {
          const json = d && JSON.stringify(d); if (!json || json === old[i] || (!old[i] && json === '{}')) return;
          if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去');
          writes.push(db.set(paths[i], { json }));
        });
        return { writes, result: all };
      });
    },

    /* ── 官方帳號選單 ── */
    menus: async () => parse(await db.get('clawMenus/now'), null),
    setMenus: m => db.commit([db.set('clawMenus/now', { json: JSON.stringify(m) })]),
    async tenantIds() { return (await db.list('clawTenants')).filter(d => JSON.parse(d.data.json).owner).map(d => d.id); },

    /* ── 台主綁定 ── */
    tenantIndex: async id => parse(await db.get(`clawTenants/${id}`), null),
    rentCfg: async uid => parse(await db.get(`${user(uid)}/settings/rent`), {}),
    async tenantAsks() { return (await db.list('clawTenants')).map(d => ({ id: d.id, ...JSON.parse(d.data.json) })).filter(x => x.ask).map(({ id, ask }) => ({ id, ...ask })); },
    askTenant(id, ask) {
      const path = `clawTenants/${id}`;
      return db.transaction(async read => {
        if (parse((await read([path]))[0], null)?.owner) throw new HttpError(409, '你已經綁定好了，請重新打開');
        return { writes: [db.set(path, { json: JSON.stringify({ ask: { ...ask, at: Date.now() } }) })] };
      });
    },
    async invite(owner, name, tokenHash) {
      const old = await db.before('clawInvites', 'expiresAt', 50);
      await db.commit([...old.map(db.delete), db.set(`clawInvites/${tokenHash}`, { owner, name, expiresAt: new Date(Date.now() + 14 * 86_400_000) })]);
    },
    /** 用連結綁定：連結用一次就沒了，按兩次不會出錯 */
    async bindTenant(tokenHash, link) {
      return db.transaction(async read => {
        const inv = `clawInvites/${tokenHash}`, idx = `clawTenants/${link.id}`, [i, x] = await read([inv, idx]);
        const was = parse(x, null);
        if (!i || !(i.expiresAt > new Date())) {
          if (was?.owner) return { writes: [], result: null };
          throw new HttpError(410, '這個綁定連結已經用過或過期了，請跟場主再要一次');
        }
        const path = `${user(i.owner)}/settings/tenants`, men = parse((await read([path]))[0], []);
        linkTo(men, i.name, link);
        return { writes: [db.delete(inv), db.set(path, { json: JSON.stringify(men) }), db.set(idx, { json: JSON.stringify({ owner: i.owner }) })], result: i.name };
      });
    },
    /** 場主替申請的人配對（name），或不要這個申請（name 是 null） */
    matchTenant(owner, id, name) {
      return db.transaction(async read => {
        const idx = `clawTenants/${id}`, path = `${user(owner)}/settings/tenants`, [x, m] = await read([idx, path]), ask = parse(x, null)?.ask;
        if (!ask) throw new HttpError(404, '這個申請已經處理過了');
        if (name === null) return { writes: [db.delete(idx)] };
        const men = parse(m, []); linkTo(men, name, { id, n: ask.name, p: ask.picture });
        return { writes: [db.set(path, { json: JSON.stringify(men) }), db.set(idx, { json: JSON.stringify({ owner }) })] };
      });
    },

    /* ── 每一台的狀況（報修、圖面、回補圖）── */
    async care(uid, stores) { const l = await Promise.all(stores.map(s => db.get(`${user(uid)}/care/${s}`))); return Object.fromEntries(stores.map((s, i) => [s, parse(l[i], {})])); },
    /** make 改資料，回傳 { add 新照片, del 要刪的照片編號 } */
    editCare(uid, store, make) {
      const path = `${user(uid)}/care/${store}`, pic = (k, id) => `${user(uid)}/care${k}/${id}`;
      return db.transaction(async read => {
        const d = parse((await read([path]))[0], {}), { add, del = [], open, shut } = make(d), json = JSON.stringify(d);
        if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去');
        return { writes: [db.set(path, { json }), ...(open ? [db.set(`clawFixes/${open.key}`, { json: JSON.stringify({ owner: open.owner, store: open.store, id: open.id }) })] : []), ...(shut ? [db.delete(`clawFixes/${shut}`)] : []), ...(add ? [db.set(pic('Thumbs', add.id), { mime: add.mime, kind: add.kind, by: add.by, data: add.thumb }), db.set(pic('Pics', add.id), { mime: add.mime, kind: add.kind, by: add.by, data: add.full })] : []), ...del.flatMap(id => [db.delete(pic('Thumbs', id)), db.delete(pic('Pics', id))])] };
      });
    },
    fixLink: async key => parse(await db.get(`clawFixes/${key}`), null),
    async carePic(uid, id, small) { const d = await db.get(`${user(uid)}/care${small ? 'Thumbs' : 'Pics'}/${id}`); if (!d) throw new HttpError(404, '找不到照片'); return d; },

    /* ── 照片 ── */
    addImage(uid, mime, thumb, full) {
      const metaPath = `${user(uid)}/settings/meta`, id = randomUUID();
      return db.transaction(async read => {
        const meta = parse((await read([metaPath]))[0], NEW_META);
        if (Object.keys(meta.images).length >= LIMIT.images) throw new HttpError(409, '照片數量已達上限');
        meta.images[id] = 0;
        return { result: id, writes: [
          db.set(metaPath, { json: JSON.stringify(meta) }),
          db.set(`${user(uid)}/images/${id}`, { mime, data: thumb }),
          db.set(`${user(uid)}/photos/${id}`, { mime, data: full }),
        ] };
      });
    },
    async image(uid, id, small) {
      const d = await db.get(`${user(uid)}/${small ? 'images' : 'photos'}/${id}`);
      if (!d) throw new HttpError(404, '找不到照片');
      return d;
    },
  };
}
