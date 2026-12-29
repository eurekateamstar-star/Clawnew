// 取代原本的 Firebase SDK：函式名稱和用法相同，底層改呼叫自己的 API（資料存在 Firebase Firestore）。
// 這個模組會先確認 LINE 登入；沒登入就顯示登入畫面，後面的程式不會執行。

class ApiError extends Error {}

async function call(method, path, body, headers = {}) {
  const raw = body instanceof Blob, early = method === 'GET' && window._pre?.[path];
  let r;
  if (early) { delete window._pre[path]; r = await early.catch(() => null); if (r && !r.ok && path !== '/me') r = null; }      // 網頁一打開就先去拿的
  try {
    r ??= await fetch(`/api${path}`, {
      method, body: raw ? body : body && JSON.stringify(body),
      headers: { 'X-Requested-With': 'claw', ...(body && { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...headers },
    });
  } catch { throw new ApiError('連不上伺服器，請檢查網路後再試一次'); }
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && me) showLogin('登入已過期，請重新登入', inLiff);
    throw Object.assign(new ApiError(data.error || '系統發生錯誤，請稍後再試'), { status: r.status });
  }
  return data;
}

/* ── LINE 登入 ── */
const LOGIN_MSG = {
  cancelled: '你取消了 LINE 登入', expired: '登入逾時或中途換了瀏覽器，請再按一次登入', failed: 'LINE 登入沒有成功，請再試一次',
};
function showLogin(msg = '', retry = false) {
  window.snapOff?.(!retry, true);
  if (document.getElementById('login-overlay')) return;
  const el = document.createElement('div');
  el.id = 'login-overlay';
  el.style.cssText = 'position:fixed; inset:0; z-index:50000; background:#EDF1FC; display:flex; align-items:center; justify-content:center; padding:24px;';
  el.innerHTML = `
    <div style="width:100%; max-width:360px; text-align:center;">
      <img src="icon.png" alt="" style="width:120px; height:120px; object-fit:cover; border-radius:35px; border:4px solid white; box-shadow:0 8px 0 #CBD4F3;">
      <h1 style="font-size:28px; font-weight:900; color:#171A4D; margin:24px 0 6px;">再夾5分鐘記帳系統</h1>
      <p style="font-size:15px; font-weight:800; color:#20249A;">巡台記帳，收幣、洞數、均出一次算好</p>
      <p role="alert" style="margin-top:18px; padding:12px; border-radius:15px; background:#FEF2F2; color:#B91C1C; font-weight:900; font-size:14px;"></p>
      <a style="display:block; margin-top:22px; padding:17px; border-radius:20px; background:#06C755; box-shadow:0 5px 0 #048F3D; color:#04210F; font-size:18px; font-weight:900; text-decoration:none;"></a>
      <p style="margin-top:22px; font-size:12px; line-height:1.7; color:#4A4F85; font-weight:700;">第一次登入要等開發者審核，通過後才看得到帳本。我們只取得 LINE 名稱、大頭貼和使用者識別碼。</p>
    </div>`;
  const alertEl = el.querySelector('[role=alert]'), a = el.querySelector('a');
  alertEl.textContent = msg;
  alertEl.hidden = !msg;
  a.textContent = retry ? '重新載入' : '使用 LINE 登入';
  a.href = retry ? '/' : '/auth/line';
  document.body.append(el);
  // 從 LINE 選單點「快速巡台」但還沒登入：記住，登入後直接打開
  try { if (new URLSearchParams(location.search).has('patrol')) sessionStorage.setItem('claw_patrol', '1'); } catch {}
}

/* ── 等審核 ── */
function showWait() {
  window.snapOff?.(true);
  const no = me.role === 'blocked', el = document.createElement('div');
  el.id = 'wait-overlay';
  el.style.cssText = 'position:fixed; inset:0; z-index:50000; background:#EDF1FC; display:flex; align-items:center; justify-content:center; padding:24px;';
  el.innerHTML = `
    <div style="width:100%; max-width:360px; text-align:center; color:#171A4D;">
      <img alt="" style="width:104px; height:104px; object-fit:cover; border-radius:52px; border:4px solid white; box-shadow:0 5px 16px rgba(32,36,154,.2);">
      <h1 style="font-size:26px; font-weight:900; margin:18px 0 8px;"></h1>
      <p style="font-size:17px; line-height:1.6; font-weight:700; color:#33386F;"></p>
      <button style="width:100%; margin-top:22px; height:56px; border:0; border-radius:20px; background:#20249A; color:#FFF; font-size:18px; font-weight:900;">看看通過了沒</button>
      <button style="margin-top:10px; height:44px; padding:0 20px; border:0; background:none; color:#20249A; font-size:16px; font-weight:800;">登出</button>
      <p style="margin-top:14px; font-size:14px; font-weight:700; color:#4A4F85;"></p>
    </div>`;
  const [go, out] = el.querySelectorAll('button'), [msg, code] = el.querySelectorAll('p');
  el.querySelector('img').src = me.picture || 'icon.png';
  el.querySelector('h1').textContent = no ? '目前沒有權限' : '等審核中';
  msg.textContent = no ? `${me.name}，你現在不能看帳本。要再進來的話，按下面重新申請。` : `${me.name}，已經幫你送出申請。開發者通過後，這裡會自動打開。`;
  code.textContent = `你的代號 ${me.code}`;
  const check = async () => { if ((await call('GET', '/me')).role !== me.role) location.reload(); };
  if (no) go.textContent = '重新申請';
  go.onclick = no ? async () => { go.disabled = true; go.textContent = '送出中…'; try { await call('POST', '/reapply'); location.reload(); } catch (e) { go.disabled = false; go.textContent = '重新申請'; code.textContent = e.message; } } : async () => { go.textContent = '查詢中…'; try { await check(); go.textContent = '還沒通過，再等一下'; } catch (e) { go.textContent = e.message; } setTimeout(() => { go.textContent = '看看通過了沒'; }, 2500); };
  out.onclick = () => logout();
  document.body.append(el);
  if (!no) setInterval(() => { if (!document.hidden) check().catch(() => {}); }, 20_000);
}

/* ── LIFF：從 LINE 聊天室打開時沒有網頁工具列，而且自動登入 ── */
const LIFF_ID = '2013455279-drsY2lEu'; // LINE Developers → LINE Login channel → LIFF
const q0 = new URLSearchParams(location.search);
const inLiff = !!LIFF_ID && (/\bLIFF\b/i.test(navigator.userAgent) || q0.has('liff.state') || location.hash.includes('access_token='));
async function startLiff() {
  await new Promise((ok, no) => {
    const el = document.createElement('script');
    el.src = 'https://static.line-scdn.net/liff/edge/2/sdk.js';
    el.onload = ok; el.onerror = () => no(new ApiError('LINE 元件載入失敗，請檢查網路'));
    document.head.append(el);
  });
  await window.liff.init({ liffId: LIFF_ID });
}

let me = null;
const loginStatus = new URLSearchParams(location.search).get('login');
if (loginStatus) history.replaceState(null, '', '/');
// 已經登入過就不用等 LINE 元件，在背後載就好；只有從選單帶參數進來（liff.state）要先等它把網址換好
const liffReady = inLiff ? startLiff() : Promise.resolve(); liffReady.catch(() => {});
try {
  if (q0.has('liff.state')) await liffReady;
  try { me = await call('GET', '/me'); }
  catch (e) {
    if (e.status === 401) await liffReady;
    const idToken = inLiff && e.status === 401 && window.liff.getIDToken();
    if (!idToken) throw e;
    await call('POST', '/liff-login', { idToken });
    me = await call('GET', '/me');
  }
}
catch (e) {
  // LIFF 網址在電腦或一般瀏覽器打開時沒有自動登入，改用一般的 LINE 登入按鈕
  if (e.status === 401 && !(inLiff && window.liff?.isInClient?.())) showLogin(LOGIN_MSG[loginStatus]); else showLogin(e.message, true);
  await new Promise(() => {});                 // 停在登入畫面
}
if (me.role === 'pending' || me.role === 'blocked') { showWait(); await new Promise(() => {}); }
try {
  if (sessionStorage.getItem('claw_patrol')) { sessionStorage.removeItem('claw_patrol'); history.replaceState(null, '', '/?patrol=1'); }
} catch {}
if (window._snapId && window._snapId !== me.code) window.snapOff?.(true);      // 換了帳號，不要看到別人的
export const currentUser = me;
export const LINK = `https://liff.line.me/${LIFF_ID}?v=2`;      // v=2：讓 LINE 重抓新的預覽圖
/** 傳小圖卡給 LINE 朋友。回傳 null＝這裡不能用（不在 LINE 裡或後台沒開），false＝使用者取消 */
export async function shareCard() {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const action = { type: 'uri', label: '加入帳本', uri: LINK };
  const res = await window.liff.shareTargetPicker([{
    type: 'flex', altText: '再夾5分鐘記帳系統：點一下加入帳本',
    contents: {
      type: 'bubble', size: 'mega',
      hero: { type: 'image', url: `${location.origin}/card3.png`, size: 'full', aspectRatio: '300:216', aspectMode: 'cover', action },
    },
  }], { isMultiple: true });
  return !!res;
}
export const saveLook = items => (mayEdit(), call('PUT', '/machines/look', items));
export const getFloor = store => call('GET', `/floor/${store}`);
export const getTenants = () => call('GET', '/tenants');
export const setTenants = (what, data) => call('PUT', `/tenants/${what}`, data);
export const setFloor = (store, what, data) => call('PUT', `/floor/${store}/${what}`, data);
export const getBoard = store => call('GET', `/boards/${store}`);
export const setBoard = (store, what, data) => (mayEdit(), call('PUT', `/boards/${store}/${what}`, data));
/** 把圖傳給 LINE 朋友。回傳值跟 shareCard 一樣；圖先放上網，LINE 才抓得到。有 card 就傳小卡，點一下打開大圖 */
export async function shareBoard(store, blob, card) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const up = async o => location.origin + (await call('POST', `/boards/${store}/share`, o)).url, url = await up(blob);
  if (card) return !!await window.liff.shareTargetPicker([{
    type: 'flex', altText: card.text,
    contents: { type: 'bubble', size: 'mega', hero: { type: 'image', url: await up(card.blob), size: 'full', aspectRatio: `${card.w}:${card.h}`, aspectMode: 'cover', action: { type: 'uri', label: '看大圖', uri: url } } },
  }], { isMultiple: true });
  return !!await window.liff.shareTargetPicker([{ type: 'image', originalContentUrl: url, previewImageUrl: url }], { isMultiple: true });
}
/** 圖先放上網，回傳網址 */
export const putShare = async (store, blob) => (await call('POST', `/boards/${store}/share`, blob)).url;
/** 活動公告和中獎小卡：最大的小卡，上面照片、中間文字、最下面中獎號碼圖（nums，可以不放）。有號碼的那幾行用粗體 */
export async function sharePost(p, who, nums, art) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const pic = o => ({ type: 'image', url: location.origin + o.img, size: 'full', aspectRatio: `${o.w}:${o.h}`, aspectMode: 'cover', action: { type: 'uri', label: '看大圖', uri: location.origin + o.img } }), pics = [art, p.img && p].filter(Boolean).map(pic), text = (t, o) => ({ type: 'text', text: t, wrap: true, ...o }), lines = [];
  let gap = false;
  for (const l of p.x.split('\n').map(k => k.trim())) {
    if (!l) { gap = true; continue; }
    lines.push(text(l, { size: 'md', margin: lines.length ? gap ? 'xl' : 'sm' : 'none', color: '#171A4D', ...(/[#＃]\d/.test(l) && { weight: 'bold', color: '#A3122B' }) })); gap = false;
  }
  return !!await window.liff.shareTargetPicker([{
    type: 'flex', altText: `${who}：${p.t || '活動公告'}`.slice(0, 380),
    contents: {
      type: 'bubble', size: 'giga',
      hero: pics.length > 1 ? { type: 'box', layout: 'vertical', contents: pics } : pics[0],
      body: { type: 'box', layout: 'vertical', backgroundColor: '#EAF3FD', paddingAll: '20px', contents: [
        text(who, { size: 'sm', weight: 'bold', color: '#1C7358' }),
        ...(p.t ? [text(p.t, { size: 'xl', weight: 'bold', color: '#20249A', margin: 'sm' })] : []),
        ...(lines.length ? [{ type: 'separator', margin: 'lg', color: '#B9CDEB' }, { type: 'box', layout: 'vertical', margin: 'lg', contents: lines }] : []),
      ] },
      ...(nums && { footer: { type: 'box', layout: 'vertical', paddingAll: '0px', contents: [{ type: 'image', url: location.origin + nums.url, size: 'full', aspectRatio: `${nums.w}:${nums.h}`, aspectMode: 'cover', action: { type: 'uri', label: '看中獎號碼', uri: location.origin + nums.big } }] } }),
    },
  }], { isMultiple: true });
}
export const getGoods = () => call('GET', '/goods');
export const setGoods = (d, drop) => (mayEdit(), call('PUT', drop ? '/goods/drop' : '/goods', d));
export const getMembers = () => call('GET', '/members');
export const setMember = (id, data) => call('PUT', `/members/${id}`, data);
export async function logout() {
  await call('POST', '/logout');
  try { localStorage.removeItem('claw_snap'); } catch {}
  if (inLiff && window.liff) window.liff.closeWindow(); else location.href = '/';
}

// 原本的畫面有些地方沒有處理儲存失敗，統一在這裡提示，不會默默沒存到
addEventListener('unhandledrejection', e => {
  if (e.reason instanceof ApiError && e.reason.status !== 401) window.appAlert?.(`沒有存成功：${e.reason.message}`);
});

/* ── 和 Firestore 相同的介面 ── */
export const collection = (_db, name) => ({ name });
export const doc = (_db, name, id) => ({ name, id });
export const orderBy = () => null;             // getDocs 固定依 timestamp 排序
export const query = c => c;

// 只能看的人：畫面已經藏起按鈕，這裡再擋一次（伺服器也會擋）
const mayEdit = () => { if (!me.edit) throw new ApiError('你的權限只能看，不能記帳'); };
const batch = async ops => (mayEdit(), await call('POST', '/records/batch', { ops })).ids;
export async function getDocs() {
  // 伺服器回傳一包一包的紀錄，在這裡攤平並依時間排序
  const rows = (await call('GET', '/records')).flatMap(pack => Object.entries(pack).map(([id, data]) => ({ id, data })))
    .sort((a, b) => a.data.timestamp - b.data.timestamp);
  return { forEach: fn => rows.forEach(r => fn({ id: r.id, data: () => r.data })) };
}
export const addDoc = async (_c, data) => ({ id: (await batch([{ op: 'add', data }]))[0] });
export const updateDoc = (d, data) => batch([{ op: 'update', id: d.id, data }]);
export const deleteDoc = d => batch([{ op: 'delete', id: d.id }]);
/** 多筆一起寫入：全部成功或全部不寫 */
export function writeBatch() {
  const ops = [];
  return {
    add: data => ops.push({ op: 'add', data }),
    update: (id, data) => ops.push({ op: 'update', id, data }),
    delete: id => ops.push({ op: 'delete', id }),
    commit: () => batch(ops),
  };
}
export async function getDoc(d) {
  const data = await call('GET', `/settings/${d.id}`);
  return { exists: () => data !== null, data: () => data };
}
export const setDoc = (d, data) => call('PUT', `/settings/${d.id}`, data);

/** 上傳獎品照片：手機端先壓成 800px 大圖和 240px 縮圖 */
export async function uploadImage(file) {
  const [full, thumb] = await Promise.all([window.compressImage(file, 800, 0.78), window.compressImage(file, 240, 0.7)]);
  return (await call('POST', '/images', new Blob([thumb, full]), { 'X-Thumb-Size': String(thumb.size) })).url;
}
