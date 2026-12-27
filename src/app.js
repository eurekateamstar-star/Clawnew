import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createApi } from './api.js';
import { createAuth } from './auth.js';
import { HttpError } from './store.js';

// 安全標頭只寫在 vercel.json 一處，兩種部署方式共用
const headers = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')).headers[0].headers;

export function createApp(opts) {
  const app = express();
  const auth = createAuth(opts);
  app.disable('x-powered-by');
  app.use((req, res, next) => { for (const h of headers) res.set(h.key, h.value); next(); });
  app.use(auth.router);

  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // 跨站網頁無法自行加這個標頭，用來擋 CSRF
    if (req.method !== 'GET' && req.get('X-Requested-With') !== 'claw') throw new HttpError(403, '請求來源不正確');
    next();
  });
  app.get('/api/health', async (req, res) => { await opts.store.ping(); res.send('ok'); });
  app.post('/api/logout', auth.logout);
  app.use('/api', auth.requireUser, createApi(opts.store));
  app.use('/api', () => { throw new HttpError(404, '找不到'); });
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url))));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: err instanceof HttpError ? err.message : status === 413 ? '資料太大' : status < 500 ? '資料格式不正確' : '系統發生錯誤，請稍後再試' });
  });
  return app;
}
