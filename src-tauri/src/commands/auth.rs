//! 账号与当前登录态。
//!
//! 登录态只存在 `D:\zhimai-data\config.json` 的 `current_user` 字段（用户 id 整数），
//! 游客为 null / 字段不存在；数据库里只存密码哈希。
//! 所有业务命令都通过 `get_current_user_id` 取归属，绝不信任前端传值。

use tauri::State;

use crate::config;
use crate::db::users::{self, UserAccount};
use crate::error::AppError;
use crate::AppState;

/// 当前登录用户 id：游客返回 None，查询据此返回空列表、写入据此提示先登录
pub fn get_current_user_id() -> Option<i64> {
    config::load().current_user
}

/// 写入 / 清除登录态：只改 config.json 的一个字段，不碰数据库
fn set_current_user(user_id: Option<i64>) -> Result<(), AppError> {
    let mut stored = config::load();
    stored.current_user = user_id;
    config::save(&stored)
}

fn lock_db<'a>(
    state: &'a State<'_, AppState>,
) -> Result<std::sync::MutexGuard<'a, rusqlite::Connection>, AppError> {
    state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))
}

/// 注册：用户名唯一，密码以随机盐 + sha256 存库。注册后不自动登录，由前端引导登录。
#[tauri::command]
pub fn register(
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<UserAccount, AppError> {
    let connection = lock_db(&state)?;
    users::create_user(&connection, &username, &password)
}

/// 登录：校验通过后把 user_id 写进 config.json，后续命令自动带上归属
#[tauri::command]
pub fn login(
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<UserAccount, AppError> {
    let account = {
        let connection = lock_db(&state)?;
        users::verify_login(&connection, &username, &password)?
    };
    set_current_user(Some(account.id))?;
    Ok(account)
}

/// 当前用户：游客返回 null；config.json 里的 id 已不存在时同样返回 null
#[tauri::command]
pub fn get_current_user(state: State<'_, AppState>) -> Result<Option<UserAccount>, AppError> {
    let Some(user_id) = get_current_user_id() else {
        return Ok(None);
    };
    let connection = lock_db(&state)?;
    users::find_by_id(&connection, user_id)
}

/// 退出登录：只清 config.json 的 current_user，数据库与数据归属全部保留
#[tauri::command]
pub fn logout() -> Result<(), AppError> {
    set_current_user(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn current_user_is_none_for_guest() {
        // config.json 里没有 current_user 时按游客处理，不 panic
        let config = config::StoredConfig::default();
        assert!(config.current_user.is_none());
    }
}
