//! 数据同步命令：电脑端做主机，手机端发现主机并把本机快照推过去。

use std::sync::Arc;

use serde::Serialize;
use tauri::State;

use crate::config;
use crate::db;
use crate::error::AppError;
use crate::sync_hub::{self, SyncHub, SyncReply, SyncRequest};
use crate::AppState;

fn lock_error() -> AppError {
    AppError::Application("数据库连接暂时不可用".to_string())
}

/// 导出整库：前端拿它作为同步快照的数据库部分
#[tauri::command]
pub fn export_backup(state: State<'_, AppState>) -> Result<String, AppError> {
    let connection = state.db.lock().map_err(|_| lock_error())?;
    db::sync::export_backup(&connection)
}

/// 导入整库：成功后清掉登录态，强制重新登录
#[tauri::command]
pub fn import_backup(state: State<'_, AppState>, backup: String) -> Result<(), AppError> {
    {
        let mut connection = state.db.lock().map_err(|_| lock_error())?;
        db::sync::import_backup(&mut connection, &backup)?;
    }
    let mut stored = config::load();
    stored.current_user = None;
    config::save(&stored)?;
    Ok(())
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRole {
    pub role: String,
    pub code: Option<String>,
}

/// 本机角色：电脑端顺带把同步码给设置页展示
#[tauri::command]
pub fn sync_role(hub: State<'_, Arc<SyncHub>>) -> Result<SyncRole, AppError> {
    #[cfg(target_os = "android")]
    {
        let _ = &hub;
        Ok(SyncRole {
            role: "client".to_string(),
            code: None,
        })
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(SyncRole {
            role: "host".to_string(),
            code: Some(hub.code.clone()),
        })
    }
}

/// 电脑端本机同步：自己既是客户端也是服务端，免校验同步码
#[tauri::command]
pub fn sync_negotiate_local(
    hub: State<'_, Arc<SyncHub>>,
    content_hash: String,
    base_hash: Option<String>,
    is_empty: bool,
    snapshot: String,
) -> Result<SyncReply, AppError> {
    let hub = Arc::clone(hub.inner());
    let request = SyncRequest {
        code: hub.code.clone(),
        device: "desktop".to_string(),
        content_hash,
        base_hash,
        is_empty,
        snapshot,
    };
    sync_hub::negotiate(hub.as_ref(), &request, false)
}

/// 手机端发现电脑：返回 "host:port"，找不到就是明确的错误文案
#[tauri::command]
pub async fn sync_discover_host() -> Result<String, AppError> {
    tauri::async_runtime::spawn_blocking(|| {
        let (host, port) = sync_hub::discover_host()?;
        Ok(format!("{host}:{port}"))
    })
    .await
    .map_err(|error| AppError::Application(format!("查找电脑端失败：{error}")))?
}

/// 手机端把快照推给电脑并取回协商结果
#[tauri::command]
pub async fn sync_push_remote(
    host: String,
    code: String,
    content_hash: String,
    base_hash: Option<String>,
    is_empty: bool,
    snapshot: String,
) -> Result<SyncReply, AppError> {
    let Some((address, port)) = host.rsplit_once(':') else {
        return Err(AppError::InvalidInput("电脑地址不正确".to_string()));
    };
    let port = port
        .parse::<u16>()
        .map_err(|_| AppError::InvalidInput("电脑地址不正确".to_string()))?;
    let request = SyncRequest {
        code,
        device: "mobile".to_string(),
        content_hash,
        base_hash,
        is_empty,
        snapshot,
    };
    sync_hub::push_remote_async(address.to_string(), port, request).await
}
