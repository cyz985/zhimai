-- 迁移 005：多用户地基。
-- 只新增 users 表与三张业务表的归属列，不改动既有字段、不改动既有数据内容。
-- owner_user_id 默认 0 表示「尚未归属」，由 Rust 侧在版本 5 初始化时回填为 demo 账号 id。

CREATE TABLE users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  created_at    TEXT    NOT NULL
);

-- SQLite 的 ADD COLUMN 会把已有行填成默认值 0
ALTER TABLE knowledge_points ADD COLUMN owner_user_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mistakes ADD COLUMN owner_user_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE diagnoses ADD COLUMN owner_user_id INTEGER NOT NULL DEFAULT 0;
