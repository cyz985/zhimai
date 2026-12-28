use tauri::State;

use crate::ai::matching::{self, MistakeMatchResult, MISTAKE_OCR_PROMPT};
use crate::commands::auth::get_current_user_id;
use crate::db::knowledge;
use crate::db::mistakes::{self, ConfirmMistakeOutcome, ConfirmMistakeRequest, MistakeRecord};
use crate::error::AppError;
use crate::AppState;

/// 错题照片 → 题干文字；只返回识别结果，是否采用由用户决定。
#[tauri::command]
pub async fn ai_recognize_mistake(
    image_base64: String,
    mime_type: Option<String>,
) -> Result<String, AppError> {
    crate::ai::describe_image(
        &image_base64,
        mime_type.as_deref(),
        Some(MISTAKE_OCR_PROMPT),
    )
    .await
}

/// 错题干 → 三档匹配建议。锁只用于读取知识点快照，绝不在网络请求期间占用数据库。
#[tauri::command]
pub async fn ai_match_mistake(
    state: State<'_, AppState>,
    text: String,
) -> Result<MistakeMatchResult, AppError> {
    let points = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        knowledge::list_points(&connection, get_current_user_id())?
    };
    matching::match_mistake(&text, &points).await
}

/// 用户明确确认后才写库；已有 / 新知识点都在 Rust 侧再次校验。
#[tauri::command]
pub fn confirm_mistake(
    state: State<'_, AppState>,
    request: ConfirmMistakeRequest,
) -> Result<ConfirmMistakeOutcome, AppError> {
    let mut connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    mistakes::confirm_mistake(&mut connection, get_current_user_id(), request)
}

/// 最近错题记录，含挂载知识点、置信度、理由、错因和时间。
#[tauri::command]
pub fn list_mistakes(state: State<'_, AppState>) -> Result<Vec<MistakeRecord>, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    mistakes::list_mistakes(&connection, get_current_user_id())
}

/// 删除错题：连带删除它的诊断，并把所属知识点的错题数减一
#[tauri::command]
pub fn delete_mistake(state: State<'_, AppState>, mistake_id: i64) -> Result<(), AppError> {
    let mut connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    mistakes::delete_mistake(&mut connection, get_current_user_id(), mistake_id)
}

/// 记录用户选择的错因，只更新这一列
#[tauri::command]
pub fn set_mistake_error_type(
    state: State<'_, AppState>,
    mistake_id: i64,
    error_type: String,
) -> Result<(), AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    mistakes::update_error_type(&connection, get_current_user_id(), mistake_id, &error_type)
}
