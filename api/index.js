// Vercel 的進入點：/api/* 和 /auth/* 都會轉到這裡（見 vercel.json）
import { boot } from '../src/config.js';

let ready;
export default async function handler(req, res) {
  try {
    ready ??= boot({ max: 2 });
    (await ready).app(req, res);
  } catch (e) {
    ready = undefined;                         // 下一個請求再重試
    console.error('啟動失敗：', e.message);
    res.statusCode = 503;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: '系統還沒設定好或連不上資料庫，請稍後再試' }));
  }
}
