//! 知识点读写：图谱节点列表与「确认后入库」。
//!
//! 入库是三步走：先用事务内的去重 / 上限预检，再插入卡片，最后按名称解析前置关系。
//! 任何一步失败都会回滚，保证不会出现「卡写了一半、关系没接上」的脏数据。

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::ai::structure::{NoteCardDraft, QuizItem};
use crate::error::AppError;

/// 知识点总数上限：与 PRD 的 30 节点约束一致，到顶后先合并再导入
pub const MAX_POINTS: i64 = 30;
/// 新导入的知识点统一从 50 起步：既不是薄弱也不是已掌握
pub const INITIAL_MASTERY: i64 = 50;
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

/// 图谱节点列表：按创建顺序返回，最多 MAX_POINTS 个。
/// 只返回当前用户名下的节点；游客（None）绑定 NULL，比较恒不成立，自然得到空列表。
pub fn list_points(
    connection: &Connection,
    user_id: Option<i64>,
) -> Result<Vec<KnowledgePointNode>, AppError> {
    let mut statement = connection.prepare(
        "SELECT id, name, summary, mastery, mistakes_count, prerequisite_id, subject, related_ids, next_review_at \
         FROM knowledge_points WHERE owner_user_id = ?2 ORDER BY id ASC LIMIT ?1",
    )?;
    let rows = statement.query_map(params![MAX_POINTS, user_id], |row| {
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
        "SELECT id, name, summary, memory_hint, quiz_json, source_quote, mastery, source \
         FROM knowledge_points WHERE owner_user_id = ?2 ORDER BY id DESC LIMIT ?1",
    )?;
    let rows = statement.query_map(params![MAX_POINTS, user_id], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, i64>(6)?,
            row.get::<_, String>(7)?,
        ))
    })?;

    let mut cards: Vec<KnowledgeCard> = Vec::new();
    for row in rows {
        let (id, name, summary, memory_hint, quiz_json, source_quote, mastery, source) = row?;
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

/// 用户确认后写入知识点库：单事务完成去重、上限校验、插入与前置关系解析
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

    // 上限按当前用户名下的知识点数算，别把别人的节点算进来
    let existing: i64 = connection.query_row(
        "SELECT COUNT(*) FROM knowledge_points WHERE owner_user_id = ?1",
        [owner_user_id],
        |row| row.get(0),
    )?;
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

    let slots = MAX_POINTS - existing;
    if to_insert.len() as i64 > slots {
        // 事务里还没写过任何数据，直接放弃：既不写半批，也不静默丢卡
        return Err(AppError::InvalidInput(format!(
            "本次要新建 {} 个知识点，但距离 {MAX_POINTS} 个上限只剩 {slots} 个位置。请先合并已有节点再导入",
            to_insert.len()
        )));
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
