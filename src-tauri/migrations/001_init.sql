-- 知脉 v0.1 初始结构：三张表支撑「笔记做卡 / 错题诊断 / 复习回写」闭环
-- 迁移文件只增不改：后续表结构变更请新增 002_xxx.sql

-- 1. 知识点（图谱节点，掌握度唯一真源）
CREATE TABLE knowledge_points (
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
  source            TEXT    NOT NULL CHECK (source IN ('note', 'mistake')),
  review_level      INTEGER NOT NULL DEFAULT 0,
  last_reviewed_at  TEXT    NULL,
  next_review_at    TEXT    NULL,
  created_at        TEXT    NOT NULL,
  updated_at        TEXT    NOT NULL
);

CREATE INDEX idx_kp_mastery ON knowledge_points(mastery);
CREATE INDEX idx_kp_due ON knowledge_points(next_review_at);

-- 2. 错题（症状记录，挂到知识点上）
CREATE TABLE mistakes (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  content            TEXT    NOT NULL,
  ocr_text           TEXT    NOT NULL DEFAULT '',
  image_path         TEXT    NULL,
  knowledge_point_id INTEGER NULL REFERENCES knowledge_points(id) ON DELETE SET NULL,
  match_confidence   REAL    NULL,
  match_reason       TEXT    NOT NULL DEFAULT '',
  error_type         TEXT    NULL,
  status             TEXT    NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'attached', 'diagnosed')),
  created_at         TEXT    NOT NULL
);

CREATE INDEX idx_mk_kp ON mistakes(knowledge_point_id);

-- 3. 诊断（病因记录，驱动掌握度回写）
CREATE TABLE diagnoses (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  mistake_id          INTEGER NOT NULL REFERENCES mistakes(id) ON DELETE CASCADE,
  turns_json          TEXT    NOT NULL DEFAULT '[]',
  understanding_score INTEGER NOT NULL CHECK (understanding_score BETWEEN 0 AND 5),
  gap_tags            TEXT    NOT NULL DEFAULT '[]',
  mastery_before      INTEGER NOT NULL,
  mastery_after       INTEGER NOT NULL,
  created_at          TEXT    NOT NULL
);

CREATE INDEX idx_dg_mk ON diagnoses(mistake_id);
