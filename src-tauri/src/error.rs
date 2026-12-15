use serde::{Serialize, Serializer};

/// 统一错误类型：序列化后前端拿到 { kind, message, retryable }
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("数据库错误：{0}")]
    Database(String),
    #[error("文件系统错误：{0}")]
    Filesystem(String),
    #[error("应用错误：{0}")]
    Application(String),
    #[error("{0}")]
    InvalidInput(String),
    #[error("AI 服务未配置：{0}")]
    AiConfig(String),
    #[error("AI 服务鉴权失败：{0}")]
    AiAuth(String),
    #[error("网络连接失败：{0}")]
    AiNetwork(String),
    #[error("请求超时：{0}")]
    AiTimeout(String),
    #[error("调用过于频繁：{0}")]
    AiRateLimit(String),
    #[error("AI 服务返回异常：{0}")]
    AiUpstream(String),
}

impl From<rusqlite::Error> for AppError {
    fn from(error: rusqlite::Error) -> Self {
        AppError::Database(error.to_string())
    }
}

impl From<std::io::Error> for AppError {
    fn from(error: std::io::Error) -> Self {
        AppError::Filesystem(error.to_string())
    }
}

#[derive(Serialize)]
struct ErrorPayload<'a> {
    kind: &'a str,
    message: String,
    retryable: bool,
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        let payload = ErrorPayload {
            kind: match self {
                AppError::Database(_) | AppError::Filesystem(_) => "db",
                AppError::Application(_) => "unknown",
                AppError::InvalidInput(_) => "invalid_input",
                AppError::AiConfig(_) => "ai_config",
                AppError::AiAuth(_) => "ai_auth",
                AppError::AiNetwork(_) => "ai_network",
                AppError::AiTimeout(_) => "ai_timeout",
                AppError::AiRateLimit(_) => "ai_rate_limit",
                AppError::AiUpstream(_) => "ai_upstream",
            },
            message: self.to_string(),
            // 网络抖动、超时、限流、上游 5xx 允许用户直接重试；
            // 未配置 / 鉴权失败 / 参数错误需要用户先改配置或输入
            retryable: matches!(
                self,
                AppError::Database(_)
                    | AppError::AiNetwork(_)
                    | AppError::AiTimeout(_)
                    | AppError::AiRateLimit(_)
                    | AppError::AiUpstream(_)
            ),
        };
        payload.serialize(serializer)
    }
}
