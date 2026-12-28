use chrono::Utc;
use tauri::State;

use crate::ai::explanation::{self, ExplanationDraft, ReviewPlan};
use crate::ai::review_rounds::{
    self, Round2Grade, Round2Prompt, RoundAnswer, RoundGrade, RoundQuestion,
};
use crate::commands::auth::get_current_user_id;
use crate::db::diagnoses::{
    self, DiagnosisRecord, KnowledgePrescription, MistakeContext, ReviewOutcome, SaveDiagnosisRequest,
};
use crate::db::mastery;
use crate::db::knowledge::{self, DueReview};
use crate::error::AppError;
use crate::AppState;

/// 讲解与复习页的头部信息；顺带带回最近一次诊断，重开应用也能接着看
#[tauri::command]
pub fn get_mistake_context(
    state: State<'_, AppState>,
    mistake_id: i64,
) -> Result<MistakeContext, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    diagnoses::load_context(&connection, get_current_user_id(), mistake_id)
}

/// 叶片处方单：读取既有症状、最近诊断、复习计划与真实掌握度轨迹
#[tauri::command]
pub fn get_knowledge_prescription(
    state: State<'_, AppState>,
    point_id: i64,
) -> Result<KnowledgePrescription, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    diagnoses::load_prescription(&connection, get_current_user_id(), point_id)
}

/// 错因讲解：锁只用于读上下文，网络请求期间不占用数据库
#[tauri::command]
pub async fn ai_generate_explanation(
    state: State<'_, AppState>,
    mistake_id: i64,
) -> Result<ExplanationDraft, AppError> {
    let context = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?
    };
    explanation::generate_explanation(&context).await
}

/// 复习计划：日期由代码按遗忘曲线算，模型只出 1-2 道自测题
#[tauri::command]
pub async fn ai_generate_review_plan(
    state: State<'_, AppState>,
    mistake_id: i64,
) -> Result<ReviewPlan, AppError> {
    let context = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?
    };
    let interval = mastery::interval_days(context.review_level);
    let next_review_at = mastery::next_review_date(Utc::now(), interval);
    explanation::generate_review_plan(&context, &next_review_at, interval, context.review_level)
        .await
}

/// 第一轮出题：2 道选择题 + 2 道判断题 + 1 道简答题，答案随题返回给前端暂存
#[tauri::command]
pub async fn ai_generate_round1_quiz(
    state: State<'_, AppState>,
    mistake_id: i64,
) -> Result<Vec<RoundQuestion>, AppError> {
    let context = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?
    };
    review_rounds::generate_round1_quiz(&context).await
}

/// 第一轮判分：客观题由后端比对，简答由模型给命中比例
#[tauri::command]
pub async fn ai_grade_round1(
    state: State<'_, AppState>,
    mistake_id: i64,
    questions: Vec<RoundQuestion>,
    answers: Vec<RoundAnswer>,
) -> Result<RoundGrade, AppError> {
    let context = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?
    };
    review_rounds::grade_round1(&context, &questions, &answers).await
}

/// 第二轮题目：固定句式，不花模型额度
#[tauri::command]
pub fn ai_generate_round2_prompt(
    state: State<'_, AppState>,
    mistake_id: i64,
) -> Result<Round2Prompt, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    let context = diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?;
    Ok(review_rounds::generate_round2_prompt(&context))
}

/// 第二轮判分：模型评自述并给出正确解释，后端按要点命中换算分数
#[tauri::command]
pub async fn ai_grade_round2(
    state: State<'_, AppState>,
    mistake_id: i64,
    user_explanation: String,
) -> Result<Round2Grade, AppError> {
    let context = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?
    };
    review_rounds::grade_round2(&context, &user_explanation).await
}

/// 第三轮出题：2 道迁移性选择题
#[tauri::command]
pub async fn ai_generate_round3_quiz(
    state: State<'_, AppState>,
    mistake_id: i64,
) -> Result<Vec<RoundQuestion>, AppError> {
    let context = {
        let connection = state
            .db
            .lock()
            .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
        diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?
    };
    review_rounds::generate_round3_quiz(&context).await
}

/// 第三轮判分：2 对=5，1 对=3，0 对=1
#[tauri::command]
pub fn ai_grade_round3(
    state: State<'_, AppState>,
    mistake_id: i64,
    questions: Vec<RoundQuestion>,
    answers: Vec<RoundAnswer>,
) -> Result<RoundGrade, AppError> {
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    let context = diagnoses::load_context(&connection, get_current_user_id(), mistake_id)?;
    review_rounds::grade_round3(&context, &questions, &answers)
}

/// 用户确认后写入诊断表：讲解、复习日期、自测题与时间落在同一行
#[tauri::command]
pub fn save_diagnosis(
    state: State<'_, AppState>,
    request: SaveDiagnosisRequest,
) -> Result<DiagnosisRecord, AppError> {
    let mut connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    diagnoses::save_diagnosis(&mut connection, get_current_user_id(), &request)
}

/// 复习回写：评分 → 掌握度 → 排期 → 诊断记录，单事务完成
#[tauri::command]
pub fn submit_review(
    state: State<'_, AppState>,
    mistake_id: i64,
    diagnosis_id: Option<i64>,
    understanding_score: i64,
) -> Result<ReviewOutcome, AppError> {
    let mut connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    diagnoses::submit_review(
        &mut connection,
        get_current_user_id(),
        mistake_id,
        diagnosis_id,
        understanding_score,
    )
}

/// 今日待复习：到期日期由 mastery 模块计算，掌握度越低越靠前
#[tauri::command]
pub fn list_due_reviews(state: State<'_, AppState>) -> Result<Vec<DueReview>, AppError> {
    let user_id = get_current_user_id();
    let today = mastery::next_review_date(Utc::now(), 0);
    let connection = state
        .db
        .lock()
        .map_err(|_| AppError::Application("数据库连接暂时不可用".to_string()))?;
    knowledge::list_due_reviews(&connection, user_id, &today)
}
