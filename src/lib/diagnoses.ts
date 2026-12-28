import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'
import type {
  DiagnosisRecord,
  DueReview,
  ExplanationDraft,
  KnowledgePrescription,
  MistakeContext,
  ReviewOutcome,
  ReviewPlan,
  Round2Grade,
  Round2Prompt,
  RoundAnswer,
  RoundGrade,
  RoundQuestion,
  SaveDiagnosisRequest,
} from './types'

function toMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return '未知错误'
}

function assertRuntime(): void {
  if (!isTauriRuntime()) {
    throw new Error('当前在浏览器中预览，讲解与复习需要在桌面应用内使用')
  }
}

/** 讲解页上下文：错题、知识点、笔记原话与最近一次诊断 */
export async function fetchMistakeContext(mistakeId: number): Promise<MistakeContext> {
  assertRuntime()
  try {
    return await invoke<MistakeContext>('get_mistake_context', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 知识森林叶片处方：读取现有症状、诊断与掌握度轨迹，不写库 */
export async function fetchKnowledgePrescription(pointId: number): Promise<KnowledgePrescription> {
  assertRuntime()
  try {
    return await invoke<KnowledgePrescription>('get_knowledge_prescription', { pointId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** DeepSeek 生成错因讲解：只返回草稿，不写库 */
export async function generateExplanation(mistakeId: number): Promise<ExplanationDraft> {
  assertRuntime()
  try {
    return await invoke<ExplanationDraft>('ai_generate_explanation', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** DeepSeek 出 1-2 道自测题；复习日期由后端按遗忘曲线算好后一起返回 */
export async function generateReviewPlan(mistakeId: number): Promise<ReviewPlan> {
  assertRuntime()
  try {
    return await invoke<ReviewPlan>('ai_generate_review_plan', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 第一轮出题：2 选择 + 2 判断 + 1 简答，答案与讲解随题返回，由组件暂存 */
export async function generateRound1Quiz(mistakeId: number): Promise<RoundQuestion[]> {
  assertRuntime()
  try {
    return await invoke<RoundQuestion[]>('ai_generate_round1_quiz', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 第一轮判分：客观题后端比对，简答按要点命中比例计分 */
export async function gradeRound1(
  mistakeId: number,
  questions: RoundQuestion[],
  answers: RoundAnswer[],
): Promise<RoundGrade> {
  assertRuntime()
  try {
    return await invoke<RoundGrade>('ai_grade_round1', { mistakeId, questions, answers })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 第二轮题目：固定句式，不调模型 */
export async function generateRound2Prompt(mistakeId: number): Promise<Round2Prompt> {
  assertRuntime()
  try {
    return await invoke<Round2Prompt>('ai_generate_round2_prompt', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 第二轮判分：模型评自述并给出正确解释 */
export async function gradeRound2(mistakeId: number, userExplanation: string): Promise<Round2Grade> {
  assertRuntime()
  try {
    return await invoke<Round2Grade>('ai_grade_round2', { mistakeId, userExplanation })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 第三轮出题：2 道迁移性选择题 */
export async function generateRound3Quiz(mistakeId: number): Promise<RoundQuestion[]> {
  assertRuntime()
  try {
    return await invoke<RoundQuestion[]>('ai_generate_round3_quiz', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 第三轮判分：2 对=5，1 对=3，0 对=1 */
export async function gradeRound3(
  mistakeId: number,
  questions: RoundQuestion[],
  answers: RoundAnswer[],
): Promise<RoundGrade> {
  assertRuntime()
  try {
    return await invoke<RoundGrade>('ai_grade_round3', { mistakeId, questions, answers })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 用户确认后把讲解、复习日期、自测题写进诊断表 */
export async function saveDiagnosis(request: SaveDiagnosisRequest): Promise<DiagnosisRecord> {
  assertRuntime()
  try {
    return await invoke<DiagnosisRecord>('save_diagnosis', { request })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 今日待复习：后端按到期日与掌握度排序，最多一屏 */
export async function listDueReviews(): Promise<DueReview[]> {
  assertRuntime()
  try {
    return await invoke<DueReview[]>('list_due_reviews')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 复习回写：一次调用同时更新掌握度、排期与诊断记录 */
export async function submitReview(
  mistakeId: number,
  diagnosisId: number | null,
  understandingScore: number,
): Promise<ReviewOutcome> {
  assertRuntime()
  try {
    return await invoke<ReviewOutcome>('submit_review', {
      mistakeId,
      diagnosisId,
      understandingScore,
    })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}
