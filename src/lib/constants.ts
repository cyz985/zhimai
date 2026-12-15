/** 掌握度分档阈值：全项目只允许在这里出现，展示层共用，避免 40 / 75 散落到各处 */
export const MASTERY_THRESHOLDS = {
  /** 低于 40 视为薄弱 */
  weak: 40,
  /** 达到 75 视为掌握 */
  solid: 75,
} as const

/** 图谱节点上限：与 Rust 侧 db::knowledge::MAX_POINTS 保持一致 */
export const MAX_KNOWLEDGE_POINTS = 30
