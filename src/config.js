import { createApp } from './app.js';
import { createPool, migrate } from './db.js';

/** 讀環境變數、建立資料表，回傳可以直接使用的 app */
export async function boot({ max } = {}) {
  const env = process.env;
  const missing = ['BASE_URL', 'DATABASE_URL', 'LINE_CHANNEL_ID', 'LINE_CHANNEL_SECRET'].filter(k => !env[k]);
  if (missing.length) throw new Error(`缺少環境變數：${missing.join('、')}（請參考 .env.example）`);
  const baseUrl = new URL(env.BASE_URL).origin;
  if (!baseUrl.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(baseUrl)) throw new Error('BASE_URL 在正式環境必須是 https');
  const pool = createPool(env.DATABASE_URL, { max, ca: env.DATABASE_CA_CERT });
  try { await migrate(pool); } catch (e) { await pool.end(); throw e; }
  return { pool, baseUrl, app: createApp({ pool, baseUrl, channelId: env.LINE_CHANNEL_ID, channelSecret: env.LINE_CHANNEL_SECRET }) };
}
