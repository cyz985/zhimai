//! 错题确认写库与记录列表。
//!
//! AI 匹配和用户确认是两个独立步骤。本模块只处理用户明确确认后的请求，且把知识点
//! 关联、错题计数与错题记录放进同一个事务，任何一步失败都不会留下半条数据。

use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

use super::knowledge::INITIAL_MASTERY_FROM_MISTAKE;
use crate::ai::matching::NewKnowledgePointDraft;
use crate::error::AppError;

pub const ERROR_TYPES: [&str; 6] = [
    "概念不清",
    "审题失误",
    "计算失误",
    "方法不会",
    "粗心",
    "其他",
];
const SOURCE_MISTAKE: &str = "错题归类";
const MAX_CONTENT_CHARS: usize = 2000;
const MAX_OCR_CHARS: usize = 8000;
const MAX_REASON_CHARS: usize = 600;
const MAX_MISTAKES: i64 = 100;

// 两张表各自带归属：m 用调用方传入的 user_id 过滤，k 跟随 m 的归属，
// 避免「自己的错题挂到别人的知识点名称上」这种跨用户串数据
const MISTAKE_SELECT: &str =
    "SELECT m.id, m.content, m.ocr_text, m.image_path, m.knowledge_point_id, \
     COALESCE(k.name, '未关联知识点'), m.match_confidence, m.match_reason, m.error_type, m.status, m.created_at, \
     COALESCE(k.subject, '未分类') \
     FROM mistakes m LEFT JOIN knowledge_points k \
     ON k.id = m.knowledge_point_id AND k.owner_user_id = m.owner_user_id";

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmMistakeRequest {
    pub content: String,
    #[serde(default)]
    pub ocr_text: String,
    pub error_type: String,
    /// 已有知识点挂载时填写；与新知识点草稿二选一
    pub knowledge_point_id: Option<i64>,
    pub new_point: Option<NewKnowledgePointDraft>,
    /// 用户改挂到 AI 未评分的知识点时允许为空，数据库对应 NULL
    pub confidence: Option<u8>,
    /// 使用 AI 理由，或用户改挂时自己填写的理由
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MistakeRecord {
    pub id: i64,
    pub content: String,
    pub ocr_text: String,
    pub image_path: Option<String>,
    pub knowledge_point_id: Option<i64>,
    pub knowledge_point_name: String,
    pub match_confidence: Option<f64>,
    pub match_reason: String,
    pub error_type: Option<String>,
    pub status: String,
    pub created_at: String,
    pub subject: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmMistakeOutcome {
    pub mistake: MistakeRecord,
    /// 挂载后的知识点错题数，界面可直接展示本次 +1 的结果
    pub knowledge_point_mistakes_count: i64,
}

fn checked_text(
    value: &str,
    field: &str,
    max_chars: usize,
    required: bool,
) -> Result<String, AppError> {
    let trimmed = value.trim();
    if required && trimmed.is_empty() {
        return Err(AppError::InvalidInput(format!("{field}不能为空")));
    }
    if trimmed.chars().count() > max_chars {
        return Err(AppError::InvalidInput(format!(
            "{field}最多 {max_chars} 字，请精简后再提交"
        )));
    }
    Ok(trimmed.to_string())
}

fn point_exists(connection: &Connection, user_id: Option<i64>, id: i64) -> Result<bool, AppError> {
    let found = connection
        .query_row(
            "SELECT id FROM knowledge_points WHERE id = ?1 AND owner_user_id = ?2",
            params![id, user_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()?;
    Ok(found.is_some())
}

fn read_mistake_row(row: &Row<'_>) -> rusqlite::Result<MistakeRecord> {
    Ok(MistakeRecord {
        id: row.get(0)?,
        content: row.get(1)?,
        ocr_text: row.get(2)?,
        image_path: row.get(3)?,
        knowledge_point_id: row.get(4)?,
        knowledge_point_name: row.get(5)?,
        match_confidence: row.get(6)?,
        match_reason: row.get(7)?,
        error_type: row.get(8)?,
        status: row.get(9)?,
        created_at: row.get(10)?,
        subject: row.get(11)?,
    })
}

fn get_mistake(
    connection: &Connection,
    user_id: Option<i64>,
    id: i64,
) -> Result<MistakeRecord, AppError> {
    let sql = format!("{MISTAKE_SELECT} WHERE m.id = ?1 AND m.owner_user_id = ?2");
    Ok(connection.query_row(&sql, params![id, user_id], read_mistake_row)?)
}

pub fn list_mistakes(
    connection: &Connection,
    user_id: Option<i64>,
) -> Result<Vec<MistakeRecord>, AppError> {
    let sql = format!(
        "{MISTAKE_SELECT} WHERE m.owner_user_id = ?1 ORDER BY m.id DESC LIMIT {MAX_MISTAKES}"
    );
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map(params![user_id], read_mistake_row)?;
    let mut mistakes = Vec::new();
    for row in rows {
        mistakes.push(row?);
    }
    Ok(mistakes)
}

/// 记录用户自己选的错因：只写 error_type 一列，不动挂载与复习状态
pub fn update_error_type(
    connection: &Connection,
    user_id: Option<i64>,
    mistake_id: i64,
    error_type: &str,
) -> Result<(), AppError> {
    let value = checked_text(error_type, "错因", 32, true)?;
    let affected = connection.execute(
        "UPDATE mistakes SET error_type = ?1 WHERE id = ?2 AND owner_user_id = ?3",
        params![value, mistake_id, user_id],
    )?;
    if affected == 0 {
        return Err(AppError::InvalidInput(
            "这道错题不存在，或不属于当前账号".to_string(),
        ));
    }
    Ok(())
}

/// 删除一道错题及其诊断，并把所属知识点的错题计数减一
pub fn delete_mistake(
    connection: &mut Connection,
    user_id: Option<i64>,
    mistake_id: i64,
) -> Result<(), AppError> {
    let Some(owner_user_id) = user_id else {
        return Err(AppError::InvalidInput(
            "当前是游客模式，登录后才能删除错题".to_string(),
        ));
    };
    let now = Utc::now().to_rfc3339();
    let transaction = connection.transaction()?;

    let point_id = transaction
        .query_row(
            "SELECT knowledge_point_id FROM mistakes WHERE id = ?1 AND owner_user_id = ?2",
            params![mistake_id, owner_user_id],
            |row| row.get::<_, Option<i64>>(0),
        )
        .optional()?
        .ok_or_else(|| {
            AppError::InvalidInput("这道错题不存在，或不属于当前账号".to_string())
        })?;

    transaction.execute(
        "DELETE FROM diagnoses WHERE mistake_id = ?1 AND owner_user_id = ?2",
        params![mistake_id, owner_user_id],
    )?;
    transaction.execute(
        "DELETE FROM mistakes WHERE id = ?1 AND owner_user_id = ?2",
        params![mistake_id, owner_user_id],
    )?;
    if let Some(point_id) = point_id {
        transaction.execute(
            "UPDATE knowledge_points \
             SET mistakes_count = CASE WHEN mistakes_count > 0 THEN mistakes_count - 1 ELSE 0 END, \
                 updated_at = ?3 \
             WHERE id = ?1 AND owner_user_id = ?2",
            params![point_id, owner_user_id, now],
        )?;
    }

    transaction.commit()?;
    Ok(())
}

/// 创建错题来源的新知识点；调用者必须已经开启事务。
fn create_point_from_mistake(
    connection: &Connection,
    user_id: i64,
    draft: &NewKnowledgePointDraft,
    now: &str,
) -> Result<i64, AppError> {
    if connection
        .query_row(
            "SELECT id FROM knowledge_points WHERE name = ?1 AND owner_user_id = ?2 LIMIT 1",
            params![draft.name, user_id],
            |row| row.get::<_, i64>(0),
        )
        .optional()?
        .is_some()
    {
        return Err(AppError::InvalidInput(format!(
            "知识点「{}」已存在，请修改名称或改挂到该知识点",
            draft.name
        )));
    }

    for id in draft
        .prerequisite_id
        .into_iter()
        .chain(draft.related_ids.iter().copied())
    {
        if !point_exists(connection, Some(user_id), id)? {
            return Err(AppError::InvalidInput(format!(
                "关系知识点 {id} 已不存在，请重新选择；本次未写入任何数据"
            )));
        }
    }

    let related_json = serde_json::to_string(&draft.related_ids)
        .map_err(|error| AppError::Application(format!("相邻知识点序列化失败：{error}")))?;
    // 当前表没有独立 pitfall 列：错题来源节点用 memory_hint 明确保存「易错点」，不丢草稿信息。
    let pitfall = format!("易错点：{}", draft.pitfall);
    connection.execute(
        "INSERT INTO knowledge_points \
         (name, subject, summary, memory_hint, quiz_json, source_quote, prerequisite_id, related_ids, \
          mastery, mistakes_count, source, created_at, updated_at, owner_user_id) \
         VALUES (?1, ?2, ?3, ?4, '[]', '', ?5, ?6, ?7, 0, ?8, ?9, ?9, ?10)",
        params![
            draft.name,
            draft.subject,
            draft.key_points.join("\n"),
            pitfall,
            draft.prerequisite_id,
            related_json,
            INITIAL_MASTERY_FROM_MISTAKE,
            SOURCE_MISTAKE,
            now,
            user_id
        ],
    )?;
    Ok(connection.last_insert_rowid())
}

/// 用户确认后挂载错题。已有 / 新知识点两种路径最终共用错题插入和计数 +1。
pub fn confirm_mistake(
    connection: &mut Connection,
    user_id: Option<i64>,
    request: ConfirmMistakeRequest,
) -> Result<ConfirmMistakeOutcome, AppError> {
    // 游客没有归属，写库会造出 owner_user_id = 0 的孤儿数据，直接拒绝
    let Some(owner_user_id) = user_id else {
        return Err(AppError::InvalidInput(
            "当前是游客模式，登录后才能记录错题".to_string(),
        ));
    };
    let content = checked_text(&request.content, "错题干", MAX_CONTENT_CHARS, true)?;
    let ocr_text = checked_text(&request.ocr_text, "OCR 文本", MAX_OCR_CHARS, false)?;
    let reason = checked_text(&request.reason, "挂载理由", MAX_REASON_CHARS, true)?;
    if !ERROR_TYPES.contains(&request.error_type.as_str()) {
        return Err(AppError::InvalidInput("请选择有效的错因类型".to_string()));
    }
    if request
        .confidence
        .is_some_and(|confidence| confidence > 100)
    {
        return Err(AppError::InvalidInput(
            "匹配置信度必须在 0-100 之间".to_string(),
        ));
    }
    if request.knowledge_point_id.is_some() == request.new_point.is_some() {
        return Err(AppError::InvalidInput(
            "请且只能选择一个已有知识点或一个新知识点草稿".to_string(),
        ));
    }

    let now = Utc::now().to_rfc3339();
    let transaction = connection.transaction()?;
    let knowledge_point_id = if let Some(id) = request.knowledge_point_id {
        if !point_exists(&transaction, Some(owner_user_id), id)? {
            return Err(AppError::InvalidInput(
                "所选知识点已不存在，请重新匹配或选择；本次未写入错题".to_string(),
            ));
        }
        id
    } else {
        let draft = request
            .new_point
            .as_ref()
            .expect("上一项校验已保证新知识点存在")
            .normalized()?;
        if request.confidence.is_none() {
            return Err(AppError::InvalidInput(
                "新知识点必须保留 AI 给出的低置信度".to_string(),
            ));
        }
        create_point_from_mistake(&transaction, owner_user_id, &draft, &now)?
    };

    transaction.execute(
        "INSERT INTO mistakes \
         (content, ocr_text, image_path, knowledge_point_id, match_confidence, match_reason, error_type, status, created_at, owner_user_id) \
         VALUES (?1, ?2, NULL, ?3, ?4, ?5, ?6, 'attached', ?7, ?8)",
        params![
            content,
            ocr_text,
            knowledge_point_id,
            request.confidence,
            reason,
            request.error_type,
            now,
            owner_user_id
        ],
    )?;
    let mistake_id = transaction.last_insert_rowid();
    transaction.execute(
        "UPDATE knowledge_points \
         SET mistakes_count = mistakes_count + 1, \
             mastery = CASE WHEN mastery < 0 THEN ?4 ELSE mastery END, \
             updated_at = ?2 \
         WHERE id = ?1 AND owner_user_id = ?3",
        params![
            knowledge_point_id,
            now,
            owner_user_id,
            INITIAL_MASTERY_FROM_MISTAKE
        ],
    )?;

    let mistake = get_mistake(&transaction, Some(owner_user_id), mistake_id)?;
    let knowledge_point_mistakes_count = transaction.query_row(
        "SELECT mistakes_count FROM knowledge_points WHERE id = ?1 AND owner_user_id = ?2",
        params![knowledge_point_id, owner_user_id],
        |row| row.get(0),
    )?;
    transaction.commit()?;

    Ok(ConfirmMistakeOutcome {
        mistake,
        knowledge_point_mistakes_count,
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

    fn insert_point(connection: &Connection, name: &str) -> i64 {
        connection
            .execute(
                "INSERT INTO knowledge_points (name, summary, source, created_at, updated_at, owner_user_id) \
                 VALUES (?1, '核心要点', '笔记生成', '2026-01-01', '2026-01-01', 1)",
                [name],
            )
            .expect("写入测试知识点");
        connection.last_insert_rowid()
    }

    fn request(point_id: Option<i64>) -> ConfirmMistakeRequest {
        ConfirmMistakeRequest {
            content: "已知先序与中序序列，求后序序列".to_string(),
            ocr_text: "OCR 题干".to_string(),
            error_type: "概念不清".to_string(),
            knowledge_point_id: point_id,
            new_point: None,
            confidence: Some(88),
            reason: "题干考查遍历序列".to_string(),
        }
    }

    fn new_draft(prerequisite_id: Option<i64>) -> NewKnowledgePointDraft {
        NewKnowledgePointDraft {
            name: "AVL 旋转".to_string(),
            subject: "生物".to_string(),
            key_points: vec!["旋转保持中序序列不变".to_string()],
            pitfall: "混淆左旋与右旋方向".to_string(),
            reason: "已有知识点没有覆盖平衡调整".to_string(),
            prerequisite_id,
            related_ids: vec![],
            relation_reason: prerequisite_id
                .map(|_| "先掌握二叉树".to_string())
                .unwrap_or_default(),
        }
    }

    #[test]
    fn existing_point_confirmation_writes_mistake_and_increments_count() {
        let mut connection = setup();
        let point_id = insert_point(&connection, "二叉树");
        let outcome =
            confirm_mistake(&mut connection, Some(1), request(Some(point_id)))
                .expect("确认挂到已有知识点");

        assert_eq!(outcome.knowledge_point_mistakes_count, 1);
        assert_eq!(outcome.mistake.knowledge_point_id, Some(point_id));
        assert_eq!(outcome.mistake.status, "attached");
        assert_eq!(outcome.mistake.match_confidence, Some(88.0));
        assert_eq!(outcome.mistake.error_type.as_deref(), Some("概念不清"));
        let (count, mistakes_count): (i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM mistakes), mistakes_count FROM knowledge_points WHERE id = ?1",
                [point_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("读取错题和计数");
        assert_eq!((count, mistakes_count), (1, 1));
    }

    #[test]
    fn deleting_mistake_removes_diagnosis_and_decrements_count() {
        let mut connection = setup();
        let point_id = insert_point(&connection, "二叉树");
        let outcome = confirm_mistake(&mut connection, Some(1), request(Some(point_id)))
            .expect("确认挂到已有知识点");
        let mistake_id = outcome.mistake.id;
        connection
            .execute(
                "INSERT INTO diagnoses (mistake_id, understanding_score, mastery_before, mastery_after, created_at, owner_user_id) \
                 VALUES (?1, 0, 50, 50, '2026-01-01', 1)",
                [mistake_id],
            )
            .expect("写入测试诊断");

        // 别人删不动，数据必须原样保留
        assert!(delete_mistake(&mut connection, Some(2), mistake_id).is_err());
        let before: (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM mistakes), (SELECT COUNT(*) FROM diagnoses), \
                 (SELECT mistakes_count FROM knowledge_points WHERE id = ?1)",
                [point_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("读取删除前计数");
        assert_eq!(before, (1, 1, 1));

        delete_mistake(&mut connection, Some(1), mistake_id).expect("本人删除错题");
        let after: (i64, i64, i64) = connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM mistakes), (SELECT COUNT(*) FROM diagnoses), \
                 (SELECT mistakes_count FROM knowledge_points WHERE id = ?1)",
                [point_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("读取删除后计数");
        assert_eq!(after, (0, 0, 0));
    }

    #[test]
    fn new_point_and_mistake_are_committed_with_relations_and_initial_mastery() {
        let mut connection = setup();
        let prerequisite_id = insert_point(&connection, "二叉树");
        let related_id = insert_point(&connection, "二叉搜索树");
        let mut draft = new_draft(Some(prerequisite_id));
        draft.related_ids = vec![related_id];
        let mut request = request(None);
        request.confidence = Some(30);
        request.new_point = Some(draft);

        let outcome =
            confirm_mistake(&mut connection, Some(1), request).expect("新知识点与错题一起入库");
        let new_id = outcome.mistake.knowledge_point_id.expect("关联新知识点");
        let (mastery, source, prerequisite, related, memory_hint): (
            i64,
            String,
            Option<i64>,
            String,
            String,
        ) = connection
            .query_row(
                "SELECT mastery, source, prerequisite_id, related_ids, memory_hint FROM knowledge_points WHERE id = ?1",
                [new_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)),
            )
            .expect("读取新知识点");
        assert_eq!(mastery, 20, "错题来源的知识点从薄弱档起步");
        assert_eq!(source, "错题归类");
        assert_eq!(prerequisite, Some(prerequisite_id));
        assert_eq!(related, format!("[{related_id}]"));
        assert_eq!(memory_hint, "易错点：混淆左旋与右旋方向");
        assert_eq!(outcome.knowledge_point_mistakes_count, 1);
        assert_eq!(list_mistakes(&connection, Some(1)).expect("读取错题列表").len(), 1);
    }

    #[test]
    fn independent_new_point_and_mistake_are_committed_without_relations() {
        let mut connection = setup();
        insert_point(&connection, "二叉树");
        let mut request = request(None);
        request.confidence = Some(20);
        request.new_point = Some(new_draft(None));

        let outcome = confirm_mistake(&mut connection, Some(1), request)
            .expect("独立新知识点与错题一起入库");
        let new_id = outcome.mistake.knowledge_point_id.expect("关联新知识点");
        let (prerequisite, related, mistakes_count, mistakes): (Option<i64>, String, i64, i64) =
            connection
                .query_row(
                    "SELECT prerequisite_id, related_ids, mistakes_count, \
                 (SELECT COUNT(*) FROM mistakes) FROM knowledge_points WHERE id = ?1",
                    [new_id],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .expect("读取独立知识点");
        assert_eq!(prerequisite, None);
        assert_eq!(related, "[]");
        assert_eq!((mistakes_count, mistakes), (1, 1));
        assert_eq!(outcome.knowledge_point_mistakes_count, 1);
    }
}
