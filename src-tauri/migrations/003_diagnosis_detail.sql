-- 迁移 003：诊断表补齐「讲解内容 / 复习日期 / 自测题」三类业务字段
-- 背景：001 的 diagnoses 只存评分与掌握度前后值，讲解和复习计划没有落点；
-- 讲解、排期、自测题都是复习回写链路的证据，必须与评分记录在同一行，才能回看当时依据。
-- 老数据（若已有诊断记录）通过 DEFAULT 值补齐，不丢任何历史行。

ALTER TABLE diagnoses ADD COLUMN cause_type   TEXT NOT NULL DEFAULT '';
ALTER TABLE diagnoses ADD COLUMN cause_detail TEXT NOT NULL DEFAULT '';
ALTER TABLE diagnoses ADD COLUMN explanation  TEXT NOT NULL DEFAULT '';
ALTER TABLE diagnoses ADD COLUMN memory_tip  TEXT NOT NULL DEFAULT '';
-- 复习日期是代码按遗忘曲线算出的「下次复习日」，格式 YYYY-MM-DD，便于按日期比较排序
ALTER TABLE diagnoses ADD COLUMN review_at   TEXT NOT NULL DEFAULT '';
ALTER TABLE diagnoses ADD COLUMN quiz_json   TEXT NOT NULL DEFAULT '[]';

CREATE INDEX idx_dg_review ON diagnoses(review_at);
