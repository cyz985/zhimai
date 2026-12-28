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

/** 知识卡列表项：与 Rust 侧 db::knowledge::KnowledgeCard 一一对应 */
export interface KnowledgeCard {
  id: number
  name: string
  /** 学科：学科卡片页按它分组，空值在前端归到「未分类」 */
  subject: string
  keyPoints: string[]
  memoryHint: string
  quiz: QuizItem[]
  sourceQuote: string
  mastery: number
  /** 来源：笔记生成 / 错题归类，直接来自数据库 */
  source: string
}

export type MatchTier = 'high' | 'medium' | 'low'

export interface MatchCandidate {
  knowledgePointId: number
  name: string
  confidence: number
  reason: string
}

/** 低置信度时生成的新知识点草稿；确认前所有文字与关系都可编辑 */
export interface NewKnowledgePointDraft {
  name: string
  subject: string
  keyPoints: string[]
  pitfall: string
  /** 为什么已有知识点均不适合挂载 */
  reason: string
  prerequisiteId: number | null
  relatedIds: number[]
  relationReason: string
}

/** 与 Rust 侧 ai::matching::MistakeMatchResult 一一对应 */
export interface MistakeMatchResult {
  tier: MatchTier
  confidence: number
  reason: string
  candidates: MatchCandidate[]
  newPoint: NewKnowledgePointDraft | null
}

export type MistakeErrorType = '概念不清' | '审题失误' | '计算失误' | '方法不会' | '粗心' | '其他'

/** 用户确认后才提交；knowledgePointId 与 newPoint 必须且只能填一个 */
export interface ConfirmMistakeRequest {
  content: string
  ocrText: string
  errorType: MistakeErrorType
  knowledgePointId: number | null
  newPoint: NewKnowledgePointDraft | null
  /** 人工改挂到 AI 未评分的知识点时为 null，不伪造置信度 */
  confidence: number | null
  reason: string
}

export interface MistakeRecord {
  id: number
  content: string
  ocrText: string
  imagePath: string | null
  knowledgePointId: number | null
  knowledgePointName: string
  matchConfidence: number | null
  matchReason: string
  errorType: MistakeErrorType | null
  status: 'pending' | 'attached' | 'diagnosed'
  createdAt: string
  subject: string
}

export interface ConfirmMistakeOutcome {
  mistake: MistakeRecord
  knowledgePointMistakesCount: number
}

export interface QuizItem {
  q: string
  a: string
}

/** 错因只有三类：与 Rust 侧 ai::explanation::CAUSE_TYPES 保持一致 */
export type CauseType = '概念不清' | '粗心' | '不会应用'

/** 与 Rust 侧 ai::explanation::ExplanationDraft 一一对应：只生成草稿，展示后由用户决定是否保存 */
export interface ExplanationDraft {
  causeType: CauseType
  causeDetail: string
  explanation: string
  memoryTip: string
}

/** 与 Rust 侧 ai::explanation::ReviewPlan 一一对应：日期由后端按遗忘曲线算 */
export interface ReviewPlan {
  nextReviewAt: string
  intervalDays: number
  reviewLevel: number
  quiz: QuizItem[]
}

/** 与 Rust 侧 db::diagnoses::DiagnosisRecord 一一对应 */
export interface DiagnosisRecord {
  id: number
  mistakeId: number
  causeType: string
  causeDetail: string
  explanation: string
  memoryTip: string
  reviewAt: string
  quiz: QuizItem[]
  understandingScore: number
  masteryBefore: number
  masteryAfter: number
  createdAt: string
}

export interface PrescriptionSymptom {
  mistakeId: number
  content: string
  errorType: MistakeErrorType | null
  createdAt: string
}

export interface MasteryHistoryPoint {
  mastery: number
  createdAt: string
}

export interface KnowledgePrescription {
  pointId: number
  name: string
  subject: string
  mastery: number
  mistakesCount: number
  nextReviewAt: string | null
  memoryHint: string
  symptoms: PrescriptionSymptom[]
  latestDiagnosis: DiagnosisRecord | null
  masteryHistory: MasteryHistoryPoint[]
}

/** 与 Rust 侧 db::diagnoses::MistakeContext 一一对应 */
export interface MistakeContext {
  mistakeId: number
  content: string
  errorType: MistakeErrorType | null
  knowledgePointId: number
  knowledgePointName: string
  mastery: number
  reviewLevel: number
  nextReviewAt: string | null
  mistakesCount: number
  keyPoints: string[]
  memoryHint: string
  cardQuiz: QuizItem[]
  /** 用户笔记原文：讲解会优先引用它 */
  noteQuote: string
  latestDiagnosis: DiagnosisRecord | null
}

/** 与 Rust 侧 db::diagnoses::SaveDiagnosisRequest 一一对应 */
export interface SaveDiagnosisRequest {
  mistakeId: number
  causeType: CauseType
  causeDetail: string
  explanation: string
  memoryTip: string
  quiz: QuizItem[]
}

/** 与 Rust 侧 db::diagnoses::ReviewOutcome 一一对应：掌握度回写后的真实结果 */
export interface ReviewOutcome {
  mistakeId: number
  diagnosisId: number
  knowledgePointId: number
  knowledgePointName: string
  understandingScore: number
  masteryBefore: number
  masteryAfter: number
  reviewLevel: number
  nextReviewAt: string
  mistakesCount: number
}

/** 与 Rust 侧 db::knowledge::DueReview 一一对应：今日到期的知识点，自测题取最近一条诊断 */
export interface DueReview {
  id: number
  name: string
  subject: string
  mastery: number
  reviewLevel: number
  nextReviewAt: string
  mistakesCount: number
  quiz: QuizItem[]
}

/** 与 Rust 侧 ai::review_rounds::RoundQuestion 一一对应：题目自带答案与讲解，前端只暂存不展示 */
export type RoundQuestionType = 'choice' | 'judge' | 'short'

export interface RoundQuestion {
  type: RoundQuestionType
  question: string
  options: string[]
  answer: string
  explanation: string
}

/** 提交给判分命令的单题作答：index 对应 questions 下标 */
export interface RoundAnswer {
  index: number
  answer: string
}

export interface RoundResult {
  index: number
  correct: boolean
  userAnswer: string
  answer: string
  explanation: string
}

export interface RoundGrade {
  score: number
  correctCount: number
  totalCount: number
  results: RoundResult[]
  overallComment: string
}

export interface Round2Prompt {
  knowledgePointName: string
  question: string
}

export interface Round2Grade {
  score: number
  correctExplanation: string
  feedback: string
  missingPoints: string[]
}

/** 与 Rust 侧 ai::structure::NoteCardDraft 一一对应：只生成草稿，不入库 */
export interface NoteCardDraft {
  name: string
  subject: string
  /** 核心要点 2-4 条 */
  keyPoints: string[]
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
  subject: string
  summary: string
  mastery: number
  mistakesCount: number
  prerequisiteId: number | null
  relatedIds: number[]
  nextReviewAt: string | null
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

/** Key 的实际来源：config = 设置页保存的，env = .env 环境变量，missing = 未配置 */
export type KeySource = 'config' | 'env' | 'missing'

/** 与 Rust 侧 commands::settings::ApiKeyStatus 一一对应：只有打码值，没有完整 Key */
export interface ApiKeyStatus {
  deepseekConfigured: boolean
  deepseekMasked: string
  deepseekSource: KeySource
  siliconflowConfigured: boolean
  siliconflowMasked: string
  siliconflowSource: KeySource
  /** 配置文件位置，界面上直接展示给用户 */
  configPath: string
}

/** 与 Rust 侧 commands::settings::ConnectionTest 一一对应 */
export interface ConnectionTest {
  ok: boolean
  message: string
  elapsedMs: number
}
