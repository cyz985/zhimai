//! AI 调用层：所有模型请求只在这里发出，密钥只在 Rust 侧读取，绝不进入前端或源码。
//! Key 的读取顺序由 `crate::config` 决定：设置页保存的 config.json 优先，其次 .env。
//!
//! - 文本任务：DeepSeek，OpenAI 兼容的 /chat/completions
//! - 图生文：Qwen3 VL，走硅基流动（SiliconFlow）的 OpenAI 兼容接口
//!
//! 两个入口函数返回 `Result<String, AppError>`，调用方（Tauri command）只做参数校验，
//! 超时、鉴权、限流、断网等失败都映射成带 kind 的结构化错误，前端据此弹提示。

use std::path::PathBuf;
use std::time::Duration;

use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Manager;

use crate::config;
use crate::error::AppError;

pub mod explanation;
pub mod matching;
pub mod ocr;
pub mod review_rounds;
pub mod structure;

/// 文本任务超时：笔记结构化、错题讲解、追问、复习计划都走这个通道
const TEXT_TIMEOUT: Duration = Duration::from_secs(45);
/// 设置页「测试连接」的超时：填错 Key 时应尽快出结果，而不是陪跑 45 秒
const CONNECTION_TEST_TIMEOUT: Duration = Duration::from_secs(15);
/// 图生文超时：要先上传图片再推理，比纯文本慢
const VISION_TIMEOUT: Duration = Duration::from_secs(90);
/// 图片体积上限，与界面提示的 10MB 保持一致
const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
/// 上游错误摘要长度，避免把整段 HTML 错误页抛给用户
const ERROR_SNIPPET: usize = 300;
/// 识别业务的等待上限：给图片上传与模型推理留出时间，避免正常图片被误判为模糊
const OCR_TIMEOUT: Duration = Duration::from_secs(10);
/// 识别不出可确认文字时的统一提示，前端原样展示给用户
const BLURRY_MESSAGE: &str = "图片模糊，暂时无法识别";
/// 提示词要求模型在整张图都不可辨认时只回这一句标记（与提示词里的字面量保持一致）
const BLURRY_MARKER: &str = "IMAGE_BLURRY";
/// 有效字符数下限：去掉空白标点后不足 2 个视为没认出来，不当成识别成功
const MIN_EFFECTIVE_CHARS: usize = 2;

const DEFAULT_DEEPSEEK_BASE_URL: &str = "https://api.deepseek.com";
const DEFAULT_DEEPSEEK_MODEL: &str = "deepseek-chat";
const DEFAULT_SILICONFLOW_BASE_URL: &str = "https://api.siliconflow.cn/v1/";
const DEFAULT_VL_MODEL: &str = "Qwen/Qwen3-VL-8B-Instruct";

/// 图生文的默认指令：只做识别，不做整理，整理交给 DeepSeek。
/// 提示词常量化，后续调整识别效果只改这里。
/// 必须明确禁止「猜字」：否则模糊照片会被模型按上下文补出一段并不存在的笔记，
/// 这会污染知识卡与错题，比识别失败更糟。
const DEFAULT_IMAGE_PROMPT: &str =
    "请只转写图片中清晰可辨的文字，严格忠实原文，保持原有的换行、编号、层级与排版顺序；\
     公式、符号保留原样。若图片整体模糊、反光、过暗、分辨率过低，或某个字词无法看清，\
     禁止猜测、禁止补全、禁止根据上下文编造，看不清的地方不要输出任何猜测文字。\
     若整张图没有任何一段文字能够确认（或大部分文字无法辨认），只输出这一句固定标记：IMAGE_BLURRY。\
     不要输出【?】之类的占位符，也不要输出任何解释。";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
}

/// 启动时按顺序加载 .env（已存在的环境变量优先，不会被覆盖）：
/// 1. 当前目录及其逐级父目录（tauri dev 的实际工作目录可能是 src-tauri）
/// 2. 可执行文件所在目录及其逐级父目录（便携使用时可放在 exe 旁或上级目录）
/// 3. 应用数据目录（安装后用户填密钥的位置）
pub fn load_env(app: &tauri::AppHandle) {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.extend(cwd.ancestors().map(|dir| dir.join(".env")));
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            candidates.extend(dir.ancestors().map(|dir| dir.join(".env")));
        }
    }
    if let Ok(app_data_dir) = app.path().app_data_dir() {
        candidates.push(app_data_dir.join(".env"));
    }
    for candidate in candidates {
        if candidate.is_file() {
            // 解析失败（如写错行）不阻塞启动，缺密钥时会在调用处给出明确提示
            let _ = dotenvy::from_path(&candidate);
        }
    }
}

/// 读取环境变量，空白值视为未配置（配置文件里的 Key 由 crate::config 统一解析）
fn env_value(key: &str) -> Option<String> {
    config::env_value(key)
}

fn env_or(key: &str, fallback: &str) -> String {
    env_value(key).unwrap_or_else(|| fallback.to_string())
}

/// 密钥缺失时给出明确指引，而不是发一个必然 401 的请求。
/// 提示里带上设置页路径：装包的同学电脑上没有 .env，只能靠界面填 Key。
fn require_key(key: &str, service: &str) -> Result<String, AppError> {
    config::active_key(key).0.ok_or_else(|| {
        AppError::AiConfig(format!(
            "未检测到 {key}，{service}无法调用。请到「设置」页填写 Key，或在项目根目录的 .env 中配置后重启应用"
        ))
    })
}

fn join_url(base: &str, path: &str) -> String {
    format!("{}/{}", base.trim_end_matches('/'), path)
}

fn validate_role(role: &str) -> Result<(), AppError> {
    match role {
        "system" | "user" | "assistant" => Ok(()),
        other => Err(AppError::InvalidInput(format!("不支持的消息角色：{other}"))),
    }
}

fn build_client(timeout: Duration) -> Result<reqwest::Client, AppError> {
    reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .map_err(|error| AppError::AiNetwork(format!("初始化网络客户端失败：{error}")))
}

fn map_transport_error(error: reqwest::Error, label: &str) -> AppError {
    if error.is_timeout() {
        AppError::AiTimeout(format!("{label}超时，请检查网络后重试"))
    } else if error.is_connect() {
        AppError::AiNetwork(format!("{label}连接失败，请检查网络或代理设置"))
    } else {
        AppError::AiNetwork(format!("{label}请求失败：{error}"))
    }
}

fn snippet(body: &str) -> String {
    let cleaned = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let total: usize = cleaned.chars().count();
    if total <= ERROR_SNIPPET {
        cleaned
    } else {
        let head: String = cleaned.chars().take(ERROR_SNIPPET).collect();
        format!("{head}…")
    }
}

fn map_status_error(status: StatusCode, body: &str, label: &str) -> AppError {
    match status.as_u16() {
        401 | 403 => AppError::AiAuth(format!(
            "{label}鉴权失败，请确认 API Key 是否有效、是否有该模型权限"
        )),
        429 => AppError::AiRateLimit(format!("{label}请求过于频繁，请稍后再试")),
        400 | 422 => AppError::InvalidInput(format!("{label}参数不被接受：{}", snippet(body))),
        500..=599 => AppError::AiUpstream(format!(
            "{label}服务暂时不可用（HTTP {status}），请稍后重试"
        )),
        _ => AppError::AiUpstream(format!(
            "{label}返回异常（HTTP {status}）：{}",
            snippet(body)
        )),
    }
}

/// 从 OpenAI 兼容响应里取出 choices[0].message.content
fn extract_content(body: &Value, label: &str) -> Result<String, AppError> {
    body.get("choices")
        .and_then(|choices| choices.get(0))
        .and_then(|choice| choice.get("message"))
        .and_then(|message| message.get("content"))
        .and_then(|content| content.as_str())
        .map(|content| content.trim().to_string())
        .filter(|content| !content.is_empty())
        .ok_or_else(|| AppError::AiUpstream(format!("{label}没有返回有效内容，请稍后重试")))
}

async fn post_chat_completions(
    url: String,
    api_key: String,
    payload: Value,
    timeout: Duration,
    label: &str,
) -> Result<String, AppError> {
    let client = build_client(timeout)?;
    let response = client
        .post(&url)
        .bearer_auth(api_key)
        .json(&payload)
        .send()
        .await
        .map_err(|error| map_transport_error(error, label))?;

    let status = response.status();
    let body = response
        .text()
        .await
        .map_err(|error| map_transport_error(error, label))?;

    if !status.is_success() {
        return Err(map_status_error(status, &body, label));
    }

    let parsed: Value = serde_json::from_str(&body)
        .map_err(|error| AppError::AiUpstream(format!("{label}返回格式无法解析：{error}")))?;
    extract_content(&parsed, label)
}

/// 文本补全的统一实现：`json_mode` 打开后要求上游只返回 JSON 对象（结构化任务用）。
/// 所有文本任务共用一个通道，避免每个功能各写一份请求与错误映射。
pub(crate) async fn chat_completion(
    messages: Vec<ChatMessage>,
    json_mode: bool,
) -> Result<String, AppError> {
    if messages.is_empty() {
        return Err(AppError::InvalidInput("消息列表不能为空".to_string()));
    }
    for message in &messages {
        validate_role(&message.role)?;
        if message.content.trim().is_empty() {
            return Err(AppError::InvalidInput(
                "存在空的消息内容，请补充后再试".to_string(),
            ));
        }
    }

    let api_key = require_key("DEEPSEEK_API_KEY", "文本生成")?;
    let base_url = env_or("DEEPSEEK_BASE_URL", DEFAULT_DEEPSEEK_BASE_URL);
    let model = env_or("DEEPSEEK_MODEL", DEFAULT_DEEPSEEK_MODEL);

    let mut payload = json!({
        "model": model,
        "messages": messages,
        "stream": false,
    });
    if json_mode {
        // 结构化任务要求纯 JSON：关掉 Markdown 包装，解析失败率明显下降
        payload["response_format"] = json!({ "type": "json_object" });
    }

    post_chat_completions(
        join_url(&base_url, "chat/completions"),
        api_key,
        payload,
        TEXT_TIMEOUT,
        "DeepSeek 文本生成",
    )
    .await
}

/// 文本任务：DeepSeek（OpenAI 兼容 /chat/completions）
pub async fn chat(messages: Vec<ChatMessage>) -> Result<String, AppError> {
    chat_completion(messages, false).await
}

/// 设置页「测试连接」：用调用方传入的 Key 发一次最小请求，只验证鉴权与连通性。
/// 不写库、不打日志、不回显 Key；失败原因由既有错误映射给出可读文案。
pub async fn test_connection(api_key: &str) -> Result<(), AppError> {
    let base_url = env_or("DEEPSEEK_BASE_URL", DEFAULT_DEEPSEEK_BASE_URL);
    let model = env_or("DEEPSEEK_MODEL", DEFAULT_DEEPSEEK_MODEL);
    let payload = json!({
        "model": model,
        "messages": [{ "role": "user", "content": "这是一次连通性测试，请只回复 OK" }],
        // 限制输出长度：测试只关心鉴权是否通过，不消耗用户额度
        "max_tokens": 8,
        "stream": false,
    });

    post_chat_completions(
        join_url(&base_url, "chat/completions"),
        api_key.to_string(),
        payload,
        CONNECTION_TEST_TIMEOUT,
        "DeepSeek 连接测试",
    )
    .await
    .map(|_| ())
}

/// 去掉可能存在的 data:image/...;base64, 前缀，返回纯 base64
fn strip_data_url_prefix(raw: &str) -> &str {
    if raw.starts_with("data:") {
        if let Some((_, rest)) = raw.split_once(',') {
            return rest;
        }
    }
    raw
}

fn normalize_mime(mime_type: Option<&str>) -> Result<&'static str, AppError> {
    match mime_type
        .unwrap_or("image/jpeg")
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "image/png" => Ok("image/png"),
        "image/jpeg" | "image/jpg" => Ok("image/jpeg"),
        "image/webp" => Ok("image/webp"),
        other => Err(AppError::InvalidInput(format!(
            "暂不支持的图片格式：{other}（仅支持 JPG / PNG / WEBP）"
        ))),
    }
}

/// 识别不出可确认文字时的统一错误：调用方与前端都只看到这一句可读提示
fn blurry_error() -> AppError {
    AppError::AiUpstream(BLURRY_MESSAGE.to_string())
}

/// 有效字符：只数字母、数字与文字，空白、标点、符号都不算，
/// 避免模型只回一个「。」或一个被截断的字也被当成识别成功。
fn effective_char_count(text: &str) -> usize {
    text.chars().filter(|ch| ch.is_alphanumeric()).count()
}

/// 验收识别结果：出现模糊标记、空串、有效字符不足 2 个都算没认出来。
/// 标记与空串绝不能当正文返回前端，否则界面会显示一段假文字。
fn accept_recognized_text(raw: &str) -> Result<String, AppError> {
    if raw.contains(BLURRY_MARKER) || effective_char_count(raw) < MIN_EFFECTIVE_CHARS {
        return Err(blurry_error());
    }
    Ok(raw.to_string())
}

/// 图生文：配了视觉模型 Key 走 Qwen3 VL（硅基流动），没有 Key 或调用失败时降级到系统离线 OCR
pub async fn describe_image(
    image_base64: &str,
    mime_type: Option<&str>,
    prompt: Option<&str>,
) -> Result<String, AppError> {
    let base64 = strip_data_url_prefix(image_base64.trim());
    if base64.is_empty() {
        return Err(AppError::InvalidInput("图片内容为空".to_string()));
    }
    let estimated_bytes = base64.len() / 4 * 3;
    if estimated_bytes > MAX_IMAGE_BYTES {
        return Err(AppError::InvalidInput(
            "图片超过 10MB，请压缩或裁剪后重试".to_string(),
        ));
    }

    let mime = normalize_mime(mime_type)?;
    let instruction = prompt
        .map(|value| value.trim())
        .filter(|value| !value.is_empty())
        .unwrap_or(DEFAULT_IMAGE_PROMPT);

    // 没有视觉 Key 的用户不该被卡住：直接用系统自带 OCR
    if config::active_key("SILICONFLOW_API_KEY").0.is_none() {
        return match offline_recognize(image_base64).await {
            Ok(text) => Ok(text),
            // 离线也没认出字：真正原因是图片看不清，别用配置提示盖住它
            Err(AppError::AiUpstream(message)) if message == BLURRY_MESSAGE => Err(blurry_error()),
            Err(error) => Err(AppError::AiConfig(format!(
                "未检测到 SILICONFLOW_API_KEY，系统离线识别也不可用：{error}"
            ))),
        };
    }

    // 云端识别给 5 秒总超时：等到这一步还没结果，说明图片很可能模糊到模型给不出答案，
    // 此时不再降级去猜字，直接把「看不清」告诉用户
    let cloud = match tokio::time::timeout(
        OCR_TIMEOUT,
        describe_image_cloud(base64, mime, instruction),
    )
    .await
    {
        Ok(result) => result,
        Err(_) => return Err(blurry_error()),
    };

    match cloud {
        // 模型按提示词回了标记或近乎空串时，按识别失败处理，不把标记带给前端
        Ok(text) => accept_recognized_text(&text),
        // Key 失效、欠费、断网时再给一次离线机会，识别不出来才把云端错误抛回去
        Err(error) => match offline_recognize(image_base64).await {
            Ok(text) => Ok(text),
            Err(_) => Err(error),
        },
    }
}

/// 云端通道：Qwen3 VL，图片以 base64 data URL 放进 image_url 字段
async fn describe_image_cloud(
    base64: &str,
    mime: &str,
    instruction: &str,
) -> Result<String, AppError> {
    let api_key = require_key("SILICONFLOW_API_KEY", "图片识别")?;
    let base_url = env_or("SILICONFLOW_BASE_URL", DEFAULT_SILICONFLOW_BASE_URL);
    let model = env_or("SILICONFLOW_VL_MODEL", DEFAULT_VL_MODEL);

    let payload = json!({
        "model": model,
        "stream": false,
        // 识别任务要稳定复述原文：温度拉到 0，减少模型自由发挥与编造文字
        "temperature": 0,
        "messages": [{
            "role": "user",
            "content": [
                {
                    "type": "image_url",
                    "image_url": { "url": format!("data:{mime};base64,{base64}") }
                },
                {
                    "type": "text",
                    "text": instruction
                }
            ]
        }]
    });

    post_chat_completions(
        join_url(&base_url, "chat/completions"),
        api_key,
        payload,
        VISION_TIMEOUT,
        "Qwen3 VL 图片识别",
    )
    .await
}

/// 离线识别放在阻塞线程里跑：系统 OCR 的等待会阻塞当前线程，不能占住 async 运行时。
/// 同样受 5 秒业务超时约束：超时、结果为空或不足 2 个有效字符都按「图片模糊」返回，
/// 不把空串或不完整的碎片交给前端。
async fn offline_recognize(image_base64: &str) -> Result<String, AppError> {
    let input = image_base64.to_string();
    let joined = tauri::async_runtime::spawn_blocking(move || ocr::recognize(&input));
    let text = match tokio::time::timeout(OCR_TIMEOUT, joined).await {
        Ok(joined) => joined
            .map_err(|error| AppError::Application(format!("离线识别线程异常：{error}")))??,
        Err(_) => return Err(blurry_error()),
    };
    accept_recognized_text(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn is_blurry(error: &AppError) -> bool {
        matches!(error, AppError::AiUpstream(message) if message == BLURRY_MESSAGE)
    }

    #[test]
    fn blurry_marker_becomes_readable_error() {
        // 模型照提示词回标记时，必须转成可读提示，不能把标记显示给用户
        let error = accept_recognized_text(BLURRY_MARKER).expect_err("标记应视为识别失败");
        assert!(is_blurry(&error));

        let wrapped = accept_recognized_text("图片太模糊，IMAGE_BLURRY").expect_err("含标记也应失败");
        assert!(is_blurry(&wrapped));
    }

    #[test]
    fn blank_or_fragmentary_text_becomes_blurry_error() {
        for raw in ["", "   ", "\n\t", "。", "a", "…"] {
            let error = accept_recognized_text(raw).expect_err("空串与碎片都应视为识别失败");
            assert!(is_blurry(&error), "{raw:?} 应报 BLURRY_MESSAGE");
        }
    }

    #[test]
    fn normal_text_is_returned_untouched() {
        let text = "细胞膜控制物质进出\n1. 主动运输需要载体与能量";
        assert_eq!(accept_recognized_text(text).expect("正常文字应通过"), text);
    }
}
