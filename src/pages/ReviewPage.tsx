import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import PageShell from '../components/layout/PageShell'
import { openAuthDialog, requireLogin, useAuthState } from '../lib/auth'
import { MASTERY_BAND_DOT, MASTERY_BAND_HEX, MASTERY_BAND_LABEL, isUnassessed, masteryBand } from '../lib/constants'
import {
  fetchKnowledgePrescription,
  generateRound1Quiz,
  generateRound2Prompt,
  generateRound3Quiz,
  listDueReviews,
  submitReview,
} from '../lib/diagnoses'
import { fetchKnowledgePoints } from '../lib/knowledge'
import type {
  AsyncState,
  DiagnosisRecord,
  DueReview,
  KnowledgePointNode,
  ReviewOutcome,
  Round2Grade,
  Round2Prompt,
  RoundGrade,
  RoundQuestion,
} from '../lib/types'

interface ScoreOption {
  score: number
  label: string
  hint: string
}

/** 与错题诊断页同一套自评口径：分数直接进 mastery::apply_signal */
const SCORE_OPTIONS: ScoreOption[] = [
  { score: 1, label: '还是不懂', hint: '退回到 1 天后复习' },
  { score: 3, label: '有点模糊', hint: '保持当前间隔' },
  { score: 4, label: '基本懂了', hint: '进入下一档间隔' },
  { score: 5, label: '我懂了', hint: '进入下一档间隔' },
]

/** 回写落点：诊断表没有 mistake_id 就找不到知识点，所以必须先解析出这道错题 */
interface ReviewTarget {
  mistakeId: number
  diagnosisId: number | null
}

function todayText(): string {
  const today = new Date()
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
}

/** 2026-12-25 → 12 月 25 日，空状态里只讲月日更自然 */
function formatMonthDay(value: string | null): string | null {
  if (!value) return null
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return null
  return `${Number(match[2])} 月 ${Number(match[3])} 日`
}

/**
 * 一个知识点可能挂过多道错题、多条诊断。复习回写要落到这个知识点上，
 * 因此取该知识点最近一条诊断（含它所属的错题）；没有任何诊断时退回最近一道错题。
 */
async function resolveTarget(pointId: number): Promise<ReviewTarget> {
  const prescription = await fetchKnowledgePrescription(pointId)
  const latest: DiagnosisRecord | null = prescription.latestDiagnosis
  if (latest) return { mistakeId: latest.mistakeId, diagnosisId: latest.id }
  const symptom = prescription.symptoms[0]
  if (symptom) return { mistakeId: symptom.mistakeId, diagnosisId: null }
  throw new Error('这个知识点还没有挂载错题，暂时无法回写复习结果')
}

/** 复习计划的三轮，与计划页同一口径：reviewLevel 是已过的轮次 */
const ROUND_LABEL: Record<1 | 2 | 3, string> = {
  1: '自测题',
  2: '复述',
  3: '迁移测试',
}

/** 与计划页共用同一份复习记录：键名或结构不一致，计划页那一轮就看不到得分 */
const RECORDS_KEY_PREFIX = 'zhimai.review-records:'

/** 按轮次写入的记录：字段名与计划页 ReviewRecord 一一对应，轮次决定哪组字段有值 */
interface ReviewRecordDraft {
  id: string
  round: 1 | 2 | 3
  createdAt: string
  questions?: RoundQuestion[]
  userAnswers?: Record<number, string>
  grade?: RoundGrade
  retellText?: string
  retellGrade?: Round2Grade
}

/** 已有记录解析失败就当没有，不能让坏数据挡住这次回写 */
function readReviewRecords(mistakeId: number): unknown[] {
  try {
    const raw = window.localStorage.getItem(`${RECORDS_KEY_PREFIX}${mistakeId}`)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/** 新记录放数组最前，与计划页写入顺序一致；写失败只丢历史，不影响后端回写 */
function appendReviewRecord(mistakeId: number, record: ReviewRecordDraft): void {
  const next = [record, ...readReviewRecords(mistakeId)]
  try {
    window.localStorage.setItem(`${RECORDS_KEY_PREFIX}${mistakeId}`, JSON.stringify(next))
  } catch {
    // 本机存不下时只丢历史记录，掌握度与下次复习日期以后端为准
  }
}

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

function MasteryDot({ mastery }: { mastery: number }) {
  const unassessed = isUnassessed(mastery)
  const band = masteryBand(mastery)
  return (
    <span className="inline-flex items-center gap-1.5">
      <i
        className={`h-2.5 w-2.5 rounded-full${unassessed ? '' : ` ${MASTERY_BAND_DOT[band]}`}`}
        style={unassessed ? { backgroundColor: '#F4D98A' } : undefined}
      />
      {unassessed ? '未测评' : `掌握度 ${mastery} · ${MASTERY_BAND_LABEL[band]}`}
    </span>
  )
}

interface ReviewItemProps {
  review: DueReview
  expanded: boolean
  /** 「再测一次」时强制重新出题，不复用上次的自测题 */
  refreshQuiz: boolean
  onToggle: () => void
  onCompleted: (outcome: ReviewOutcome) => void
}

/** 单条待复习：展开后才读处方、出题，收起时不留请求 */
function ReviewItem({ review, expanded, refreshQuiz, onToggle, onCompleted }: ReviewItemProps) {
  /** 与计划页一致：已过 0 轮做第 1 轮，已过 1 轮做第 2 轮，2 轮及以上做第 3 轮 */
  const round = Math.min(review.reviewLevel + 1, 3) as 1 | 2 | 3
  const [targetState, setTargetState] = useState<AsyncState<ReviewTarget>>({ status: 'idle' })
  const [prepareAttempt, setPrepareAttempt] = useState(0)
  /** 第 1、3 轮的题目 */
  const [questions, setQuestions] = useState<RoundQuestion[] | null>(null)
  /** 第 2 轮只有一道固定句式的复述题 */
  const [retellPrompt, setRetellPrompt] = useState<Round2Prompt | null>(null)
  const [quizBusy, setQuizBusy] = useState(false)
  const [quizError, setQuizError] = useState('')
  const [quizNotice, setQuizNotice] = useState('')
  /** 已经为哪一次准备出过题：effect 因依赖变化重跑时不再请求模型 */
  const preparedRef = useRef<string | null>(null)
  /** 逐题作答：索引 → 用户写的答案，出题或提交失败都保留 */
  const [answers, setAnswers] = useState<Record<number, string>>({})
  const [score, setScore] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')

  useEffect(() => {
    if (!expanded) return
    // 每次展开、重试、「再测一次」对应一个标记：同一标记只出一轮题，
    // 收起再展开直接复用本地题目，也不会因为状态变化循环请求
    const stamp = `${prepareAttempt}:${refreshQuiz ? 'refresh' : 'keep'}`
    if (preparedRef.current === stamp) return

    let alive = true
    setQuizError('')
    setQuizNotice('')
    setTargetState({ status: 'loading' })

    void (async () => {
      let target: ReviewTarget
      try {
        target = await resolveTarget(review.id)
      } catch (error) {
        if (alive) {
          setTargetState({
            status: 'error',
            message: error instanceof Error ? error.message : '读取知识点失败',
          })
        }
        return
      }
      if (!alive) return
      setTargetState({ status: 'success', data: target })

      setQuizBusy(true)
      try {
        if (round === 2) {
          const prompt = await generateRound2Prompt(target.mistakeId)
          if (!alive) return
          setRetellPrompt(prompt)
        } else {
          const list =
            round === 1
              ? await generateRound1Quiz(target.mistakeId)
              : await generateRound3Quiz(target.mistakeId)
          if (!alive) return
          setQuestions(list)
        }
        setQuizNotice('自测题由 AI 现场生成；先自己作答，再展开答案核对。')
        // 题已拿到：之后再展开同一条就不再请求模型
        preparedRef.current = stamp
      } catch (error) {
        if (!alive) return
        const message = error instanceof Error ? error.message : '出题失败，请稍后重试'
        // 手上有旧题就继续用旧题，并说明这次为什么没换成新题
        const hasOld = round === 2 ? retellPrompt !== null : (questions?.length ?? 0) > 0
        if (hasOld) {
          setQuizNotice(`重新出题失败，已复用上次的题目。原因：${message}`)
          preparedRef.current = stamp
        } else {
          setQuizError(message)
        }
      } finally {
        if (alive) setQuizBusy(false)
      }
    })()

    return () => {
      alive = false
    }
  }, [expanded, prepareAttempt, refreshQuiz, review.id, round, questions, retellPrompt])

  const target = targetState.status === 'success' ? targetState.data : null
  /** 本轮一共要答几题：第 2 轮固定一题 */
  const questionCount = round === 2 ? (retellPrompt ? 1 : 0) : (questions?.length ?? 0)
  const allAnswered =
    questionCount > 0 &&
    Array.from({ length: questionCount }, (_, index) => (answers[index] ?? '').trim().length > 0).every(
      Boolean,
    )
  const canSubmit = target !== null && score !== null && allAnswered && !submitting

  const handleSubmit = async () => {
    if (!target || score === null || submitting) return
    setSubmitting(true)
    setSubmitError('')
    try {
      const outcome = await submitReview(target.mistakeId, target.diagnosisId, score)
      // 只有后端回写成功才记录本轮作答：计划页拿这条记录显示得分，这一轮不必再做一遍
      const createdAt = new Date().toISOString()
      if (round === 2) {
        appendReviewRecord(target.mistakeId, {
          id: `${Date.now()}-2`,
          round: 2,
          createdAt,
          retellText: (answers[0] ?? '').trim(),
          retellGrade: { score, correctExplanation: '', feedback: '', missingPoints: [] },
        })
      } else {
        appendReviewRecord(target.mistakeId, {
          id: `${Date.now()}-${round}`,
          round,
          createdAt,
          questions: questions ?? [],
          userAnswers: answers,
          grade: {
            score,
            correctCount: 0,
            totalCount: questions?.length ?? 0,
            results: [],
            overallComment: '',
          },
        })
      }
      onCompleted(outcome)
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : '复习回写失败，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <article className="card-surface overflow-hidden">
      <button
        type="button"
        className="flex w-full flex-wrap items-center justify-between gap-3 px-5 py-4 text-left"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-subtitle font-semibold text-ink">{review.name}</h2>
            <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-hint text-muted">
              {review.subject}
            </span>
          </div>
          <p className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-hint text-muted">
            <MasteryDot mastery={review.mastery} />
            <span>下次复习 {review.nextReviewAt.slice(0, 10)}</span>
            <span>第 {round} 轮 · {ROUND_LABEL[round]}</span>
            <span>关联错题 {review.mistakesCount} 道</span>
          </p>
        </div>
        <span className="shrink-0 text-hint text-primary">{expanded ? '收起' : '开始复习'}</span>
      </button>

      {expanded ? (
        <div className="space-y-4 border-t border-moss/20 bg-canvas/40 px-5 py-5">
          {targetState.status === 'loading' || targetState.status === 'idle' ? (
            <LoadingLines text="正在找到这个知识点对应的错题与最近诊断…" />
          ) : null}

          {targetState.status === 'error' ? (
            <ErrorBanner
              message={targetState.message}
              onRetry={() => setPrepareAttempt((value) => value + 1)}
            />
          ) : null}

          {quizBusy ? (
            <LoadingLines
              text={
                round === 1
                  ? '正在生成第 1 轮自测题（选择 + 判断 + 简答）…'
                  : round === 2
                    ? '正在准备第 2 轮复述题…'
                    : '正在生成第 3 轮迁移测试题（2 道选择）…'
              }
            />
          ) : null}

          {quizError ? (
            <ErrorBanner message={`出题失败：${quizError}`} onRetry={() => setPrepareAttempt((value) => value + 1)} />
          ) : null}

          {quizNotice ? (
            <p className="rounded-card border border-primary/30 bg-primary-soft px-4 py-2.5 text-hint text-primary-dark">
              {quizNotice}
            </p>
          ) : null}

          {!quizBusy && !quizError && (round === 2 ? retellPrompt !== null : questions !== null) ? (
            <>
              {round === 2 ? (
                <ol className="space-y-3">
                  <li className="rounded-card border border-line bg-paper/70 px-4 py-3">
                    <p className="text-body leading-6 text-ink">1. {retellPrompt?.question}</p>
                    <textarea
                      value={answers[0] ?? ''}
                      onChange={(event) =>
                        setAnswers((previous) => ({ ...previous, 0: event.target.value }))
                      }
                      rows={3}
                      placeholder="用自己的话复述一遍，再自评"
                      className="mt-2 w-full resize-y rounded-lg border border-line bg-canvas/60 px-3 py-2 text-body leading-6 text-ink placeholder:text-muted/60"
                    />
                  </li>
                </ol>
              ) : (questions?.length ?? 0) > 0 ? (
                <ol className="space-y-3">
                  {(questions ?? []).map((item, index) => (
                    <li key={`${review.id}-round-${round}-${index}-${item.question.slice(0, 8)}`} className="rounded-card border border-line bg-paper/70 px-4 py-3">
                      <p className="text-body leading-6 text-ink">
                        {index + 1}. {item.question}
                      </p>
                      {item.options.length > 0 ? (
                        <div className="mt-1.5 space-y-0.5">
                          {item.options.map((option) => (
                            <p key={option} className="text-body leading-6 text-ink">
                              {option}
                            </p>
                          ))}
                        </div>
                      ) : null}
                      <textarea
                        value={answers[index] ?? ''}
                        onChange={(event) =>
                          setAnswers((previous) => ({ ...previous, [index]: event.target.value }))
                        }
                        rows={2}
                        placeholder="先自己写一遍答案，再看下面核对"
                        className="mt-2 w-full resize-y rounded-lg border border-line bg-canvas/60 px-3 py-2 text-body leading-6 text-ink placeholder:text-muted/60"
                      />
                      <details className="mt-2">
                        <summary className="cursor-pointer text-hint text-primary">看答案</summary>
                        <p className="mt-1.5 text-body leading-6 text-muted">{item.answer}</p>
                        {item.explanation ? (
                          <p className="mt-1.5 text-body leading-6 text-muted">{item.explanation}</p>
                        ) : null}
                      </details>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-body text-muted">
                  这次没有生成出自测题。可以先口头复述一遍，再直接自评回写。
                </p>
              )}

              <div className="border-t border-line pt-4">
                <p className="text-body font-semibold text-ink">这次复习后，你懂了多少？</p>
                <p className="mt-1 text-hint text-muted">
                  分数只影响掌握度与下次复习间隔：高分进下一档，低分退回 1 天后。
                </p>

                {submitError ? (
                  <div className="mt-3">
                    <ErrorBanner message={submitError} onRetry={() => requireLogin(() => void handleSubmit())} />
                  </div>
                ) : null}

                <div className="mt-3 flex flex-wrap gap-2">
                  {SCORE_OPTIONS.map((option) => (
                    <button
                      key={option.score}
                      type="button"
                      className={score === option.score ? 'btn-primary' : 'btn-ghost'}
                      onClick={() => setScore(option.score)}
                      disabled={submitting}
                      title={option.hint}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => requireLogin(() => void handleSubmit())}
                    disabled={!canSubmit}
                  >
                    {submitting ? '回写中…' : '提交复习'}
                  </button>
                  <span className="text-hint text-muted">
                    {score === null
                      ? '先选一个自评档位，再提交'
                      : allAnswered
                        ? '提交后这条会从今日列表移走'
                        : '先把上面的题答完'}
                  </span>
                </div>
              </div>
            </>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

interface CompletedCardProps {
  review: DueReview
  outcome: ReviewOutcome
  onRetest: () => void
}

/** 完成后的结论卡：掌握度前后对比 + 档位变化 + 再测一次 */
function CompletedCard({ review, outcome, onRetest }: CompletedCardProps) {
  const beforeUnassessed = isUnassessed(outcome.masteryBefore)
  const beforeBand = masteryBand(outcome.masteryBefore)
  const afterBand = masteryBand(outcome.masteryAfter)
  const changed = afterBand !== beforeBand

  return (
    <article className="card-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-subtitle font-semibold text-ink">{outcome.knowledgePointName}</h3>
        <span className="text-hint text-muted">{review.subject}</span>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-body text-ink">
        <span className="inline-flex items-center gap-1.5">
          <i
            className={`h-2.5 w-2.5 rounded-full${beforeUnassessed ? '' : ` ${MASTERY_BAND_DOT[beforeBand]}`}`}
            style={beforeUnassessed ? { backgroundColor: '#F4D98A' } : undefined}
          />
          {beforeUnassessed ? '未测评' : outcome.masteryBefore}
        </span>
        <span className="text-muted">→</span>
        <span className="inline-flex items-center gap-1.5 font-semibold">
          <i className={`h-2.5 w-2.5 rounded-full ${MASTERY_BAND_DOT[afterBand]}`} />
          {outcome.masteryAfter}
        </span>
        <span className="text-hint text-muted">
          {beforeUnassessed
            ? `未测评 → ${MASTERY_BAND_LABEL[afterBand]}`
            : changed
              ? `${MASTERY_BAND_LABEL[beforeBand]} → ${MASTERY_BAND_LABEL[afterBand]}`
              : '（档位未变）'}
        </span>
        <span
          className="inline-flex h-6 w-6 items-center justify-center rounded-full text-hint font-semibold text-white"
          style={{ backgroundColor: MASTERY_BAND_HEX[afterBand] }}
          aria-label={`这个知识点现在是 ${MASTERY_BAND_LABEL[afterBand]}`}
        >
          {outcome.masteryAfter}
        </span>
      </div>
      <p className="mt-2 text-hint text-muted">
        已回写 · 错题 {outcome.mistakesCount} 道 · 下次复习 {outcome.nextReviewAt.slice(0, 10)}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className="btn-ghost" onClick={onRetest}>
          再测一次
        </button>
        <Link to="/" className="btn-ghost">
          去图谱看节点变色
        </Link>
      </div>
    </article>
  )
}

export default function ReviewPage() {
  const { user, ready } = useAuthState()
  const isGuest = ready && user === null
  const [listState, setListState] = useState<AsyncState<DueReview[]>>({ status: 'loading' })
  const [pointsState, setPointsState] = useState<AsyncState<KnowledgePointNode[]>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [expandedId, setExpandedId] = useState<number | null>(null)
  /** 「再测一次」的条目：重新出题而不是复用上次题目 */
  const [refreshIds, setRefreshIds] = useState<number[]>([])
  const [completed, setCompleted] = useState<{ review: DueReview; outcome: ReviewOutcome }[]>([])

  useEffect(() => {
    if (!ready) return
    if (isGuest) {
      setListState({ status: 'success', data: [] })
      setPointsState({ status: 'success', data: [] })
      return
    }

    let alive = true
    setListState({ status: 'loading' })
    setPointsState({ status: 'loading' })

    void (async () => {
      try {
        const data = await listDueReviews()
        if (alive) setListState({ status: 'success', data })
      } catch (error) {
        if (alive) {
          setListState({
            status: 'error',
            message: error instanceof Error ? error.message : '读取今日复习失败',
          })
        }
      }
    })()

    void (async () => {
      try {
        const data = await fetchKnowledgePoints()
        if (alive) setPointsState({ status: 'success', data })
      } catch (error) {
        if (alive) {
          setPointsState({
            status: 'error',
            message: error instanceof Error ? error.message : '读取知识点失败',
          })
        }
      }
    })()

    return () => {
      alive = false
    }
  }, [attempt, isGuest, ready, user?.id])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])

  const handleCompleted = useCallback((review: DueReview, outcome: ReviewOutcome) => {
    setListState((previous) =>
      previous.status === 'success'
        ? { status: 'success', data: previous.data.filter((item) => item.id !== review.id) }
        : previous,
    )
    setCompleted((previous) => [{ review, outcome }, ...previous])
    setExpandedId(null)
  }, [])

  /** 再测一次：把这条放回今日列表并重新出题，完成后仍会从列表移走 */
  const handleRetest = useCallback((review: DueReview) => {
    setCompleted((previous) => previous.filter((item) => item.review.id !== review.id))
    setRefreshIds((previous) => (previous.includes(review.id) ? previous : [...previous, review.id]))
    setListState((previous) =>
      previous.status === 'success'
        ? { status: 'success', data: [review, ...previous.data] }
        : previous,
    )
    setExpandedId(review.id)
  }, [])

  // 空状态要说清楚下一次是哪天，否则「今天没有」会被当成功能坏了
  const upcomingText = (() => {
    if (pointsState.status !== 'success') return null
    const today = todayText()
    const upcoming = pointsState.data
      .filter((point) => point.nextReviewAt !== null && point.nextReviewAt.slice(0, 10) > today)
      .sort((left, right) => (left.nextReviewAt ?? '').localeCompare(right.nextReviewAt ?? ''))
    return formatMonthDay(upcoming[0]?.nextReviewAt ?? null)
  })()

  const headerActions = listState.status === 'success' ? (
    <span className="text-hint text-muted">今日待复习 {listState.data.length} 条</span>
  ) : null

  return (
    <PageShell
      title="今日复习"
      backTo={{ to: '/', label: '返回知识森林' }}
      scene="none"
      actions={headerActions}
    >
      {listState.status === 'loading' ? (
        <section className="card-surface p-6">
          <LoadingLines text="正在读取今天到期的知识点…" />
        </section>
      ) : null}

      {listState.status === 'error' ? (
        <section className="card-surface flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <p className="text-subtitle font-semibold text-ink">今日复习读取失败</p>
          <p className="max-w-[460px] text-body text-muted">{listState.message}</p>
          <p className="max-w-[460px] text-hint text-muted">
            已到期的知识点还在本地数据库里，重试一次即可；不需要重新录题。
          </p>
          <button type="button" className="btn-primary" onClick={reload}>
            重试
          </button>
        </section>
      ) : null}

      {isGuest ? (
        <section className="card-surface flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <h2 className="text-subtitle font-semibold text-ink">登录后查看今日复习</h2>
          <p className="max-w-[460px] text-body text-muted">
            游客可以逛逛界面，但复习排期只归属于登录账号；这里不会展示 demo 或其他账号的数据。
          </p>
          <button type="button" className="btn-primary" onClick={() => openAuthDialog()}>
            登录/注册
          </button>
        </section>
      ) : null}

      {!isGuest && listState.status === 'success' && listState.data.length === 0 ? (
        <section className="card-surface flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <h2 className="text-subtitle font-semibold text-ink">
            {upcomingText ? `今天没有要复习的，下次复习是 ${upcomingText}` : '今天没有要复习的'}
          </h2>
          <p className="max-w-[520px] text-body text-muted">
            {upcomingText
              ? '只有到期（今天及以前）的知识点才会出现在这里。复习日期由遗忘曲线按掌握度和复习轮次算出，掌握得稳就往后推。'
              : '复习日期由遗忘曲线按掌握度和复习轮次算出。导入笔记或记一道错题并完成一次诊断后，这里才会排上第一轮复习。'}
          </p>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-3">
            <Link to="/mistakes/new" className="btn-primary">
              记一道错题
            </Link>
            <Link to="/cards" className="btn-ghost">
              看看知识卡
            </Link>
          </div>
        </section>
      ) : null}

      {!isGuest && listState.status === 'success' && listState.data.length > 0 ? (
        <div className="space-y-3">
          {listState.data.map((review) => (
            <ReviewItem
              key={`${review.id}-${refreshIds.includes(review.id) ? 'refresh' : 'keep'}`}
              review={review}
              expanded={expandedId === review.id}
              refreshQuiz={refreshIds.includes(review.id)}
              onToggle={() => setExpandedId((previous) => (previous === review.id ? null : review.id))}
              onCompleted={(outcome) => handleCompleted(review, outcome)}
            />
          ))}
        </div>
      ) : null}

      {completed.length > 0 ? (
        <section className="mt-6 space-y-3">
          <h2 className="text-subtitle font-semibold text-ink">本次已完成</h2>
          <div className="grid gap-3 lg:grid-cols-2">
            {completed.map((entry) => (
              <CompletedCard
                key={`${entry.review.id}-completed`}
                review={entry.review}
                outcome={entry.outcome}
                onRetest={() => handleRetest(entry.review)}
              />
            ))}
          </div>
        </section>
      ) : null}
    </PageShell>
  )
}
