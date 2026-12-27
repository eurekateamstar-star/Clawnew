import { createApp } from './app.js';
import { connect, createStore } from './store.js';

/** 讀環境變數、連上 Firestore，回傳可以直接使用的 app */
export async function boot() {
  const env = process.env;
  const missing = ['BASE_URL', 'FIREBASE_SERVICE_ACCOUNT', 'LINE_CHANNEL_ID', 'LINE_CHANNEL_SECRET']
    .filter(k => !env[k] && !(k === 'FIREBASE_SERVICE_ACCOUNT' && env.FIRESTORE_EMULATOR_HOST));
  if (missing.length) throw new Error(`缺少環境變數：${missing.join('、')}（請參考 .env.example）`);
  const baseUrl = new URL(env.BASE_URL).origin;
  if (!baseUrl.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(baseUrl)) throw new Error('BASE_URL 在正式環境必須是 https');
  const db = connect(env.FIREBASE_SERVICE_ACCOUNT);
  return { db, baseUrl, app: createApp({ store: createStore(db), baseUrl, channelId: env.LINE_CHANNEL_ID, channelSecret: env.LINE_CHANNEL_SECRET }) };
}
