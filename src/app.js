import { Hono } from 'hono';
import { createApi, sharedImage } from './api.js';
import { LINE, lineCallback, liffLogin, lineLogin, logout, requireLogin, requireUser } from './auth.js';
import { connect, HttpError } from './firestore.js';
import { createStore } from './store.js';
import { careRoutes, fixCard, fixPhoto } from './care.js';
import { raffleLog, rafflePrint, raffleLock, raffleUndo } from './raffle.js';
import { swapRoutes } from './swap.js';
import { payRoutes } from './pay.js';
import { createMine } from './tenant.js';

const NEED = ['FIREBASE_SERVICE_ACCOUNT', 'LINE_CHANNEL_ID', 'LINE_CHANNEL_SECRET'];

/** overrides 只給測試用：換成模擬的 LINE 和 Firestore */
export function createApp(overrides = () => ({})) {
  const app = new Hono();
  let store, storeKey;                         // 同一個執行個體重複使用連線和 access token

  app.use('*', async (c, next) => {
    const o = overrides(c.env), env = c.env ?? {};
    const missing = NEED.filter(k => !env[k] && !(k === 'FIREBASE_SERVICE_ACCOUNT' && o.emulator));
    if (missing.length) {
      console.error(`缺少設定：${missing.join('、')}`);
      throw new HttpError(503, `系統還沒設定好，缺少 ${missing.join('、')}`);
    }
    const key = o.emulator ?? env.FIREBASE_SERVICE_ACCOUNT;
    if (storeKey !== key) { store = createStore(connect({ serviceAccount: env.FIREBASE_SERVICE_ACCOUNT, emulator: o.emulator })); storeKey = key; }
    c.set('store', store);
    c.set('line', o.line ?? LINE);
    c.set('swapLine', !!o.swapLine);          // 換幣要傳 LINE 時改成 true；現在只在系統裡看
    c.set('bot', { token: env.LINE_BOT_TOKEN?.trim() || '', api: o.bot ?? 'https://api.line.me', data: o.bot ?? 'https://api-data.line.me' });      // 官方帳號傳帳單用，沒填就只是不能傳
    c.set('channelId', env.LINE_CHANNEL_ID.trim());
    c.set('channelSecret', env.LINE_CHANNEL_SECRET.trim());
    c.set('owners', (env.OWNER_HASH ?? '').split(',').filter(Boolean));
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
    await next();
  });

  app.get('/auth/line', lineLogin);
  app.get('/auth/line/callback', lineCallback);

  app.use('/api/*', async (c, next) => {
    // 跨站網頁無法自行加這個標頭，用來擋 CSRF
    if (c.req.method !== 'GET' && c.req.header('X-Requested-With') !== 'claw') throw new HttpError(403, '請求來源不正確');
    await next();
  });
  app.get('/api/health', async c => { await c.var.store.ping(); return c.text('ok'); });
  app.post('/api/logout', logout);
  app.post('/api/liff-login', liffLogin);
  app.get('/api/share/:id', sharedImage);
  app.get('/api/fix/:key', fixCard);            // 報修圖卡轉給維修的人看，不用登入
  app.get('/api/fix/:key/photo/:id', fixPhoto);
  app.get('/api/raffle/:key', raffleLog);       // 摸彩券印過的號碼：做券那頁沒有登入，憑鑰匙
  app.post('/api/raffle/:key', rafflePrint);
  app.post('/api/raffle/:key/:id', raffleLock);
  app.delete('/api/raffle/:key/:id', raffleUndo);
  app.use('/api/my/*', requireLogin);           // 台主專區：有登入就好，不用記帳的權限
  app.route('/api/my', payRoutes(swapRoutes(careRoutes(createMine()))));
  app.use('/api/*', requireUser);
  app.route('/api', createApi());

  app.notFound(c => c.json({ error: '找不到' }, 404));
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status);
    console.error(err.message);
    return c.json({ error: '系統發生錯誤或連不上資料庫，請稍後再試' }, 500);
  });
  return app;
}
