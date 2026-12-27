// 測試專用的進入點：和正式版同一套程式，只把 LINE 和 Firestore 換成模擬的
import { createApp } from '../src/app.js';

export default createApp(env => ({
  emulator: env.TEST_FIRESTORE,
  line: { authorize: `${env.TEST_LINE}/authorize`, token: `${env.TEST_LINE}/token`, verify: `${env.TEST_LINE}/verify` },
}));
