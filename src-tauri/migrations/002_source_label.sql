-- 迁移 002：来源字段改为业务可读的中文枚举（笔记生成 / 错题归类）
-- 背景：001 用的是 'note' / 'mistake'，直接查看数据库时无法对应产品文案；
-- SQLite 不能修改已有 CHECK 约束，因此按官方 12 步流程重建表。
-- 执行时连接未开启 foreign_keys（见 db/mod.rs::open 的顺序），保证重建安全。

CREATE TABLE knowledge_points_next (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  name              TEXT    NOT NULL,
  summary           TEXT    NOT NULL DEFAULT '',
  memory_hint       TEXT    NOT NULL DEFAULT '',
  quiz_json         TEXT    NOT NULL DEFAULT '[]',
  source_quote      TEXT    NOT NULL DEFAULT '',
  prerequisite_id   INTEGER NULL REFERENCES knowledge_points(id) ON DELETE SET NULL,
  related_ids       TEXT    NOT NULL DEFAULT '[]',
  mastery           INTEGER NOT NULL DEFAULT 50 CHECK (mastery BETWEEN 0 AND 100),
  mistakes_count    INTEGER NOT NULL DEFAULT 0,
  source            TEXT    NOT NULL CHECK (source IN ('笔记生成', '错题归类')),
  review_level      INTEGER NOT NULL DEFAULT 0,
  last_reviewed_at  TEXT    NULL,
  next_review_at    TEXT    NULL,
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL
);

-- 旧值按语义映射，绝不丢弃用户已经写入的知识点
INSERT INTO knowledge_points_next (
  id, name, summary, memory_hint, quiz_json, source_quote,
  prerequisite_id, related_ids, mastery, mistakes_count, source,
  review_level, last_reviewed_at, next_review_at, created_at, updated_at
)
SELECT
  id, name, summary, memory_hint, quiz_json, source_quote,
  prerequisite_id, related_ids, mastery, mistakes_count,
  CASE source
    WHEN 'note' THEN '笔记生成'
    WHEN 'mistake' THEN '错题归类'
    ELSE source
  END,
  review_level, last_reviewed_at, next_review_at, created_at, updated_at
FROM knowledge_points;

DROP TABLE knowledge_points;
ALTER TABLE knowledge_points_next RENAME TO knowledge_points;

CREATE INDEX idx_kp_mastery ON knowledge_points(mastery);
CREATE INDEX idx_kp_due ON knowledge_points(next_review_at);
