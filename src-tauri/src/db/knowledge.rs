//! 知识点读写：图谱节点列表与「确认后入库」。
//!
//! 入库是三步走：先用事务内的去重 / 上限预检，再插入卡片，最后按名称解析前置关系。
//! 任何一步失败都会回滚，保证不会出现「卡写了一半、关系没接上」的脏数据。

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::ai::structure::NoteCardDraft;
use crate::error::AppError;

/// 知识点总数上限：与 PRD 的 30 节点约束一致，到顶后先合并再导入
pub const MAX_POINTS: i64 = 30;
/// 新导入的知识点统一从 50 起步：既不是薄弱也不是已掌握
const INITIAL_MASTERY: i64 = 50;
/// 卡片字段的落库长度上限，防止模型返回超长文本把卡片撑爆
const MAX_FIELD_CHARS: usize = 600;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgePointNode {
    pub id: i64,
    pub name: String,
    pub summary: String,
    pub mastery: i64,
    pub mistakes_count: i64,
    pub prerequisite_id: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateCardsOutcome {
    pub created: Vec<KnowledgePointNode>,
    /// 已存在同名知识点而跳过的名字：明确告诉用户「为什么少了几张」，不静默丢弃
    pub skipped_names: Vec<String>,
    pub total: i64,
}

fn clamp_field(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= MAX_FIELD_CHARS {
        trimmed.to_string()
    } else {
        let head: String = trimmed.chars().take(MAX_FIELD_CHARS).collect();
        format!("{head}…")
    }
}

/// 图谱节点列表：按创建顺序返回，最多 MAX_POINTS 个
pub fn list_points(connection: &Connection) -> Result<Vec<KnowledgePointNode>, AppError> {
    let mut statement = connection.prepare(
        "SELECT id, name, summary, mastery, mistakes_count, prerequisite_id \
         FROM knowledge_points ORDER BY id ASC LIMIT ?1",
    )?;
    let rows = statement.query_map(params![MAX_POINTS], |row| {
        Ok(KnowledgePointNode {
            id: row.get(0)?,
            name: row.get(1)?,
            summary: row.get(2)?,
            mastery: row.get(3)?,
            mistakes_count: row.get(4)?,
            prerequisite_id: row.get(5)?,
        })
    })?;

    let mut points = Vec::new();
    for row in rows {
        points.push(row?);
    }
    Ok(points)
}

/// 只做内存清洗：去空名、去重、修剪字段，不触碰数据库
fn clean_cards(cards: Vec<NoteCardDraft>) -> Vec<NoteCardDraft> {
    let mut cleaned: Vec<NoteCardDraft> = Vec::new();
    for card in cards {
        let name = clamp_field(&card.name);
        if name.is_empty() || cleaned.iter().any(|existing| existing.name == name) {
            continue;
        }
        let mut prerequisites: Vec<String> = Vec::new();
        for candidate in &card.prerequisites {
            let value = clamp_field(candidate);
            if value.is_empty() || value == name || prerequisites.contains(&value) {
                continue;
            }
            prerequisites.push(value);
        }

        cleaned.push(NoteCardDraft {
            name,
            summary: clamp_field(&card.summary),
            memory_hint: clamp_field(&card.memory_hint),
            quiz: card
                .quiz
                .into_iter()
                .filter(|item| !item.q.trim().is_empty() && !item.a.trim().is_empty())
                .take(3)
                .map(|item| crate::ai::structure::QuizItem {
                    q: clamp_field(&item.q),
                    a: clamp_field(&item.a),
                })
                .collect(),
            source_quote: clamp_field(&card.source_quote),
            prerequisites,
        });
    }
    cleaned
}

fn find_id_by_name(
    connection: &Connection,
    name: &str,
) -> Result<Option<i64>, AppError> {
    let found = connection
        .query_row(
            "SELECT id FROM knowledge_points WHERE name = ?1 LIMIT 1",
            params![name],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(found)
}

/// 用户确认后写入知识点库：单事务完成去重、上限校验、插入与前置关系解析
pub fn create_cards(
    connection: &mut Connection,
    cards: Vec<NoteCardDraft>,
) -> Result<CreateCardsOutcome, AppError> {
    let candidates = clean_cards(cards);
    if candidates.is_empty() {
        return Err(AppError::InvalidInput(
            "没有可入库的知识卡，请先让 AI 生成卡片".to_string(),
        ));
    }

    let existing: i64 =
        connection.query_row("SELECT COUNT(*) FROM knowledge_points", [], |row| row.get(0))?;
    if existing >= MAX_POINTS {
        return Err(AppError::InvalidInput(format!(
            "知识点已有 {existing} 个，达到 {MAX_POINTS} 个上限。请先在图谱里合并或删除已有节点再导入"
        )));
    }

    let now = Utc::now().to_rfc3339();
    let transaction = connection.transaction()?;

    // 第一步：与库里已有知识点比对，同名跳过（跳过原因会回传给界面）
    let mut skipped_names: Vec<String> = Vec::new();
    let mut to_insert: Vec<NoteCardDraft> = Vec::new();
    for card in candidates {
        if find_id_by_name(&transaction, &card.name)?.is_some() {
            skipped_names.push(card.name);
            continue;
        }
        to_insert.push(card);
    }

    if to_insert.is_empty() {
        let total = existing;
        transaction.commit()?;
        return Ok(CreateCardsOutcome {
            created: Vec::new(),
            skipped_names,
            total,
        });
    }

    let slots = MAX_POINTS - existing;
    if to_insert.len() as i64 > slots {
        // 事务里还没写过任何数据，直接放弃：既不写半批，也不静默丢卡
        return Err(AppError::InvalidInput(format!(
            "本次要新建 {} 个知识点，但距离 {MAX_POINTS} 个上限只剩 {slots} 个位置。请先合并已有节点再导入",
            to_insert.len()
        )));
    }

    // 第二步：插入卡片，掌握度统一从 50 起步
    let mut created: Vec<KnowledgePointNode> = Vec::new();
    for card in &to_insert {
        let quiz_json = serde_json::to_string(&card.quiz)
            .map_err(|error| AppError::Application(format!("自测题序列化失败：{error}")))?;
        transaction.execute(
            "INSERT INTO knowledge_points \
             (name, summary, memory_hint, quiz_json, source_quote, related_ids, mastery, mistakes_count, source, created_at, updated_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, '[]', ?6, 0, 'note', ?7, ?7)",
            params![
                card.name,
                card.summary,
                card.memory_hint,
                quiz_json,
                card.source_quote,
                INITIAL_MASTERY,
                now
            ],
        )?;
        created.push(KnowledgePointNode {
            id: transaction.last_insert_rowid(),
            name: card.name.clone(),
            summary: card.summary.clone(),
            mastery: INITIAL_MASTERY,
            mistakes_count: 0,
            prerequisite_id: None,
        });
    }

    // 第三步：前置知识点名称 → id。第一条落 prerequisite_id，其余落 related_ids，
    // 这样同一批导入的卡片也能互相连上，图谱不会是一堆孤岛。
    for (index, card) in to_insert.iter().enumerate() {
        let Some(self_id) = created.get(index).map(|node| node.id) else {
            continue;
        };
        let mut prerequisite_id: Option<i64> = None;
        let mut related: Vec<i64> = Vec::new();
        for name in &card.prerequisites {
            let Some(found_id) = find_id_by_name(&transaction, name)? else {
                continue;
            };
            if found_id == self_id || related.contains(&found_id) || prerequisite_id == Some(found_id)
            {
                continue;
            }
            match prerequisite_id {
                None => prerequisite_id = Some(found_id),
                Some(_) => related.push(found_id),
            }
        }

        if let Some(found_prerequisite) = prerequisite_id {
            let related_json = serde_json::to_string(&related)
                .map_err(|error| AppError::Application(format!("关联知识点序列化失败：{error}")))?;
            transaction.execute(
                "UPDATE knowledge_points SET prerequisite_id = ?2, related_ids = ?3, updated_at = ?4 WHERE id = ?1",
                params![self_id, found_prerequisite, related_json, now],
            )?;
            if let Some(node) = created.get_mut(index) {
                node.prerequisite_id = Some(found_prerequisite);
            }
        }
    }

    let total = existing + created.len() as i64;
    transaction.commit()?;

    Ok(CreateCardsOutcome {
        created,
        skipped_names,
        total,
    })
}
