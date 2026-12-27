import { randomBytes, randomUUID } from 'node:crypto';
import { Firestore, Timestamp } from '@google-cloud/firestore';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const missing = () => new HttpError(404, '找不到這筆資料');
const LIMIT = { records: 20_000, images: 1000, packRecords: 300, packBytes: 400_000, packMax: 900_000 };

export function connect(serviceAccount) {
  if (process.env.FIRESTORE_EMULATOR_HOST) return new Firestore({ projectId: 'demo-claw' });
  let key;
  try { key = JSON.parse(serviceAccount); } catch { throw new Error('FIREBASE_SERVICE_ACCOUNT 不是完整的 JSON，請貼上整個金鑰檔的內容'); }
  if (!key.project_id || !key.client_email || !key.private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT 缺少欄位，請確認是「服務帳戶」的私密金鑰');
  return new Firestore({ projectId: key.project_id, credentials: { client_email: key.client_email, private_key: key.private_key } });
}

/*
  Firestore 的資料位置（名稱都以 claw 開頭，不會碰到舊版的 records、settings）
    clawSessions/{雜湊}              登入狀態
    clawUsers/{LINE 使用者 ID}       名稱、大頭貼
      ledger/{包號}                  紀錄，每包最多 300 筆
      settings/machines              機台設定
      settings/meta                  目前包號、總筆數、每張照片被幾筆紀錄使用
      images/{id}、photos/{id}       縮圖、大圖

  為什麼要打包：Firestore 依讀取的文件數計費，而介面每次更新都會讀全部紀錄。
  打包後 3000 筆只要讀 10 次左右，不打包就要 3000 次。
  紀錄 id 的格式是「包號-亂數」，看 id 就知道在哪一包。
*/
export function createStore(db) {
  const users = db.collection('clawUsers'), sessions = db.collection('clawSessions');
  const parse = (snap, empty) => snap.exists ? JSON.parse(snap.get('json')) : empty;

  return {
    ping: () => sessions.doc('ping').get(),

    /* ── 使用者與登入 ── */
    async login(profile, tokenHash, days) {
      const user = { name: profile.name, picture: profile.picture };
      const old = await sessions.where('expiresAt', '<', Timestamp.now()).limit(50).get();
      const b = db.batch();
      old.forEach(d => b.delete(d.ref));
      b.set(users.doc(profile.id), { ...user, lastLoginAt: Timestamp.now() }, { merge: true });
      b.set(sessions.doc(tokenHash), { ...user, userId: profile.id, expiresAt: Timestamp.fromMillis(Date.now() + days * 86_400_000) });
      await b.commit();
    },
    async session(tokenHash) {
      const s = (await sessions.doc(tokenHash).get()).data();
      return s && s.expiresAt.toMillis() > Date.now() ? { id: s.userId, name: s.name, picture: s.picture } : null;
    },
    logout: tokenHash => sessions.doc(tokenHash).delete(),

    /* ── 紀錄 ── */
    async records(uid) {
      const snap = await users.doc(uid).collection('ledger').get();
      return snap.docs.sort((a, b) => a.id - b.id)
        .flatMap(d => Object.entries(parse(d)).map(([id, data]) => ({ id, data })))
        .sort((a, b) => a.data.timestamp - b.data.timestamp);
    },

    /** 多筆一起寫入：全部成功或全部不寫。兩支手機同時寫時，Firestore 會自動排隊重試 */
    batch(uid, ops) {
      const user = users.doc(uid), metaRef = user.collection('settings').doc('meta');
      const packRef = n => user.collection('ledger').doc(String(n));
      return db.runTransaction(async t => {
        const meta = parse(await t.get(metaRef), { pack: 1, count: 0, images: {} });
        const packOf = id => Number(id.split('-')[0]);
        const need = new Set(ops.filter(o => o.id).map(o => packOf(o.id)));
        if (ops.some(o => o.op === 'add')) need.add(meta.pack);
        const packs = new Map();
        const nums = [...need];
        if (nums.length) (await t.getAll(...nums.map(packRef))).forEach((s, i) => packs.set(nums[i], parse(s, {})));

        const changed = new Set(), ids = [], dropped = [];
        const size = new Map([...packs].map(([n, p]) => [n, Buffer.byteLength(JSON.stringify(p))]));
        for (const o of ops) {
          if (o.op === 'add') {
            if (o.data.img) {
              const key = o.data.img.slice(12);
              if (!Object.hasOwn(meta.images, key)) throw new HttpError(400, '找不到這張照片，請重新上傳');
              meta.images[key]++;
            }
            if (Object.keys(packs.get(meta.pack)).length >= LIMIT.packRecords || size.get(meta.pack) > LIMIT.packBytes) {
              packs.set(++meta.pack, {}); size.set(meta.pack, 2);
            }
            const id = `${meta.pack}-${randomBytes(8).toString('hex')}`;
            packs.get(meta.pack)[id] = o.data;
            size.set(meta.pack, size.get(meta.pack) + Buffer.byteLength(JSON.stringify(o.data)) + 40);
            changed.add(meta.pack); ids.push(id);
            meta.count++;
          } else {
            const n = packOf(o.id), pack = packs.get(n);
            const rec = Object.hasOwn(pack, o.id) ? pack[o.id] : null;
            ids.push(o.id);
            if (o.op === 'update') {
              if (!rec) throw missing();
              Object.assign(rec, o.data);
              changed.add(n);
            } else if (rec) {
              delete pack[o.id];
              changed.add(n);
              meta.count--;
              const key = rec.img?.slice(12);
              if (key && --meta.images[key] <= 0) { delete meta.images[key]; dropped.push(key); }   // 沒有獎品再用到的照片一起刪
            }
          }
        }
        if (meta.count > LIMIT.records && ops.some(o => o.op === 'add')) throw new HttpError(409, '紀錄數量已達上限');
        for (const n of changed) {
          const json = JSON.stringify(packs.get(n));
          if (Buffer.byteLength(json) > LIMIT.packMax) throw new HttpError(409, '資料太大，存不進去');
          t.set(packRef(n), { json });
        }
        for (const key of dropped) { t.delete(user.collection('images').doc(key)); t.delete(user.collection('photos').doc(key)); }
        t.set(metaRef, { json: JSON.stringify(meta) });
        return ids;
      });
    },

    /* ── 機台設定 ── */
    async machines(uid) { return parse(await users.doc(uid).collection('settings').doc('machines').get(), null); },
    saveMachines: (uid, data) => users.doc(uid).collection('settings').doc('machines').set({ json: JSON.stringify(data) }),

    /* ── 照片 ── */
    addImage(uid, mime, thumb, full) {
      const user = users.doc(uid), metaRef = user.collection('settings').doc('meta'), id = randomUUID();
      return db.runTransaction(async t => {
        const meta = parse(await t.get(metaRef), { pack: 1, count: 0, images: {} });
        if (Object.keys(meta.images).length >= LIMIT.images) throw new HttpError(409, '照片數量已達上限');
        meta.images[id] = 0;
        t.set(metaRef, { json: JSON.stringify(meta) });
        t.set(user.collection('images').doc(id), { mime, data: thumb });
        t.set(user.collection('photos').doc(id), { mime, data: full });
        return id;
      });
    },
    async image(uid, id, small) {
      const s = await users.doc(uid).collection(small ? 'images' : 'photos').doc(id).get();
      if (!s.exists) throw new HttpError(404, '找不到照片');
      return { mime: s.get('mime'), data: s.get('data') };
    },
  };
}
