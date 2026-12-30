# 再夾5分鐘記帳系統（LINE 登入 + Firebase 版）

娃娃機台主的巡台記帳系統。介面和算法沿用原本的小抓抓，改成用 LINE 登入，資料存在 Firebase Firestore。每個 LINE 帳號各有一本獨立的帳，看不到別人的資料。

均出＝收幣 ÷ 洞數。

| 位置 | 內容 |
|---|---|
| `public/index.html` | 小抓抓介面 |
| `public/db.js` | 把介面的讀寫轉到自己的 API，並處理 LINE 登入 |
| `src/worker.js` | Cloudflare Workers 進入點 |
| `src/store.js`、`src/firestore.js` | 資料格式、Firestore 連線 |
| `wrangler.jsonc` | Cloudflare 部署設定 |
| `firestore.rules` | 安全規則：瀏覽器一律不能直接讀寫 |

## 1. 設定 Firebase

請開一個**新的** Firebase 專案，不要和舊版小抓抓共用。舊版的網頁直接連資料庫，規則如果是開放的，其他台主的帳就會跟著外洩。

1. 到 [Firebase 控制台](https://console.firebase.google.com/) 建立專案（免費的 Spark 方案就可以）
2. 建立 **Firestore Database**：選 Standard 版、位置選 `asia-east1`（台灣）、規則選**正式版模式**
3. 到「規則」分頁，確認內容和這個 repo 的 `firestore.rules` 一樣是全部拒絕
4. 專案設定 → 服務帳戶 → **產生新的私密金鑰**，會下載一個 JSON 檔

這個 JSON 的完整內容就是 `FIREBASE_SERVICE_ACCOUNT`。**它等於資料庫的總鑰匙，不要上傳到 GitHub 或傳給別人。**

不需要開 Authentication 或 Storage。

## 2. 部署到 Cloudflare

1. Cloudflare 後台 → **Workers & Pages** → Create application → **Import a repository** → 選這個 repo
2. 專案名稱要填 `clawnew`（和 `wrangler.jsonc` 的 `name` 相同），其他選項不用改，按 Save and Deploy
3. 部署完會拿到網址 `https://clawnew.你的帳號.workers.dev`
4. 進到這個 Worker 的 **Settings → Variables and Secrets**，新增三個，類型都選 **Secret**：

| 名稱 | 內容 |
|---|---|
| `FIREBASE_SERVICE_ACCOUNT` | 第 1 步的 JSON 檔，用記事本打開後全部複製貼上 |
| `LINE_CHANNEL_ID` | LINE Login channel 的 Channel ID |
| `LINE_CHANNEL_SECRET` | LINE Login channel 的 Channel secret |

要填在 Worker 的執行設定，不是 Build 的變數。**金鑰只填在 Cloudflare，不要寫進程式碼。**

全部填好後開 `https://你的網址/api/health`，看到 `ok` 就代表資料庫連上了。之後推到 GitHub 的 main，Cloudflare 會自動重新部署。

## 3. 設定 LINE 登入

1. 到 [LINE Developers Console](https://developers.line.biz/console/) 建立 **LINE Login** channel，App types 選 Web app
2. 在 LINE Login 分頁的 Callback URL 填 `https://你的網址/auth/line/callback`（本機測試再加一行 `http://localhost:8787/auth/line/callback`）
3. 讓別人登入前，把 channel 從 Developing 改成 **Published**，否則只有管理員和測試者能登入

LINE 的使用者 ID 依 Provider 而不同。上線後如果換 Provider，原本綁定的帳號會對不起來。

## 4. 綁定 LINE 官方帳號（選用）

讓台主登入時順便加好友，之後從聊天室選單就能打開系統。不需要 Webhook，也不用填額外的環境變數。

1. 建立 LINE 官方帳號，到 [Official Account Manager](https://manager.line.biz/) 的「設定 → Messaging API」啟用，Provider 選**和 LINE Login 同一個**
2. LINE Developers Console → LINE Login channel → Basic settings → **Linked LINE Official Account** → 選這個官方帳號
3. LINE Login channel → **LIFF** → Add：Size 選 Full、Endpoint URL 填 `https://你的網址/`、Scope 勾 `openid` 和 `profile`，把 LIFF ID 填進 `public/db.js` 的 `LIFF_ID`。用 LIFF 網址打開時沒有下方工具列，而且自動登入
4. LINE Developers → Messaging API → 發行長期 Channel access token，存成 Cloudflare 的 Secret `LINE_BOT_TOKEN`。開發者打開系統時會自動做好聊天室選單：一般人看台主專區，管理員和店長看記帳，兩個身份都有的上面有頁籤（見 `src/menu.js`，圖在 `public/menu-*.png`）

## 本機執行

需要 Node.js 22 以上。

```bash
npm install
cp .dev.vars.example .dev.vars    # 填入 Firebase 和 LINE 的設定
npm run dev                       # http://localhost:8787
```

## 測試

```bash
npm test
```

用 Cloudflare 的本機執行環境和 Firestore 模擬器，不會連到真正的 Firebase 或 LINE。

## 備註

- Firestore 依讀取的文件數計算額度，所以紀錄是每 300 筆打包成一份文件，在控制台看到的 `json` 欄位就是帳目內容
- 獎品照片會先在手機壓縮，直接存在 Firestore，每張約 100 KB。每個帳號上限 1000 張照片、20,000 筆紀錄
- 內含 Chart.js（MIT）和 Font Awesome Free，授權檔在 `public/vendor/`

## 人員和權限

所有人共用開發者那一本帳，新的人登入後要先審核。

| 身分 | 看得到 | 可以做 |
| --- | --- | --- |
| 開發者 | 全部分店 | 全部，也只有他能設定管理員、看場地圖 |
| 管理員 | 全部分店 | 記帳、改機台設定、新增分店、審核新的人、改店長權限（不能設管理員或動別的管理員） |
| 店長 | 指定的一間或幾間 | 「只能看」或「可以記帳」；可以記帳的能改機台名稱和照片，不能退租、新增、刪除，只能改、刪自己登記的紀錄 |

- 開發者由 `wrangler.jsonc` 的 `OWNER_HASH` 決定，內容是 LINE 使用者 ID 的 SHA-256。LINE 使用者 ID 在 LINE Developers → channel → Basic settings → Your user ID。
- 換開發者等於換一本帳：帳本存在開發者的 `clawUsers/{LINE 使用者 ID}` 底下。
- 審核狀態存在 `clawMembers`，每次請求都會重讀，改權限或移除馬上生效。
