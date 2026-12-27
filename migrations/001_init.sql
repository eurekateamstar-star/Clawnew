-- 全部放在獨立的 claw schema：可以和其他系統共用同一個 Supabase 專案，
-- 也不會被 Supabase 的 Data API（只公開 public）讀到。
CREATE TABLE claw.users (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  line_user_id  text NOT NULL UNIQUE,          -- LINE ID token 的 sub，一個 LINE 帳號綁一個使用者
  display_name  text NOT NULL,
  picture_url   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE claw.sessions (
  token_hash bytea PRIMARY KEY,                -- 只存雜湊，資料庫外洩也無法冒用登入
  user_id    bigint NOT NULL REFERENCES claw.users ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE INDEX ON claw.sessions (user_id);

-- 帳目紀錄。data 的欄位沿用小抓抓原本的格式，由 src/api.js 檢查
CREATE TABLE claw.records (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq        bigint GENERATED ALWAYS AS IDENTITY,
  user_id    bigint NOT NULL REFERENCES claw.users ON DELETE CASCADE,
  data       jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON claw.records (user_id);

CREATE TABLE claw.settings (
  user_id bigint NOT NULL REFERENCES claw.users ON DELETE CASCADE,
  key     text NOT NULL,
  data    jsonb NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE claw.images (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    bigint NOT NULL REFERENCES claw.users ON DELETE CASCADE,
  mime       text NOT NULL,
  full_img   bytea NOT NULL,
  thumb      bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON claw.images (user_id);

-- 不開任何 policy：就算日後不小心把 claw schema 公開，anon key 也讀不到
ALTER TABLE claw.users    ENABLE ROW LEVEL SECURITY;
ALTER TABLE claw.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE claw.records  ENABLE ROW LEVEL SECURITY;
ALTER TABLE claw.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE claw.images   ENABLE ROW LEVEL SECURITY;
