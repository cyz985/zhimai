//! 知识点读写：图谱节点列表与「确认后入库」。
//!
//! 入库是三步走：先用事务内的去重预检，再插入卡片，最后按名称解析前置关系。
//! 任何一步失败都会回滚，保证不会出现「卡写了一半、关系没接上」的脏数据。
//! 知识点数量不设上限，按当前用户归属全部返回与写入。

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::ai::structure::{NoteCardDraft, QuizItem};
use crate::error::AppError;

/// 新导入的知识点先标为未测评（-1）：没有做过任何评分前不编造掌握度
pub const INITIAL_MASTERY: i64 = -1;
/// 由错题长出来的知识点从 20 起步：先天的薄弱节点，
/// 这样复习回写一次就能看到「红 → 黄」，而不是停留在中间灰区看不出变化。
pub const INITIAL_MASTERY_FROM_MISTAKE: i64 = 20;
/// 来源字段的业务值：与迁移 002 的 CHECK 约束保持一致
pub const SOURCE_NOTE: &str = "笔记生成";
/// 卡片字段的落库长度上限，防止模型返回超长文本把卡片撑爆
const MAX_FIELD_CHARS: usize = 600;
/// 单张卡最多保留 4 条核心要点，与结构化阶段的清洗规则一致
const MAX_KEY_POINTS: usize = 4;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgePointNode {
    pub id: i64,
    pub name: String,
    pub subject: String,
    pub summary: String,
    pub mastery: i64,
    pub mistakes_count: i64,
    pub prerequisite_id: Option<i64>,
    pub related_ids: Vec<i64>,
    pub next_review_at: Option<String>,
}

/// 知识卡列表用的完整卡片：要点从 summary 按行还原，自测题从 quiz_json 解析
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeCard {
    pub id: i64,
    pub name: String,
    pub subject: String,
    pub key_points: Vec<String>,
    pub memory_hint: String,
    pub quiz: Vec<QuizItem>,
    pub source_quote: String,
    pub mastery: i64,
    pub source: String,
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

/// 图谱节点列表：按创建顺序返回当前用户名下的全部节点，不设数量上限。
/// 游客（None）绑定 NULL，比较恒不成立，自然得到空列表。
pub fn list_points(
    connection: &Connection,
    user_id: Option<i64>,
) -> Result<Vec<KnowledgePointNode>, AppError> {
    let mut statement = connection.prepare(
        "SELECT id, name, summary, mastery, mistakes_count, prerequisite_id, subject, related_ids, next_review_at \
         FROM knowledge_points WHERE owner_user_id = ?1 ORDER BY id ASC",
    )?;
    let rows = statement.query_map([user_id], |row| {
        let related_json = row.get::<_, String>(7)?;
        Ok(KnowledgePointNode {
            id: row.get(0)?,
            name: row.get(1)?,
            summary: row.get(2)?,
            mastery: row.get(3)?,
            mistakes_count: row.get(4)?,
            prerequisite_id: row.get(5)?,
            subject: row.get(6)?,
            related_ids: serde_json::from_str(&related_json).unwrap_or_default(),
            next_review_at: row.get(8)?,
        })
    })?;

    let mut points = Vec::new();
    for row in rows {
        points.push(row?);
    }
    Ok(points)
}

/// 知识卡列表：把 summary 按行还原成核心要点，自测题从 quiz_json 解析
pub fn list_cards(
    connection: &Connection,
    user_id: Option<i64>,
) -> Result<Vec<KnowledgeCard>, AppError> {
    let mut statement = connection.prepare(
        "SELECT id, name, subject, summary, memory_hint, quiz_json, source_quote, mastery, source \
         FROM knowledge_points WHERE owner_user_id = ?1 ORDER BY id DESC",
    )?;
    let rows = statement.query_map([user_id], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, i64>(7)?,
            row.get::<_, String>(8)?,
        ))
    })?;

    let mut cards: Vec<KnowledgeCard> = Vec::new();
    for row in rows {
        let (id, name, subject, summary, memory_hint, quiz_json, source_quote, mastery, source) = row?;
        let key_points = summary
            .lines()
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .map(|line| line.to_string())
            .collect::<Vec<_>>();
        // 历史数据或手工改库可能让 quiz_json 坏掉：解析失败当无题处理，不拖垮整页
        let quiz = serde_json::from_str::<Vec<QuizItem>>(&quiz_json).unwrap_or_default();
        cards.push(KnowledgeCard {
            id,
            name,
            subject,
            key_points,
            memory_hint,
            quiz,
            source_quote,
            mastery,
            source,
        });
    }
    Ok(cards)
}

/// 只做内存清洗：去空名、去重、修剪字段，不触碰数据库
fn clean_cards(cards: Vec<NoteCardDraft>) -> Vec<NoteCardDraft> {
    let mut cleaned: Vec<NoteCardDraft> = Vec::new();
    for card in cards {
        let name = clamp_field(&card.name);
        if name.is_empty() || cleaned.iter().any(|existing| existing.name == name) {
            continue;
        }

        let mut key_points: Vec<String> = Vec::new();
        for candidate in &card.key_points {
            let value = clamp_field(candidate);
            if value.is_empty() || key_points.contains(&value) {
                continue;
            }
            key_points.push(value);
            if key_points.len() >= MAX_KEY_POINTS {
                break;
            }
        }
        // 用户在审核时可能删光了要点：这种卡不入库，避免出现空知识点
        if key_points.is_empty() {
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
            subject: {
                let subject = clamp_field(&card.subject);
                let subject = if subject.is_empty() {
                    "生物".to_string()
                } else {
                    subject
                };
                subject.chars().take(20).collect()
            },
            key_points,
            memory_hint: clamp_field(&card.memory_hint),
            quiz: card
                .quiz
                .into_iter()
                .filter(|item| !item.q.trim().is_empty() && !item.a.trim().is_empty())
                .take(2)
                .map(|item| QuizItem {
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
    user_id: Option<i64>,
    name: &str,
) -> Result<Option<i64>, AppError> {
    let found = connection
        .query_row(
            "SELECT id FROM knowledge_points WHERE name = ?1 AND owner_user_id = ?2",
            params![name, user_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(found)
}

/// 用户确认后写入知识点库：单事务完成去重、插入与前置关系解析，数量不设上限
pub fn create_cards(
    connection: &mut Connection,
    user_id: Option<i64>,
    cards: Vec<NoteCardDraft>,
) -> Result<CreateCardsOutcome, AppError> {
    // 游客没有归属，写库会造出 owner_user_id = 0 的孤儿数据，直接拒绝
    let Some(owner_user_id) = user_id else {
        return Err(AppError::InvalidInput(
            "当前是游客模式，登录后才能写入知识点".to_string(),
        ));
    };
    let candidates = clean_cards(cards);
    if candidates.is_empty() {
        return Err(AppError::InvalidInput(
            "没有可入库的知识卡，请先让 AI 生成卡片".to_string(),
        ));
    }

    // 统计当前用户名下的知识点总数（用于回传，不设上限）
    let existing: i64 = connection.query_row(
        "SELECT COUNT(*) FROM knowledge_points WHERE owner_user_id = ?1",
        [owner_user_id],
        |row| row.get(0),
    )?;

    let now = Utc::now().to_rfc3339();
    let transaction = connection.transaction()?;

    // 第一步：与库里已有知识点比对，同名跳过（跳过原因会回传给界面）
    let mut skipped_names: Vec<String> = Vec::new();
    let mut to_insert: Vec<NoteCardDraft> = Vec::new();
    for card in candidates {
        if find_id_by_name(&transaction, Some(owner_user_id), &card.name)?.is_some() {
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

    // 第二步：插入卡片，掌握度统一从 50 起步，来源固定记为「笔记生成」
    let mut created: Vec<KnowledgePointNode> = Vec::new();
    for card in &to_insert {
        let quiz_json = serde_json::to_string(&card.quiz)
            .map_err(|error| AppError::Application(format!("自测题序列化失败：{error}")))?;
        // summary 列存 2-4 条核心要点，按行分隔，读取时可直接还原成列表
        let key_points = card.key_points.join("\n");
        transaction.execute(
            "INSERT INTO knowledge_points \
             (name, subject, summary, memory_hint, quiz_json, source_quote, related_ids, mastery, mistakes_count, source, created_at, updated_at, owner_user_id) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, '[]', ?7, 0, ?8, ?9, ?9, ?10)",
            params![
                card.name,
                card.subject,
                key_points,
                card.memory_hint,
                quiz_json,
                card.source_quote,
                INITIAL_MASTERY,
                SOURCE_NOTE,
                now,
                owner_user_id
            ],
        )?;
        created.push(KnowledgePointNode {
            id: transaction.last_insert_rowid(),
            name: card.name.clone(),
            subject: card.subject.clone(),
            summary: key_points,
            mastery: INITIAL_MASTERY,
            mistakes_count: 0,
            prerequisite_id: None,
            related_ids: Vec::new(),
            next_review_at: None,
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
            let Some(found_id) = find_id_by_name(&transaction, Some(owner_user_id), name)? else {
                continue;
            };
            if found_id == self_id
                || related.contains(&found_id)
                || prerequisite_id == Some(found_id)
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
                "UPDATE knowledge_points SET prerequisite_id = ?2, related_ids = ?3, updated_at = ?4 \
                 WHERE id = ?1 AND owner_user_id = ?5",
                params![self_id, found_prerequisite, related_json, now, owner_user_id],
            )?;
            if let Some(node) = created.get_mut(index) {
                node.prerequisite_id = Some(found_prerequisite);
                node.related_ids = related;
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

/// 待复习列表上限：一次只列一屏，避免复习页变成滚动长列表
const MAX_DUE_REVIEWS: i64 = 50;

/// 待复习节点：下次复习日期已到（含今天）的知识点，掌握度越低越靠前。
/// 自测题取该知识点最近一条诊断，没有就返回空数组，前端据此决定先出题还是直接复习。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DueReview {
    pub id: i64,
    pub name: String,
    pub subject: String,
    pub mastery: i64,
    pub review_level: i64,
    pub next_review_at: String,
    pub mistakes_count: i64,
    pub quiz: Vec<QuizItem>,
}

/// 到期复习：三张表各自带归属，自测题子查询也只查当前用户的诊断
pub fn list_due_reviews(
    connection: &Connection,
    user_id: Option<i64>,
    today: &str,
) -> Result<Vec<DueReview>, AppError> {
    let mut statement = connection.prepare(
        "SELECT kp.id, kp.name, kp.subject, kp.mastery, kp.review_level, kp.next_review_at, kp.mistakes_count, \
                (SELECT d.quiz_json FROM diagnoses d \
                   JOIN mistakes m ON m.id = d.mistake_id AND m.owner_user_id = d.owner_user_id \
                  WHERE m.knowledge_point_id = kp.id AND m.owner_user_id = kp.owner_user_id \
                    AND d.owner_user_id = kp.owner_user_id \
                    AND d.quiz_json IS NOT NULL AND d.quiz_json NOT IN ('', '[]') \
                  ORDER BY d.id DESC LIMIT 1) \
           FROM knowledge_points kp \
          WHERE kp.owner_user_id = ?1 AND kp.next_review_at IS NOT NULL AND kp.next_review_at <> '' \
            AND kp.next_review_at <= ?2 \
          ORDER BY kp.mastery ASC, kp.next_review_at ASC \
          LIMIT ?3",
    )?;
    let rows = statement.query_map(params![user_id, today, MAX_DUE_REVIEWS], |row| {
        let quiz_json: Option<String> = row.get(7)?;
        Ok(DueReview {
            id: row.get(0)?,
            name: row.get(1)?,
            subject: row.get(2)?,
            mastery: row.get(3)?,
            review_level: row.get(4)?,
            next_review_at: row.get(5)?,
            mistakes_count: row.get(6)?,
            quiz: quiz_json
                .and_then(|raw| serde_json::from_str::<Vec<QuizItem>>(&raw).ok())
                .unwrap_or_default(),
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

/// 删除知识点的结果：带回被一起删掉的错题 id，前端据此清掉本地复习记录
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletePointOutcome {
    pub deleted_mistake_ids: Vec<i64>,
}

/// 删除知识点：连带删除它下面的错题与诊断，并摘掉其他知识点指向它的关系
pub fn delete_point(
    connection: &mut Connection,
    user_id: Option<i64>,
    point_id: i64,
) -> Result<DeletePointOutcome, AppError> {
    let Some(owner_user_id) = user_id else {
        return Err(AppError::InvalidInput(
            "当前是游客模式，登录后才能删除知识点".to_string(),
        ));
    };
    let transaction = connection.transaction()?;

    let exists = transaction
        .query_row(
            "SELECT id FROM knowledge_points WHERE id = ?1 AND owner_user_id = ?2",
            params![point_id, owner_user_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(AppError::InvalidInput(
            "这个知识点不存在，或不属于当前账号".to_string(),
        ));
    }

    let mut deleted_mistake_ids: Vec<i64> = Vec::new();
    {
        let mut statement = transaction.prepare(
            "SELECT id FROM mistakes WHERE knowledge_point_id = ?1 AND owner_user_id = ?2 ORDER BY id",
        )?;
        let rows = statement.query_map(params![point_id, owner_user_id], |row| {
            row.get::<_, i64>(0)
        })?;
        for row in rows {
            deleted_mistake_ids.push(row?);
        }
    }

    transaction.execute(
        "DELETE FROM diagnoses WHERE owner_user_id = ?2 AND mistake_id IN \
         (SELECT id FROM mistakes WHERE knowledge_point_id = ?1 AND owner_user_id = ?2)",
        params![point_id, owner_user_id],
    )?;
    transaction.execute(
        "DELETE FROM mistakes WHERE knowledge_point_id = ?1 AND owner_user_id = ?2",
        params![point_id, owner_user_id],
    )?;

    // 其他知识点的相邻关系里摘掉它，前置指向它的置空
    let related_rows: Vec<(i64, String)> = {
        let mut statement = transaction.prepare(
            "SELECT id, related_ids FROM knowledge_points WHERE owner_user_id = ?1 AND id <> ?2",
        )?;
        let rows = statement.query_map(params![owner_user_id, point_id], |row| {
            let related: Option<String> = row.get(1)?;
            Ok((row.get::<_, i64>(0)?, related.unwrap_or_default()))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (id, related_json) in related_rows {
        let Ok(mut ids) = serde_json::from_str::<Vec<i64>>(&related_json) else {
            continue;
        };
        let before = ids.len();
        ids.retain(|value| *value != point_id);
        if ids.len() == before {
            continue;
        }
        let serialized = serde_json::to_string(&ids)
            .map_err(|error| AppError::Application(format!("相邻知识点序列化失败：{error}")))?;
        transaction.execute(
            "UPDATE knowledge_points SET related_ids = ?1 WHERE id = ?2 AND owner_user_id = ?3",
            params![serialized, id, owner_user_id],
        )?;
    }
    transaction.execute(
        "UPDATE knowledge_points SET prerequisite_id = NULL WHERE prerequisite_id = ?1 AND owner_user_id = ?2",
        params![point_id, owner_user_id],
    )?;
    transaction.execute(
        "DELETE FROM knowledge_points WHERE id = ?1 AND owner_user_id = ?2",
        params![point_id, owner_user_id],
    )?;

    transaction.commit()?;
    Ok(DeletePointOutcome {
        deleted_mistake_ids,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let mut connection = Connection::open_in_memory().expect("打开内存数据库");
        super::super::migrate(&mut connection).expect("执行迁移");
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .expect("开启外键");
        connection
    }

    fn insert_point(
        connection: &Connection,
        name: &str,
        prerequisite_id: Option<i64>,
        related_ids: &str,
    ) -> i64 {
        connection
            .execute(
                "INSERT INTO knowledge_points \
                 (name, summary, source, prerequisite_id, related_ids, created_at, updated_at, owner_user_id) \
                 VALUES (?1, '核心要点', '笔记生成', ?2, ?3, '2026-01-01', '2026-01-01', 1)",
                params![name, prerequisite_id, related_ids],
            )
            .expect("写入测试知识点");
        connection.last_insert_rowid()
    }

    #[test]
    fn deleting_point_removes_mistakes_and_clears_relations() {
        let mut connection = setup();
        let a = insert_point(&connection, "A", None, "[]");
        let related = format!("[{a}]");
        let b = insert_point(&connection, "B", Some(a), &related);
        connection
            .execute(
                "INSERT INTO mistakes (content, knowledge_point_id, status, created_at, owner_user_id) \
                 VALUES ('题干', ?1, 'attached', '2026-01-01', 1)",
                [a],
            )
            .expect("写入测试错题");
        let mistake_id = connection.last_insert_rowid();
        connection
            .execute(
                "INSERT INTO diagnoses (mistake_id, understanding_score, mastery_before, mastery_after, created_at, owner_user_id) \
                 VALUES (?1, 0, 50, 50, '2026-01-01', 1)",
                [mistake_id],
            )
            .expect("写入测试诊断");

        let outcome = delete_point(&mut connection, Some(1), a).expect("删除知识点");
        assert_eq!(outcome.deleted_mistake_ids, vec![mistake_id]);

        let (points, mistakes, diagnoses, prerequisite, related_ids): (
            i64,
            i64,
            i64,
            Option<i64>,
            String,
        ) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM knowledge_points WHERE id = ?1), \
                        (SELECT COUNT(*) FROM mistakes), \
                        (SELECT COUNT(*) FROM diagnoses), \
                        (SELECT prerequisite_id FROM knowledge_points WHERE id = ?2), \
                        (SELECT related_ids FROM knowledge_points WHERE id = ?2)",
                params![a, b],
                |row| {
                    Ok((
                        row.get(0)?,
                        row.get(1)?,
                        row.get(2)?,
                        row.get(3)?,
                        row.get(4)?,
                    ))
                },
            )
            .expect("读取删除结果");
        assert_eq!((points, mistakes, diagnoses), (0, 0, 0));
        assert!(prerequisite.is_none());
        assert_eq!(related_ids, "[]");
    }
}
