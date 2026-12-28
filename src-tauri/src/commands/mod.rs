pub mod ai;
pub mod auth;
pub mod diagnoses;
pub mod knowledge;
pub mod mistakes;
pub mod settings;
pub mod sync;

use tauri::State;

use crate::db::{self, DbHealth};
use crate::error::AppError;
use crate::AppState;

/// 数据库健康检查：前端进入主界面时调用，确认本地文件数据库已就绪
#[tauri::command]
pub fn db_health(state: State<'_, AppState>) -> Result<DbHealth, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    db::health(&connection, &state.db_path)
}
