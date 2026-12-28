use tauri::State;

use crate::ai::structure::NoteCardDraft;
use crate::commands::auth::get_current_user_id;
use crate::db::knowledge::{
    self, CreateCardsOutcome, DeletePointOutcome, KnowledgeCard, KnowledgePointNode,
};
use crate::error::AppError;
use crate::AppState;

/// 图谱节点列表：首页据此渲染知识点与前置连线
#[tauri::command]
pub fn list_knowledge_points(
    state: State<'_, AppState>,
) -> Result<Vec<KnowledgePointNode>, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    knowledge::list_points(&connection, get_current_user_id())
}

/// 知识卡列表：返回名称、核心要点、记忆提示、自测题与来源，供列表页展示
#[tauri::command]
pub fn list_knowledge_cards(state: State<'_, AppState>) -> Result<Vec<KnowledgeCard>, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    knowledge::list_cards(&connection, get_current_user_id())
}

/// 删除知识点：连带删除它下面的错题与诊断，并清理其他知识点指向它的关系
#[tauri::command]
pub fn delete_knowledge_point(
    state: State<'_, AppState>,
    point_id: i64,
) -> Result<DeletePointOutcome, AppError> {
    let mut connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    knowledge::delete_point(&mut connection, get_current_user_id(), point_id)
}

/// 用户确认后把知识卡写入知识点库（单事务，失败回滚）
#[tauri::command]
pub fn create_knowledge_cards(
    state: State<'_, AppState>,
    cards: Vec<NoteCardDraft>,
) -> Result<CreateCardsOutcome, AppError> {
    let mut connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    knowledge::create_cards(&mut connection, get_current_user_id(), cards)
}
