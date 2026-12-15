export interface DbHealth {
  path: string
  tables: string[]
  knowledgeCount: number
  journalMode: string
}

/** Rust 侧 AppError 序列化后的结构 */
export interface AppErrorPayload {
  kind: string
  message: string
  retryable: boolean
}

export type DbState =
  | { status: 'checking' }
  | { status: 'ready'; health: DbHealth }
  | { status: 'unavailable'; message: string }

export interface NoteDraft {
  title: string
  summary: string
  memoryHint: string
  quiz: Array<{ q: string; a: string }>
  sourceQuote: string
}

export interface KnowledgeCard extends NoteDraft {
  id: number
  mastery: number
  mistakesCount: number
}

export type MatchTier = 'high' | 'medium' | 'low'

export interface MatchCandidate {
  knowledgePointId: number
  name: string
  confidence: number
  reason: string
}

export interface QuizItem {
  q: string
  a: string
}

/** 与 Rust 侧 ai::structure::NoteCardDraft 一一对应：只生成草稿，不入库 */
export interface NoteCardDraft {
  name: string
  summary: string
  memoryHint: string
  quiz: QuizItem[]
  sourceQuote: string
  /** 前置知识点的名称：入库时由 Rust 解析成 prerequisite_id */
  prerequisites: string[]
}

/** 与 Rust 侧 db::knowledge::KnowledgePointNode 一一对应 */
export interface KnowledgePointNode {
  id: number
  name: string
  summary: string
  mastery: number
  mistakesCount: number
  prerequisiteId: number | null
}

/** 与 Rust 侧 db::knowledge::CreateCardsOutcome 一一对应 */
export interface CreateCardsOutcome {
  created: KnowledgePointNode[]
  /** 因同名已存在而跳过的知识点名称 */
  skippedNames: string[]
  total: number
}

/** 异步状态用判别联合，不用多个布尔拼状态 */
export type AsyncState<T> =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'success'; data: T }
  | { status: 'error'; message: string }
