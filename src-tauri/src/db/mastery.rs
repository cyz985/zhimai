//! 掌握度与复习排期的唯一计算入口。
//!
//! 笔记做卡、错题诊断、复习回写三个模块共用这里的函数：掌握度只有一份
//! （`knowledge_points.mastery`），前端不推算、数据库不另存报告，状态才能真正流转。

use chrono::{DateTime, Duration, Utc};

/// 0..5 的理解度评分 → 新掌握度，全项目唯一允许写 mastery 的算法。
///
/// 旧值占 60%、新证据占 40%：一次误判不会把节点从红直接刷成绿，
/// 连续两三次一致信号才会明显位移；这是「融合」而不是「覆盖」。
pub fn apply_signal(old: i64, signal: i64) -> i64 {
    let signal = signal.clamp(0, 5);
    let old = old.clamp(0, 100);
    let target = signal * 20;
    let next = ((old as f64) * 0.6 + (target as f64) * 0.4).round() as i64;
    next.clamp(0, 100)
}

/// 遗忘曲线间隔（天）：第 1 次复习 1 天后、第 2 次 3 天后、第 3 次起 7 天后。
/// 间隔由代码决定，不交给模型，避免模型随口给日期让排期失去可比性。
pub const INTERVALS_DAYS: [i64; 3] = [1, 3, 7];

/// 排期序号上限，对应 INTERVALS_DAYS 的最大下标
pub const MAX_REVIEW_LEVEL: i64 = 2;

/// 评分 → 新排期序号：答得好前进一档并封顶，勉强通过（3）原地保持，答得差退回第 1 档
pub fn next_level(old_level: i64, signal: i64) -> i64 {
    let old_level = old_level.clamp(0, MAX_REVIEW_LEVEL);
    match signal.clamp(0, 5) {
        4..=5 => (old_level + 1).min(MAX_REVIEW_LEVEL),
        3 => old_level,
        _ => 0,
    }
}

/// 排期序号 → 间隔天数；越界时退回最长间隔，保证永远给出一个可用日期
pub fn interval_days(level: i64) -> i64 {
    let index = level.clamp(0, MAX_REVIEW_LEVEL) as usize;
    INTERVALS_DAYS.get(index).copied().unwrap_or(7)
}

/// 下次复习日期：只保留日期部分（YYYY-MM-DD），界面上直接可读，也方便按日期排序
pub fn next_review_date(now: DateTime<Utc>, days: i64) -> String {
    (now + Duration::days(days)).format("%Y-%m-%d").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signal_moves_mastery_within_bounds() {
        // 薄弱节点一次「我懂了」只能升到黄档，不会被一次点击刷成绿
        assert_eq!(apply_signal(20, 5), 52);
        assert_eq!(apply_signal(50, 5), 70);
        // 连续两次高分才进入绿档
        assert_eq!(apply_signal(70, 5), 82);
        // 完全不懂会明显下降，但不会越过 0 和 100
        assert_eq!(apply_signal(30, 0), 18);
        assert_eq!(apply_signal(1, 0), 1);
        assert_eq!(apply_signal(0, 0), 0);
        // 越靠近满分提升越慢，但永不超过 100
        assert_eq!(apply_signal(95, 5), 97);
        assert_eq!(apply_signal(100, 5), 100);
        // 越界信号按边界处理，不会算出非法掌握度
        assert_eq!(apply_signal(50, 9), apply_signal(50, 5));
        assert_eq!(apply_signal(150, 5), 100);
    }

    #[test]
    fn review_level_follows_forgetting_curve() {
        assert_eq!(next_level(0, 5), 1);
        assert_eq!(next_level(1, 4), 2);
        assert_eq!(next_level(2, 5), 2);
        assert_eq!(next_level(1, 3), 1);
        assert_eq!(next_level(2, 2), 0);
        assert_eq!(interval_days(0), 1);
        assert_eq!(interval_days(1), 3);
        assert_eq!(interval_days(2), 7);
        assert_eq!(interval_days(9), 7);
    }

    #[test]
    fn next_review_date_is_plain_calendar_day() {
        let now = DateTime::parse_from_rfc3339("2026-12-17T10:00:00Z")
            .expect("解析测试时间")
            .with_timezone(&Utc);
        assert_eq!(next_review_date(now, 1), "2026-12-18");
        assert_eq!(next_review_date(now, 7), "2026-12-24");
    }
}
