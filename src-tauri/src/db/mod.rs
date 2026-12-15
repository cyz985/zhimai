use std::path::{Path, PathBuf};

use chrono::Utc;
use rusqlite::Connection;
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::AppError;

pub mod knowledge;

const DB_FILE_NAME: &str = "zhimai.db";
const MIGRATION_001: &str = include_str!("../../migrations/001_init.sql");

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbHealth {
    pub path: String,
    pub tables: Vec<String>,
    pub knowledge_count: i64,
    pub journal_mode: String,
}

/// 数据库文件固定在应用数据目录：%APPDATA%\com.zhimai.desktop\zhimai.db
pub fn database_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| AppError::Filesystem(error.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    Ok(dir.join(DB_FILE_NAME))
}

pub fn open(path: &Path) -> Result<Connection, AppError> {
    let mut connection = Connection::open(path)?;
    // WAL 让读写更稳；数据仍保存在单个本地文件中，重启应用不丢
    connection.pragma_update(None, "journal_mode", "WAL")?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    migrate(&mut connection)?;
    Ok(connection)
}

fn migrate(connection: &mut Connection) -> Result<(), AppError> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
    )?;

    let applied: i64 = connection.query_row(
        "SELECT COUNT(*) FROM _migrations WHERE version = 1",
        [],
        |row| row.get(0),
    )?;
    if applied > 0 {
        return Ok(());
    }

    let transaction = connection.transaction()?;
    transaction.execute_batch(MIGRATION_001)?;
    transaction.execute(
        "INSERT INTO _migrations (version, applied_at) VALUES (1, ?1)",
        [Utc::now().to_rfc3339()],
    )?;
    transaction.commit()?;
    Ok(())
}

/// 供前端做连接冒烟测试：返回文件位置、已建表、知识点数量
pub fn health(connection: &Connection, path: &Path) -> Result<DbHealth, AppError> {
    let mut statement = connection.prepare(
        "SELECT name FROM sqlite_master \
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations' \
         ORDER BY name",
    )?;
    let tables = statement
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;

    let knowledge_count: i64 =
        connection.query_row("SELECT COUNT(*) FROM knowledge_points", [], |row| row.get(0))?;
    let journal_mode: String =
        connection.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;

    Ok(DbHealth {
        path: path.display().to_string(),
        tables,
        knowledge_count,
        journal_mode,
    })
}
