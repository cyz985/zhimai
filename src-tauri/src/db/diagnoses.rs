//! 诊断记录：讲解、复习排期、自测题落库，以及复习后掌握度回写。
//!
//! 写库全在事务里完成：掌握度、复习序号、下次复习日、诊断记录、错题状态要么一起成功，
//! 要么一起回滚，避免出现「诊断记了、知识点没变」这种各存一份的拼接态。

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::mastery;
use crate::ai::explanation::CAUSE_TYPES;
use crate::ai::structure::QuizItem;
use crate::error::AppError;

/// 讲解正文上限：够写清一个知识点，又不至于把整页撑爆
pub const MAX_EXPLANATION_CHARS: usize = 2000;
pub const MAX_CAUSE_DETAIL_CHARS: usize = 400;
pub const MAX_MEMORY_TIP_CHARS: usize = 200;
pub const MAX_QUIZ_ITEMS: usize = 2;
pub const MAX_QUIZ_CHARS: usize = 600;
/// 理解度评分 0..5，与前端分段控件一致
pub const MIN_SCORE: i64 = 0;
pub const MAX_SCORE: i64 = 5;

/// 一道错题做讲解与复习所需的全部上下文（讲解输入、页面头部、恢复已保存草稿都靠它）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MistakeContext {
    pub mistake_id: i64,
    pub content: String,
    pub error_type: Option<String>,
    pub knowledge_point_id: i64,
    pub knowledge_point_name: String,
    pub mastery: i64,
    pub review_level: i64,
    pub next_review_at: Option<String>,
    pub mistakes_count: i64,
    pub key_points: Vec<String>,
    pub memory_hint: String,
    /// 知识卡自带的自测题：复习出题时要避开，避免出一模一样的题
    pub card_quiz: Vec<QuizItem>,
    /// 用户笔记原文（知识卡摘录），讲解时必须优先引用它
    pub note_quote: String,
    pub latest_diagnosis: Option<DiagnosisRecord>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosisRecord {
    pub id: i64,
    pub mistake_id: i64,
    pub cause_type: String,
    pub cause_detail: String,
    pub explanation: String,
    pub memory_tip: String,
    pub review_at: String,
    pub quiz: Vec<QuizItem>,
    pub understanding_score: i64,
    pub mastery_before: i64,
    pub mastery_after: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDiagnosisRequest {
    pub mistake_id: i64,
    pub cause_type: String,
    pub cause_detail: String,
    pub explanation: String,
    pub memory_tip: String,
    pub quiz: Vec<QuizItem>,
}

/// 复习回写结果：前端据此显示「掌握度 20 → 52、由红转黄」和新的复习日期
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewOutcome {
    pub mistake_id: i64,
    pub diagnosis_id: i64,
    pub knowledge_point_id: i64,
    pub knowledge_point_name: String,
    pub understanding_score: i64,
    pub mastery_before: i64,
    pub mastery_after: i64,
    pub review_level: i64,
    pub next_review_at: String,
    pub mistakes_count: i64,
}

/// 读取错题上下文。未挂载知识点的错题不能做讲解，这里直接给出可操作提示
pub fn load_context(
    connection: &Connection,
    user_id: Option<i64>,
    mistake_id: i64,
) -> Result<MistakeContext, AppError> {
    let row = connection
        .query_row(
            "SELECT m.content, m.error_type, kp.id, kp.name, kp.mastery, kp.review_level,
                    kp.next_review_at, kp.mistakes_count, kp.summary, kp.memory_hint, kp.source_quote,
                    kp.quiz_json
             FROM mistakes m
             JOIN knowledge_points kp ON kp.id = m.knowledge_point_id
                  AND kp.owner_user_id = m.owner_user_id
             WHERE m.id = ?1 AND m.owner_user_id = ?2",
            params![mistake_id, user_id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, i64>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, i64>(5)?,
                    row.get::<_, Option<String>>(6)?,
                    row.get::<_, i64>(7)?,
                    row.get::<_, String>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, String>(10)?,
                    row.get::<_, String>(11)?,
                ))
            },
        )
        .optional()?;

    let Some((
        content,
        error_type,
        knowledge_point_id,
        knowledge_point_name,
        mastery,
        review_level,
        next_review_at,
        mistakes_count,
        summary,
        memory_hint,
        note_quote,
        card_quiz_json,
    )) = row
    else {
        // 区分「错题不存在」与「错题没挂知识点」，让前端能给出不同指引
        let exists: bool = connection
            .query_row(
                "SELECT 1 FROM mistakes WHERE id = ?1 AND owner_user_id = ?2",
                params![mistake_id, user_id],
                |_| Ok(true),
            )
            .optional()?
            .unwrap_or(false);
        return Err(if exists {
            AppError::InvalidInput("这道错题还没有挂载知识点，请先在记录错题页完成挂载".to_string())
        } else {
            AppError::Application(format!("错题 {mistake_id} 不存在，请刷新列表后重试"))
        });
    };

    Ok(MistakeContext {
        mistake_id,
        content,
        error_type,
        knowledge_point_id,
        knowledge_point_name,
        mastery,
        review_level,
        next_review_at,
        mistakes_count,
        key_points: summary
            .lines()
            .map(|line| line.trim())
            .filter(|line| !line.is_empty())
            .map(|line| line.to_string())
            .collect(),
        memory_hint,
        // 知识卡自测题解析失败按空数组处理，不影响讲解主流程
        card_quiz: serde_json::from_str(&card_quiz_json).unwrap_or_default(),
        note_quote,
        latest_diagnosis: latest_diagnosis(connection, user_id, mistake_id)?,
    })
}

fn latest_diagnosis(
    connection: &Connection,
    user_id: Option<i64>,
    mistake_id: i64,
) -> Result<Option<DiagnosisRecord>, AppError> {
    let record = connection
        .query_row(
            &format!(
                "SELECT {DIAGNOSIS_COLUMNS} FROM diagnoses \
                 WHERE mistake_id = ?1 AND owner_user_id = ?2 ORDER BY id DESC LIMIT 1"
            ),
            params![mistake_id, user_id],
            read_diagnosis_row,
        )
        .optional()?;
    Ok(record)
}

const DIAGNOSIS_COLUMNS: &str =
    "id, mistake_id, cause_type, cause_detail, explanation, memory_tip, \
     review_at, quiz_json, understanding_score, mastery_before, mastery_after, created_at";

fn read_diagnosis_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DiagnosisRecord> {
    let quiz_json: String = row.get(7)?;
    Ok(DiagnosisRecord {
        id: row.get(0)?,
        mistake_id: row.get(1)?,
        cause_type: row.get(2)?,
        cause_detail: row.get(3)?,
        explanation: row.get(4)?,
        memory_tip: row.get(5)?,
        review_at: row.get(6)?,
        // 解析失败按空列表处理：单行脏数据不该让整页打不开
        quiz: serde_json::from_str(&quiz_json).unwrap_or_default(),
        understanding_score: row.get(8)?,
        mastery_before: row.get(9)?,
        mastery_after: row.get(10)?,
        created_at: row.get(11)?,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrescriptionSymptom {
    pub mistake_id: i64,
    pub content: String,
    pub error_type: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MasteryHistoryPoint {
    pub mastery: i64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgePrescription {
    pub point_id: i64,
    pub name: String,
    pub subject: String,
    pub mastery: i64,
    pub mistakes_count: i64,
    pub next_review_at: Option<String>,
    pub memory_hint: String,
    pub symptoms: Vec<PrescriptionSymptom>,
    pub latest_diagnosis: Option<DiagnosisRecord>,
    pub mastery_history: Vec<MasteryHistoryPoint>,
}

/// 叶片处方单：只拼装既有知识点、错题与诊断记录，不生成新的诊断结论。
pub fn load_prescription(
    connection: &Connection,
    user_id: Option<i64>,
    point_id: i64,
) -> Result<KnowledgePrescription, AppError> {
    let point = connection
        .query_row(
            "SELECT id, name, subject, mastery, mistakes_count, next_review_at, memory_hint, created_at \
             FROM knowledge_points WHERE id = ?1 AND owner_user_id = ?2",
            params![point_id, user_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, i64>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, String>(6)?,
                    row.get::<_, String>(7)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(|| AppError::Application(format!("知识点 {point_id} 不存在，请刷新森林")))?;
    let (id, name, subject, mastery, mistakes_count, next_review_at, memory_hint, point_created_at) =
        point;

    let mut symptom_statement = connection.prepare(
        "SELECT id, content, error_type, created_at FROM mistakes \
         WHERE knowledge_point_id = ?1 AND owner_user_id = ?2 ORDER BY id DESC LIMIT 3",
    )?;
    let symptom_rows = symptom_statement.query_map(params![point_id, user_id], |row| {
        Ok(PrescriptionSymptom {
            mistake_id: row.get(0)?,
            content: row.get(1)?,
            error_type: row.get(2)?,
            created_at: row.get(3)?,
        })
    })?;
    let mut symptoms = Vec::new();
    for row in symptom_rows {
        symptoms.push(row?);
    }

    let latest_diagnosis = connection
        .query_row(
            &format!(
                "SELECT {DIAGNOSIS_COLUMNS} FROM diagnoses \
                 WHERE mistake_id IN (SELECT id FROM mistakes \
                                      WHERE knowledge_point_id = ?1 AND owner_user_id = ?2) \
                   AND owner_user_id = ?2 \
                 ORDER BY id DESC LIMIT 1"
            ),
            params![point_id, user_id],
            read_diagnosis_row,
        )
        .optional()?;

    let mut history_statement = connection.prepare(
        "SELECT d.mastery_before, d.mastery_after, d.created_at FROM diagnoses d \
         JOIN mistakes m ON m.id = d.mistake_id AND m.owner_user_id = d.owner_user_id \
         WHERE m.knowledge_point_id = ?1 AND m.owner_user_id = ?2 ORDER BY d.id ASC",
    )?;
    let history_rows = history_statement.query_map(params![point_id, user_id], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut mastery_history = Vec::new();
    for row in history_rows {
        let (before, after, created_at) = row?;
        if mastery_history.is_empty() {
            mastery_history.push(MasteryHistoryPoint {
                mastery: before,
                created_at: point_created_at.clone(),
            });
        }
        mastery_history.push(MasteryHistoryPoint {
            mastery: after,
            created_at,
        });
    }
    if mastery_history.is_empty() {
        mastery_history.push(MasteryHistoryPoint {
            mastery,
            created_at: point_created_at,
        });
    }

    Ok(KnowledgePrescription {
        point_id: id,
        name,
        subject,
        mastery,
        mistakes_count,
        next_review_at,
        memory_hint,
        symptoms,
        latest_diagnosis,
        mastery_history,
    })
}

/// 保存讲解与复习计划：一条诊断记录承载错题 ID、讲解、复习日期、自测题与时间
pub fn save_diagnosis(
    connection: &mut Connection,
    user_id: Option<i64>,
    request: &SaveDiagnosisRequest,
) -> Result<DiagnosisRecord, AppError> {
    // 游客没有归属，写库会造出 owner_user_id = 0 的孤儿数据，直接拒绝
    let Some(owner_user_id) = user_id else {
        return Err(AppError::InvalidInput(
            "当前是游客模式，登录后才能保存讲解".to_string(),
        ));
    };
    let cause_type = request.cause_type.trim();
    if !CAUSE_TYPES.contains(&cause_type) {
        return Err(AppError::InvalidInput(
            "错因类型只能是「概念不清」「粗心」「不会应用」之一".to_string(),
        ));
    }
    let cause_detail = request.cause_detail.trim();
    let explanation = request.explanation.trim();
    let memory_tip = request.memory_tip.trim();
    if cause_detail.is_empty() || explanation.is_empty() || memory_tip.is_empty() {
        return Err(AppError::InvalidInput(
            "错因定位、讲解内容与记忆提示都不能为空".to_string(),
        ));
    }
    if cause_detail.chars().count() > MAX_CAUSE_DETAIL_CHARS
        || explanation.chars().count() > MAX_EXPLANATION_CHARS
        || memory_tip.chars().count() > MAX_MEMORY_TIP_CHARS
    {
        return Err(AppError::InvalidInput(
            "讲解内容过长，请精简后再保存".to_string(),
        ));
    }
    if request.quiz.len() > MAX_QUIZ_ITEMS {
        return Err(AppError::InvalidInput("自测题最多 2 道".to_string()));
    }
    for item in &request.quiz {
        if item.q.trim().is_empty() || item.a.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "每道自测题都要有题目和答案".to_string(),
            ));
        }
        if item.q.chars().count() > MAX_QUIZ_CHARS || item.a.chars().count() > MAX_QUIZ_CHARS {
            return Err(AppError::InvalidInput(
                "自测题内容过长，请精简后再保存".to_string(),
            ));
        }
    }

    let transaction = connection.transaction()?;
    let context = load_context(&transaction, Some(owner_user_id), request.mistake_id)?;
    let now = Utc::now();
    let review_at = mastery::next_review_date(now, mastery::interval_days(context.review_level));
    let quiz_json = serde_json::to_string(&request.quiz)
        .map_err(|_| AppError::InvalidInput("自测题序列化失败".to_string()))?;
    // gap_tags 沿用 001 的用途：这次诊断贴在哪些错因上
    let gap_tags = serde_json::to_string(&[cause_type]).unwrap_or_else(|_| "[]".to_string());

    transaction.execute(
        "INSERT INTO diagnoses
           (mistake_id, turns_json, understanding_score, gap_tags, mastery_before, mastery_after,
            cause_type, cause_detail, explanation, memory_tip, review_at, quiz_json, created_at, owner_user_id)
         VALUES (?1, '[]', 0, ?2, ?3, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            request.mistake_id,
            gap_tags,
            context.mastery,
            cause_type,
            cause_detail,
            explanation,
            memory_tip,
            review_at,
            quiz_json,
            now.to_rfc3339(),
            owner_user_id,
        ],
    )?;
    let diagnosis_id = transaction.last_insert_rowid();
    // 讲解做完即进入「已诊断」，列表页据此区分待处理错题
    transaction.execute(
        "UPDATE mistakes SET status = 'diagnosed' WHERE id = ?1 AND owner_user_id = ?2",
        params![request.mistake_id, owner_user_id],
    )?;
    transaction.commit()?;

    let record = latest_diagnosis(connection, Some(owner_user_id), request.mistake_id)?
        .filter(|record| record.id == diagnosis_id)
        .ok_or_else(|| AppError::Application(format!("诊断 {diagnosis_id} 写入后读取失败")))?;
    Ok(record)
}

/// 复习回写：评分 → 掌握度 → 排期 → 诊断记录，一个事务里全部落地。
///
/// 这是「融合」与「拼接」的分界线：返回的 mastery_after 就是知识卡与图谱下次读到的值。
pub fn submit_review(
    connection: &mut Connection,
    user_id: Option<i64>,
    mistake_id: i64,
    diagnosis_id: Option<i64>,
    understanding_score: i64,
) -> Result<ReviewOutcome, AppError> {
    // 游客没有归属，回写会造出 owner_user_id = 0 的孤儿数据，直接拒绝
    let Some(owner_user_id) = user_id else {
        return Err(AppError::InvalidInput(
            "当前是游客模式，登录后才能提交复习".to_string(),
        ));
    };
    if !(MIN_SCORE..=MAX_SCORE).contains(&understanding_score) {
        return Err(AppError::InvalidInput(
            "理解度评分需要在 0-5 之间".to_string(),
        ));
    }

    let transaction = connection.transaction()?;
    let context = load_context(&transaction, Some(owner_user_id), mistake_id)?;
    let mastery_before = context.mastery;
    // 未测评（-1）没有旧值可加权：首次评分直接按 0-5 换算成 0-100，落档不掺旧值
    let mastery_after = if mastery_before < 0 {
        understanding_score.clamp(0, 5) * 20
    } else {
        mastery::apply_signal(mastery_before, understanding_score)
    };
    let review_level = mastery::next_level(context.review_level, understanding_score);
    let now = Utc::now();
    let next_review_at = mastery::next_review_date(now, mastery::interval_days(review_level));
    let now_text = now.to_rfc3339();

    // 掌握度只写这一处：知识卡、图谱、错题页都读同一列
    transaction.execute(
        "UPDATE knowledge_points
            SET mastery = ?1, review_level = ?2, last_reviewed_at = ?3, next_review_at = ?4,
                updated_at = ?3
          WHERE id = ?5 AND owner_user_id = ?6",
        params![
            mastery_after,
            review_level,
            now_text,
            next_review_at,
            context.knowledge_point_id,
            owner_user_id
        ],
    )?;

    let target_id = match diagnosis_id {
        Some(id) => {
            let belongs: bool = transaction
                .query_row(
                    "SELECT 1 FROM diagnoses WHERE id = ?1 AND mistake_id = ?2 AND owner_user_id = ?3",
                    params![id, mistake_id, owner_user_id],
                    |_| Ok(true),
                )
                .optional()?
                .unwrap_or(false);
            if !belongs {
                return Err(AppError::InvalidInput(format!(
                    "诊断 {id} 不属于这道错题，请重新生成复习计划"
                )));
            }
            Some(id)
        }
        None => transaction
            .query_row(
                "SELECT id FROM diagnoses WHERE mistake_id = ?1 AND owner_user_id = ?2 \
                 ORDER BY id DESC LIMIT 1",
                params![mistake_id, owner_user_id],
                |row| row.get::<_, i64>(0),
            )
            .optional()?,
    };

    let saved_id = match target_id {
        Some(id) => {
            // 回写同时刷新这次诊断的评分与下次复习日，让历史行和知识点保持一致
            transaction.execute(
                "UPDATE diagnoses
                    SET understanding_score = ?1, mastery_before = ?2, mastery_after = ?3,
                        review_at = ?4
                  WHERE id = ?5 AND owner_user_id = ?6",
                params![
                    understanding_score,
                    mastery_before,
                    mastery_after,
                    next_review_at,
                    id,
                    owner_user_id
                ],
            )?;
            id
        }
        None => {
            // 没保存过讲解也能评分：补一条最小可用的复习记录，不让掌握度丢失
            transaction.execute(
                "INSERT INTO diagnoses
                   (mistake_id, turns_json, understanding_score, gap_tags, mastery_before,
                    mastery_after, review_at, created_at, owner_user_id)
                 VALUES (?1, '[]', ?2, '[]', ?3, ?4, ?5, ?6, ?7)",
                params![
                    mistake_id,
                    understanding_score,
                    mastery_before,
                    mastery_after,
                    next_review_at,
                    now_text,
                    owner_user_id
                ],
            )?;
            transaction.last_insert_rowid()
        }
    };

    transaction.execute(
        "UPDATE mistakes SET status = 'diagnosed' WHERE id = ?1 AND owner_user_id = ?2",
        params![mistake_id, owner_user_id],
    )?;
    transaction.commit()?;

    Ok(ReviewOutcome {
        mistake_id,
        diagnosis_id: saved_id,
        knowledge_point_id: context.knowledge_point_id,
        knowledge_point_name: context.knowledge_point_name,
        understanding_score,
        mastery_before,
        mastery_after,
        review_level,
        next_review_at,
        mistakes_count: context.mistakes_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db;

    fn setup() -> Connection {
        let mut connection = Connection::open_in_memory().expect("打开内存数据库");
        db::migrate(&mut connection).expect("执行迁移");
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .expect("开启外键");
        connection
    }

    fn seed(connection: &Connection) -> i64 {
        connection
            .execute(
                "INSERT INTO knowledge_points (name, summary, memory_hint, source, source_quote,
                    mastery, review_level, mistakes_count, created_at, updated_at, owner_user_id)
                 VALUES ('光反应', '- 场所：类囊体薄膜', '场所定在类囊体', '笔记生成', '光反应在类囊体薄膜上进行',
                    20, 0, 1, '2026-12-17T00:00:00Z', '2026-12-17T00:00:00Z', 1)",
                [],
            )
            .expect("插入知识点");
        let point_id = connection.last_insert_rowid();
        connection
            .execute(
                "INSERT INTO mistakes (knowledge_point_id, content, ocr_text, match_confidence,
                    match_reason, error_type, status, created_at, owner_user_id)
                 VALUES (?1, '氧气和糖类都来自光反应', '', 82, '测试', '概念不清', 'pending',
                    '2026-12-17T00:00:00Z', 1)",
                [point_id],
            )
            .expect("插入错题");
        connection.last_insert_rowid()
    }

    fn sample_request(mistake_id: i64) -> SaveDiagnosisRequest {
        SaveDiagnosisRequest {
            mistake_id,
            cause_type: "概念不清".to_string(),
            cause_detail: "把暗反应产生的糖类错记成光反应产物".to_string(),
            explanation: "笔记原话：光反应在类囊体薄膜上进行。糖类来自暗反应的碳固定，光反应只提供 ATP 和 NADPH。".to_string(),
            memory_tip: "光反应给能量，暗反应造糖".to_string(),
            quiz: vec![QuizItem {
                q: "光反应为暗反应提供什么？".to_string(),
                a: "ATP 和 NADPH".to_string(),
            }],
        }
    }

    #[test]
    fn save_diagnosis_keeps_explanation_and_schedule() {
        let mut connection = setup();
        let mistake_id = seed(&connection);
        let record = save_diagnosis(&mut connection, Some(1), &sample_request(mistake_id))
            .expect("保存诊断");

        assert_eq!(record.mistake_id, mistake_id);
        assert_eq!(record.cause_type, "概念不清");
        assert_eq!(record.review_at.len(), 10, "复习日期应为 YYYY-MM-DD");
        assert_eq!(record.quiz.len(), 1);
        assert_eq!(record.mastery_before, 20);

        let context = load_context(&connection, Some(1), mistake_id).expect("读回上下文");
        assert_eq!(
            context.latest_diagnosis.expect("应能读回诊断").id,
            record.id
        );
    }

    #[test]
    fn review_writes_back_mastery_and_schedule() {
        let mut connection = setup();
        let mistake_id = seed(&connection);
        let record = save_diagnosis(&mut connection, Some(1), &sample_request(mistake_id))
            .expect("保存诊断");

        let outcome = submit_review(&mut connection, Some(1), mistake_id, Some(record.id), 5)
            .expect("回写掌握度");
        // 20 → 52：一次高分把薄弱的红节点推到黄档，而不是原地不动
        assert_eq!(outcome.mastery_before, 20);
        assert_eq!(outcome.mastery_after, 52);
        assert_eq!(outcome.review_level, 1);
        assert_eq!(outcome.next_review_at.len(), 10);

        let (mastery, level, stored_next, mistakes_count): (i64, i64, Option<String>, i64) =
            connection
                .query_row(
                    "SELECT mastery, review_level, next_review_at, mistakes_count
                       FROM knowledge_points WHERE id = ?1",
                    [outcome.knowledge_point_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .expect("读回知识点");
        // 掌握度确实落在知识点表，不是另存一份报告
        assert_eq!(mastery, 52);
        assert_eq!(level, 1);
        assert_eq!(
            stored_next.as_deref(),
            Some(outcome.next_review_at.as_str())
        );
        assert_eq!(mistakes_count, 1);

        let (score, after, review_at): (i64, i64, String) = connection
            .query_row(
                "SELECT understanding_score, mastery_after, review_at FROM diagnoses WHERE id = ?1",
                [record.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("读回诊断");
        assert_eq!(score, 5);
        assert_eq!(after, 52);
        assert_eq!(review_at, outcome.next_review_at);
    }

    #[test]
    fn poor_score_pulls_level_back_to_first_interval() {
        let mut connection = setup();
        let mistake_id = seed(&connection);
        submit_review(&mut connection, Some(1), mistake_id, None, 5).expect("第一次复习");
        let outcome =
            submit_review(&mut connection, Some(1), mistake_id, None, 1).expect("第二次复习");

        assert_eq!(outcome.review_level, 0);
        assert!(outcome.mastery_after < outcome.mastery_before);
    }

    #[test]
    fn invalid_payload_is_rejected() {
        let mut connection = setup();
        let mistake_id = seed(&connection);

        let mut request = sample_request(mistake_id);
        request.cause_type = "心情不好".to_string();
        assert!(save_diagnosis(&mut connection, Some(1), &request).is_err());

        // v4：复习计划改用三轮 AI 自测，讲解保存时允许不带自测题
        let mut request = sample_request(mistake_id);
        request.quiz.clear();
        save_diagnosis(&mut connection, Some(1), &request).expect("空自测题应允许保存");

        // 上限仍然生效：最多 2 道
        let mut request = sample_request(mistake_id);
        let item = request.quiz[0].clone();
        request.quiz = vec![item.clone(), item.clone(), item];
        assert!(save_diagnosis(&mut connection, Some(1), &request).is_err());

        assert!(submit_review(&mut connection, Some(1), mistake_id, None, 7).is_err());
    }

    #[test]
    fn unmounted_mistake_has_actionable_error() {
        let connection = setup();
        connection
            .execute(
                "INSERT INTO mistakes (content, ocr_text, error_type, status, created_at, owner_user_id)
                 VALUES ('孤立错题', '', '粗心', 'pending', '2026-12-17T00:00:00Z', 1)",
                [],
            )
            .expect("插入错题");
        let error = load_context(&connection, Some(1), 1).expect_err("未挂载应报错");
        assert!(error.to_string().contains("还没有挂载知识点"));
    }
}
