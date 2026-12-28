//! 三轮复习链条的 AI 能力：第一轮客观题 + 简答、第二轮自述、第三轮迁移题。
//!
//! 生成与判分分离：生成命令把答案与讲解一起返回，前端只暂存、不展示；
//! 提交时把原题带回来，客观题由后端确定性比对，不交给模型判，避免误判。
//! 这里只产出草稿与评阅结果，不写任何数据库。

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{chat_completion, ChatMessage};
use crate::db::diagnoses::MistakeContext;
use crate::error::AppError;

const MAX_QUESTION_CHARS: usize = 300;
const MAX_OPTION_CHARS: usize = 120;
const MAX_ANSWER_CHARS: usize = 400;
const MAX_EXPLANATION_CHARS: usize = 800;
const MAX_COMMENT_CHARS: usize = 300;
const MAX_USER_EXPLANATION_CHARS: usize = 1500;
const MAX_MISSING_POINT_CHARS: usize = 100;
const MAX_MISSING_POINTS: usize = 6;

/// 出题提示词：题型配额写死在提示词里，解析时后端再按配额裁剪
const ROUND1_SYSTEM_PROMPT: &str =
    "你是「知脉」的第一轮复习出题助手。学生会给你一道错题、对应知识卡要点、记忆提示与笔记原话。\
你只输出一个 json 对象，结构为 {\"questions\":[{\"type\":\"choice\",\"question\":\"\",\"options\":[],\"answer\":\"\",\"explanation\":\"\"}]}。\
规则：\
1. 一共出 5 道题，严格 2 道 choice + 2 道 judge + 1 道 short；\
2. choice 必须有 4 个选项，写成 \"A. ...\" \"B. ...\" \"C. ...\" \"D. ...\"，answer 只写 A/B/C/D 中的一个字母；\
3. judge 的 options 固定为 [\"正确\",\"错误\"]，answer 只能是 正确 或 错误；\
4. short 的 options 为空数组，answer 写参考答案的要点；\
5. 每题都要有 explanation，用一两句话讲清这题为什么对、错在哪；\
6. 题目必须针对这道错题暴露的薄弱点，不要重复 existingQuiz 里出现过的题目；\
7. 不要输出 json 以外的文字或代码块标记。";

/// 简答判卷提示词：只判命中比例，不重写答案
const ROUND_SHORT_GRADE_PROMPT: &str =
    "你是「知脉」的判卷助手。学生会给你一道简答题、参考答案要点和学生的作答。\
你只输出一个 json 对象，结构为 {\"hit\":0,\"feedback\":\"\"}。\
规则：\
1. hit 只能是 0、0.5、1 三个值之一：1=命中全部要点，0.5=命中部分要点，0=没有命中；\
2. feedback 用一句话说明漏了什么或哪里说偏了，不超过 60 字；\
3. 不要输出 json 以外的文字或代码块标记。";

/// 第二轮自述评阅：先对照要点挑遗漏，再给出正确解释
const ROUND2_SYSTEM_PROMPT: &str =
    "你是「知脉」的第二轮自述评阅助手。学生会给你一道错题、知识卡要点、记忆提示、笔记原话，以及学生用自己的话写的解释。\
你只输出一个 json 对象，结构为 {\"missingPoints\":[],\"feedback\":\"\",\"correctExplanation\":\"\"}。\
规则：\
1. missingPoints 列出学生解释里遗漏或说错的关键要点，每条一句话，最多 4 条；没有遗漏就给空数组；\
2. feedback 用一两句话点评学生的解释，指出哪里说得好、哪里说偏了；\
3. correctExplanation 给出正确的完整解释，优先使用 noteQuote 里的原话，并明确说明它对应哪条要点；\
4. 不要输出 json 以外的文字或代码块标记。";

/// 第三轮迁移题：换情境、考应用，不出记忆题
const ROUND3_SYSTEM_PROMPT: &str =
    "你是「知脉」的第三轮迁移出题助手。学生会给你一道错题、对应知识卡要点与当前掌握度。\
你只输出一个 json 对象，结构为 {\"questions\":[{\"type\":\"choice\",\"question\":\"\",\"options\":[],\"answer\":\"\",\"explanation\":\"\"}]}。\
规则：\
1. 只出 2 道 choice，每题 4 个选项，写成 \"A. ...\" \"B. ...\" \"C. ...\" \"D. ...\"，answer 只写 A/B/C/D 中的一个字母；\
2. 必须换情境、换条件，考迁移与应用，比原题更难；不要只考记忆或定义；\
3. 每题都要有 explanation，讲清为什么正确答案成立、其他选项错在哪；\
4. 不要重复原题和 existingQuiz 里出现过的问题；\
5. 不要输出 json 以外的文字或代码块标记。";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoundQuestion {
    /// choice / judge / short：前端按此渲染控件
    #[serde(rename = "type")]
    pub question_type: String,
    pub question: String,
    pub options: Vec<String>,
    pub answer: String,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundAnswer {
    pub index: usize,
    pub answer: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundResult {
    pub index: usize,
    pub correct: bool,
    pub user_answer: String,
    pub answer: String,
    pub explanation: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundGrade {
    pub score: i64,
    pub correct_count: usize,
    pub total_count: usize,
    pub results: Vec<RoundResult>,
    pub overall_comment: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Round2Prompt {
    pub knowledge_point_name: String,
    pub question: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Round2Grade {
    pub score: i64,
    pub correct_explanation: String,
    pub feedback: String,
    pub missing_points: Vec<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawQuizPayload {
    questions: Vec<RawQuestion>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawQuestion {
    #[serde(rename = "type", alias = "questionType")]
    question_type: String,
    question: String,
    options: Vec<String>,
    answer: String,
    explanation: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RawShortGrade {
    hit: Option<serde_json::Value>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RawRound2Grade {
    missing_points: Vec<String>,
    feedback: String,
    correct_explanation: String,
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

/// 模型偶尔会带 ```json 包裹或前后废话，这里只截取第一个 { 到最后一个 }
fn extract_json_object(raw: &str) -> &str {
    let trimmed = raw.trim();
    match (trimmed.find('{'), trimmed.rfind('}')) {
        (Some(start), Some(end)) if end > start => &trimmed[start..=end],
        _ => trimmed,
    }
}

fn context_payload(context: &MistakeContext) -> serde_json::Value {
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

/// 选项统一成 "A. ..." 形式；模型漏写字母前缀时补上
fn normalize_options(raw: &[String], count: usize) -> Vec<String> {
    const LETTERS: [&str; 4] = ["A", "B", "C", "D"];
    raw.iter()
        .take(count)
        .enumerate()
        .map(|(index, option)| {
            let text = clamp(option, MAX_OPTION_CHARS);
            if text.starts_with(&format!("{}.", LETTERS[index])) {
                text
            } else {
                format!("{}. {}", LETTERS[index], text)
            }
        })
        .collect()
}

/// 取选项首字母并转大写：只认 A/B/C/D
fn choice_letter(answer: &str) -> Option<char> {
    let first = answer.trim().chars().next()?.to_ascii_uppercase();
    if matches!(first, 'A' | 'B' | 'C' | 'D') {
        Some(first)
    } else {
        None
    }
}

fn normalize_question(raw: RawQuestion) -> Option<RoundQuestion> {
    let question = clamp(&raw.question, MAX_QUESTION_CHARS);
    let answer = clamp(&raw.answer, MAX_ANSWER_CHARS);
    let explanation = clamp(&raw.explanation, MAX_EXPLANATION_CHARS);
    if question.is_empty() || answer.is_empty() || explanation.is_empty() {
        return None;
    }

    match raw.question_type.trim() {
        "choice" => {
            let letter = choice_letter(&answer)?;
            let options = normalize_options(&raw.options, 4);
            if options.len() < 4 {
                return None;
            }
            Some(RoundQuestion {
                question_type: "choice".to_string(),
                question,
                options,
                answer: letter.to_string(),
                explanation,
            })
        }
        "judge" => {
            let normalized = if answer.starts_with('正') {
                "正确".to_string()
            } else if answer.starts_with('错') {
                "错误".to_string()
            } else {
                return None;
            };
            Some(RoundQuestion {
                question_type: "judge".to_string(),
                question,
                options: vec!["正确".to_string(), "错误".to_string()],
                answer: normalized,
                explanation,
            })
        }
        "short" => Some(RoundQuestion {
            question_type: "short".to_string(),
            question,
            options: Vec::new(),
            answer,
            explanation,
        }),
        _ => None,
    }
}

fn parse_questions(raw: &str) -> Result<Vec<RoundQuestion>, AppError> {
    let parsed: RawQuizPayload = serde_json::from_str(extract_json_object(raw)).map_err(|error| {
        AppError::AiUpstream(format!("题目返回的内容无法解析，请重试一次（{error}）"))
    })?;
    let mut questions: Vec<RoundQuestion> = Vec::new();
    for item in parsed.questions {
        let Some(question) = normalize_question(item) else {
            continue;
        };
        if questions.iter().any(|existing| existing.question == question.question) {
            continue;
        }
        questions.push(question);
    }
    Ok(questions)
}

/// 按题型配额取题：round1 = 2 choice + 2 judge + 1 short
fn take_by_type(
    questions: Vec<RoundQuestion>,
    quota: &[(&str, usize)],
    label: &str,
) -> Result<Vec<RoundQuestion>, AppError> {
    let mut picked: Vec<RoundQuestion> = Vec::new();
    for (kind, count) in quota {
        let matched: Vec<RoundQuestion> = questions
            .iter()
            .filter(|item| item.question_type == *kind)
            .take(*count)
            .cloned()
            .collect();
        if matched.len() < *count {
            return Err(AppError::AiUpstream(format!(
                "{label}没有生成足够的{kind}题，请重试一次"
            )));
        }
        picked.extend(matched);
    }
    Ok(picked)
}

fn comment_for(score: i64) -> String {
    match score {
        5 => "全部答对，这一轮可以进入下一关。".to_string(),
        4 => "只差一点，把讲解再过一遍就能全对。".to_string(),
        3 => "一半左右答对，薄弱点已经露出来了，先看讲解。".to_string(),
        2 => "错得比较集中，先回到知识卡要点，再重做一遍。".to_string(),
        1 => "这一轮还没上手，先看讲解再重考一次。".to_string(),
        _ => "这轮基本没答对，建议先弄懂知识卡要点。".to_string(),
    }
}

/// 客观题确定性比对：choice 比首字母，judge 精确匹配
fn objective_matches(question: &RoundQuestion, user_answer: &str) -> bool {
    let trimmed = user_answer.trim();
    match question.question_type.as_str() {
        "choice" => choice_letter(trimmed) == choice_letter(&question.answer),
        "judge" => trimmed == question.answer.trim(),
        _ => false,
    }
}

fn read_hit(raw: &RawShortGrade) -> f64 {
    let value = raw.hit.as_ref();
    let number = match value {
        Some(serde_json::Value::Number(number)) => number.as_f64(),
        Some(serde_json::Value::String(text)) => text.trim().parse::<f64>().ok(),
        _ => None,
    }
    .unwrap_or(0.0);
    if number >= 0.75 {
        1.0
    } else if number >= 0.25 {
        0.5
    } else {
        0.0
    }
}

/// 简答题交给模型判命中比例，返回 0 / 0.5 / 1
async fn grade_short_answer(
    context: &MistakeContext,
    question: &RoundQuestion,
    user_answer: &str,
) -> Result<f64, AppError> {
    let raw = ask_json(
        ROUND_SHORT_GRADE_PROMPT,
        json!({
            "context": context_payload(context),
            "question": question.question,
            "referenceAnswer": question.answer,
            "userAnswer": user_answer,
        }),
        "简答判卷",
    )
    .await?;
    let parsed: RawShortGrade = serde_json::from_str(extract_json_object(&raw)).map_err(|error| {
        AppError::AiUpstream(format!("简答判卷返回的内容无法解析，请重试一次（{error}）"))
    })?;
    Ok(read_hit(&parsed))
}

/// 第一轮出题：2 choice + 2 judge + 1 short，避开知识卡已有自测题
pub async fn generate_round1_quiz(context: &MistakeContext) -> Result<Vec<RoundQuestion>, AppError> {
    if context.content.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "这道错题没有题干，无法出题".to_string(),
        ));
    }
    let payload = json!({
        "context": context_payload(context),
        "existingQuiz": context.card_quiz,
    });
    let raw = ask_json(ROUND1_SYSTEM_PROMPT, payload, "第一轮出题").await?;
    let questions = parse_questions(&raw)?;
    take_by_type(
        questions,
        &[("choice", 2), ("judge", 2), ("short", 1)],
        "第一轮",
    )
}

/// 第一轮判分：客观题后端比对，简答由模型给命中比例
pub async fn grade_round1(
    context: &MistakeContext,
    questions: &[RoundQuestion],
    answers: &[RoundAnswer],
) -> Result<RoundGrade, AppError> {
    if questions.is_empty() {
        return Err(AppError::InvalidInput(
            "第一轮题目为空，请重新出题".to_string(),
        ));
    }
    let mut results: Vec<RoundResult> = Vec::new();
    let mut objective_correct: usize = 0;
    let mut short_ratio: f64 = 0.0;

    for (index, question) in questions.iter().enumerate() {
        let user_answer = answers
            .iter()
            .find(|item| item.index == index)
            .map(|item| item.answer.trim().to_string())
            .unwrap_or_default();
        let correct = if question.question_type == "short" {
            if user_answer.is_empty() {
                false
            } else {
                let hit = grade_short_answer(context, question, &user_answer).await?;
                short_ratio += hit;
                hit >= 0.5
            }
        } else {
            let matched = objective_matches(question, &user_answer);
            if matched {
                objective_correct += 1;
            }
            matched
        };
        results.push(RoundResult {
            index,
            correct,
            user_answer,
            answer: question.answer.clone(),
            explanation: question.explanation.clone(),
        });
    }

    let score = ((objective_correct as f64) + short_ratio).round() as i64;
    let score = score.clamp(0, 5);
    let correct_count = results.iter().filter(|item| item.correct).count();
    Ok(RoundGrade {
        score,
        correct_count,
        total_count: questions.len(),
        overall_comment: comment_for(score),
        results,
    })
}

/// 第二轮：题目由代码拼，不花模型额度
pub fn generate_round2_prompt(context: &MistakeContext) -> Round2Prompt {
    Round2Prompt {
        knowledge_point_name: context.knowledge_point_name.clone(),
        question: format!("请用自己的话解释：{}", context.knowledge_point_name),
    }
}

/// 要点命中比例折算 0..5：遗漏的要点越多，分数越低
fn round2_score(key_points: &[String], missing_points: &[String]) -> i64 {
    if key_points.is_empty() {
        return 3;
    }
    let hit = key_points.len().saturating_sub(missing_points.len());
    let ratio = hit as f64 / key_points.len() as f64;
    ((ratio * 5.0).round() as i64).clamp(0, 5)
}

/// 第二轮判分：模型评自述，后端按要点命中换算分数
pub async fn grade_round2(
    context: &MistakeContext,
    user_explanation: &str,
) -> Result<Round2Grade, AppError> {
    let text = user_explanation.trim();
    if text.is_empty() {
        return Err(AppError::InvalidInput("请先填写你的解释".to_string()));
    }
    let payload = json!({
        "context": context_payload(context),
        "userExplanation": clamp(text, MAX_USER_EXPLANATION_CHARS),
    });
    let raw = ask_json(ROUND2_SYSTEM_PROMPT, payload, "第二轮评阅").await?;
    let parsed: RawRound2Grade =
        serde_json::from_str(extract_json_object(&raw)).map_err(|error| {
            AppError::AiUpstream(format!("第二轮评阅返回的内容无法解析，请重试一次（{error}）"))
        })?;

    let correct_explanation = clamp(&parsed.correct_explanation, MAX_EXPLANATION_CHARS);
    if correct_explanation.is_empty() {
        return Err(AppError::AiUpstream(
            "第二轮没有给出正确解释，请重试一次".to_string(),
        ));
    }
    let missing_points: Vec<String> = parsed
        .missing_points
        .iter()
        .map(|item| clamp(item, MAX_MISSING_POINT_CHARS))
        .filter(|item| !item.is_empty())
        .take(MAX_MISSING_POINTS)
        .collect();
    let score = round2_score(&context.key_points, &missing_points);

    Ok(Round2Grade {
        score,
        correct_explanation,
        feedback: clamp(&parsed.feedback, MAX_COMMENT_CHARS),
        missing_points,
    })
}

/// 第三轮出题：2 道迁移性 choice，比原题更难
pub async fn generate_round3_quiz(context: &MistakeContext) -> Result<Vec<RoundQuestion>, AppError> {
    if context.content.trim().is_empty() {
        return Err(AppError::InvalidInput(
            "这道错题没有题干，无法出题".to_string(),
        ));
    }
    let payload = json!({
        "context": context_payload(context),
        "existingQuiz": context.card_quiz,
    });
    let raw = ask_json(ROUND3_SYSTEM_PROMPT, payload, "第三轮出题").await?;
    let questions = parse_questions(&raw)?;
    take_by_type(questions, &[("choice", 2)], "第三轮")
}

/// 第三轮判分：全部客观题，2 对=5，1 对=3，0 对=1
pub fn grade_round3(
    _context: &MistakeContext,
    questions: &[RoundQuestion],
    answers: &[RoundAnswer],
) -> Result<RoundGrade, AppError> {
    if questions.is_empty() {
        return Err(AppError::InvalidInput(
            "第三轮题目为空，请重新出题".to_string(),
        ));
    }
    if answers.len() < questions.len()
        || questions
            .iter()
            .enumerate()
            .any(|(index, _)| !answers.iter().any(|item| item.index == index))
    {
        return Err(AppError::InvalidInput(
            "提交的答案与题目不匹配，请重新作答".to_string(),
        ));
    }

    let mut results: Vec<RoundResult> = Vec::new();
    let mut correct_count: usize = 0;
    for (index, question) in questions.iter().enumerate() {
        let user_answer = answers
            .iter()
            .find(|item| item.index == index)
            .map(|item| item.answer.trim().to_string())
            .unwrap_or_default();
        let correct = objective_matches(question, &user_answer);
        if correct {
            correct_count += 1;
        }
        results.push(RoundResult {
            index,
            correct,
            user_answer,
            answer: question.answer.clone(),
            explanation: question.explanation.clone(),
        });
    }

    let score = match correct_count {
        0 => 1,
        1 => 3,
        _ => 5,
    };
    Ok(RoundGrade {
        score,
        correct_count,
        total_count: questions.len(),
        overall_comment: comment_for(score),
        results,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn question(kind: &str, answer: &str) -> RoundQuestion {
        RoundQuestion {
            question_type: kind.to_string(),
            question: "题干".to_string(),
            options: vec!["A. 甲".to_string(), "B. 乙".to_string(), "C. 丙".to_string(), "D. 丁".to_string()],
            answer: answer.to_string(),
            explanation: "讲解".to_string(),
        }
    }

    #[test]
    fn objective_match_is_deterministic() {
        assert!(objective_matches(&question("choice", "A"), "a"));
        assert!(objective_matches(&question("choice", "B"), "B. 乙"));
        assert!(!objective_matches(&question("choice", "B"), "A"));
        assert!(objective_matches(&question("judge", "正确"), " 正确 "));
        assert!(!objective_matches(&question("judge", "正确"), "错误"));
    }

    #[test]
    fn round3_score_is_mapped() {
        let context = crate::db::diagnoses::MistakeContext {
            mistake_id: 1,
            content: "题干".to_string(),
            error_type: None,
            knowledge_point_id: 1,
            knowledge_point_name: "点".to_string(),
            mastery: 30,
            review_level: 0,
            next_review_at: None,
            mistakes_count: 1,
            key_points: vec![],
            memory_hint: String::new(),
            card_quiz: vec![],
            note_quote: String::new(),
            latest_diagnosis: None,
        };
        let questions = vec![question("choice", "A"), question("choice", "B")];
        let grade = grade_round3(
            &context,
            &questions,
            &[RoundAnswer { index: 0, answer: "A".to_string() }, RoundAnswer { index: 1, answer: "C".to_string() }],
        )
        .expect("判分");
        assert_eq!(grade.correct_count, 1);
        assert_eq!(grade.score, 3);
    }

    #[test]
    fn missing_answers_are_rejected() {
        let context = crate::db::diagnoses::MistakeContext {
            mistake_id: 1,
            content: "题干".to_string(),
            error_type: None,
            knowledge_point_id: 1,
            knowledge_point_name: "点".to_string(),
            mastery: 30,
            review_level: 0,
            next_review_at: None,
            mistakes_count: 1,
            key_points: vec![],
            memory_hint: String::new(),
            card_quiz: vec![],
            note_quote: String::new(),
            latest_diagnosis: None,
        };
        let questions = vec![question("choice", "A"), question("choice", "B")];
        assert!(grade_round3(&context, &questions, &[]).is_err());
    }

    #[test]
    fn questions_are_normalized() {
        let raw = r#"{"questions":[
            {"type":"choice","question":"选一个","options":["甲","乙","丙","丁"],"answer":"b","explanation":"因为乙"},
            {"type":"judge","question":"对不对","options":[],"answer":"正确","explanation":"对"},
            {"type":"short","question":"说说看","options":[],"answer":"要点","explanation":"讲"}
        ]}"#;
        let questions = parse_questions(raw).expect("解析题目");
        assert_eq!(questions.len(), 3);
        assert_eq!(questions[0].options[0], "A. 甲");
        assert_eq!(questions[0].answer, "B");
        assert_eq!(questions[1].options, vec!["正确".to_string(), "错误".to_string()]);
        assert!(questions[2].options.is_empty());
    }

    #[test]
    fn round2_score_follows_missing_points() {
        let points = vec!["甲".to_string(), "乙".to_string()];
        assert_eq!(round2_score(&points, &[]), 5);
        assert_eq!(round2_score(&points, &["甲".to_string()]), 3);
        assert_eq!(round2_score(&points, &["甲".to_string(), "乙".to_string()]), 0);
        assert_eq!(round2_score(&[], &["甲".to_string()]), 3);
    }
}
