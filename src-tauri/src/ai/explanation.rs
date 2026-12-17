//! 错因讲解与复习计划生成。
//!
//! 这里只产出「草稿」：讲解、自测题都要等用户确认后才由 `db::diagnoses` 写库，
//! 模型不能直接改掌握度，也不能替用户排期（日期一律由 `db::mastery` 按遗忘曲线算）。

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::structure::QuizItem;
use super::{chat_completion, ChatMessage};
use crate::db::diagnoses::MistakeContext;
use crate::error::AppError;

/// 错因只有三类：与前端分段控件、诊断表 gap_tags 保持同一套口径
pub const CAUSE_TYPES: [&str; 3] = ["概念不清", "粗心", "不会应用"];

/// 讲解提示词：角色约束 + 字段契约 + 拒绝策略三段式，改效果只改这里。
/// 关键是「用学生自己的笔记原话」讲，而不是再背一遍标准答案。
pub const EXPLAIN_SYSTEM_PROMPT: &str =
    "你是「知脉」的错因讲解助手。学生会给你一道错题、他记过的知识卡要点、以及他自己笔记里的原话。\
你只输出一个 json 对象，结构为：\
{\"causeType\":\"概念不清\",\"causeDetail\":\"\",\"explanation\":\"\",\"memoryTip\":\"\"}。\
规则：\
1. causeType 只能三选一：概念不清、粗心、不会应用；\
2. causeDetail 用一两句话点出这道题具体错在哪一步，必须引用题干里的具体条件、符号或选项，不能泛泛说“没掌握”；\
3. explanation 必须优先使用 noteQuote 里的原话，用「笔记原话：……」引出，再换成口语把知识点重讲一遍，\
让学生认出这就是他自己写过的那句话；noteQuote 为空时，改用 keyPoints 讲，并在开头说明“你的笔记里还没有这段话，先按知识卡要点讲”；\
4. memoryTip 给一条不超过 30 字的记忆钩子，要能直接对上这道题的错点；\
5. 不要编造笔记里没有的结论，不要只给答案，不要输出 json 以外的文字或代码块标记。";

/// 复习计划提示词：出题只管“考什么”，复习日期由代码算，模型不碰日期。
pub const REVIEW_PLAN_SYSTEM_PROMPT: &str =
    "你是「知脉」的复习出题助手。学生会给你一道错题、对应知识卡和下次复习日期。\
你只输出一个 json 对象，结构为 {\"quiz\":[{\"q\":\"\",\"a\":\"\"}]}。\
规则：\
1. quiz 出 1-2 道自测题，必须针对这道错题暴露的薄弱点，难度与原题相当；\
2. 每题都要给出简短答案 a，答案必须与知识卡要点一致，可以用 keyPoints 原句；\
3. 不要重复 existingQuiz 里已出现过的题目；\
4. 题目要能独立作答，不要出现“如上题”“见原题”这类指代；\
5. 不要输出 json 以外的文字或代码块标记。";

const MAX_CAUSE_DETAIL_CHARS: usize = 400;
const MAX_EXPLANATION_CHARS: usize = 2000;
const MAX_MEMORY_TIP_CHARS: usize = 160;
const MAX_QUIZ_CHARS: usize = 600;
const MAX_QUIZ_ITEMS: usize = 2;
/// 太短的讲解说明模型在敷衍，宁可让用户点一次「重新生成」
const MIN_EXPLANATION_CHARS: usize = 20;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExplanationDraft {
    /// 概念不清 / 粗心 / 不会应用
    pub cause_type: String,
    pub cause_detail: String,
    pub explanation: String,
    pub memory_tip: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewPlan {
    /// 下次复习日期由代码排期，模型不参与
    pub next_review_at: String,
    pub interval_days: i64,
    pub review_level: i64,
    pub quiz: Vec<QuizItem>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RawExplanation {
    cause_type: String,
    cause_detail: String,
    explanation: String,
    memory_tip: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawPlan {
    quiz: Vec<RawQuiz>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawQuiz {
    q: String,
    a: String,
}

fn clamp(value: &str, max_chars: usize) -> String {
    let trimmed = value.trim();
    if trimmed.chars().count() <= max_chars {
        trimmed.to_string()
    } else {
        let head: String = trimmed.chars().take(max_chars).collect();
        format!("{head}…")
    }
}

fn extract_json_object(raw: &str) -> &str {
    let trimmed = raw.trim();
    match (trimmed.find('{'), trimmed.rfind('}')) {
        (Some(start), Some(end)) if end > start => &trimmed[start..=end],
        _ => trimmed,
    }
}

fn normalize_explanation(raw: RawExplanation) -> Result<ExplanationDraft, AppError> {
    let cause_type = raw.cause_type.trim().to_string();
    if !CAUSE_TYPES.contains(&cause_type.as_str()) {
        return Err(AppError::AiUpstream(format!(
            "讲解了返回无法识别的错因类型「{cause_type}」，请重试一次"
        )));
    }
    let cause_detail = clamp(&raw.cause_detail, MAX_CAUSE_DETAIL_CHARS);
    if cause_detail.is_empty() {
        return Err(AppError::AiUpstream(
            "讲解没有给出具体的错因定位，请重试一次".to_string(),
        ));
    }
    let explanation = clamp(&raw.explanation, MAX_EXPLANATION_CHARS);
    if explanation.chars().count() < MIN_EXPLANATION_CHARS {
        return Err(AppError::AiUpstream(
            "讲解内容过短，无法据此复习，请重试一次".to_string(),
        ));
    }
    let memory_tip = clamp(&raw.memory_tip, MAX_MEMORY_TIP_CHARS);
    if memory_tip.is_empty() {
        return Err(AppError::AiUpstream(
            "讲解没有给出记忆提示，请重试一次".to_string(),
        ));
    }

    Ok(ExplanationDraft {
        cause_type,
        cause_detail,
        explanation,
        memory_tip,
    })
}

fn normalize_quiz(raw: Vec<RawQuiz>) -> Result<Vec<QuizItem>, AppError> {
    let mut quiz: Vec<QuizItem> = Vec::new();
    for item in raw {
        let q = clamp(&item.q, MAX_QUIZ_CHARS);
        let a = clamp(&item.a, MAX_QUIZ_CHARS);
        if q.is_empty() || a.is_empty() {
            continue;
        }
        if quiz.iter().any(|existing| existing.q == q) {
            continue;
        }
        quiz.push(QuizItem { q, a });
        if quiz.len() >= MAX_QUIZ_ITEMS {
            break;
        }
    }
    if quiz.is_empty() {
        return Err(AppError::AiUpstream(
            "复习计划没有生成可用的自测题，请重试一次".to_string(),
        ));
    }
    Ok(quiz)
}

fn parse_explanation(raw: &str) -> Result<ExplanationDraft, AppError> {
    let parsed: RawExplanation =
        serde_json::from_str(extract_json_object(raw)).map_err(|error| {
            AppError::AiUpstream(format!("讲解返回的内容无法解析，请重试一次（{error}）"))
        })?;
    normalize_explanation(parsed)
}

fn parse_plan(raw: &str) -> Result<Vec<QuizItem>, AppError> {
    let parsed: RawPlan = serde_json::from_str(extract_json_object(raw)).map_err(|error| {
        AppError::AiUpstream(format!("复习计划返回的内容无法解析，请重试一次（{error}）"))
    })?;
    normalize_quiz(parsed.quiz)
}

/// 讲解输入：错题干 + 知识卡要点 + 用户笔记原话 + 当前掌握度
fn explanation_payload(context: &MistakeContext) -> serde_json::Value {
    json!({
        "question": context.content,
        "errorType": context.error_type,
        "knowledgePoint": {
            "name": context.knowledge_point_name,
            "keyPoints": context.key_points,
            "memoryHint": context.memory_hint,
        },
        "noteQuote": context.note_quote,
        "currentMastery": context.mastery,
    })
}

fn plan_payload(
    context: &MistakeContext,
    next_review_at: &str,
    interval_days: i64,
    review_level: i64,
) -> serde_json::Value {
    json!({
        "question": context.content,
        "errorType": context.error_type,
        "knowledgePoint": {
            "name": context.knowledge_point_name,
            "keyPoints": context.key_points,
            "memoryHint": context.memory_hint,
        },
        "noteQuote": context.note_quote,
        "currentMastery": context.mastery,
        "nextReviewAt": next_review_at,
        "intervalDays": interval_days,
        "reviewLevel": review_level,
        "existingQuiz": context.card_quiz,
    })
}

async fn ask_json(
    system: &str,
    payload: serde_json::Value,
    label: &str,
) -> Result<String, AppError> {
    let content = serde_json::to_string(&payload)
        .map_err(|error| AppError::Application(format!("{label}参数序列化失败：{error}")))?;
    chat_completion(
        vec![
            ChatMessage {
                role: "system".to_string(),
                content: system.to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content,
            },
        ],
        true,
    )
    .await
}

/// 生成错因讲解草稿：失败时原样返回结构化错误，页面保留题干与已有内容
pub async fn generate_explanation(context: &MistakeContext) -> Result<ExplanationDraft, AppError> {
    if context.content.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "这道错题没有题干，无法生成讲解".to_string(),
        ));
    }
    let raw = ask_json(
        EXPLAIN_SYSTEM_PROMPT,
        explanation_payload(context),
        "错因讲解",
    )
    .await?;
    parse_explanation(&raw)
}

/// 生成复习计划草稿：日期与间隔由调用方算好传入，模型只负责出题
pub async fn generate_review_plan(
    context: &MistakeContext,
    next_review_at: &str,
    interval_days: i64,
    review_level: i64,
) -> Result<ReviewPlan, AppError> {
    let raw = ask_json(
        REVIEW_PLAN_SYSTEM_PROMPT,
        plan_payload(context, next_review_at, interval_days, review_level),
        "复习计划",
    )
    .await?;
    let quiz = parse_plan(&raw)?;
    Ok(ReviewPlan {
        next_review_at: next_review_at.to_string(),
        interval_days,
        review_level,
        quiz,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explanation_is_normalized_and_trimmed() {
        let raw = r#"{"causeType":"概念不清","causeDetail":" 把糖类当成光反应产物 ",
            "explanation":"笔记原话：光反应在类囊体薄膜上进行。糖类来自暗反应的碳固定，光反应只提供 ATP 和 NADPH。",
            "memoryTip":"光反应给能量，暗反应造糖"}"#;
        let draft = parse_explanation(raw).expect("解析讲解");
        assert_eq!(draft.cause_type, "概念不清");
        assert_eq!(draft.cause_detail, "把糖类当成光反应产物");
        assert!(draft.explanation.starts_with("笔记原话"));
    }

    #[test]
    fn unknown_cause_type_is_rejected() {
        let raw = r#"{"causeType":"心情不好","causeDetail":"粗心算错",
            "explanation":"笔记原话：这里应该先算括号再乘除，你之前也记过这个顺序，所以按这个顺序重算一遍就不会错。",
            "memoryTip":"先括号后乘除"}"#;
        assert!(parse_explanation(raw).is_err());
    }

    #[test]
    fn short_explanation_is_rejected() {
        let raw = r#"{"causeType":"粗心","causeDetail":"看错符号","explanation":"再看一遍","memoryTip":"慢一点"}"#;
        assert!(parse_explanation(raw).is_err());
    }

    #[test]
    fn quiz_is_limited_and_deduplicated() {
        let raw = r#"{"quiz":[
            {"q":"光反应为暗反应提供什么？","a":"ATP 和 NADPH"},
            {"q":"光反应为暗反应提供什么？","a":"ATP 和 NADPH"},
            {"q":"光反应发生在哪里？","a":"类囊体薄膜"},
            {"q":"多余的一题？","a":"应当被截断"}
        ]}"#;
        let quiz = parse_plan(raw).expect("解析自测题");
        assert_eq!(quiz.len(), 2);
        assert_eq!(quiz[0].q, "光反应为暗反应提供什么？");
    }

    #[test]
    fn empty_quiz_is_rejected() {
        assert!(parse_plan(r#"{"quiz":[]}"#).is_err());
        assert!(parse_plan(r#"{"quiz":[{"q":"","a":""}]}"#).is_err());
    }
}
