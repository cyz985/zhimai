//! 整库导出/导入：同步只交换这四张业务表，_migrations 与 config.json（含 Key）都不进快照。

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use chrono::Utc;
use rusqlite::types::{Value, ValueRef};
use rusqlite::Connection;
use serde_json::{json, Value as JsonValue};

use crate::error::AppError;

/// 导出顺序也用作导入顺序（父表在前），删除时反过来
const TABLES: [&str; 4] = ["users", "knowledge_points", "mistakes", "diagnoses"];

fn format_error() -> AppError {
    AppError::InvalidInput("同步数据格式不正确".to_string())
}

fn value_ref_to_json(value: ValueRef<'_>) -> JsonValue {
    match value {
        ValueRef::Null => JsonValue::Null,
        ValueRef::Integer(number) => json!(number),
        ValueRef::Real(number) => json!(number),
        ValueRef::Text(bytes) => JsonValue::String(String::from_utf8_lossy(bytes).to_string()),
        // 本项目没有二进制列，留一条通用路径保证不 panic
        ValueRef::Blob(bytes) => JsonValue::String(STANDARD.encode(bytes)),
    }
}

/// 按表导出全部行：列名取自语句本身，字段顺序与建表一致
pub fn export_backup(connection: &Connection) -> Result<String, AppError> {
    let mut tables = serde_json::Map::new();
    for table in TABLES {
        let mut statement = connection.prepare(&format!("SELECT * FROM \"{table}\""))?;
        let columns: Vec<String> = statement
            .column_names()
            .iter()
            .map(|name| name.to_string())
            .collect();
        let mut rows = statement.query([])?;
        let mut records: Vec<JsonValue> = Vec::new();
        while let Some(row) = rows.next()? {
            let mut object = serde_json::Map::new();
            for (index, column) in columns.iter().enumerate() {
                object.insert(column.clone(), value_ref_to_json(row.get_ref(index)?));
            }
            records.push(JsonValue::Object(object));
        }
        tables.insert(table.to_string(), JsonValue::Array(records));
    }

    let backup = json!({
        "version": 1,
        "exportedAt": Utc::now().to_rfc3339(),
        "tables": JsonValue::Object(tables),
    });
    serde_json::to_string(&backup)
        .map_err(|error| AppError::Application(format!("同步数据序列化失败：{error}")))
}

fn json_to_value(value: &JsonValue) -> Result<Value, AppError> {
    Ok(match value {
        JsonValue::Null => Value::Null,
        JsonValue::Bool(flag) => Value::Integer(i64::from(*flag)),
        JsonValue::Number(number) => {
            if let Some(int) = number.as_i64() {
                Value::Integer(int)
            } else if let Some(float) = number.as_f64() {
                Value::Real(float)
            } else {
                return Err(format_error());
            }
        }
        JsonValue::String(text) => Value::Text(text.clone()),
        // 数组与对象没有对应的 SQLite 存储，直接判为格式不对
        _ => return Err(format_error()),
    })
}

/// 表结构真实列名：只信任数据库自己的定义，不信任快照里的字段名
fn table_columns(connection: &Connection, table: &str) -> Result<Vec<String>, AppError> {
    let mut statement = connection.prepare("SELECT name FROM pragma_table_info(?1)")?;
    let columns = statement
        .query_map([table], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(columns)
}

/// 覆盖导入：先清空四张表再按原 id 写回，_migrations 与配置不受影响
pub fn import_backup(connection: &mut Connection, backup: &str) -> Result<(), AppError> {
    let parsed: JsonValue = serde_json::from_str(backup).map_err(|_| format_error())?;
    if parsed.get("version").and_then(JsonValue::as_i64) != Some(1) {
        return Err(format_error());
    }
    let tables = parsed
        .get("tables")
        .and_then(JsonValue::as_object)
        .ok_or_else(format_error)?;
    for table in TABLES {
        if !tables.get(table).map(JsonValue::is_array).unwrap_or(false) {
            return Err(format_error());
        }
    }

    let transaction = connection.transaction()?;
    // 先删子表再删父表，外键检查推迟到提交时统一校验
    transaction.execute_batch("PRAGMA defer_foreign_keys = ON")?;
    for table in TABLES.iter().rev() {
        transaction.execute(&format!("DELETE FROM \"{table}\""), [])?;
    }

    for table in TABLES {
        let columns = table_columns(&transaction, table)?;
        let rows = tables
            .get(table)
            .and_then(JsonValue::as_array)
            .ok_or_else(format_error)?;
        for row in rows {
            let object = row.as_object().ok_or_else(format_error)?;
            let mut names: Vec<&str> = Vec::new();
            let mut values: Vec<Value> = Vec::new();
            for (key, value) in object {
                if !columns.iter().any(|column| column == key) {
                    return Err(format_error());
                }
                names.push(key.as_str());
                values.push(json_to_value(value)?);
            }
            if names.is_empty() {
                return Err(format_error());
            }
            let placeholders = (1..=names.len())
                .map(|index| format!("?{index}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "INSERT INTO \"{table}\" ({}) VALUES ({placeholders})",
                names
                    .iter()
                    .map(|name| format!("\"{name}\""))
                    .collect::<Vec<_>>()
                    .join(", ")
            );
            transaction.execute(&sql, rusqlite::params_from_iter(values.iter()))?;
        }
    }

    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup() -> Connection {
        let mut connection = Connection::open_in_memory().expect("打开内存数据库");
        crate::db::migrate(&mut connection).expect("执行迁移");
        connection
            .pragma_update(None, "foreign_keys", "ON")
            .expect("开启外键");
        connection
    }

    fn seed(connection: &Connection) {
        for (name, hash) in [("alice", "hash-a"), ("bob", "hash-b")] {
            connection
                .execute(
                    "INSERT INTO users (username, password_hash, created_at) VALUES (?1, ?2, '2026-01-01')",
                    [name, hash],
                )
                .expect("写入用户");
        }
        connection
            .execute(
                "INSERT INTO knowledge_points \
                 (name, summary, source, created_at, updated_at, owner_user_id, mistakes_count) \
                 VALUES ('光合作用', '要点', '笔记生成', '2026-01-01', '2026-01-01', 1, 1)",
                [],
            )
            .expect("写入知识点");
        connection
            .execute(
                "INSERT INTO mistakes (content, knowledge_point_id, status, created_at, owner_user_id) \
                 VALUES ('错题一', 1, 'attached', '2026-01-01', 1)",
                [],
            )
            .expect("写入错题");
        connection
            .execute(
                "INSERT INTO diagnoses (mistake_id, understanding_score, mastery_before, mastery_after, created_at, owner_user_id) \
                 VALUES (1, 0, 50, 50, '2026-01-01', 1)",
                [],
            )
            .expect("写入诊断");
    }

    fn row_counts(connection: &Connection) -> (i64, i64, i64, i64) {
        connection
            .query_row(
                "SELECT (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM knowledge_points), \
                        (SELECT COUNT(*) FROM mistakes), (SELECT COUNT(*) FROM diagnoses)",
                [],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, i64>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .expect("读取行数")
    }

    fn tables_of(backup: &str) -> JsonValue {        let parsed: JsonValue = serde_json::from_str(backup).expect("解析快照");
        parsed.get("tables").cloned().expect("取表数据")
    }

    #[test]
    fn export_and_import_round_trip_all_tables() {
        let source = setup();
        seed(&source);
        let backup = export_backup(&source).expect("导出");
        let expected = tables_of(&backup);

        let mut target = setup();
        // 目标库先放一份干扰数据，导入必须整体覆盖
        target
            .execute(
                "INSERT INTO users (username, password_hash, created_at) VALUES ('ghost', 'hash-g', '2026-01-02')",
                [],
            )
            .expect("写入干扰数据");
        import_backup(&mut target, &backup).expect("导入");

        let reexported = tables_of(&export_backup(&target).expect("再次导出"));
        assert_eq!(reexported, expected);
    }

    #[test]
    fn broken_backup_keeps_existing_rows() {
        let mut connection = setup();
        seed(&connection);
        let before = row_counts(&connection);

        let bad_inputs = ["not json", "{\"version\":2,\"tables\":{}}", "{\"version\":1}"];
        for input in bad_inputs {
            assert!(import_backup(&mut connection, input).is_err());
        }
        assert!(import_backup(
            &mut connection,
            "{\"version\":1,\"tables\":{\"users\":[{\"nope\":1}],\"knowledge_points\":[],\"mistakes\":[],\"diagnoses\":[]}}"
        )
        .is_err());

        assert_eq!(row_counts(&connection), before);
    }
}
