mod ai;
mod commands;
mod config;
mod db;
mod error;

use std::path::PathBuf;
use std::sync::Mutex;

use rusqlite::Connection;
use tauri::Manager;

/// 全局状态：一个本地 SQLite 连接 + 数据库文件路径（供健康检查与设置页展示）
pub struct AppState {
    pub db: Mutex<Connection>,
    pub db_path: PathBuf,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // B 站跳转：前端用 @tauri-apps/plugin-shell 的 open 打开搜索页
        .plugin(tauri_plugin_shell::init())
        .setup(|app| {
            // 先把 .env 读进进程环境（已有环境变量优先），再打开数据库
            ai::load_env(app.handle());
            // 先初始化平台数据目录并复制旧配置，再进行任何数据库或配置读写
            db::init_data_dir(app.handle())?;
            config::migrate_legacy_config()?;
            let db_path = db::database_path(app.handle())?;
            let connection = db::open(&db_path)?;
            app.manage(AppState {
                db: Mutex::new(connection),
                db_path,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::db_health,
            commands::ai::ai_chat,
            commands::ai::ai_describe_image,
            commands::ai::ai_structure_note,
            commands::knowledge::list_knowledge_points,
            commands::knowledge::list_knowledge_cards,
            commands::knowledge::create_knowledge_cards,
            commands::knowledge::delete_knowledge_point,
            commands::mistakes::ai_recognize_mistake,
            commands::mistakes::ai_match_mistake,
            commands::mistakes::confirm_mistake,
            commands::mistakes::list_mistakes,
            commands::mistakes::set_mistake_error_type,
            commands::mistakes::delete_mistake,
            commands::diagnoses::get_mistake_context,
            commands::diagnoses::get_knowledge_prescription,
            commands::diagnoses::ai_generate_explanation,
            commands::diagnoses::ai_generate_review_plan,
            commands::diagnoses::ai_generate_round1_quiz,
            commands::diagnoses::ai_grade_round1,
            commands::diagnoses::ai_generate_round2_prompt,
            commands::diagnoses::ai_grade_round2,
            commands::diagnoses::ai_generate_round3_quiz,
            commands::diagnoses::ai_grade_round3,
            commands::diagnoses::save_diagnosis,
            commands::diagnoses::submit_review,
            commands::settings::get_api_key_status,
            commands::settings::save_api_keys,
            commands::settings::test_deepseek_connection,
            commands::auth::register,
            commands::auth::login,
            commands::auth::get_current_user,
            commands::auth::logout,
            commands::diagnoses::list_due_reviews,
            commands::ai::recommend_search_words
        ])
        .run(tauri::generate_context!())
        .expect("知脉启动失败");
}
