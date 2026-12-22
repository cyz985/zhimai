//! 账号表（users）的读写：注册、登录校验、按 id 取用户。
//!
//! 密码只存 `sha256$盐hex$摘要hex`：盐每次随机 16 字节，库里永远没有明文。
//! 归属判断只看 config.json 的 current_user，这里不负责登录态。

use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};

use crate::error::AppError;

/// 用户名长度上限：图谱里要显示在树旁，太长会撑破布局
const USERNAME_MAX_CHARS: usize = 20;
const USERNAME_MIN_CHARS: usize = 2;
const PASSWORD_MIN_CHARS: usize = 6;
const PASSWORD_MAX_CHARS: usize = 64;
/// 随机盐字节数：16 字节足够避免同密码同摘要
const SALT_BYTES: usize = 16;

/// 前端只需要 id 与用户名，密码哈希绝不出后端
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserAccount {
    pub id: i64,
    pub username: String,
}

fn to_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// 十六进制串 → 字节；长度奇数或含非 hex 字符时返回 None
fn from_hex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    (0..text.len() / 2)
        .map(|index| u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).ok())
        .collect()
}

/// 摘要输入为「原始盐字节 + 明文密码」。
/// 与迁移 005 预置 demo 账号时的算法保持一致，老账号不用重置密码也能登录。
fn digest_hex(salt: &[u8], password: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(salt);
    hasher.update(password.as_bytes());
    to_hex(&hasher.finalize())
}

pub fn hash_password(password: &str) -> String {
    let mut salt = [0u8; SALT_BYTES];
    getrandom::getrandom(&mut salt).expect("获取随机盐失败");
    let digest = digest_hex(&salt, password);
    format!("sha256${}${digest}", to_hex(&salt))
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    // 长度不同直接判否（长度本身不是秘密），等长时逐字节累积差异，避免提前短路
    if left.len() != right.len() || left.is_empty() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in left.iter().zip(right.iter()) {
        diff |= a ^ b;
    }
    diff == 0
}

/// 校验明文密码与存储的哈希是否匹配；格式不认识一律判否
pub fn verify_password(password: &str, stored: &str) -> bool {
    let mut parts = stored.split('$');
    match (parts.next(), parts.next(), parts.next()) {
        (Some("sha256"), Some(salt_hex), Some(expected)) => match from_hex(salt_hex) {
            Some(salt) if !salt.is_empty() => constant_time_eq(
                digest_hex(&salt, password).as_bytes(),
                expected.as_bytes(),
            ),
            _ => false,
        },
        _ => false,
    }
}

fn check_username(username: &str) -> Result<&str, AppError> {
    let trimmed = username.trim();
    let total = trimmed.chars().count();
    if total < USERNAME_MIN_CHARS || total > USERNAME_MAX_CHARS {
        return Err(AppError::InvalidInput(format!(
            "用户名需要 {USERNAME_MIN_CHARS}-{USERNAME_MAX_CHARS} 个字符"
        )));
    }
    Ok(trimmed)
}

fn check_password(password: &str) -> Result<(), AppError> {
    let total = password.chars().count();
    if total < PASSWORD_MIN_CHARS || total > PASSWORD_MAX_CHARS {
        return Err(AppError::InvalidInput(format!(
            "密码需要 {PASSWORD_MIN_CHARS}-{PASSWORD_MAX_CHARS} 个字符"
        )));
    }
    Ok(())
}

/// 注册：用户名唯一，重复时给出明确提示而不是抛数据库错误
pub fn create_user(
    connection: &Connection,
    username: &str,
    password: &str,
) -> Result<UserAccount, AppError> {
    let username = check_username(username)?;
    check_password(password)?;

    let taken: Option<i64> = connection
        .query_row(
            "SELECT id FROM users WHERE username = ?1",
            [username],
            |row| row.get(0),
        )
        .ok();
    if taken.is_some() {
        return Err(AppError::InvalidInput("用户名已被占用，请换一个".to_string()));
    }

    connection.execute(
        "INSERT INTO users (username, password_hash, created_at) VALUES (?1, ?2, ?3)",
        params![
            username,
            hash_password(password),
            chrono::Utc::now().to_rfc3339()
        ],
    )?;
    Ok(UserAccount {
        id: connection.last_insert_rowid(),
        username: username.to_string(),
    })
}

/// 登录校验：用户名不存在与密码错误给同一条提示，不泄露哪些账号存在
pub fn verify_login(
    connection: &Connection,
    username: &str,
    password: &str,
) -> Result<UserAccount, AppError> {
    let username = check_username(username)?;
    let found = connection
        .query_row(
            "SELECT id, username, password_hash FROM users WHERE username = ?1",
            [username],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .ok();

    match found {
        Some((id, name, hash)) if verify_password(password, &hash) => {
            Ok(UserAccount { id, username: name })
        }
        _ => Err(AppError::InvalidInput(
            "用户名或密码不正确，请重新输入".to_string(),
        )),
    }
}

/// 按 id 取用户：config.json 里的 current_user 若已不存在（换库/删号）返回 None
pub fn find_by_id(connection: &Connection, user_id: i64) -> Result<Option<UserAccount>, AppError> {
    let account = connection
        .query_row(
            "SELECT id, username FROM users WHERE id = ?1",
            [user_id],
            |row| {
                Ok(UserAccount {
                    id: row.get(0)?,
                    username: row.get(1)?,
                })
            },
        )
        .ok();
    Ok(account)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hash_is_never_plaintext_and_verifies() {
        let hash = hash_password("demo123");
        assert!(hash.starts_with("sha256$"));
        assert!(!hash.contains("demo123"));
        assert!(verify_password("demo123", &hash));
        assert!(!verify_password("demo124", &hash));
        // 同一密码两次哈希因盐不同而不同
        assert_ne!(hash, hash_password("demo123"));
        assert!(!verify_password("demo123", "demo123"));
        assert!(!verify_password("demo123", ""));
    }
}
