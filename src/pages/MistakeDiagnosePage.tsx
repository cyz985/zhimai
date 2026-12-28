import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { recommendSearchWords } from '../lib/ai'
import { requireLogin } from '../lib/auth'
import { MASTERY_BAND_HEX, MASTERY_BAND_LABEL, isUnassessed, masteryBand } from '../lib/constants'
import {
  fetchMistakeContext,
  generateExplanation,
  generateRound1Quiz,
  generateRound2Prompt,
  generateRound3Quiz,
  gradeRound1,
  gradeRound2,
  gradeRound3,
  saveDiagnosis,
  submitReview,
} from '../lib/diagnoses'
import { setMistakeErrorType } from '../lib/mistakes'
import { bilibiliSearchUrl, openInBrowser } from '../lib/shell'
import type {
  AsyncState,
  CauseType,
  DiagnosisRecord,
  ExplanationDraft,
  MistakeContext,
  MistakeErrorType,
  ReviewOutcome,
  Round2Grade,
  Round2Prompt,
  RoundAnswer,
  RoundGrade,
  RoundQuestion,
} from '../lib/types'

interface ScoreOption {
  score: number
  label: string
  hint: string
  primary?: boolean
}

/** 理解度评分：分数会直接进 mastery::apply_signal，标签只是让用户知道后果 */
const SCORE_OPTIONS: ScoreOption[] = [
  { score: 1, label: '还是不懂', hint: '退回到 1 天后复习' },
  { score: 3, label: '有点模糊', hint: '保持当前间隔' },
  { score: 4, label: '基本懂了', hint: '进入下一档间隔' },
  { score: 5, label: '我懂了', hint: '进入下一档间隔', primary: true },
]

/** 用户自己选的错因：只在数据库里还没有值时出现一次 */
const ERROR_TYPES = ['概念不清', '审题失误', '计算失误', '方法不会', '粗心', '其他'] as const

/** 判断题固定两个选项，前后端都按这两个字面值比对 */
const JUDGE_OPTIONS = ['正确', '错误'] as const

/** 三轮复习时间链：当前轮只用于高亮，不按日期锁死 */
const ROUND_PLAN = [
  { title: '第 1 轮 · 1 天后', desc: '重做自测题' },
  { title: '第 2 轮 · 3 天后', desc: '复述核心要点' },
  { title: '第 3 轮 · 7 天后', desc: '迁移自测' },
] as const

function LoadingLines({ text }: { text: string }) {
  return (
    <div className="space-y-2.5" role="status" aria-live="polite">
      <div className="h-3.5 w-4/5 animate-pulse rounded bg-line" />
      <div className="h-3.5 w-full animate-pulse rounded bg-line" />
      <div className="h-3.5 w-2/3 animate-pulse rounded bg-line" />
      <p className="pt-1 text-hint text-muted">{text}</p>
    </div>
  )
}

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-mastery-red/30 bg-[#FBEFED] px-4 py-3">
      <p className="text-body leading-6 text-mastery-red">{message}</p>
      <button type="button" className="btn-ghost shrink-0" onClick={onRetry}>
        重试
      </button>
    </div>
  )
}

/** 一次作答的永久记录：题目、作答、评分与讲解都留在本地 */
type ReviewRecord = {
  id: string
  round: 1 | 2 | 3
  createdAt: string
  questions?: RoundQuestion[]
  userAnswers?: Record<number, string>
  grade?: RoundGrade
  retellText?: string
  retellGrade?: Round2Grade
}

const recordsKey = (mistakeId: number) => `zhimai.review-records:${mistakeId}`

function readRecords(mistakeId: number): ReviewRecord[] {
  try {
    const raw = window.localStorage.getItem(recordsKey(mistakeId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as ReviewRecord[]) : []
  } catch {
    return []
  }
}

/** 新记录放最前，页面里第一项就是最近一次 */
function writeRecords(mistakeId: number, record: ReviewRecord): ReviewRecord[] {
  const next = [record, ...readRecords(mistakeId)]
  try {
    window.localStorage.setItem(recordsKey(mistakeId), JSON.stringify(next))
  } catch {
    // 本地存不下时至少本次会话还能看到，不影响判分与回写
  }
  return next
}

function scoreOf(record: ReviewRecord): number | null {
  return record.grade?.score ?? record.retellGrade?.score ?? null
}

function formatMoment(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', { hour12: false })
}

/** 未测评（-1）不是真实分数，回写文案里显示成「未测评」 */
function masteryText(value: number): string {
  return isUnassessed(value) ? '未测评' : String(value)
}

/** 历史记录：全部展开，不折叠 */
function HistoryList({
  items,
  onDelete,
}: {
  items: ReviewRecord[]
  onDelete: (recordId: string) => Promise<void>
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState<{ id: string; message: string } | null>(null)

  if (items.length === 0) return <p className="text-body text-muted">暂无记录</p>

  /** 两段式删除：第一次点变成「确认删除」，再点一次才真正删 */
  const handleDelete = (recordId: string) => {
    if (deletingId !== null) return
    if (confirmingId !== recordId) {
      setConfirmingId(recordId)
      setError(null)
      return
    }
    setDeletingId(recordId)
    onDelete(recordId)
      .catch((failure: unknown) => {
        setError({
          id: recordId,
          message: failure instanceof Error ? failure.message : '删除失败',
        })
      })
      .finally(() => {
        setConfirmingId(null)
        setDeletingId(null)
      })
  }

  return (
    <div className="space-y-3">
      {items.map((record) => (
        <div key={record.id} className="rounded-card border border-line px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-hint text-muted">{formatMoment(record.createdAt)}</span>
            <div className="ml-auto flex items-center gap-3">
              <span className="text-hint font-semibold text-ink">
                得分 {scoreOf(record) ?? 0} / 5
              </span>
              <button
                type="button"
                className="text-hint text-mastery-red hover:underline disabled:opacity-50"
                onClick={() => handleDelete(record.id)}
                disabled={deletingId !== null}
              >
                {deletingId === record.id
                  ? '删除中…'
                  : confirmingId === record.id
                    ? '确认删除'
                    : '删除'}
              </button>
            </div>
          </div>
          {error?.id === record.id ? (
            <p className="mt-1 text-hint text-mastery-red">删除失败：{error.message}</p>
          ) : null}
          {(record.questions ?? []).map((question, index) => (
            <div key={index} className="mt-3">
              <p className="text-body leading-6 text-ink">
                {index + 1}. {question.question}
              </p>
              <p className="mt-1 text-hint text-muted">
                你的答案：{record.userAnswers?.[index] || '未作答'}
              </p>
              <p className="mt-1 text-hint text-muted">正确答案：{question.answer}</p>
              <p className="mt-1 text-body leading-6 text-ink">{question.explanation}</p>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

function MasteryChip({ mastery }: { mastery: number }) {
  const unassessed = isUnassessed(mastery)
  const band = masteryBand(mastery)
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 text-hint text-ink">
      <i
        className="h-2.5 w-2.5 rounded-full"
        style={{ backgroundColor: unassessed ? '#F4D98A' : MASTERY_BAND_HEX[band] }}
      />
      {unassessed ? '未测评' : `掌握度 ${mastery} · ${MASTERY_BAND_LABEL[band]}`}
    </span>
  )
}

export default function MistakeDiagnosePage() {
  const { id } = useParams<{ id: string }>()
  const mistakeId = Number(id)

  const [contextState, setContextState] = useState<AsyncState<MistakeContext>>({ status: 'loading' })
  const [explainState, setExplainState] = useState<AsyncState<ExplanationDraft>>({ status: 'idle' })
  const [explainError, setExplainError] = useState('')
  const [saveState, setSaveState] = useState<AsyncState<DiagnosisRecord>>({ status: 'idle' })
  const [reviewError, setReviewError] = useState('')
  const [reviewing, setReviewing] = useState(false)
  /** 做题记录永久留在本地，按 mistakeId 天然隔离 */
  const [records, setRecords] = useState<ReviewRecord[]>([])
  /** 删除单条复习记录：本地存不下时把错误抛给弹窗里显示 */
  const handleDeleteRecord = useCallback(
    async (recordId: string) => {
      const next = records.filter((record) => record.id !== recordId)
      if (next.length === 0) window.localStorage.removeItem(recordsKey(mistakeId))
      else window.localStorage.setItem(recordsKey(mistakeId), JSON.stringify(next))
      setRecords(next)
    },
    [mistakeId, records],
  )
  const [selfReviewed, setSelfReviewed] = useState(false)
  const [errorSaving, setErrorSaving] = useState(false)
  /** 跳外部搜索时禁用按钮，避免连点开出多个标签页 */
  const [videoBusy, setVideoBusy] = useState(false)
  /** 记住这次点评了几分，回写失败时「重试」不会改成分数 */
  const [pendingScore, setPendingScore] = useState(5)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)
  /** 第一轮自测题窗格：题目含答案与讲解，只暂存不提前展示 */
  const [round1Open, setRound1Open] = useState(false)
  const [quizState, setQuizState] = useState<AsyncState<RoundQuestion[]>>({ status: 'idle' })
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [gradeState, setGradeState] = useState<AsyncState<RoundGrade>>({ status: 'idle' })
  const [grading, setGrading] = useState(false)
  /** 第二轮自述窗格：题目由代码拼，评阅时才调模型 */
  const [round2Open, setRound2Open] = useState(false)
  const [retellState, setRetellState] = useState<AsyncState<Round2Prompt>>({ status: 'idle' })
  const [retellText, setRetellText] = useState('')
  const [retellGradeState, setRetellGradeState] = useState<AsyncState<Round2Grade>>({ status: 'idle' })
  const [retellSubmitting, setRetellSubmitting] = useState(false)
  /** 第三轮迁移测试窗格：只有 2 道选择题 */
  const [round3Open, setRound3Open] = useState(false)
  const [testQuizState, setTestQuizState] = useState<AsyncState<RoundQuestion[]>>({ status: 'idle' })
  const [testAnswers, setTestAnswers] = useState<Record<number, string>>({})
  const [testGradeState, setTestGradeState] = useState<AsyncState<RoundGrade>>({ status: 'idle' })
  const [testSubmitting, setTestSubmitting] = useState(false)
  const [round1HistoryOpen, setRound1HistoryOpen] = useState(false)
  const [testHistoryOpen, setTestHistoryOpen] = useState(false)

  const context = contextState.status === 'success' ? contextState.data : null
  const explanation = explainState.status === 'success' ? explainState.data : null
  const diagnosis = saveState.status === 'success' ? saveState.data : null
  const explainBusy = explainState.status === 'loading'
  const quizQuestions = quizState.status === 'success' ? quizState.data : []
  const grade = gradeState.status === 'success' ? gradeState.data : null
  const retellPrompt = retellState.status === 'success' ? retellState.data : null
  const retellGrade = retellGradeState.status === 'success' ? retellGradeState.data : null
  const testQuizQuestions = testQuizState.status === 'success' ? testQuizState.data : []
  const testGrade = testGradeState.status === 'success' ? testGradeState.data : null
  const testAllAnswered =
    testQuizQuestions.length > 0 &&
    testQuizQuestions.every((_, index) => (testAnswers[index] ?? '').trim().length > 0)
  const allAnswered =
    quizQuestions.length > 0 &&
    quizQuestions.every((_, index) => (answers[index] ?? '').trim().length > 0)
  const currentRound = Math.min(context?.reviewLevel ?? 0, ROUND_PLAN.length - 1)
  /** 0 只解锁第 1 轮，1 解锁前两轮，2 三轮全开 */
  const unlockedRound = Math.min((context?.reviewLevel ?? 0) + 1, 3)
  /** 已有诊断（本次保存或上次留下的）才允许评分，保证每条评分都能对上一条诊断记录 */
  const reviewTargetId = diagnosis?.id ?? context?.latestDiagnosis?.id ?? null
  const canReview = reviewTargetId !== null && !reviewing
  const currentMastery = context?.mastery ?? 0
  /** 自评只和最近一条有 AI 评分的记录挂钩 */
  const latestAiScore = (() => {
    const latest = [...records].sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0]
    return latest ? scoreOf(latest) : null
  })()
  const canSelfReview = canReview && latestAiScore !== null && !selfReviewed
  const latestScoreFor = (round: 1 | 2 | 3) => {
    const found = records.find((record) => record.round === round)
    return found ? scoreOf(found) : null
  }

  const closeToast = useCallback(() => setToast(null), [])

  /** 回写结果统一回填：掌握度 / 轮次 / 下次复习 / 错题数一次性对齐 */
  const applyReviewResult = useCallback((result: ReviewOutcome) => {
    setContextState((previous) =>
      previous.status === 'success'
        ? {
            status: 'success',
            data: {
              ...previous.data,
              mastery: result.masteryAfter,
              reviewLevel: result.reviewLevel,
              nextReviewAt: result.nextReviewAt,
              mistakesCount: result.mistakesCount,
            },
          }
        : previous,
    )
  }, [])

  /** 三轮通用：评分出来后直接回写掌握度；没有诊断记录时后端会补一条最小的 */
  const applyRoundScore = useCallback(
    async (round: number, score: number) => {
      try {
        const result = await submitReview(mistakeId, reviewTargetId, score)
        applyReviewResult(result)
        // 下一轮 AI 评分提交后，自评重新开放
        setSelfReviewed(false)
        setToast({
          tone: 'success',
          message: `第 ${round} 轮复习已回写 · 掌握度 ${masteryText(result.masteryBefore)} → ${result.masteryAfter}`,
        })
      } catch (error) {
        setToast({
          tone: 'error',
          message: error instanceof Error ? error.message : '掌握度回写失败，请稍后重试',
        })
      }
    },
    [mistakeId, reviewTargetId, applyReviewResult],
  )

  const loadContext = useCallback(async () => {
    if (!Number.isFinite(mistakeId) || mistakeId <= 0) {
      setContextState({ status: 'error', message: '错题编号无效，请从错题列表重新进入' })
      return
    }
    setContextState({ status: 'loading' })
    try {
      const data = await fetchMistakeContext(mistakeId)
      setContextState({ status: 'success', data })
      setRecords(readRecords(mistakeId))
      // 重开应用后仍能看到上次保存的讲解，不必重新花钱调模型
      const saved = data.latestDiagnosis
      if (saved && saved.explanation.trim()) {
        setExplainState({
          status: 'success',
          data: {
            causeType: saved.causeType as CauseType,
            causeDetail: saved.causeDetail,
            explanation: saved.explanation,
            memoryTip: saved.memoryTip,
          },
        })
        setSaveState({ status: 'success', data: saved })
      }
    } catch (error) {
      setContextState({
        status: 'error',
        message: error instanceof Error ? error.message : '读取错题信息失败',
      })
    }
  }, [mistakeId])

  useEffect(() => {
    void loadContext()
  }, [loadContext])

  /** 讲解一出来就落库：自测题由三轮窗格各自负责，诊断表只存讲解与复习时间 */
  const persistExplanation = useCallback(
    async (data: ExplanationDraft) => {
      try {
        const record = await saveDiagnosis({
          mistakeId,
          causeType: data.causeType,
          causeDetail: data.causeDetail,
          explanation: data.explanation,
          memoryTip: data.memoryTip,
          quiz: [],
        })
        setSaveState({ status: 'success', data: record })
      } catch (error) {
        setToast({
          tone: 'error',
          message: error instanceof Error ? error.message : '诊断保存失败，请稍后重试',
        })
      }
    },
    [mistakeId],
  )

  /** 讲解失败时保留上一次的讲解与题干，只额外提示失败原因 */
  const handleExplain = async () => {
    if (explainBusy) return
    // 先留住旧草稿：失败时页面不能变成空白，用户还得接着看
    const previous = explainState.status === 'success' ? explainState.data : null
    setExplainError('')
    setExplainState({ status: 'loading' })
    try {
      const data = await generateExplanation(mistakeId)
      setExplainState({ status: 'success', data })
      void persistExplanation(data)
      setToast({ tone: 'success', message: '讲解已生成，先核对错因是否真的说中了' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '讲解生成失败，请稍后重试'
      setExplainState(previous ? { status: 'success', data: previous } : { status: 'idle' })
      setExplainError(message)
      setToast({ tone: 'error', message })
    }
  }

  /** 用 AI 推荐词拼 B 站搜索页；推荐失败就退回「知识点名 + 讲解」，保证按钮永远能跳 */
  const handleOpenBilibili = async () => {
    if (!context || videoBusy) return
    setVideoBusy(true)
    try {
      const words = await recommendSearchWords(context.knowledgePointName, '')
      const keyword = words[0] ?? `${context.knowledgePointName} 讲解`
      await openInBrowser(bilibiliSearchUrl(keyword))
    } catch {
      await openInBrowser(bilibiliSearchUrl(`${context.knowledgePointName} 讲解`))
    } finally {
      setVideoBusy(false)
    }
  }

  /** 错因只选一次：写库成功后本地回填，选择控件立即换成结果 */
  const handleSelectErrorType = async (value: string) => {
    if (errorSaving) return
    setErrorSaving(true)
    try {
      await setMistakeErrorType(mistakeId, value)
      setContextState((previous) =>
        previous.status === 'success'
          ? { status: 'success', data: { ...previous.data, errorType: value as MistakeErrorType } }
          : previous,
      )
      setToast({ tone: 'success', message: '错因已记录' })
    } catch (error) {
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '错因记录失败，请稍后重试',
      })
    } finally {
      setErrorSaving(false)
    }
  }

  /** 第一轮出题：已有题目直接复用，只有失败或首次才重新调模型 */
  const handleOpenQuiz = async () => {
    setRound2Open(false)
    setRound3Open(false)
    setRound1Open(true)
    setRound1HistoryOpen(false)
    if (quizState.status === 'success' || quizState.status === 'loading') return
    setQuizState({ status: 'loading' })
    try {
      const questions = await generateRound1Quiz(mistakeId)
      setQuizState({ status: 'success', data: questions })
      setAnswers({})
      setGradeState({ status: 'idle' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '出题失败，请稍后重试'
      setQuizState({ status: 'error', message })
      setToast({ tone: 'error', message })
    }
  }

  /** 换一组：只有第 1 轮还没通过时可用 */
  const handleRegenerateQuiz = async () => {
    setQuizState({ status: 'loading' })
    setAnswers({})
    setGradeState({ status: 'idle' })
    try {
      const questions = await generateRound1Quiz(mistakeId)
      setQuizState({ status: 'success', data: questions })
    } catch (error) {
      const message = error instanceof Error ? error.message : '出题失败，请稍后重试'
      setQuizState({ status: 'error', message })
      setToast({ tone: 'error', message })
    }
  }

  /** 关窗只收起窗格，作答与评阅留着，重开直接看结果 */
  const closeQuiz = useCallback(() => {
    setRound1Open(false)
    setRound1HistoryOpen(false)
  }, [])

  useEffect(() => {
    if (!round1Open) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeQuiz()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [round1Open, closeQuiz])

  /** 提交作答：题目连同答案与讲解一起回传后端，客观题由后端确定性判分 */
  const handleGradeQuiz = async () => {
    if (grading || !allAnswered) return
    setGrading(true)
    setGradeState({ status: 'idle' })
    try {
      const payload: RoundAnswer[] = quizQuestions.map((_, index) => ({
        index,
        answer: (answers[index] ?? '').trim(),
      }))
      const result = await gradeRound1(mistakeId, quizQuestions, payload)
      setGradeState({ status: 'success', data: result })
      setRecords(
        writeRecords(mistakeId, {
          id: `${Date.now()}-1`,
          round: 1,
          createdAt: new Date().toISOString(),
          questions: quizQuestions,
          userAnswers: answers,
          grade: result,
        }),
      )
      void applyRoundScore(1, result.score)
    } catch (error) {
      const message = error instanceof Error ? error.message : '评分失败，请稍后重试'
      setGradeState({ status: 'error', message })
      setToast({ tone: 'error', message })
    } finally {
      setGrading(false)
    }
  }

  /** 第二轮题目：代码拼的固定句式，重开不再调模型 */
  const handleOpenRetell = async () => {
    setRound1Open(false)
    setRound3Open(false)
    setRound2Open(true)
    if (retellState.status === 'success' || retellState.status === 'loading') return
    setRetellState({ status: 'loading' })
    try {
      const data = await generateRound2Prompt(mistakeId)
      setRetellState({ status: 'success', data })
      setRetellText('')
      setRetellGradeState({ status: 'idle' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '读取自述题目失败，请稍后重试'
      setRetellState({ status: 'error', message })
      setToast({ tone: 'error', message })
    }
  }

  /** 关窗只收起窗格，输入与评阅留着 */
  const closeRetell = useCallback(() => {
    setRound2Open(false)
  }, [])

  useEffect(() => {
    if (!round2Open) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRetell()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [round2Open, closeRetell])

  /** 提交自述：模型评遗漏要点并给出正确解释，本步不回写掌握度 */
  const handleGradeRetell = async () => {
    if (retellSubmitting || retellText.trim().length === 0) return
    setRetellSubmitting(true)
    setRetellGradeState({ status: 'idle' })
    try {
      const data = await gradeRound2(mistakeId, retellText.trim())
      setRetellGradeState({ status: 'success', data })
      setRecords(
        writeRecords(mistakeId, {
          id: `${Date.now()}-2`,
          round: 2,
          createdAt: new Date().toISOString(),
          retellText: retellText.trim(),
          retellGrade: data,
        }),
      )
      void applyRoundScore(2, data.score)
    } catch (error) {
      const message = error instanceof Error ? error.message : '自述评阅失败，请稍后重试'
      setRetellGradeState({ status: 'error', message })
      setToast({ tone: 'error', message })
    } finally {
      setRetellSubmitting(false)
    }
  }

  /** 第三轮迁移测试：2 道选择题，重开复用已出的题 */
  const handleOpenTest = async () => {
    setRound1Open(false)
    setRound2Open(false)
    setRound3Open(true)
    setTestHistoryOpen(false)
    if (testQuizState.status === 'success' || testQuizState.status === 'loading') return
    setTestQuizState({ status: 'loading' })
    try {
      const questions = await generateRound3Quiz(mistakeId)
      setTestQuizState({ status: 'success', data: questions })
      setTestAnswers({})
      setTestGradeState({ status: 'idle' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '出题失败，请稍后重试'
      setTestQuizState({ status: 'error', message })
      setToast({ tone: 'error', message })
    }
  }

  /** 第 3 轮始终可以换新题 */
  const handleRegenerateTest = async () => {
    setTestQuizState({ status: 'loading' })
    setTestAnswers({})
    setTestGradeState({ status: 'idle' })
    try {
      const questions = await generateRound3Quiz(mistakeId)
      setTestQuizState({ status: 'success', data: questions })
    } catch (error) {
      const message = error instanceof Error ? error.message : '出题失败，请稍后重试'
      setTestQuizState({ status: 'error', message })
      setToast({ tone: 'error', message })
    }
  }

  /** 关窗只收起窗格，作答与评阅留着 */
  const closeTest = useCallback(() => {
    setRound3Open(false)
    setTestHistoryOpen(false)
  }, [])

  useEffect(() => {
    if (!round3Open) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeTest()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [round3Open, closeTest])

  /** 提交迁移测试：客观题由后端判分，出来即回写掌握度 */
  const handleGradeTest = async () => {
    if (testSubmitting || !testAllAnswered) return
    setTestSubmitting(true)
    setTestGradeState({ status: 'idle' })
    try {
      const payload: RoundAnswer[] = testQuizQuestions.map((_, index) => ({
        index,
        answer: (testAnswers[index] ?? '').trim(),
      }))
      const result = await gradeRound3(mistakeId, testQuizQuestions, payload)
      setTestGradeState({ status: 'success', data: result })
      setRecords(
        writeRecords(mistakeId, {
          id: `${Date.now()}-3`,
          round: 3,
          createdAt: new Date().toISOString(),
          questions: testQuizQuestions,
          userAnswers: testAnswers,
          grade: result,
        }),
      )
      void applyRoundScore(3, result.score)
    } catch (error) {
      const message = error instanceof Error ? error.message : '评分失败，请稍后重试'
      setTestGradeState({ status: 'error', message })
      setToast({ tone: 'error', message })
    } finally {
      setTestSubmitting(false)
    }
  }

  /** 自评回写：AI 70% + 自评 30% 合成后走同一条回写 */
  const handleReview = async (score: number, selfReview = false): Promise<boolean> => {
    if (!canReview) return false
    setPendingScore(score)
    setReviewing(true)
    setReviewError('')
    try {
      const result = await submitReview(mistakeId, reviewTargetId, score)
      applyReviewResult(result)
      setToast({
        tone: 'success',
        message: selfReview
          ? `自评已计入 · 掌握度 ${masteryText(result.masteryBefore)} → ${result.masteryAfter}`
          : `掌握度 ${masteryText(result.masteryBefore)} → ${result.masteryAfter}，已回写到「${result.knowledgePointName}」`,
      })
      return true
    } catch (error) {
      const message = error instanceof Error ? error.message : '复习回写失败，请稍后重试'
      setReviewError(message)
      setToast({ tone: 'error', message })
      return false
    } finally {
      setReviewing(false)
    }
  }

  const handleSelfReview = async (selfScore: number) => {
    if (!canSelfReview || latestAiScore === null) return
    const finalScore = Math.max(0, Math.min(5, Math.round(latestAiScore * 0.7 + selfScore * 0.3)))
    const applied = await handleReview(finalScore, true)
    if (applied) setSelfReviewed(true)
  }

  if (contextState.status === 'loading') {
    return (
      <PageShell title="讲解与复习" description="正在读取这道错题与知识点…" backTo={{ to: '/mistakes/new', label: '返回记录错题' }} scene="mistake">
        <section className="card-surface p-6">
          <LoadingLines text="正在读取本地数据…" />
        </section>
      </PageShell>
    )
  }

  if (contextState.status === 'error' || !context) {
    return (
      <PageShell title="讲解与复习" backTo={{ to: '/mistakes/new', label: '返回记录错题' }} scene="mistake">
        <section className="card-surface flex flex-col items-start gap-4 p-6">
          <p className="text-subtitle font-semibold text-ink">这道错题暂时打不开</p>
          <p className="text-body text-muted">
            {contextState.status === 'error' ? contextState.message : '错题信息缺失'}
          </p>
          <div className="flex items-center gap-3">
            <button type="button" className="btn-primary" onClick={loadContext}>
              重试
            </button>
            <Link to="/mistakes/new" className="btn-ghost">
              回到记录错题
            </Link>
          </div>
        </section>
      </PageShell>
    )
  }

  return (
    <PageShell
      title="讲解与复习"
      backTo={{ to: '/mistakes/new', label: '返回记录错题' }}
      scene="mistake"
      actions={
        <Link to="/" className="btn-ghost">
          查看知识图谱
        </Link>
      }
    >
      <div className="flex flex-col gap-5">
        <section className="card-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-subtitle font-semibold">这道错题</h2>
            <MasteryChip mastery={currentMastery} />
          </div>
          <p className="mt-4 whitespace-pre-wrap rounded-card border border-line bg-canvas/60 px-4 py-3 text-body leading-7 text-ink">
            {context.content}
          </p>
          <dl className="mt-4 grid gap-2 text-hint text-muted">
            <div className="flex flex-wrap items-center gap-2">
              <dt>相关知识点</dt>
              <dd className="text-ink">{context.knowledgePointName}</dd>
              <span className="text-line">·</span>
              {context.errorType ? (
                <dd>错因：{context.errorType}</dd>
              ) : (
                <dd>
                  <select
                    className="rounded-lg border border-line bg-white px-2 py-1 text-hint text-ink"
                    defaultValue=""
                    disabled={errorSaving}
                    aria-label="选择错因"
                    onChange={(event) => {
                      const value = event.target.value
                      if (value) requireLogin(() => void handleSelectErrorType(value))
                    }}
                  >
                    <option value="" disabled>请选择错因</option>
                    {ERROR_TYPES.map((item) => (
                      <option key={item} value={item}>{item}</option>
                    ))}
                  </select>
                </dd>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <dt>下次复习</dt>
              <dd className="text-ink">{context.nextReviewAt ?? '尚未排期'}</dd>
            </div>
          </dl>
          {context.noteQuote ? (
            <div className="mt-4 rounded-card border border-primary/25 bg-primary-soft px-4 py-3">
              <p className="text-hint text-primary-dark">你的笔记原话</p>
              <p className="mt-1 text-body leading-6 text-ink">{context.noteQuote}</p>
            </div>
          ) : null}
        </section>

        <section className="card-surface p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-subtitle font-semibold">讲解</h2>
          </div>

          {explainError ? (
            <div className="mt-4">
              <ErrorBanner message={explainError} onRetry={() => requireLogin(() => void handleExplain())} />
            </div>
          ) : null}

          {explainBusy ? (
            <div className="mt-4">
              <LoadingLines text="DeepSeek 正在对照你的笔记重讲这个知识点…" />
            </div>
          ) : null}

          {!explainBusy && !explanation ? (
            <>
              <p className="mt-3 text-body text-muted">
                会用错题干、知识卡要点和你笔记里的原话生成三段内容：错在哪、用自己的话怎么讲、怎么记。
              </p>
              <button type="button" className="btn-primary mt-4" onClick={() => requireLogin(() => void handleExplain())}>
                生成讲解
              </button>
            </>
          ) : null}

          {!explainBusy && explanation ? (
            <div className="mt-4 space-y-4">
              <div>
                <p className="text-body leading-7 text-ink">{explanation.causeDetail}</p>
              </div>
              <div>
                <h3 className="text-hint text-muted">错题讲解</h3>
                <p className="mt-1.5 whitespace-pre-wrap text-body leading-7 text-ink">
                  {explanation.explanation}
                </p>
              </div>
              <div className="rounded-card border border-line bg-canvas/60 px-4 py-3">
                <h3 className="text-hint text-muted">记忆提示</h3>
                <p className="mt-1 text-body text-ink">{explanation.memoryTip}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <button type="button" className="btn-ghost" onClick={() => requireLogin(() => void handleOpenBilibili())} disabled={videoBusy}>
                  {videoBusy ? '正在查找…' : '查看视频讲解'}
                </button>
                <button type="button" className="btn-ghost" onClick={() => requireLogin(() => void handleExplain())} disabled={explainBusy}>
                  重新生成
                </button>
              </div>
            </div>
          ) : null}
        </section>

        <section className="card-surface p-6">
          <h2 className="text-subtitle font-semibold">复习计划</h2>

          <ol className="mt-5">
            {ROUND_PLAN.map((step, index) => {
              const active = currentRound === index
              return (
                <li key={step.title} className="relative flex gap-3 pb-6 last:pb-0">
                  {index < ROUND_PLAN.length - 1 ? (
                    <span className="absolute left-[5px] top-4 h-full w-px bg-line" aria-hidden="true" />
                  ) : null}
                  <span
                    className={`relative z-[1] mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${active ? 'bg-moss' : 'bg-line'}`}
                    aria-hidden="true"
                  />
                  <div className="flex w-full flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className={`text-body font-semibold ${active ? 'text-ink' : 'text-muted'}`}>
                        {step.title}
                      </p>
                      <p className="text-hint text-muted">{step.desc}</p>
                      {latestScoreFor((index + 1) as 1 | 2 | 3) !== null ? (
                        <p className="mt-1 text-hint text-muted">
                          得分 {latestScoreFor((index + 1) as 1 | 2 | 3)} / 5
                        </p>
                      ) : null}
                    </div>
                    {index === 0 ? (
                      <button
                        type="button"
                        className={active ? 'btn-primary' : 'btn-ghost'}
                        onClick={() => requireLogin(() => void handleOpenQuiz())}
                      >
                        自测题
                      </button>
                    ) : null}
                    {index === 1 ? (
                      <button
                        type="button"
                        className={active ? 'btn-primary' : 'btn-ghost'}
                        onClick={() => requireLogin(() => void handleOpenRetell())}
                        disabled={unlockedRound < 2}
                      >
                        自述
                      </button>
                    ) : null}
                    {index === 2 ? (
                      <button
                        type="button"
                        className={active ? 'btn-primary' : 'btn-ghost'}
                        onClick={() => requireLogin(() => void handleOpenTest())}
                        disabled={unlockedRound < 3}
                      >
                        测试
                      </button>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ol>

          <div className="mt-5 border-t border-line pt-5">
            <h3 className="text-body font-semibold text-ink">自评</h3>

            {reviewError ? (
              <div className="mt-3">
                <ErrorBanner message={reviewError} onRetry={() => requireLogin(() => void handleReview(pendingScore))} />
              </div>
            ) : null}

            <div className="mt-3 flex flex-wrap gap-2">
              {SCORE_OPTIONS.map((option) => (
                <button
                  key={option.score}
                  type="button"
                  className={option.primary ? 'btn-primary' : 'btn-ghost'}
                  onClick={() => requireLogin(() => void handleSelfReview(option.score))}
                  disabled={!canSelfReview}
                >
                  {reviewing ? '回写中…' : option.label}
                </button>
              ))}
            </div>
          </div>
        </section>
      </div>

      {round1Open ? (
        <>
          <div className="review-dialog-backdrop" onClick={closeQuiz} aria-hidden="true" />
          <div className="review-dialog is-open" role="dialog" aria-modal="true" aria-label="第 1 轮自测题">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <h3 className="text-subtitle font-semibold">第 1 轮 · 自测题</h3>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => void handleRegenerateQuiz()}
                  disabled={(context?.reviewLevel ?? 0) > 0}
                >
                  换一组
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setRound1HistoryOpen((previous) => !previous)}
                >
                  {round1HistoryOpen ? '返回当前自测' : '查看历史'}
                </button>
                <button type="button" className="btn-ghost" onClick={closeQuiz} aria-label="关闭自测题">
                  关闭
                </button>
              </div>
            </div>

            <div className="px-5 py-4">
              {round1HistoryOpen ? (
                <HistoryList
                  items={records.filter((record) => record.round === 1)}
                  onDelete={handleDeleteRecord}
                />
              ) : (
                <>
              {quizState.status === 'loading' ? <p className="text-body text-muted">正在出题…</p> : null}

              {quizState.status === 'error' ? (
                <ErrorBanner
                  message={quizState.message}
                  onRetry={() => requireLogin(() => void handleOpenQuiz())}
                />
              ) : null}

              {quizQuestions.length > 0 && !grade ? (
                <div className="space-y-4">
                  {quizQuestions.map((question, index) => (
                    <div key={index} className="rounded-card border border-line px-4 py-3">
                      <p className="text-body leading-6 text-ink">
                        {index + 1}. {question.question}
                      </p>

                      {question.type === 'choice' ? (
                        <div className="mt-3 space-y-2">
                          {question.options.map((option) => {
                            const letter = option.trim().charAt(0)
                            return (
                              <label
                                key={option}
                                className="flex cursor-pointer items-start gap-2 text-body text-ink"
                              >
                                <input
                                  type="radio"
                                  className="mt-1.5"
                                  name={`round1-q-${index}`}
                                  checked={answers[index] === letter}
                                  onChange={() =>
                                    setAnswers((previous) => ({ ...previous, [index]: letter }))
                                  }
                                />
                                <span>{option}</span>
                              </label>
                            )
                          })}
                        </div>
                      ) : null}

                      {question.type === 'judge' ? (
                        <div className="mt-3 flex flex-wrap gap-4">
                          {JUDGE_OPTIONS.map((option) => (
                            <label
                              key={option}
                              className="flex cursor-pointer items-center gap-2 text-body text-ink"
                            >
                              <input
                                type="radio"
                                name={`round1-q-${index}`}
                                checked={answers[index] === option}
                                onChange={() =>
                                  setAnswers((previous) => ({ ...previous, [index]: option }))
                                }
                              />
                              <span>{option}</span>
                            </label>
                          ))}
                        </div>
                      ) : null}

                      {question.type === 'short' ? (
                        <textarea
                          rows={3}
                          className="mt-3 w-full rounded-lg border border-line bg-white px-3 py-2 text-body text-ink"
                          value={answers[index] ?? ''}
                          onChange={(event) =>
                            setAnswers((previous) => ({ ...previous, [index]: event.target.value }))
                          }
                        />
                      ) : null}
                    </div>
                  ))}

                  {gradeState.status === 'error' ? (
                    <ErrorBanner message={gradeState.message} onRetry={() => void handleGradeQuiz()} />
                  ) : null}

                  <button
                    type="button"
                    className="btn-primary w-full justify-center"
                    onClick={() => void handleGradeQuiz()}
                    disabled={!allAnswered || grading}
                  >
                    {grading ? '正在评分…' : '提交并评分'}
                  </button>
                </div>
              ) : null}

              {grade ? (
                <div>
                  <p className="text-subtitle font-semibold text-ink">
                    得分 {grade.score} / 5 · 答对 {grade.correctCount} / {grade.totalCount}
                  </p>
                  <p className="mt-1 text-body text-muted">{grade.overallComment}</p>

                  <div className="mt-4 space-y-3">
                    {grade.results.map((result) => (
                      <div
                        key={result.index}
                        className="rounded-card border border-line bg-canvas/60 px-4 py-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-hint font-semibold text-ink">
                            第 {result.index + 1} 题
                          </span>
                          <span
                            className={
                              result.correct ? 'text-hint text-primary' : 'text-hint text-mastery-red'
                            }
                          >
                            {result.correct ? '答对' : '答错'}
                          </span>
                        </div>
                        <p className="mt-2 text-hint text-muted">
                          你的答案：{result.userAnswer || '未作答'}
                        </p>
                        <p className="mt-1 text-hint text-muted">正确答案：{result.answer}</p>
                        <p className="mt-1.5 text-body leading-6 text-ink">{result.explanation}</p>
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 flex flex-wrap gap-2">
                    <button type="button" className="btn-primary flex-1 justify-center" onClick={closeQuiz}>
                      完成
                    </button>
                    <button
                      type="button"
                      className="btn-ghost flex-1 justify-center"
                      onClick={() => {
                        setAnswers({})
                        setGradeState({ status: 'idle' })
                      }}
                    >
                      再答一次
                    </button>
                  </div>
                </div>
              ) : null}
                </>
              )}
            </div>
          </div>
        </>
      ) : null}

      {round2Open ? (
        <>
          <div className="review-dialog-backdrop" onClick={closeRetell} aria-hidden="true" />
          <div className="review-dialog is-open" role="dialog" aria-modal="true" aria-label="第 2 轮自述">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
              <h3 className="text-subtitle font-semibold">第 2 轮 · 自述</h3>
              <button type="button" className="btn-ghost" onClick={closeRetell} aria-label="关闭自述">
                关闭
              </button>
            </div>

            <div className="px-5 py-4">
              {retellState.status === 'loading' ? (
                <p className="text-body text-muted">正在准备…</p>
              ) : null}

              {retellState.status === 'error' ? (
                <ErrorBanner
                  message={retellState.message}
                  onRetry={() => requireLogin(() => void handleOpenRetell())}
                />
              ) : null}

              {retellPrompt && !retellGrade ? (
                <div>
                  <p className="text-subtitle font-semibold text-ink">{retellPrompt.knowledgePointName}</p>
                  <p className="mt-1 text-body text-muted">{retellPrompt.question}</p>

                  <textarea
                    rows={5}
                    className="mt-4 w-full rounded-lg border border-line bg-white px-3 py-2 text-body text-ink"
                    placeholder="写出你的解释"
                    value={retellText}
                    onChange={(event) => setRetellText(event.target.value)}
                  />

                  {retellGradeState.status === 'error' ? (
                    <div className="mt-3">
                      <ErrorBanner
                        message={retellGradeState.message}
                        onRetry={() => void handleGradeRetell()}
                      />
                    </div>
                  ) : null}

                  <button
                    type="button"
                    className="btn-primary mt-4 w-full justify-center"
                    onClick={() => void handleGradeRetell()}
                    disabled={retellText.trim().length === 0 || retellSubmitting}
                  >
                    {retellSubmitting ? '正在核对…' : '提交并核对'}
                  </button>
                </div>
              ) : null}

              {retellGrade ? (
                <div>
                  <p className="text-subtitle font-semibold text-ink">得分 {retellGrade.score} / 5</p>
                  <p className="mt-1 text-body text-muted">{retellGrade.feedback}</p>

                  {retellGrade.missingPoints.length > 0 ? (
                    <div className="mt-4 rounded-card border border-line bg-canvas/60 px-4 py-3">
                      <p className="text-hint font-semibold text-ink">遗漏要点</p>
                      <ul className="mt-2 space-y-1">
                        {retellGrade.missingPoints.map((point) => (
                          <li key={point} className="text-body leading-6 text-ink">
                            · {point}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="mt-4 rounded-card border border-primary/25 bg-primary-soft px-4 py-3">
                    <p className="text-hint font-semibold text-primary-dark">正确解释</p>
                    <p className="mt-2 text-body leading-6 text-ink">{retellGrade.correctExplanation}</p>
                  </div>

                  <div className="mt-5 flex flex-wrap gap-2">
                    <button type="button" className="btn-primary flex-1 justify-center" onClick={closeRetell}>
                      完成
                    </button>
                    <button
                      type="button"
                      className="btn-ghost flex-1 justify-center"
                      onClick={() => {
                        setRetellText('')
                        setRetellGradeState({ status: 'idle' })
                      }}
                    >
                      再答一次
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </>
      ) : null}

      {round3Open ? (
        <>
          <div className="review-dialog-backdrop" onClick={closeTest} aria-hidden="true" />
          <div className="review-dialog is-open" role="dialog" aria-modal="true" aria-label="第 3 轮测试">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
              <h3 className="text-subtitle font-semibold">第 3 轮 · 测试</h3>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" className="btn-ghost" onClick={() => void handleRegenerateTest()}>
                  换一组
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setTestHistoryOpen((previous) => !previous)}
                >
                  {testHistoryOpen ? '返回当前测试' : '查看历史'}
                </button>
                <button type="button" className="btn-ghost" onClick={closeTest} aria-label="关闭测试">
                  关闭
                </button>
              </div>
            </div>

            <div className="px-5 py-4">
              {testHistoryOpen ? (
                <HistoryList
                  items={records.filter((record) => record.round === 3)}
                  onDelete={handleDeleteRecord}
                />
              ) : (
                <>
              {testQuizState.status === 'loading' ? <p className="text-body text-muted">正在出题…</p> : null}

              {testQuizState.status === 'error' ? (
                <ErrorBanner
                  message={testQuizState.message}
                  onRetry={() => requireLogin(() => void handleOpenTest())}
                />
              ) : null}

              {testQuizQuestions.length > 0 && !testGrade ? (
                <div className="space-y-4">
                  {testQuizQuestions.map((question, index) => (
                    <div key={index} className="rounded-card border border-line px-4 py-3">
                      <p className="text-body leading-6 text-ink">
                        {index + 1}. {question.question}
                      </p>

                      <div className="mt-3 space-y-2">
                        {question.options.map((option) => {
                          const letter = option.trim().charAt(0)
                          return (
                            <label
                              key={option}
                              className="flex cursor-pointer items-start gap-2 text-body text-ink"
                            >
                              <input
                                type="radio"
                                className="mt-1.5"
                                name={`round3-q-${index}`}
                                checked={testAnswers[index] === letter}
                                onChange={() =>
                                  setTestAnswers((previous) => ({ ...previous, [index]: letter }))
                                }
                              />
                              <span>{option}</span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  ))}

                  {testGradeState.status === 'error' ? (
                    <ErrorBanner message={testGradeState.message} onRetry={() => void handleGradeTest()} />
                  ) : null}

                  <button
                    type="button"
                    className="btn-primary w-full justify-center"
                    onClick={() => void handleGradeTest()}
                    disabled={!testAllAnswered || testSubmitting}
                  >
                    {testSubmitting ? '正在评分…' : '提交并评分'}
                  </button>
                </div>
              ) : null}

              {testGrade ? (
                <div>
                  <p className="text-subtitle font-semibold text-ink">
                    得分 {testGrade.score} / 5 · 答对 {testGrade.correctCount} / {testGrade.totalCount}
                  </p>
                  <p className="mt-1 text-body text-muted">{testGrade.overallComment}</p>

                  <div className="mt-4 space-y-3">
                    {testGrade.results.map((result) => (
                      <div
                        key={result.index}
                        className="rounded-card border border-line bg-canvas/60 px-4 py-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-hint font-semibold text-ink">
                            第 {result.index + 1} 题
                          </span>
                          <span
                            className={
                              result.correct ? 'text-hint text-primary' : 'text-hint text-mastery-red'
                            }
                          >
                            {result.correct ? '答对' : '答错'}
                          </span>
                        </div>
                        <p className="mt-2 text-hint text-muted">
                          你的答案：{result.userAnswer || '未作答'}
                        </p>
                        <p className="mt-1 text-hint text-muted">正确答案：{result.answer}</p>
                        <p className="mt-1.5 text-body leading-6 text-ink">{result.explanation}</p>
                      </div>
                    ))}
                  </div>

                  <div className="mt-5 flex flex-wrap gap-2">
                    <button type="button" className="btn-primary flex-1 justify-center" onClick={closeTest}>
                      完成
                    </button>
                    <button
                      type="button"
                      className="btn-ghost flex-1 justify-center"
                      onClick={() => {
                        setTestAnswers({})
                        setTestGradeState({ status: 'idle' })
                      }}
                    >
                      再答一次
                    </button>
                  </div>
                </div>
              ) : null}
                </>
              )}
            </div>
          </div>
        </>
      ) : null}

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
