// 測試專用的進入點：和正式版同一套程式，只把 LINE 和 Firestore 換成模擬的
import { createApp } from '../src/app.js';

const app = createApp(env => ({
  boards: !env.CLOSED,                        // 中獎登記正式版還沒開放，測試時打開；帶 X-Closed 就照正式版
  emulator: env.TEST_FIRESTORE,
  bot: env.TEST_LINE,
  line: { authorize: `${env.TEST_LINE}/authorize`, token: `${env.TEST_LINE}/token`, verify: `${env.TEST_LINE}/verify` },
}));
export default { fetch: (req, env, ctx) => app.fetch(req, { ...env, CLOSED: req.headers.has('X-Closed') }, ctx) };
