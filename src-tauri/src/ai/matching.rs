//! 错题知识点匹配：只生成可解释的匹配建议，不在本模块写数据库。
//!
//! 三档由服务端按候选中的最高置信度推导，模型不能直接指定档位；低档给出新知识点草稿，
//! 只有真实存在前置 / 相邻关系时才给出关系建议，确实无关时作为独立知识点交由用户确认。

use serde::{Deserialize, Serialize};
use serde_json::json;

use super::{chat_completion, ChatMessage};
use crate::db::knowledge::KnowledgePointNode;
use crate::error::AppError;

/// 错题图片只做题干转写，不在 OCR 阶段分析错因或归属知识点。
pub const MISTAKE_OCR_PROMPT: &str =
    "请把这张错题图片完整、忠实地转写成中文文字，包括题干、选项、公式、图形中的文字和必要符号。\
严格保持原有换行与编号；看不清的地方用【?】标注，不要臆造，不要解题，不要分析错因。\
只输出转写后的题目文字，不要额外解释。";

/// 匹配提示词集中在这里：调整分档提示、候选数量或新知识点关系策略时只改这个常量。
const MATCH_SYSTEM_PROMPT: &str =
    "你是「知脉」的错题知识点匹配助手。你只能根据用户给出的错题干和已有知识点列表作判断，\
绝不自动写入或修改任何数据。你只输出一个 json 对象，结构为：\
{\"candidates\":[{\"knowledgePointId\":1,\"confidence\":85,\"reason\":\"\"}],\
\"newPoint\":{\"name\":\"\",\"subject\":\"生物\",\"keyPoints\":[\"\"],\"pitfall\":\"\",\"reason\":\"\",\
\"prerequisiteId\":null,\"relatedIds\":[],\"relationReason\":\"\"}}。\
规则：\
1. candidates 按置信度从高到低排列，knowledgePointId 只能使用输入中真实存在的 id，confidence 是 0 到 100 的整数，\
reason 必须引用题干与知识点要点的具体重合或差异，不能只说“相似”或“不匹配”；\
2. 最高置信度 >=80 时只返回最有把握的 1 个候选，newPoint 为 null；\
3. 最高置信度为 50 到 79 时返回 2 到 3 个候选供用户选择（已有知识点不足 2 个时可只返回 1 个），newPoint 为 null；\
4. 最高置信度 <50 或没有合理候选时，返回 candidates 中已有的低分候选或空数组，并必须给出 newPoint；\
5. newPoint.name 是能概括该题考查内容的新知识点名称，subject 按题干填真实学科并优先沿用已有学科，无法判断时填生物，keyPoints 给出 1 到 4 条核心要点，\
pitfall 写这道题暴露的易错点，reason 解释为什么已有知识点都不适合挂载；\
6. 判断新知识点与已有知识点是否确有前置或相邻关系。确有关系时才填写真实存在的 prerequisiteId 或 relatedIds，\
并在 relationReason 中说明具体关系和理由；确实无关时 prerequisiteId 必须为 null、relatedIds 必须为空数组、\
relationReason 必须为空字符串，此时新知识点是“独立知识点”，不得为了避免无关系而硬凑关联；\
7. 不要编造知识点 id，不要为了凑数给高置信度或虚构关系，不要输出 json 以外的文字或代码块标记。";

const MAX_QUESTION_CHARS: usize = 2000;
const MAX_CANDIDATES: usize = 3;
const MAX_KEY_POINTS: usize = 4;
const MAX_NAME_CHARS: usize = 40;
const MAX_POINT_CHARS: usize = 120;
const MAX_REASON_CHARS: usize = 600;

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum MatchTier {
    High,
    Medium,
    Low,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MatchCandidate {
    pub knowledge_point_id: i64,
    pub name: String,
    pub confidence: u8,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewKnowledgePointDraft {
    pub name: String,
    pub subject: String,
    pub key_points: Vec<String>,
    pub pitfall: String,
    /// 为什么已有知识点不适合，必须由用户核对后才入库
    pub reason: String,
    pub prerequisite_id: Option<i64>,
    pub related_ids: Vec<i64>,
    pub relation_reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MistakeMatchResult {
    pub tier: MatchTier,
    /// 高档 / 中档为最佳候选分数；低档为最高低分候选，没有候选时为 0
    pub confidence: u8,
    pub reason: String,
    pub candidates: Vec<MatchCandidate>,
    pub new_point: Option<NewKnowledgePointDraft>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawResponse {
    #[serde(default)]
    candidates: Vec<RawCandidate>,
    #[serde(default)]
    new_point: Option<RawNewPoint>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawCandidate {
    knowledge_point_id: i64,
    confidence: i16,
    reason: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RawNewPoint {
    name: String,
    subject: String,
    key_points: Vec<String>,
    pitfall: String,
    reason: String,
    prerequisite_id: Option<i64>,
    related_ids: Vec<i64>,
    relation_reason: String,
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

impl NewKnowledgePointDraft {
    /// AI 草稿和用户编辑后的草稿共用同一套完整性校验；关系是否存在由调用方另行核对。
    pub fn normalized(&self) -> Result<Self, AppError> {
        let name = clamp(&self.name, MAX_NAME_CHARS);
        if name.is_empty() {
            return Err(AppError::InvalidInput("新知识点名称不能为空".to_string()));
        }
        let subject = clamp(&self.subject, 20);
        let subject = if subject.is_empty() {
            "生物".to_string()
        } else {
            subject
        };

        let mut key_points: Vec<String> = Vec::new();
        for point in &self.key_points {
            let point = clamp(point, MAX_POINT_CHARS);
            if point.is_empty() || key_points.contains(&point) {
                continue;
            }
            key_points.push(point);
            if key_points.len() >= MAX_KEY_POINTS {
                break;
            }
        }
        if key_points.is_empty() {
            return Err(AppError::InvalidInput(
                "新知识点至少需要一条核心要点".to_string(),
            ));
        }

        let pitfall = clamp(&self.pitfall, MAX_REASON_CHARS);
        if pitfall.is_empty() {
            return Err(AppError::InvalidInput(
                "新知识点的易错点不能为空".to_string(),
            ));
        }
        let reason = clamp(&self.reason, MAX_REASON_CHARS);
        if reason.is_empty() {
            return Err(AppError::InvalidInput(
                "请保留判定为已有知识点不匹配的理由".to_string(),
            ));
        }

        let prerequisite_id = self.prerequisite_id.filter(|id| *id > 0);
        let mut related_ids: Vec<i64> = Vec::new();
        for id in &self.related_ids {
            if *id <= 0 || Some(*id) == prerequisite_id || related_ids.contains(id) {
                continue;
            }
            related_ids.push(*id);
        }
        let relation_reason = clamp(&self.relation_reason, MAX_REASON_CHARS);
        if (prerequisite_id.is_some() || !related_ids.is_empty()) && relation_reason.is_empty() {
            return Err(AppError::InvalidInput(
                "请说明新知识点与已有知识点的前置或相邻关系".to_string(),
            ));
        }

        Ok(Self {
            name,
            subject,
            key_points,
            pitfall,
            reason,
            prerequisite_id,
            related_ids,
            relation_reason,
        })
    }
}

fn parse_candidates(
    raw: Vec<RawCandidate>,
    points: &[KnowledgePointNode],
) -> Result<Vec<MatchCandidate>, AppError> {
    let mut candidates: Vec<MatchCandidate> = Vec::new();
    for candidate in raw {
        if !(0..=100).contains(&candidate.confidence) {
            return Err(AppError::AiUpstream(
                "知识点匹配返回了超出 0-100 的置信度，请重试".to_string(),
            ));
        }
        let Some(point) = points
            .iter()
            .find(|point| point.id == candidate.knowledge_point_id)
        else {
            // 模型编出的 id 不能进入界面，更不能被确认写库
            continue;
        };
        if candidates
            .iter()
            .any(|existing| existing.knowledge_point_id == point.id)
        {
            continue;
        }
        let reason = clamp(&candidate.reason, MAX_REASON_CHARS);
        if reason.is_empty() {
            continue;
        }
        candidates.push(MatchCandidate {
            knowledge_point_id: point.id,
            name: point.name.clone(),
            confidence: candidate.confidence as u8,
            reason,
        });
    }
    candidates.sort_by(|left, right| right.confidence.cmp(&left.confidence));
    candidates.truncate(MAX_CANDIDATES);
    Ok(candidates)
}

fn parse_new_point(
    raw: Option<RawNewPoint>,
    points: &[KnowledgePointNode],
) -> Result<NewKnowledgePointDraft, AppError> {
    let raw = raw.ok_or_else(|| {
        AppError::AiUpstream("匹配置信度较低，但 AI 没有返回新知识点草稿，请重试".to_string())
    })?;
    let requested = NewKnowledgePointDraft {
        name: raw.name,
        subject: raw.subject,
        key_points: raw.key_points,
        pitfall: raw.pitfall,
        reason: raw.reason,
        prerequisite_id: raw.prerequisite_id,
        related_ids: raw.related_ids,
        relation_reason: raw.relation_reason,
    };
    let mut draft = requested
        .normalized()
        .map_err(|error| AppError::AiUpstream(format!("AI 返回的新知识点草稿不完整：{error}")))?;

    // 名称与 id 都以当前数据库中的知识点为准，模型返回的关系 id 必须真实存在。
    if let Some(id) = draft.prerequisite_id {
        if !points.iter().any(|point| point.id == id) {
            draft.prerequisite_id = None;
        }
    }
    draft
        .related_ids
        .retain(|id| points.iter().any(|point| point.id == *id));

    if points.is_empty() {
        if requested.prerequisite_id.is_some() || !requested.related_ids.is_empty() {
            return Err(AppError::AiUpstream(
                "当前没有已有知识点，但 AI 给出了不存在的关系，请重试".to_string(),
            ));
        }
    }

    Ok(draft)
}

fn parse_match(raw: &str, points: &[KnowledgePointNode]) -> Result<MistakeMatchResult, AppError> {
    let parsed: RawResponse = serde_json::from_str(extract_json_object(raw)).map_err(|error| {
        AppError::AiUpstream(format!("错题匹配返回的内容无法解析，请重试一次（{error}）"))
    })?;
    let candidates = parse_candidates(parsed.candidates, points)?;
    let best = candidates.first().cloned();
    let confidence = best.as_ref().map_or(0, |candidate| candidate.confidence);

    if confidence >= 80 {
        let best = best.expect("置信度非零时必有候选");
        return Ok(MistakeMatchResult {
            tier: MatchTier::High,
            confidence,
            reason: best.reason.clone(),
            candidates: vec![best],
            new_point: None,
        });
    }

    if confidence >= 50 {
        if points.len() >= 2 && candidates.len() < 2 {
            return Err(AppError::AiUpstream(
                "中置信度匹配需要至少 2 个候选及各自理由，但 AI 返回不完整，请重试".to_string(),
            ));
        }
        return Ok(MistakeMatchResult {
            tier: MatchTier::Medium,
            confidence,
            reason: best
                .as_ref()
                .map(|candidate| candidate.reason.clone())
                .unwrap_or_default(),
            candidates,
            new_point: None,
        });
    }

    let new_point = parse_new_point(parsed.new_point, points)?;
    Ok(MistakeMatchResult {
        tier: MatchTier::Low,
        confidence,
        reason: new_point.reason.clone(),
        candidates,
        new_point: Some(new_point),
    })
}

/// 错题干与当前知识点比对。AI 调用失败或结构不完整都会原样返回结构化错误，调用方保留输入。
pub async fn match_mistake(
    question: &str,
    points: &[KnowledgePointNode],
) -> Result<MistakeMatchResult, AppError> {
    let question = question.trim();
    if question.is_empty() {
        return Err(AppError::InvalidInput(
            "请先粘贴或识别出错题干，再匹配知识点".to_string(),
        ));
    }
    if question.chars().count() > MAX_QUESTION_CHARS {
        return Err(AppError::InvalidInput(format!(
            "错题干最多 {MAX_QUESTION_CHARS} 字，请精简后再匹配"
        )));
    }

    let existing = points
        .iter()
        .map(|point| {
            json!({
                "id": point.id,
                "name": point.name,
                "subject": point.subject,
                "keyPoints": point.summary.lines().collect::<Vec<_>>(),
            })
        })
        .collect::<Vec<_>>();
    let user_content = serde_json::to_string(&json!({
        "question": question,
        "existingKnowledgePoints": existing,
    }))
    .map_err(|error| AppError::Application(format!("错题匹配参数序列化失败：{error}")))?;

    let raw = chat_completion(
        vec![
            ChatMessage {
                role: "system".to_string(),
                content: MATCH_SYSTEM_PROMPT.to_string(),
            },
            ChatMessage {
                role: "user".to_string(),
                content: user_content,
            },
        ],
        true,
    )
    .await?;
    parse_match(&raw, points)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn point(id: i64, name: &str) -> KnowledgePointNode {
        KnowledgePointNode {
            id,
            name: name.to_string(),
            subject: "生物".to_string(),
            summary: "核心要点".to_string(),
            mastery: 50,
            mistakes_count: 0,
            prerequisite_id: None,
            related_ids: vec![],
            next_review_at: None,
        }
    }

    #[test]
    fn high_tier_uses_best_candidate_and_database_name() {
        let points = vec![point(1, "二叉树"), point(2, "栈")];
        let raw = r#"{"candidates":[
            {"knowledgePointId":2,"confidence":70,"reason":"仅形式相似"},
            {"knowledgePointId":1,"confidence":91,"reason":"题干考查先序与中序遍历"}
        ],"newPoint":null}"#;
        let result = parse_match(raw, &points).expect("解析高置信度结果");
        assert_eq!(result.tier, MatchTier::High);
        assert_eq!(result.confidence, 91);
        assert_eq!(result.candidates.len(), 1);
        assert_eq!(result.candidates[0].name, "二叉树");
        assert!(result.new_point.is_none());
    }

    #[test]
    fn medium_tier_requires_multiple_explained_candidates() {
        let points = vec![point(1, "二叉树"), point(2, "栈")];
        let raw = r#"{"candidates":[
            {"knowledgePointId":1,"confidence":72,"reason":"涉及遍历"},
            {"knowledgePointId":2,"confidence":55,"reason":"可能使用栈辅助"}
        ],"newPoint":null}"#;
        let result = parse_match(raw, &points).expect("解析中置信度结果");
        assert_eq!(result.tier, MatchTier::Medium);
        assert_eq!(result.candidates.len(), 2);

        let incomplete = r#"{"candidates":[
            {"knowledgePointId":1,"confidence":72,"reason":"涉及遍历"}
        ],"newPoint":null}"#;
        assert!(parse_match(incomplete, &points).is_err());
    }

    #[test]
    fn low_tier_accepts_real_relations_or_an_independent_new_point() {
        let points = vec![point(1, "二叉树")];
        let raw = r#"{"candidates":[
            {"knowledgePointId":1,"confidence":35,"reason":"只涉及树的形式"}
        ],"newPoint":{
            "name":"AVL 旋转","keyPoints":["旋转保持中序序列不变"],
            "pitfall":"混淆左旋与右旋方向","reason":"已有知识点未覆盖平衡调整",
            "prerequisiteId":1,"relatedIds":[],"relationReason":"先掌握二叉树再学习平衡调整"
        }}"#;
        let result = parse_match(raw, &points).expect("解析有真实关系的低置信度结果");
        assert_eq!(result.tier, MatchTier::Low);
        assert_eq!(result.confidence, 35);
        let draft = result.new_point.expect("必须有新知识点草稿");
        assert_eq!(draft.prerequisite_id, Some(1));

        let independent = raw
            .replace("\"prerequisiteId\":1", "\"prerequisiteId\":null")
            .replace(
                "\"relationReason\":\"先掌握二叉树再学习平衡调整\"",
                "\"relationReason\":\"\"",
            );
        let independent = parse_match(&independent, &points).expect("允许独立新知识点");
        let draft = independent.new_point.expect("独立新知识点草稿");
        assert_eq!(draft.prerequisite_id, None);
        assert!(draft.related_ids.is_empty());
    }

    #[test]
    fn first_point_can_be_created_without_existing_relations() {
        let raw = r#"{"candidates":[],"newPoint":{
            "name":"二叉树遍历","keyPoints":["先序遍历先访问根节点"],
            "pitfall":"混淆遍历顺序","reason":"知识点库为空，需要建立第一个节点",
            "prerequisiteId":null,"relatedIds":[],"relationReason":""
        }}"#;
        let result = parse_match(raw, &[]).expect("允许创建首个知识点");
        assert_eq!(result.tier, MatchTier::Low);
        assert_eq!(result.confidence, 0);
        assert!(result.new_point.is_some());
    }
}
