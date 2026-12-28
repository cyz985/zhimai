/** 掌握度分档阈值：全项目只允许在这里出现，展示层共用，避免 40 / 75 散落到各处 */
export const MASTERY_THRESHOLDS = {
  /** 低于 40 视为薄弱 */
  weak: 40,
  /** 达到 75 视为掌握 */
  solid: 75,
} as const

export type MasteryBand = 'weak' | 'fair' | 'solid'

/** 未测评：还没有任何评分证据，展示层不得把它当成「薄弱」并编造数字 */
export const UNASSESSED_MASTERY = -1

export function isUnassessed(mastery: number): boolean {
  return mastery < 0
}

/** 掌握度 → 档位：图谱节点、知识卡、复习回写结果共用同一套判定 */
export function masteryBand(mastery: number): MasteryBand {
  if (mastery < MASTERY_THRESHOLDS.weak) return 'weak'
  if (mastery < MASTERY_THRESHOLDS.solid) return 'fair'
  return 'solid'
}

export const MASTERY_BAND_LABEL: Record<MasteryBand, string> = {
  weak: '未掌握',
  fair: '一般',
  solid: '掌握',
}

/** 与 tailwind 里的 mastery-* 色板一一对应，节点与徽标颜色不会各写一套 */
export const MASTERY_BAND_HEX: Record<MasteryBand, string> = {
  weak: '#B9614F',
  fair: '#C99A4E',
  solid: '#3F6B52',
}

export const MASTERY_BAND_DOT: Record<MasteryBand, string> = {
  weak: 'bg-mastery-red',
  fair: 'bg-mastery-yellow',
  solid: 'bg-mastery-green',
}

