//! 设置页相关命令：读写本地 config.json、把 Key 打码后回传、用给定 Key 测试 DeepSeek 连通性。
//!
//! 安全约定：完整 Key 只在 Rust 侧存在；命令返回值里只有头尾打码值，
//! 也不在任何错误信息或日志里拼接 Key。

use std::time::Instant;

use serde::Serialize;

use crate::ai;
use crate::config::{self, KeySource, StoredConfig};
use crate::error::AppError;

const DEEPSEEK_ENV: &str = "DEEPSEEK_API_KEY";
const SILICONFLOW_ENV: &str = "SILICONFLOW_API_KEY";

/// 设置页展示用的 Key 状态：是否配置、打码值、来源
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiKeyStatus {
    pub deepseek_configured: bool,
    pub deepseek_masked: String,
    pub deepseek_source: KeySource,
    /// 硅基流动只用于拍照识别，未配置不影响文字功能
    pub siliconflow_configured: bool,
    pub siliconflow_masked: String,
    pub siliconflow_source: KeySource,
    /// 配置文件位置：界面上直接告诉用户 Key 存在哪里
    pub config_path: String,
}

/// 测试连接结果：失败也走 Ok，让界面用同一套提示展示原因
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    pub ok: bool,
    pub message: String,
    pub elapsed_ms: u64,
}

fn key_status(env_name: &str) -> (bool, String, KeySource) {
    match config::active_key(env_name) {
        (Some(key), source) => (true, config::mask(&key), source),
        (None, _) => (false, String::new(), KeySource::Missing),
    }
}

fn build_status() -> ApiKeyStatus {
    let (deepseek_configured, deepseek_masked, deepseek_source) = key_status(DEEPSEEK_ENV);
    let (siliconflow_configured, siliconflow_masked, siliconflow_source) =
        key_status(SILICONFLOW_ENV);
    ApiKeyStatus {
        deepseek_configured,
        deepseek_masked,
        deepseek_source,
        siliconflow_configured,
        siliconflow_masked,
        siliconflow_source,
        config_path: config::config_path().display().to_string(),
    }
}

/// 去掉首尾空白；空串视同「这次没有填写」
fn normalize(key: Option<String>) -> Option<String> {
    key.map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// 读取当前 Key 状态：首次启动用它判断是否需要把用户引导到设置页
#[tauri::command]
pub fn get_api_key_status() -> ApiKeyStatus {
    build_status()
}

/// 保存 Key：留空表示不修改，避免只想换一个 Key 时把另一个清掉
#[tauri::command]
pub fn save_api_keys(
    deepseek_api_key: Option<String>,
    siliconflow_api_key: Option<String>,
) -> Result<ApiKeyStatus, AppError> {
    let mut stored: StoredConfig = config::load();
    if let Some(key) = normalize(deepseek_api_key) {
        stored.deepseek_api_key = Some(key);
    }
    if let Some(key) = normalize(siliconflow_api_key) {
        stored.siliconflow_api_key = Some(key);
    }
    config::save(&stored)?;
    Ok(build_status())
}

/// 测试连接：优先用输入框里还没保存的 Key，没填则用当前生效的 Key。
/// 不写库、不打日志，失败只回传可读原因。
#[tauri::command]
pub async fn test_deepseek_connection(api_key: Option<String>) -> Result<ConnectionTest, AppError> {
    let key = match normalize(api_key) {
        Some(key) => key,
        None => config::active_key(DEEPSEEK_ENV).0.ok_or_else(|| {
            AppError::AiConfig("还没有可用的 DeepSeek API Key，请先填写后再测试".to_string())
        })?,
    };

    let started = Instant::now();
    let result = ai::test_connection(&key).await;
    let elapsed_ms = started.elapsed().as_millis() as u64;

    Ok(match result {
        Ok(()) => ConnectionTest {
            ok: true,
            message: format!("连接成功，DeepSeek 已用这个 Key 正常响应（耗时 {elapsed_ms} 毫秒）"),
            elapsed_ms,
        },
        Err(error) => ConnectionTest {
            ok: false,
            message: error.to_string(),
            elapsed_ms,
        },
    })
}
