//! 笔记结构化：把一段课堂笔记交给 DeepSeek，返回可编辑的知识卡草稿。
//!
//! 这里只负责「生成草稿」，绝不写库：写库必须由用户在界面上确认后进行
//! （见 `commands::knowledge::create_knowledge_cards`），避免模型错误直接污染知识点库。

use serde::{Deserialize, Serialize};

use super::{chat_completion, ChatMessage};
use crate::error::AppError;

/// 一页笔记最多出 3 张卡：与界面文案一致，也避免一次导入把图谱节点顶到上限
const MAX_CARDS: usize = 3;
/// 自测题 1-2 道：题目过多会超出卡片阅读范围，产品规格也只要 1-2 道
const MAX_QUIZ: usize = 2;
/// 核心要点 2-4 条：少于 2 条撑不起一个知识点，多于 4 条卡片读不完
const MAX_KEY_POINTS: usize = 4;
/// 单张卡最多 3 个前置知识点：只保留最直接的依赖，避免星形连接
const MAX_PREREQUISITES: usize = 3;
const MAX_NAME_CHARS: usize = 40;
/// 单条核心要点控制在 120 字内：要点要能一眼读完，长段落属于讲解而非要点
const MAX_POINT_CHARS: usize = 120;
const MAX_TEXT_CHARS: usize = 400;
const MAX_QUOTE_CHARS: usize = 600;
/// 太短的输入无法稳定拆出知识点，提前拦下比让模型瞎编更好
const MIN_NOTE_CHARS: usize = 10;
/// 与前端输入框上限保持一致：超出部分直接截断，不让超长文本拖慢请求
const MAX_NOTE_CHARS: usize = 8000;

/// 提示词策略（作业要求）：角色约束 + 字段契约 + 拒绝策略，三部分都写在这个常量里。
/// 改提示词只改这里，不散落到调用处，方便后续对比不同版本效果。
const SYSTEM_PROMPT: &str =
    "你是「知脉」的课程笔记整理助手。你把学生的一页笔记整理成 1-3 张知识卡。\
你只输出 json 对象，形如 {\"cards\":[{\"name\":\"\",\"subject\":\"生物\",\"keyPoints\":[\"\"],\"memoryHint\":\"\",\
\"quiz\":[{\"q\":\"\",\"a\":\"\"}],\"sourceQuote\":\"\",\"prerequisites\":[\"\"]}]}。\
要求：\
1. name 是知识点名称，不超过 20 字，必须能在笔记里找到依据；\
2. subject 是知识点所属学科，依据笔记内容填写生物、数学、物理等真实学科，无法判断时填生物；\
3. keyPoints 是 2-4 条核心要点，每条一句话，按笔记原有顺序排列，不编造笔记里没有的结论；\
4. memoryHint 给一句好记的话或类比，没有把握就留空；\
5. quiz 出 1-2 道能直接用笔记内容回答的自测题，问题和答案都必须基于笔记；\
6. sourceQuote 摘录笔记中对应的原句，最多 60 字；\
7. prerequisites 只填笔记中或常识里明确存在的前置知识点名称，没有就给空数组；\
8. 笔记信息不足以支撑一张卡时返回 {\"cards\":[]}，不要凑数，也不要编造；\
不要输出 json 以外的任何文字，不要输出代码块标记。";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QuizItem {
    pub q: String,
    pub a: String,
}

/// 传给前端编辑的知识卡草稿：字段与 Rust / TS 两侧同名，确认后才映射到数据库列
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteCardDraft {
    pub name: String,
    /// 仅用于知识森林分树；仍存放在 knowledge_points 表
    pub subject: String,
    /// 核心要点 2-4 条：入库时按行拼接进 knowledge_points.summary
    pub key_points: Vec<String>,
    pub memory_hint: String,
    pub quiz: Vec<QuizItem>,
    /// 笔记中的原句依据：用户可据此核对模型是否在编
    pub source_quote: String,
    /// 前置知识点的名称：入库时按名称解析成 prerequisite_id
    pub prerequisites: Vec<String>,
}

#[derive(Debug, Deserialize)]
struct RawResponse {
    cards: Vec<RawCard>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RawCard {
    name: String,
    subject: String,
    key_points: Vec<String>,
    memory_hint: String,
    quiz: Vec<QuizItem>,
    source_quote: String,
    prerequisites: Vec<String>,
}

fn clamp(value: &str, max_chars: usize) -> String {
    let trimmed = value.trim();
    let total = trimmed.chars().count();
    if total <= max_chars {
        trimmed.to_string()
    } else {
        let head: String = trimmed.chars().take(max_chars).collect();
        format!("{head}…")
    }
}

/// 模型偶尔仍会套一层 ```json 代码块，这里截出最外层的 { } 再解析
fn extract_json_object(raw: &str) -> &str {
    let trimmed = raw.trim();
    match (trimmed.find('{'), trimmed.rfind('}')) {
        (Some(start), Some(end)) if end > start => &trimmed[start..=end],
        _ => trimmed,
    }
}

/// 单张草稿的清洗：空名字 / 没有要点的卡直接丢弃，长度与数量都按上限截断
fn normalize_card(raw: RawCard) -> Option<NoteCardDraft> {
    let name = clamp(&raw.name, MAX_NAME_CHARS);
    if name.is_empty() {
        return None;
    }

    let mut key_points: Vec<String> = Vec::new();
    for candidate in &raw.key_points {
        let cleaned = clamp(candidate, MAX_POINT_CHARS);
        if cleaned.is_empty() || key_points.contains(&cleaned) {
            continue;
        }
        key_points.push(cleaned);
        if key_points.len() >= MAX_KEY_POINTS {
            break;
        }
    }
    // 没有核心要点的卡无法自测也无法复习，宁可少一张也不入库半成品
    if key_points.is_empty() {
        return None;
    }

    let quiz = raw
        .quiz
        .iter()
        .filter(|item| !item.q.trim().is_empty() && !item.a.trim().is_empty())
        .take(MAX_QUIZ)
        .map(|item| QuizItem {
            q: clamp(&item.q, MAX_TEXT_CHARS),
            a: clamp(&item.a, MAX_TEXT_CHARS),
        })
        .collect::<Vec<_>>();

    let mut prerequisites: Vec<String> = Vec::new();
    for candidate in &raw.prerequisites {
        let cleaned = clamp(candidate, MAX_NAME_CHARS);
        // 自己依赖自己没有意义，直接跳过
        if cleaned.is_empty() || cleaned == name || prerequisites.contains(&cleaned) {
            continue;
        }
        prerequisites.push(cleaned);
        if prerequisites.len() >= MAX_PREREQUISITES {
            break;
        }
    }

    Some(NoteCardDraft {
        name,
        subject: {
            let subject = clamp(&raw.subject, 20);
            if subject.is_empty() {
                "生物".to_string()
            } else {
                subject
            }
        },
        key_points,
        memory_hint: clamp(&raw.memory_hint, MAX_TEXT_CHARS),
        quiz,
        source_quote: clamp(&raw.source_quote, MAX_QUOTE_CHARS),
        prerequisites,
    })
}

fn parse_cards(raw: &str) -> Result<Vec<NoteCardDraft>, AppError> {
    let parsed: RawResponse = serde_json::from_str(extract_json_object(raw)).map_err(|error| {
        // 模型没有按约定返回 JSON 时，把原因说清楚，让用户可以直接重试
        AppError::AiUpstream(format!(
            "笔记结构化返回的内容无法解析，请重试一次（{error}）"
        ))
    })?;

    let mut cards: Vec<NoteCardDraft> = Vec::new();
    for card in parsed.cards {
        let Some(draft) = normalize_card(card) else {
            continue;
        };
        // 模型可能重复输出同名卡：同名只保留第一张
        if cards.iter().any(|existing| existing.name == draft.name) {
            continue;
        }
        cards.push(draft);
        if cards.len() >= MAX_CARDS {
            break;
        }
    }
    Ok(cards)
}

/// 把笔记正文结构化成知识卡草稿；返回空数组表示这段文字拆不出知识点。
pub async fn structure_note(text: &str) -> Result<Vec<NoteCardDraft>, AppError> {
    let note = text.trim();
    let length = note.chars().count();
    if length == 0 {
        return Err(AppError::InvalidInput(
            "请先粘贴或识别出笔记内容，再生成知识卡".to_string(),
        ));
    }
    if length < MIN_NOTE_CHARS {
        return Err(AppError::InvalidInput(
            "笔记内容太短，至少写一两句话才能拆出知识点".to_string(),
        ));
    }
    let note: String = note.chars().take(MAX_NOTE_CHARS).collect();

    let messages = vec![
        ChatMessage {
            role: "system".to_string(),
            content: SYSTEM_PROMPT.to_string(),
        },
        ChatMessage {
            role: "user".to_string(),
            content: format!("下面是一页课程笔记，请按约定输出 json：\n\n{note}"),
        },
    ];

    let raw = chat_completion(messages, true).await?;
    parse_cards(&raw)
}
