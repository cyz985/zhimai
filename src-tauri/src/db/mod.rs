use std::path::{Path, PathBuf};

use chrono::Utc;
use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::{AppHandle, Manager};

use crate::error::AppError;

pub mod diagnoses;
pub mod knowledge;
pub mod mastery;
pub mod mistakes;
pub mod sync;
pub mod users;

const DB_FILE_NAME: &str = "zhimai.db";
static DATA_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
pub(crate) const LEGACY_DATA_DIR: &str = r"D:\zhimai-data";
const MIGRATION_001: &str = include_str!("../../migrations/001_init.sql");
const MIGRATION_002: &str = include_str!("../../migrations/002_source_label.sql");
const MIGRATION_003: &str = include_str!("../../migrations/003_diagnosis_detail.sql");
const MIGRATION_004: &str = include_str!("../../migrations/004_subject.sql");
const MIGRATION_005: &str = include_str!("../../migrations/005_user_scope.sql");
const MIGRATION_006: &str = include_str!("../../migrations/006_mastery_unassessed.sql");

/// v3 多用户地基的初始归属用户：后面做登录页时直接复用这组账号
const DEMO_USERNAME: &str = "demo";
const DEMO_PASSWORD: &str = "demo123";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DbHealth {
    pub path: String,
    pub tables: Vec<String>,
    pub knowledge_count: i64,
    pub journal_mode: String,
}

pub fn init_data_dir(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| std::io::Error::other(error.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    let _ = DATA_DIR.set(dir.clone()).ok();
    Ok(dir)
}

/// 测试环境未启动 Tauri 时仍可读旧目录；正式启动会在任何读写前完成初始化。
pub fn data_dir() -> PathBuf {
    DATA_DIR
        .get()
        .cloned()
        .unwrap_or_else(|| PathBuf::from(LEGACY_DATA_DIR))
}

/// 数据库放在平台应用私有目录；旧 D 盘库优先于更早的 AppData 库，均只复制不删除。
pub fn database_path(app: &AppHandle) -> Result<PathBuf, AppError> {
    let dir = data_dir();
    std::fs::create_dir_all(&dir)?;
    let path = dir.join(DB_FILE_NAME);
    copy_legacy_d_database(&path)?;
    copy_legacy_database(app, &path)?;
    Ok(path)
}

fn copy_legacy_d_database(path: &Path) -> Result<(), AppError> {
    if path.exists() {
        return Ok(());
    }
    let legacy = Path::new(LEGACY_DATA_DIR).join(DB_FILE_NAME);
    if !legacy.exists() || !is_usable_database(&legacy) {
        // 旧库不存在或已损坏时跳过，继续尝试更早的 AppData 来源
        return Ok(());
    }
    copy_database_files(&legacy, path)
}

/// 旧库只复制不删除：迁移成功后原文件留在原处，用户确认数据无误后可自行清理。
///
/// 加固：复制前校验旧库结构完整。若旧库被外部工具改坏（表存在但无列定义、
/// 或 WAL 与主库不一致），盲目复制会让后续迁移失败、应用启动即退出。
/// 校验不通过时跳过复制，让 open() 在目标位置新建干净库，保证应用永远能启动。
fn copy_legacy_database(app: &AppHandle, path: &Path) -> Result<(), AppError> {
    if path.exists() {
        return Ok(());
    }
    let legacy = match app.path().app_data_dir() {
        Ok(dir) => dir.join(DB_FILE_NAME),
        Err(_) => return Ok(()),
    };
    if !legacy.exists() {
        return Ok(());
    }
    if !is_usable_database(&legacy) {
        // 旧库损坏：不复制、不阻塞，交由 open() 新建干净库
        return Ok(());
    }
    copy_database_files(&legacy, path)
}

/// 校验一个库是否结构完整可用：能打开、核心表存在且能读到列定义。
fn is_usable_database(path: &Path) -> bool {
    let connection = match Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
    ) {
        Ok(connection) => connection,
        Err(_) => return false,
    };
    for table in ["knowledge_points", "mistakes", "diagnoses", "_migrations"] {
        let columns: i64 = match connection.query_row(
            "SELECT COUNT(*) FROM pragma_table_info(?1)",
            [table],
            |row| row.get(0),
        ) {
            Ok(count) => count,
            Err(_) => return false,
        };
        if columns == 0 {
            return false;
        }
    }
    true
}

/// 复制主库与 WAL 附属文件：WAL 模式的最新数据可能还在 -wal 里，必须一起搬
fn copy_database_files(legacy: &Path, path: &Path) -> Result<(), AppError> {
    std::fs::copy(legacy, path)?;
    for suffix in ["-wal", "-shm"] {
        let source = PathBuf::from(format!("{}{}", legacy.display(), suffix));
        if source.exists() {
            let target = PathBuf::from(format!("{}{}", path.display(), suffix));
            std::fs::copy(&source, &target)?;
        }
    }
    Ok(())
}

pub fn open(path: &Path) -> Result<Connection, AppError> {
    let mut connection = Connection::open(path)?;
    // WAL 让读写更稳；数据仍保存在单个本地文件中，重启应用不丢
    connection.pragma_update(None, "journal_mode", "WAL")?;
    // 先跑迁移再开外键：002 需要重建 knowledge_points（SQLite 官方 12 步流程要求关闭外键）
    migrate(&mut connection)?;
    connection.pragma_update(None, "foreign_keys", "ON")?;
    Ok(connection)
}

fn migrate(connection: &mut Connection) -> Result<(), AppError> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
    )?;

    apply_migration(connection, 1, MIGRATION_001)?;
    apply_migration(connection, 2, MIGRATION_002)?;
    apply_migration(connection, 3, MIGRATION_003)?;
    apply_migration(connection, 4, MIGRATION_004)?;
    // 版本 5 建完归属列后，同一事务内预置 demo 账号并把现有数据回填给它
    apply_migration_with(connection, 5, MIGRATION_005, seed_demo_user)?;
    apply_migration(connection, 6, MIGRATION_006)?;
    Ok(())
}

/// 幂等执行单个迁移：已记录的版本直接跳过，保证重启不会重复重建表
fn apply_migration(connection: &mut Connection, version: i64, sql: &str) -> Result<(), AppError> {
    apply_migration_with(connection, version, sql, |_| Ok(()))
}

/// 迁移 + 同事务内的可选数据初始化。
/// 版本 5 必须「建列」和「回填归属」同生共死：否则一旦中途失败，
/// 列已加好、版本已记录，现有数据会永久留在 owner_user_id = 0。
fn apply_migration_with<F>(
    connection: &mut Connection,
    version: i64,
    sql: &str,
    seed: F,
) -> Result<(), AppError>
where
    F: FnOnce(&rusqlite::Transaction) -> Result<(), AppError>,
{
    let applied: i64 = connection.query_row(
        "SELECT COUNT(*) FROM _migrations WHERE version = ?1",
        [version],
        |row| row.get(0),
    )?;
    if applied > 0 {
        return Ok(());
    }

    let transaction = connection.transaction()?;
    transaction.execute_batch(sql)?;
    seed(&transaction)?;
    transaction.execute(
        "INSERT INTO _migrations (version, applied_at) VALUES (?1, ?2)",
        params![version, Utc::now().to_rfc3339()],
    )?;
    transaction.commit()?;
    Ok(())
}

/// 预置 demo 账号，并把三张业务表里尚未归属（owner_user_id = 0）的行划给它。
/// 只在迁移版本 5 首次执行时跑一次，重启不会重复写。
fn seed_demo_user(transaction: &rusqlite::Transaction) -> Result<(), AppError> {
    let existing: i64 =
        transaction.query_row("SELECT COUNT(*) FROM users", [], |row| row.get(0))?;
    if existing > 0 {
        return Ok(());
    }

    transaction.execute(
        "INSERT INTO users (username, password_hash, created_at) VALUES (?1, ?2, ?3)",
        params![
            DEMO_USERNAME,
            users::hash_password(DEMO_PASSWORD),
            Utc::now().to_rfc3339()
        ],
    )?;
    let demo_id = transaction.last_insert_rowid();

    for table in ["knowledge_points", "mistakes", "diagnoses"] {
        transaction.execute(
            &format!("UPDATE {table} SET owner_user_id = ?1 WHERE owner_user_id = 0"),
            params![demo_id],
        )?;
    }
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
        connection.query_row("SELECT COUNT(*) FROM knowledge_points", [], |row| {
            row.get(0)
        })?;
    let journal_mode: String = connection.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;

    Ok(DbHealth {
        path: path.display().to_string(),
        tables,
        knowledge_count,
        journal_mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::structure::{NoteCardDraft, QuizItem};

    /// 造一个「已跑过 001」的旧库，用来验证 002 的升级路径
    fn legacy_connection() -> Connection {
        let connection = Connection::open_in_memory().expect("打开内存数据库");
        connection
            .execute_batch(
                "CREATE TABLE IF NOT EXISTS _migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);",
            )
            .expect("建迁移表");
        connection.execute_batch(MIGRATION_001).expect("执行 001");
        connection
            .execute(
                "INSERT INTO _migrations (version, applied_at) VALUES (1, '2026-01-01T00:00:00Z')",
                [],
            )
            .expect("记录版本 1");
        connection
    }

    #[test]
    fn migration_two_maps_legacy_source_labels() {
        let mut connection = legacy_connection();
        connection
            .execute(
                "INSERT INTO knowledge_points (name, source, created_at, updated_at) \
                 VALUES ('旧笔记', 'note', '2026-01-01', '2026-01-01')",
                [],
            )
            .expect("写入旧数据");

        migrate(&mut connection).expect("执行 002");

        let (source, subject): (String, String) = connection
            .query_row(
                "SELECT source, subject FROM knowledge_points WHERE name = '旧笔记'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("读取来源与学科");
        assert_eq!(source, "笔记生成");
        assert_eq!(subject, "生物");
        let version: i64 = connection
            .query_row("SELECT MAX(version) FROM _migrations", [], |row| row.get(0))
            .expect("读取版本");
        // 老库升级后会一路补到最新版本（004 补学科字段，005 补 users 与归属列，006 放宽 mastery）
        assert_eq!(version, 6);
    }

    #[test]
    fn create_cards_writes_source_mastery_and_key_points() {
        let mut connection = legacy_connection();
        migrate(&mut connection).expect("执行 002");

        let cards = vec![NoteCardDraft {
            name: "光反应".to_string(),
            subject: "生物".to_string(),
            key_points: vec![
                "在类囊体薄膜上进行".to_string(),
                "产生 ATP 与 NADPH".to_string(),
            ],
            memory_hint: "膜上取光".to_string(),
            quiz: vec![QuizItem {
                q: "光反应在哪进行？".to_string(),
                a: "类囊体薄膜".to_string(),
            }],
            source_quote: "光反应在类囊体薄膜上进行".to_string(),
            prerequisites: vec![],
        }];

        let outcome = knowledge::create_cards(&mut connection, Some(1), cards).expect("写入知识卡");
        assert_eq!(outcome.created.len(), 1);
        assert_eq!(outcome.created[0].mastery, -1);
        assert_eq!(outcome.total, 1);

        let (source, summary, subject): (String, String, String) = connection
            .query_row(
                "SELECT source, summary, subject FROM knowledge_points WHERE name = '光反应'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .expect("读取落库结果");
        assert_eq!(source, "笔记生成");
        assert_eq!(summary, "在类囊体薄膜上进行\n产生 ATP 与 NADPH");
        assert_eq!(subject, "生物");
    }

    #[test]
    fn legacy_database_is_copied_with_wal_files() {
        let base = std::env::temp_dir().join(format!("zhimai-db-copy-{}", std::process::id()));
        let legacy_dir = base.join("legacy");
        let target_dir = base.join("target");
        std::fs::create_dir_all(&legacy_dir).expect("建旧库目录");
        std::fs::create_dir_all(&target_dir).expect("建新库目录");

        let legacy = legacy_dir.join(DB_FILE_NAME);
        let target = target_dir.join(DB_FILE_NAME);
        std::fs::write(&legacy, b"db").expect("写主库");
        std::fs::write(format!("{}-wal", legacy.display()), b"wal").expect("写 WAL");

        copy_database_files(&legacy, &target).expect("复制旧库");

        assert_eq!(std::fs::read(&target).expect("读新库"), b"db");
        assert_eq!(
            std::fs::read(format!("{}-wal", target.display())).expect("读新 WAL"),
            b"wal"
        );
        std::fs::remove_dir_all(&base).ok();
    }
}
