-- 迁移 006：引入「未测评」状态，mastery 允许取 -1。
-- 背景：笔记导入产生的知识点在第一次评分前没有真实掌握度，不能编一个 50 冒充；
-- 但 001/002 的 CHECK (mastery BETWEEN 0 AND 100) 拦住了 -1。
-- SQLite 不能修改已有 CHECK 约束，因此按官方 12 步流程重建表，
-- 列清单按当前真实结构排（002 的 16 列 + 004 的 subject + 005 的 owner_user_id），全列原样拷贝。

CREATE TABLE knowledge_points_next (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  summary           TEXT    NOT NULL DEFAULT '',
  memory_hint       TEXT    NOT NULL DEFAULT '',
  quiz_json         TEXT    NOT NULL DEFAULT '[]',
  source_quote      TEXT    NOT NULL DEFAULT '',
  prerequisite_id   INTEGER NULL REFERENCES knowledge_points(id) ON DELETE SET NULL,
  related_ids       TEXT    NOT NULL DEFAULT '[]',
  mastery           INTEGER NOT NULL DEFAULT -1 CHECK (mastery BETWEEN -1 AND 100),
  mistakes_count    INTEGER NOT NULL DEFAULT 0,
  source            TEXT    NOT NULL CHECK (source IN ('笔记生成', '错题归类')),
  review_level      INTEGER NOT NULL DEFAULT 0,
  last_reviewed_at  TEXT    NULL,
  next_review_at    TEXT    NULL,
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL,
  subject           TEXT    NOT NULL DEFAULT '生物',
  owner_user_id     INTEGER NOT NULL DEFAULT 0
);

INSERT INTO knowledge_points_next (
  id, name, summary, memory_hint, quiz_json, source_quote,
  prerequisite_id, related_ids, mastery, mistakes_count, source,
  review_level, last_reviewed_at, next_review_at, created_at, updated_at,
  subject, owner_user_id
)
SELECT
  id, name, summary, memory_hint, quiz_json, source_quote,
  prerequisite_id, related_ids, mastery, mistakes_count, source,
  review_level, last_reviewed_at, next_review_at, created_at, updated_at,
  subject, owner_user_id
FROM knowledge_points;

DROP TABLE knowledge_points;
ALTER TABLE knowledge_points_next RENAME TO knowledge_points;

CREATE INDEX idx_kp_mastery ON knowledge_points(mastery);
CREATE INDEX idx_kp_due ON knowledge_points(next_review_at);
CREATE INDEX idx_kp_subject ON knowledge_points(subject);
