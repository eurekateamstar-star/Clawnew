# 小抓抓台主助手（LINE 登入 + Supabase 版）

娃娃機台主的巡台記帳系統。介面和算法沿用原本的小抓抓，改成用 LINE 登入，資料存在 Supabase（PostgreSQL）。每個 LINE 帳號各有一本獨立的帳，看不到別人的資料。

均出＝收幣 ÷ 洞數。

| 位置 | 內容 |
|---|---|
| `public/index.html` | 小抓抓介面 |
| `public/db.js` | 取代 Firebase SDK，把讀寫轉到自己的 API |
| `src/` | Node.js（Express）後端：LINE 登入、紀錄、設定、照片 |
| `migrations/` | 資料表，第一次啟動會自動建立 |
| `api/index.js`、`vercel.json` | Vercel 部署用 |

## 1. 設定 Supabase

所有資料表都放在獨立的 `claw` schema，所以可以和其他系統共用同一個專案，不會碰到對方的資料表。建議替它開一個專用帳號，這樣這套系統的連線就沒有權限讀其他系統的資料。

到 Supabase 專案的 **SQL Editor** 執行（密碼換成自己產生的長密碼，只用英文和數字）：

```sql
create role claw_app login password '換成你的長密碼';
grant claw_app to postgres;
create schema claw authorization claw_app;
```

接著按專案上方的 **Connect**，選 **Transaction pooler**，複製連線字串，把使用者和密碼換成剛才的帳號：

```
postgresql://claw_app.專案代碼:你的長密碼@aws-….pooler.supabase.com:6543/postgres
```

這就是 `DATABASE_URL`。不需要 Supabase 的 anon key 或 service_role key。

## 2. 設定 LINE 登入

1. 到 [LINE Developers Console](https://developers.line.biz/console/) 建立 **LINE Login** channel，App types 選 Web app
2. 在 LINE Login 分頁的 Callback URL 填 `https://你的網址/auth/line/callback`（本機測試再加一行 `http://localhost:3000/auth/line/callback`）
3. 開放給其他台主前，把 channel 從 Developing 改成 **Published**，否則只有管理員和測試者能登入

LINE 的使用者 ID 依 Provider 而不同。上線後如果換 Provider，原本綁定的帳號會對不起來。

## 3. 部署到 Vercel

1. Vercel → Add New Project → 匯入這個 repo，其他選項不用改
2. 在 Environment Variables 填入：

| 名稱 | 內容 |
|---|---|
| `BASE_URL` | `https://你的網址`，要和 LINE 的 Callback URL 同網域 |
| `DATABASE_URL` | 第 1 步的連線字串 |
| `LINE_CHANNEL_ID`、`LINE_CHANNEL_SECRET` | LINE Login channel 的 Basic settings |

3. Deploy。開 `https://你的網址/api/health`，看到 `ok` 就代表資料庫連上了

也可以部署到任何能跑 Node.js 或 Dockerfile 的主機，啟動指令是 `npm start`。

**密碼和 secret 只填在主機的環境變數，不要寫進程式碼。**

## 本機執行

需要 Node.js 20.12 以上和 Docker。

```bash
npm install
cp .env.example .env      # 填入 LINE_CHANNEL_ID、LINE_CHANNEL_SECRET
docker compose up -d
npm run dev               # http://localhost:3000
```

## 測試

會**清空**指定資料庫的 `claw` schema，不要指到正式資料庫。

```bash
docker compose exec db createdb -U claw claw_test
TEST_DATABASE_URL=postgres://claw:claw@localhost:5432/claw_test npm test
```

## 備註

- 獎品照片會先在手機壓縮，存在資料庫裡，每張約 100 KB。每個帳號上限 1000 張、50,000 筆紀錄
- 內含 Chart.js（MIT）和 Font Awesome Free，授權檔在 `public/vendor/`
