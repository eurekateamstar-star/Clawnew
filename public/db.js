// 取代原本的 Firebase SDK：函式名稱和用法相同，底層改呼叫自己的 API（資料存在 Firebase Firestore）。
// 這個模組會先確認 LINE 登入；沒登入就顯示登入畫面，後面的程式不會執行。

class ApiError extends Error {}
const AS = window._as || '';                  // 開發者正在看誰的畫面，見 index.html 的 pvOpen

async function call(method, path, body, headers = {}) {
  const raw = body instanceof Blob, early = method === 'GET' && window._pre?.[path];
  let r;
  if (AS && method !== 'GET') throw new ApiError('這是別人的畫面，只能看，不會存');
  if (early) { delete window._pre[path]; r = await early.catch(() => null); if (r && !r.ok && path !== '/me') r = null; }      // 網頁一打開就先去拿的
  try {
    r ??= await fetch(`/api${path}`, {
      method, body: raw ? body : body && JSON.stringify(body),
      headers: { 'X-Requested-With': 'claw', ...(AS && { 'X-View-As': AS }), ...(body && { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }), ...headers },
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
  const zone = window._zone;
  if (zone) try { sessionStorage.setItem('claw_zone', zone.bind || zone.tab); } catch {}      // 登入完會回到首頁，記住他是要去台主專區
  window.snapOff?.(!retry, true);
  if (document.getElementById('login-overlay')) return;
  const el = document.createElement('div');
  el.id = 'login-overlay';
  el.style.cssText = 'position:fixed; inset:0; z-index:50000; background:#EDF1FC; display:flex; align-items:center; justify-content:center; padding:24px;';
  el.innerHTML = `
    <div style="width:100%; max-width:360px; text-align:center;">
      <img src="icon.png" alt="" style="width:120px; height:120px; object-fit:cover; border-radius:35px; border:4px solid white; box-shadow:0 8px 0 #CBD4F3;">
      <h1 style="font-size:28px; font-weight:900; color:#171A4D; margin:24px 0 6px;">再夾5分鐘${zone ? ' 台主專區' : '記帳系統'}</h1>
      <p style="font-size:15px; font-weight:800; color:#20249A;">${zone ? '看你的台、每個月的台租和活動費' : '巡台記帳，收幣、洞數、均出一次算好'}</p>
      <p role="alert" style="margin-top:18px; padding:12px; border-radius:15px; background:#FEF2F2; color:#B91C1C; font-weight:900; font-size:14px;"></p>
      <a style="display:block; margin-top:22px; padding:17px; border-radius:20px; background:#06C755; box-shadow:0 5px 0 #048F3D; color:#04210F; font-size:18px; font-weight:900; text-decoration:none;"></a>
      <p style="margin-top:22px; font-size:12px; line-height:1.7; color:#4A4F85; font-weight:700;">${zone ? '' : '第一次登入要等開發者審核，通過後才看得到帳本。'}我們只取得 LINE 名稱、大頭貼和使用者識別碼。</p>
    </div>`;
  const alertEl = el.querySelector('[role=alert]'), a = el.querySelector('a');
  alertEl.textContent = msg;
  alertEl.hidden = !msg;
  a.textContent = retry ? '重新載入' : '使用 LINE 登入';
  a.href = retry ? '/' : '/auth/line';
  document.body.append(el);
  // 從 LINE 選單點「快速巡台」但還沒登入：記住，登入後直接打開
  try { const p = new URLSearchParams(location.search).get('patrol'); if (p !== null) sessionStorage.setItem('claw_patrol', p || '1'); } catch {}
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
      <a href="/zone" style="display:inline-block; margin-top:14px; padding:12px 18px; border-radius:16px; background:#FFF; color:#20249A; font-size:16px; font-weight:800; text-decoration:none;">我是台主，要看台租</a>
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
const inLiff = !!LIFF_ID && !AS && (/\bLIFF\b/i.test(navigator.userAgent) || q0.has('liff.state') || location.hash.includes('access_token='));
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
const zone = window._zone, ME = zone ? '/my/home' : '/me';      // 要去台主專區的只確認登入，不會變成等審核的人
const loginStatus = new URLSearchParams(location.search).get('login');
if (loginStatus) history.replaceState(null, '', '/');
// 已經登入過就不用等 LINE 元件，在背後載就好；只有從選單帶參數進來（liff.state）要先等它把網址換好
if (window._fix) await new Promise(() => {});      // 正要轉去那一台
if (zone) await window._zoneTry;      // 登入過的話，這裡就已經轉去台主專區了
const liffReady = inLiff ? startLiff() : Promise.resolve(); liffReady.catch(() => {});
try {
  if (q0.has('liff.state')) await liffReady;
  if (zone) await liffReady;
  try { me = await call('GET', ME); }
  catch (e) {
    if (e.status === 401) await liffReady;
    const idToken = inLiff && e.status === 401 && window.liff.getIDToken();
    if (!idToken) throw e;
    await call('POST', '/liff-login', { idToken });
    me = await call('GET', ME);
  }
}
catch (e) {
  // LIFF 網址在電腦或一般瀏覽器打開時沒有自動登入，改用一般的 LINE 登入按鈕
  if (e.status === 401 && !(inLiff && window.liff?.isInClient?.())) showLogin(LOGIN_MSG[loginStatus]); else showLogin(e.message, true);
  await new Promise(() => {});                 // 停在登入畫面
}
if (zone) await window._zoneGo(me);
// 台主從「打開帳本」進來：帶他去台主專區；拿到「加入帳本」連結的才申請記帳
if (me.role === 'tenant' || (me.role === 'pending' && me.tenant && !/[?&]join=1/.test(location.search + decodeURIComponent(q0.get('liff.state') || '')))) { if (/[?&]join=1/.test(location.search + decodeURIComponent(q0.get('liff.state') || ''))) { await call('POST', '/join'); location.replace('/'); } else location.replace('/zone'); await new Promise(() => {}); }
if (me.role === 'pending' || me.role === 'blocked') { showWait(); await new Promise(() => {}); }
try {
  const p = sessionStorage.getItem('claw_patrol'); if (p) { sessionStorage.removeItem('claw_patrol'); history.replaceState(null, '', `/?patrol=${encodeURIComponent(p)}`); }
} catch {}
if (window._snapId && window._snapId !== me.code) window.snapOff?.(true);      // 換了帳號，不要看到別人的
export const currentUser = me;
export const LINK = `https://liff.line.me/${LIFF_ID}?v=2&join=1`;      // v=2：讓 LINE 重抓新的預覽圖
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
/** 教學影片的小卡：n 是第幾支，0＝整頁。點了直接看，不用登入。回傳跟 shareCard 一樣 */
export async function shareTeach(n, title) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const action = { type: 'uri', label: '看影片', uri: `${location.origin}/teach${n ? `?v=${n}` : ''}` };
  return !!await window.liff.shareTargetPicker([{ type: 'flex', altText: n ? `教學影片：${title}` : '再夾5分鐘 教學影片，點一下就能看', contents: { type: 'bubble', size: 'mega', hero: { type: 'image', url: `${location.origin}/teach/c${String(n).padStart(2, '0')}.jpg`, size: 'full', aspectRatio: '300:216', aspectMode: 'cover', action } } }], { isMultiple: true });
}
/** 活動費帳單：傳到台主群組。沒有寫誰的名字，點進去才看到自己要繳多少。回傳跟 shareCard 一樣 */
export async function shareAct({ store, shop, v, fee, due, bank }) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const text = (t, o) => ({ type: 'text', text: t, wrap: true, align: 'center', ...o }), uri = `https://liff.line.me/${LIFF_ID}?t=6&b=${store}`;
  const btn = (action, o) => ({ type: 'button', height: 'sm', action, ...o });
  return !!await window.liff.shareTargetPicker([{ type: 'flex', altText: `${shop} 第 ${v} 版活動費，每台 ${fee.toLocaleString()} 元${due ? `，${due} 前繳` : ''}`, contents: { type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#BFE0FA', paddingAll: '12px', contents: [{ type: 'image', url: `${location.origin}/logo-line.png`, size: '190px', aspectRatio: '760:273', aspectMode: 'fit' }] },
    body: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [
      ...(shop ? [text(shop, { size: 'md', weight: 'bold', color: '#4A4F85' })] : []), text(`第 ${v} 版 活動費`, { size: 'xl', weight: 'bold', color: '#20249A' }), text(`每台 $${fee.toLocaleString()}`, { size: 'xxl', weight: 'bold', color: '#C42552' }),
      ...(due ? [text(`${due} 前繳`, { size: 'md', weight: 'bold', color: '#171A4D' })] : []),
      ...(bank ? [{ type: 'box', layout: 'vertical', backgroundColor: '#EDF1FC', cornerRadius: '14px', paddingAll: '10px', margin: 'md', contents: [text([bank.b, bank.h].filter(Boolean).join('　') || '匯款帳號', { size: 'sm', color: '#4A4F85' }), text(bank.a, { size: 'lg', weight: 'bold', color: '#171A4D' })] }] : []),
      text('點下面的按鈕，會看到你有幾台、要繳多少', { size: 'sm', color: '#4A4F85', margin: 'md' })] },
    footer: { type: 'box', layout: 'vertical', spacing: 'sm', contents: [
      ...(bank ? [btn({ type: 'clipboard', label: '複製帳號', clipboardText: bank.a.replace(/\D/g, '') }, { style: 'secondary', color: '#DFE5FB' })] : []), btn({ type: 'uri', label: '繳了，回後五碼或照片', uri }, { style: 'primary', color: '#1C7358' })] } } }], { isMultiple: true });
}
/** 功能小卡：六顆按鈕，點哪顆就直接開那一頁。回傳跟 shareCard 一樣 */
export const NAV = [['patrol', '巡台'], ['settle', '結算'], ['map', '地圖'], ['win', '中獎'], ['raffle', '摸彩'], ['report', '損益']];
export async function shareNav() {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const tile = ([k, label]) => ({ type: 'box', layout: 'vertical', flex: 1, cornerRadius: '14px', backgroundColor: '#EDF1FC', action: { type: 'uri', label, uri: `https://liff.line.me/${LIFF_ID}?${k === 'patrol' ? 'patrol=1' : `go=${k}`}` }, contents: [{ type: 'image', url: `${location.origin}/nav-${k}.png`, size: 'full', aspectRatio: '18:17', aspectMode: 'cover' }] });
  const row = l => ({ type: 'box', layout: 'horizontal', spacing: '8px', contents: l.map(tile) });
  return !!await window.liff.shareTargetPicker([{ type: 'flex', altText: '再夾5分鐘：巡台、結算、地圖、中獎、摸彩、損益，點一下就開', contents: { type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#BFE0FA', paddingAll: '12px', contents: [{ type: 'image', url: `${location.origin}/logo-line.png`, size: '190px', aspectRatio: '760:273', aspectMode: 'fit' }] },
    body: { type: 'box', layout: 'vertical', spacing: '8px', paddingAll: '12px', contents: [row(NAV.slice(0, 3)), row(NAV.slice(3))] } } }], { isMultiple: true });
}
/** 巡台小卡：每間店一顆，點哪間就開那間的巡台。shops 是 [{id, name}]。回傳跟 shareCard 一樣 */
export async function sharePatrol(shops) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const tile = q => ({ type: 'box', layout: 'vertical', flex: 1, cornerRadius: '14px', backgroundColor: '#1C7358', paddingAll: '8px', height: '64px', justifyContent: 'center', action: { type: 'uri', label: q.name.slice(0, 20), uri: `https://liff.line.me/${LIFF_ID}?patrol=${encodeURIComponent(q.id)}` }, contents: [{ type: 'text', text: q.name, align: 'center', size: 'xl', weight: 'bold', color: '#FFFFFF', adjustMode: 'shrink-to-fit' }] });
  const rows = []; for (let i = 0; i < shops.length; i += 2) rows.push({ type: 'box', layout: 'horizontal', spacing: '8px', contents: shops.slice(i, i + 2).map(tile) });
  return !!await window.liff.shareTargetPicker([{ type: 'flex', altText: `再夾5分鐘 巡台：${shops.map(q => q.name).join('、')}`.slice(0, 380), contents: { type: 'bubble', size: 'mega',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#BFE0FA', paddingAll: '12px', contents: [{ type: 'image', url: `${location.origin}/logo-line.png`, size: '190px', aspectRatio: '760:273', aspectMode: 'fit' }] },
    body: { type: 'box', layout: 'vertical', spacing: '8px', paddingAll: '12px', contents: [{ type: 'text', text: '要巡哪一間？', align: 'center', size: 'lg', weight: 'bold', color: '#171A4D' }, ...rows] } } }], { isMultiple: true });
}
/** 新年小卡：一張圖（pic 是圖的位置），傳給會員或群組。回傳跟 shareCard 一樣 */
export async function shareNY(pic) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  return !!await window.liff.shareTargetPicker([{ type: 'flex', altText: '再夾5分鐘 祝各位會員新年快樂！', contents: { type: 'bubble', size: 'mega', hero: { type: 'image', url: `${location.origin}${pic}`, size: 'full', aspectRatio: '4:5', aspectMode: 'cover' } } }], { isMultiple: true });
}
export const saveLook = items => (mayEdit(), call('PUT', '/machines/look', items));
export const getFloor = store => call('GET', `/floor/${store}`);
export const getTenants = () => call('GET', '/tenants');
export const setTenants = (what, data) => call('PUT', `/tenants/${what}`, data);
export const matchTenant = (id, name) => call('POST', '/tenants/match', { id, name });
export const syncMenu = () => call('POST', '/my/menu');
export const reportCare = (store, id, body, head) => call('POST', `/tenants/fix/${store}/${id}`, body, head);
export const fixedCare = (store, id) => call('POST', '/tenants/fixed', { store, id });
/** 這台換了一版：add 記一次，不然減一次。回傳大家的次數 */
export const setVers = (store, id, add) => call(add ? 'POST' : 'DELETE', `/vers/${store}/${id}`);
export const getBot = () => call('GET', '/tenants/bot');
/** 用官方帳號直接傳帳單給綁定的台主。回傳 [{n, why}]，why 是空的就是傳到了 */
/** 台主說繳了：收到了、沒收到 */
export const answerPay = (store, id, ok) => call('POST', `/tenants/pay/${store}/${id}`, { ok });
export const sendBill = data => call('POST', '/tenants/send', data);
/** 台主加入小卡：每個人都能點，點了要審核。回傳 {url, sent}，sent 是 null＝這裡不能選人傳 */
export async function shareZone() {
  const url = `https://liff.line.me/${LIFF_ID}?t=1`;
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return { url, sent: null };
  const text = (t, o) => ({ type: 'text', text: t, wrap: true, align: 'center', ...o }), action = { type: 'uri', label: '我要加入', uri: url };
  const res = await window.liff.shareTargetPicker([{ type: 'flex', altText: '再夾5分鐘 台主專區，點一下加入', contents: { type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', spacing: 'md', alignItems: 'center', action, contents: [{ type: 'image', url: `${location.origin}/icon.png`, size: 'sm', aspectMode: 'cover' }, text('台主專區', { weight: 'bold', size: 'xl', color: '#20249A' }), text('看你的台、每個月的台租和活動費繳了沒，帳單也會直接傳給你', { size: 'sm', color: '#171A4D' }), text('先加官方帳號好友，再送出申請', { size: 'xs', color: '#4A4F85' })] },
    footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#1C7358', action }] } } }]);
  return { url, sent: !!res };
}
/** 綁定連結：回傳 null＝這裡不能選人傳，要自己複製 url */
export async function shareBind(name) {
  const { token } = await call('POST', '/tenants/invite', { name }), url = `https://liff.line.me/${LIFF_ID}?t=1&bind=${token}`;
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return { url, sent: null };
  const text = (t, o) => ({ type: 'text', text: t, wrap: true, ...o });
  const res = await window.liff.shareTargetPicker([{ type: 'flex', altText: `${name}，再夾5分鐘台主專區的綁定連結`, contents: { type: 'bubble', size: 'kilo',
    body: { type: 'box', layout: 'vertical', spacing: 'md', contents: [text('再夾5分鐘 台主專區', { weight: 'bold', size: 'lg', color: '#20249A' }), text(`${name}，點下面的按鈕，就能看你的台、每個月的台租和活動費繳了沒。`, { size: 'md', color: '#171A4D' }), text('這個連結只給你，用一次就失效', { size: 'xs', color: '#4A4F85' })] },
    footer: { type: 'box', layout: 'vertical', contents: [{ type: 'button', style: 'primary', color: '#1C7358', action: { type: 'uri', label: '打開台主專區', uri: url } }] } } }]);
  return { url, sent: !!res };
}
export const setFloor = (store, what, data) => call('PUT', `/floor/${store}/${what}`, data);
export const getBoard = store => call('GET', `/boards/${store}`);
export const setBoard = (store, what, data) => (mayEdit(), call('PUT', `/boards/${store}/${what}`, data));
/** 圖先放上網，回傳網址 */
export const putShare = async (store, blob) => (await call('POST', `/boards/${store}/share`, blob)).url;
/** 把畫好的圖傳出去。small 是小張的（中獎小卡），btn 是圖下面的按鈕。list 是 [{url, w, h}] */
export async function sharePics(list, altText, { small, bg, btn } = {}) {
  if (inLiff) await liffReady;
  if (!inLiff || !window.liff.isApiAvailable('shareTargetPicker')) return null;
  const pics = list.map(o => ({ type: 'image', url: location.origin + o.url, size: 'full', aspectRatio: `${o.w}:${o.h}`, aspectMode: 'cover' }));
  if (btn) pics.push({ type: 'box', layout: 'vertical', paddingAll: '12px', paddingTop: '2px', backgroundColor: bg, contents: [{ type: 'button', height: 'sm', style: btn.dark ? 'secondary' : 'primary', color: btn.color, action: btn.copy ? { type: 'clipboard', label: btn.label, clipboardText: btn.copy } : { type: 'uri', label: btn.label, uri: btn.uri } }] });
  return !!await window.liff.shareTargetPicker([{
    type: 'flex', altText: altText.slice(0, 380),
    contents: { type: 'bubble', size: small ? 'mega' : 'giga', hero: pics.length > 1 ? { type: 'box', layout: 'vertical', contents: pics } : pics[0] },
  }], { isMultiple: true });
}
export const getGoods = () => call('GET', '/goods');
export const setGoods = (d, drop) => (mayEdit(), call('PUT', drop ? '/goods/drop' : '/goods', d));
export const getMembers = () => call('GET', '/members');
export const setMember = (id, data) => call('PUT', `/members/${id}`, data);
export async function logout() {
  if (AS) return window.parent.pvClose();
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
