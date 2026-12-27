// 一般主機、Docker、本機開發的進入點（Vercel 走 api/index.js）
import { boot } from './config.js';

try {
  const { app, db, baseUrl } = await boot();
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => console.log(`已啟動：${baseUrl}（port ${port}）`));
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => server.close(() => db.terminate().then(() => process.exit(0))));
} catch (e) {
  console.error('啟動失敗：', e.message);
  process.exit(1);
}
