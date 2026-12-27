// Cloudflare Workers 的進入點。public/ 的檔案由 Cloudflare 直接提供，只有 /api 和 /auth 會進到這裡
import { createApp } from './app.js';

export default createApp();
