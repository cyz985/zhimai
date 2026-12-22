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

/// 搜索词条数上限：界面只展示 3 个按钮，多了反而选不过来
const MAX_SEARCH_WORDS: usize = 3;
/// 单个搜索词长度上限：太长会撑破按钮，也不利于 B 站检索
const MAX_WORD_CHARS: usize = 30;

/// B 站搜索词提示词：只允许给「检索关键词」，禁止编造视频标题 / BV 号 / UP 主名
const SEARCH_WORDS_PROMPT: &str =
    "你是「知脉」的 B 站学习视频检索助手。根据学科与知识点，给出 3 个用于 B 站搜索的关键词。\
要求：\
1. 关键词必须紧扣给定知识点，可结合学段补一个限定词（如「高中」「大学」）；\
2. 只给搜索关键词，不要编造视频标题、不要编造 BV 号、不要编造 UP 主名称、不要给任何链接；\
3. 每个关键词 4-20 个汉字，优先「知识点 + 讲解 / 复习 / 易错点」这类真实可检索的组合；\
4. 三个关键词要有区分度，不要只是同义改写；\
只输出 json 对象，形如 {\"words\":[\"关键词1\",\"关键词2\",\"关键词3\"]}，\
不要输出 json 以外的任何文字，不要输出代码块标记。";

/// 去掉模型偶尔加上的 ``` 代码块包裹，截出最外层 json
fn extract_json(raw: &str) -> &str {
    let trimmed = raw.trim();
    let start = trimmed.find(['{', '[']);
    let end = trimmed.rfind(['}', ']']);
    match (start, end) {
        (Some(start), Some(end)) if end > start => &trimmed[start..=end],
        _ => trimmed,
    }
}

/// 从 json 里取词数组：兼容纯数组与 {\"words\":[...]} 两种返回
fn parse_search_words(raw: &str) -> Result<Vec<String>, AppError> {
    let value: serde_json::Value = serde_json::from_str(extract_json(raw))
        .map_err(|error| AppError::AiUpstream(format!("搜索词返回格式无法解析：{error}")))?;

    let array = value.as_array().cloned().or_else(|| {
        ["words", "keywords", "searchWords", "search_words"]
            .iter()
            .find_map(|key| value.get(*key).and_then(|item| item.as_array()).cloned())
    });

    let mut words: Vec<String> = Vec::new();
    for item in array.unwrap_or_default() {
        let Some(word) = item.as_str() else { continue };
        let cleaned: String = word.trim().chars().take(MAX_WORD_CHARS).collect();
        if cleaned.is_empty() || words.contains(&cleaned) {
            continue;
        }
        words.push(cleaned);
        if words.len() >= MAX_SEARCH_WORDS {
            break;
        }
    }

    if words.is_empty() {
        return Err(AppError::AiUpstream(
            "没有拿到可用的搜索词，请稍后重试".to_string(),
        ));
    }
    Ok(words)
}

/// B 站搜索词推荐：前端拿到词后自己拼搜索链接；失败时用知识点名兜底，不阻塞主流程
#[tauri::command]
pub async fn recommend_search_words(
    knowledge_name: String,
    subject: String,
) -> Result<Vec<String>, AppError> {
    let name = knowledge_name.trim();
    if name.is_empty() {
        return Err(AppError::InvalidInput("知识点名称为空".to_string()));
    }
    let subject = subject.trim();
    let subject = if subject.is_empty() { "未指定学科" } else { subject };

    let messages = vec![
        ChatMessage {
            role: "system".to_string(),
            content: SEARCH_WORDS_PROMPT.to_string(),
        },
        ChatMessage {
            role: "user".to_string(),
            content: format!("学科：{subject}\n知识点：{name}\n请给出 3 个 B 站搜索关键词。"),
        },
    ];

    let raw = ai::chat_completion(messages, true).await?;
    parse_search_words(&raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_words_parse_object_and_array() {
        let words = parse_search_words(r#"{"words":["光合作用 讲解","光反应 易错点"]}"#)
            .expect("解析对象");
        assert_eq!(words, vec!["光合作用 讲解", "光反应 易错点"]);

        let words = parse_search_words("```json\n[\"减数分裂 讲解\"]\n```").expect("解析数组");
        assert_eq!(words, vec!["减数分裂 讲解"]);

        // 空结果必须报错，让前端走知识点名兜底
        assert!(parse_search_words(r#"{"words":[]}"#).is_err());
        // 非 json 也不能 panic
        assert!(parse_search_words("抱歉，我无法完成").is_err());
    }
}
