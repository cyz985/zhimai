//! 本地 API Key 配置：保存用户在设置页自己填写的 Key。
//!
//! 文件落在数据目录的 `config.json`（与数据库同级），不进数据库、不进仓库。
//! 读取顺序固定为「config.json > .env / 系统环境变量」：
//! 同学装完包直接填 Key 就能用，开发机继续用 .env，两套环境互不影响。

use std::path::PathBuf;

use serde::{Deserialize, Serialize};

use crate::db::{data_dir, LEGACY_DATA_DIR};
use crate::error::AppError;

const CONFIG_FILE_NAME: &str = "config.json";

/// 配置文件内容。字段全部可选：只填一个 Key 也能正常工作。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StoredConfig {
    #[serde(default, rename = "deepseekApiKey")]
    pub deepseek_api_key: Option<String>,
    #[serde(default, rename = "siliconflowApiKey")]
    pub siliconflow_api_key: Option<String>,
    /// 当前登录用户 id：游客为 null / 字段不存在。
    /// 只存 id，密码哈希在 users 表，登录态不写数据库。
    #[serde(default, rename = "current_user")]
    pub current_user: Option<i64>,
    /// 局域网同步码：6 位数字，首次启动生成后长期固定，只有电脑端展示给手机。
    #[serde(default, rename = "syncCode")]
    pub sync_code: Option<String>,
}

/// Key 的实际来源：设置页要告诉用户「当前生效的是哪一份」，避免改了 .env 却不生效的困惑。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum KeySource {
    /// 设置页保存的 config.json
    Config,
    /// .env 或系统环境变量
    Env,
    /// 两处都没有
    Missing,
}

pub fn config_path() -> PathBuf {
    data_dir().join(CONFIG_FILE_NAME)
}

/// 启动时只复制一次旧配置；新文件已存在时绝不覆盖其中的 Key 或登录态。
pub fn migrate_legacy_config() -> Result<(), AppError> {
    let path = config_path();
    if path.exists() {
        return Ok(());
    }
    let legacy = PathBuf::from(LEGACY_DATA_DIR).join(CONFIG_FILE_NAME);
    if !legacy.exists() {
        return Ok(());
    }
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::copy(&legacy, &path)?;
    Ok(())
}

/// 读配置：文件不存在、没有读权限、JSON 写坏了都当作空配置，
/// 让用户还能在设置页重新填一份，而不是启动就失败。
pub fn load() -> StoredConfig {
    let path = config_path();
    let Ok(text) = std::fs::read_to_string(path) else {
        return StoredConfig::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

/// 原子写：先写临时文件再整体替换，避免写到一半中断留下半个 JSON。
/// 权限沿用系统默认（当前用户可读写），不额外放宽。
pub fn save(config: &StoredConfig) -> Result<(), AppError> {
    let path = config_path();
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = serde_json::to_string_pretty(config)
        .map_err(|error| AppError::Application(format!("本地配置写入失败：{error}")))?;
    let temp = path.with_extension("json.tmp");
    std::fs::write(&temp, text)?;
    std::fs::rename(&temp, &path)?;
    Ok(())
}

/// 环境变量里的 Key：空白值视为未配置
pub fn env_value(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// 配置文件里与变量名对应的那个 Key（去空白，空串视为未填）
fn stored_key(config: &StoredConfig, env_name: &str) -> Option<String> {
    let value = match env_name {
        "DEEPSEEK_API_KEY" => config.deepseek_api_key.as_deref(),
        "SILICONFLOW_API_KEY" => config.siliconflow_api_key.as_deref(),
        _ => None,
    };
    value
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// 实际生效的 Key 与来源：设置页保存的优先，未填写才回退到 .env。
pub fn active_key(env_name: &str) -> (Option<String>, KeySource) {
    if let Some(key) = stored_key(&load(), env_name) {
        return (Some(key), KeySource::Config);
    }
    match env_value(env_name) {
        Some(key) => (Some(key), KeySource::Env),
        None => (None, KeySource::Missing),
    }
}

/// 打码：只保留头尾各 4 位。界面只拿得到这个值，完整 Key 不出后端。
/// 短 Key（不超过 8 位）只保留头 2 位，避免「打码后仍能猜全」。
pub fn mask(key: &str) -> String {
    let chars: Vec<char> = key.chars().collect();
    let head_len = if chars.len() > 8 { 4 } else { 2 };
    let head: String = chars.iter().take(head_len).collect();
    if chars.len() <= 8 {
        return format!("{head}****");
    }
    let tail: String = chars.iter().skip(chars.len() - 4).collect();
    format!("{head}****{tail}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_keeps_only_head_and_tail() {
        assert_eq!(mask("sk-1234567890abcdef"), "sk-1****cdef");
        assert_eq!(mask("abcd"), "ab****");
        assert_eq!(mask(""), "****");
        // 完整 Key 不能出现在打码结果里
        assert!(!mask("sk-1234567890abcdef").contains("567890"));
    }

    #[test]
    fn stored_key_only_reads_matching_field() {
        let config = StoredConfig {
            deepseek_api_key: Some("  sk-deep  ".to_string()),
            siliconflow_api_key: Some("   ".to_string()),
            current_user: None,
            sync_code: None,
        };
        assert_eq!(
            stored_key(&config, "DEEPSEEK_API_KEY"),
            Some("sk-deep".to_string())
        );
        // 只填了空白视同未填，会继续回退到 .env
        assert_eq!(stored_key(&config, "SILICONFLOW_API_KEY"), None);
        assert_eq!(stored_key(&config, "UNKNOWN"), None);
    }

    #[test]
    fn config_json_uses_camel_case_keys() {
        let parsed: StoredConfig =
            serde_json::from_str(r#"{"deepseekApiKey":"sk-a","siliconflowApiKey":"sk-b"}"#)
                .expect("解析配置");
        assert_eq!(parsed.deepseek_api_key.as_deref(), Some("sk-a"));
        assert_eq!(parsed.siliconflow_api_key.as_deref(), Some("sk-b"));

        let text = serde_json::to_string(&parsed).expect("序列化配置");
        assert!(text.contains("\"deepseekApiKey\""));
    }
}
