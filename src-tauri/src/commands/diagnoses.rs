use chrono::Utc;
use tauri::State;

use crate::ai::explanation::{self, ExplanationDraft, ReviewPlan};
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
