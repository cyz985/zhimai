use crate::ai::structure::NoteCardDraft;
use crate::ai::{self, ChatMessage};
use crate::error::AppError;

/// 文本任务：笔记结构化、错题讲解、追问诊断、复习计划共用此通道
#[tauri::command]
pub async fn ai_chat(messages: Vec<ChatMessage>) -> Result<String, AppError> {
    ai::chat(messages).await
}

/// 图生文：把笔记 / 错题照片转成文字，返回识别结果
#[tauri::command]
pub async fn ai_describe_image(
    image_base64: String,
    mime_type: Option<String>,
    prompt: Option<String>,
) -> Result<String, AppError> {
    ai::describe_image(&image_base64, mime_type.as_deref(), prompt.as_deref()).await
}

/// 笔记结构化：把笔记正文交给 DeepSeek，返回可编辑的知识卡草稿。
/// 这里只生成草稿，不写库；写库由用户确认后调用 create_knowledge_cards。
#[tauri::command]
pub async fn ai_structure_note(text: String) -> Result<Vec<NoteCardDraft>, AppError> {
    ai::structure::structure_note(&text).await
}
