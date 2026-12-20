-- 迁移 004：知识点增加学科字段，用于知识森林分树。
-- 仅修改现有 knowledge_points 表，不新增业务表；历史数据保留并默认归入「生物」。

ALTER TABLE knowledge_points ADD COLUMN subject TEXT NOT NULL DEFAULT '生物';

CREATE INDEX idx_kp_subject ON knowledge_points(subject);
