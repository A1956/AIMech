-- AIMech 云上数据库 schema（PostgreSQL / Neon / Supabase 通用）
-- 设计原则：
--   1. 沿用现有 json-server 语义：每个集合一张表，业务字段统一存 JSONB `data`；
--      前端 axios 看到的仍然是「文档本体」。
--   2. users 额外拆出 username / password_hash / role 三列，用于登录与鉴权；
--      其余字段（points / inventory / progress ...）继续留在 data JSONB 内，
--      读取时由后端合并回扁平用户文档，前端无感知。
--   3. id 保持旧数据原值（int / bigint / text 都接受），迁移不重新编号。

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
  id            BIGINT PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('student','teacher')),
  data          JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS cases (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS conversations (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS messages (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS courses (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS favorites (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS records (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS videos (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS question_stats (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS knowledge_weakness (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS questions (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS papers (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS quiz_attempts (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS point_logs (
  -- id 来自前端 Date.now()+rand，可能超过 int 范围，用 BIGINT
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS point_orders (
  -- id 形如 'purchase-xxx-yyy'，是字符串
  id   TEXT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS teaching_records (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE IF NOT EXISTS tutoring_records (
  id   BIGINT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb
);

-- 常用查询索引：登录、按用户拉取会话/日志/订单
CREATE INDEX IF NOT EXISTS idx_users_username ON users (username);
CREATE INDEX IF NOT EXISTS idx_conversations_user ON ((data->>'userId'));
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON ((data->>'conversationId'));
CREATE INDEX IF NOT EXISTS idx_favorites_user ON ((data->>'userId'));
CREATE INDEX IF NOT EXISTS idx_records_user ON ((data->>'userId'));
CREATE INDEX IF NOT EXISTS idx_point_logs_user ON ((data->>'userId'));
CREATE INDEX IF NOT EXISTS idx_point_orders_user ON ((data->>'userId'));
CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user ON ((data->>'userId'));
