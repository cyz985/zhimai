import { useCallback, useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { requireLogin } from '../lib/auth'
import { MASTERY_BAND_DOT, MASTERY_BAND_HEX, MASTERY_BAND_LABEL, masteryBand } from '../lib/constants'
import {
  fetchMistakeContext,
  generateExplanation,
  generateReviewPlan,
  saveDiagnosis,
  submitReview,
} from '../lib/diagnoses'
import type {
  AsyncState,
  CauseType,
  DiagnosisRecord,
  ExplanationDraft,
  MistakeContext,
  ReviewOutcome,
  ReviewPlan,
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

function SuccessHint({ message }: { message: string }) {
  return (
    <p className="rounded-card border border-primary/30 bg-primary-soft px-4 py-2.5 text-hint text-primary-dark">
      {message}
    </p>
  )
}

function MasteryChip({ mastery }: { mastery: number }) {
  const band = masteryBand(mastery)
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas px-2.5 py-1 text-hint text-ink">
      <i className={`h-2.5 w-2.5 rounded-full ${MASTERY_BAND_DOT[band]}`} />
      掌握度 {mastery} · {MASTERY_BAND_LABEL[band]}
    </span>
  )
}

export default function MistakeDiagnosePage() {
  const { id } = useParams<{ id: string }>()
  const mistakeId = Number(id)

  const [contextState, setContextState] = useState<AsyncState<MistakeContext>>({ status: 'loading' })
  const [explainState, setExplainState] = useState<AsyncState<ExplanationDraft>>({ status: 'idle' })
  const [explainError, setExplainError] = useState('')
  const [planState, setPlanState] = useState<AsyncState<ReviewPlan>>({ status: 'idle' })
  const [planError, setPlanError] = useState('')
  const [saveState, setSaveState] = useState<AsyncState<DiagnosisRecord>>({ status: 'idle' })
  const [saveError, setSaveError] = useState('')
  const [reviewState, setReviewState] = useState<AsyncState<ReviewOutcome>>({ status: 'idle' })
  const [reviewError, setReviewError] = useState('')
  const [saving, setSaving] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  /** 记住这次点评了几分，回写失败时「重试」不会改成分数 */
  const [pendingScore, setPendingScore] = useState(5)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)

  const context = contextState.status === 'success' ? contextState.data : null
  const explanation = explainState.status === 'success' ? explainState.data : null
  const plan = planState.status === 'success' ? planState.data : null
  const diagnosis = saveState.status === 'success' ? saveState.data : null
  const outcome = reviewState.status === 'success' ? reviewState.data : null
  const explainBusy = explainState.status === 'loading'
  const planBusy = planState.status === 'loading'
  /** 已有诊断（本次保存或上次留下的）才允许评分，保证每条评分都能对上一条诊断记录 */
  const reviewTargetId = diagnosis?.id ?? context?.latestDiagnosis?.id ?? null
  const canReview = reviewTargetId !== null && !reviewing
  const currentMastery = outcome?.masteryAfter ?? context?.mastery ?? 0

  const closeToast = useCallback(() => setToast(null), [])

  const loadContext = useCallback(async () => {
    if (!Number.isFinite(mistakeId) || mistakeId <= 0) {
      setContextState({ status: 'error', message: '错题编号无效，请从错题列表重新进入' })
      return
    }
    setContextState({ status: 'loading' })
    try {
      const data = await fetchMistakeContext(mistakeId)
      setContextState({ status: 'success', data })
      // 重开应用后仍能看到上次保存的讲解与自测题，不必重新花钱调模型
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
        if (saved.quiz.length > 0) {
          setPlanState({
            status: 'success',
            data: {
              nextReviewAt: saved.reviewAt,
              intervalDays: 0,
              reviewLevel: data.reviewLevel,
              quiz: saved.quiz,
            },
          })
        }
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
      // 换了讲解，旧的自测题与诊断不再对得上，重新走一遍计划与保存
      setPlanState({ status: 'idle' })
      setPlanError('')
      setSaveState({ status: 'idle' })
      setSaveError('')
      setToast({ tone: 'success', message: '讲解已生成，先核对错因是否真的说中了' })
    } catch (error) {
      const message = error instanceof Error ? error.message : '讲解生成失败，请稍后重试'
      setExplainState(previous ? { status: 'success', data: previous } : { status: 'idle' })
      setExplainError(message)
      setToast({ tone: 'error', message })
    }
  }

  const handlePlan = async () => {
    if (planBusy) return
    const previous = planState.status === 'success' ? planState.data : null
    setPlanError('')
    setPlanState({ status: 'loading' })
    try {
      const data = await generateReviewPlan(mistakeId)
      setPlanState({ status: 'success', data })
      setSaveState({ status: 'idle' })
      setSaveError('')
      setToast({ tone: 'success', message: `复习计划已生成，下次复习 ${data.nextReviewAt}` })
    } catch (error) {
      const message = error instanceof Error ? error.message : '复习计划生成失败，请稍后重试'
      setPlanState(previous ? { status: 'success', data: previous } : { status: 'idle' })
      setPlanError(message)
      setToast({ tone: 'error', message })
    }
  }

  /** 只有这里写诊断表：讲解、复习日期、自测题与时间落在同一行 */
  const handleSave = async () => {
    if (!explanation || !plan || saving) return
    setSaving(true)
    setSaveError('')
    try {
      const record = await saveDiagnosis({
        mistakeId,
        causeType: explanation.causeType,
        causeDetail: explanation.causeDetail,
        explanation: explanation.explanation,
        memoryTip: explanation.memoryTip,
        quiz: plan.quiz,
      })
      setSaveState({ status: 'success', data: record })
      setToast({ tone: 'success', message: `已写入诊断 #${record.id}，下次复习 ${record.reviewAt}` })
    } catch (error) {
      const message = error instanceof Error ? error.message : '诊断保存失败，请稍后重试'
      setSaveError(message)
      setToast({ tone: 'error', message })
    } finally {
      setSaving(false)
    }
  }

  /** 复习回写：掌握度落在知识点表，界面上立刻看到档位变化 */
  const handleReview = async (score: number) => {
    if (!canReview) return
    setPendingScore(score)
    setReviewing(true)
    setReviewError('')
    try {
      const result = await submitReview(mistakeId, reviewTargetId, score)
      setReviewState({ status: 'success', data: result })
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
      setToast({
        tone: 'success',
        message: `掌握度 ${result.masteryBefore} → ${result.masteryAfter}，已回写到「${result.knowledgePointName}」`,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '复习回写失败，请稍后重试'
      setReviewError(message)
      setToast({ tone: 'error', message })
    } finally {
      setReviewing(false)
    }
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

  const masteryChanged = outcome !== null && outcome.masteryAfter !== outcome.masteryBefore

  return (
    <PageShell
      title="讲解与复习"
      description="错因定位 → 用你自己笔记里的话重讲 → 排下次复习与自测 → 评分回写掌握度。"
      backTo={{ to: '/mistakes/new', label: '返回记录错题' }}
      scene="mistake"
      actions={
        <Link to="/" className="btn-ghost">
          查看知识图谱
        </Link>
      }
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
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
                <dt>挂载知识点</dt>
                <dd className="text-ink">{context.knowledgePointName}</dd>
                <span className="text-line">·</span>
                <dd>错题 {context.mistakesCount} 道</dd>
                {context.errorType ? (
                  <>
                    <span className="text-line">·</span>
                    <dd>错因标注 {context.errorType}</dd>
                  </>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <dt>下次复习</dt>
                <dd className="text-ink">{context.nextReviewAt ?? '尚未排期'}</dd>
                <span className="text-line">·</span>
                <dd>第 {context.reviewLevel + 1} 轮（间隔 1 / 3 / 7 天）</dd>
              </div>
            </dl>
            {context.noteQuote ? (
              <div className="mt-4 rounded-card border border-primary/25 bg-primary-soft px-4 py-3">
                <p className="text-hint text-primary-dark">你的笔记原话</p>
                <p className="mt-1 text-body leading-6 text-ink">{context.noteQuote}</p>
              </div>
            ) : (
              <p className="mt-4 text-hint text-muted">
                这张知识卡还没有摘录笔记原话，讲解会改成按知识卡要点讲。
              </p>
            )}
          </section>

          <section className="card-surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-subtitle font-semibold">① 错因讲解</h2>
              <span className="text-hint text-muted">概念不清 / 粗心 / 不会应用</span>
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
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-mastery-yellow/40 bg-[#FBF4E6] px-2.5 py-1 text-hint text-[#8A6A1F]">
                    错因定位 · {explanation.causeType}
                  </span>
                  <p className="mt-2 text-body leading-7 text-ink">{explanation.causeDetail}</p>
                </div>
                <div>
                  <h3 className="text-hint text-muted">用你的笔记重讲一遍</h3>
                  <p className="mt-1.5 whitespace-pre-wrap text-body leading-7 text-ink">
                    {explanation.explanation}
                  </p>
                </div>
                <div className="rounded-card border border-line bg-canvas/60 px-4 py-3">
                  <h3 className="text-hint text-muted">记忆提示</h3>
                  <p className="mt-1 text-body text-ink">{explanation.memoryTip}</p>
                </div>
                <button type="button" className="btn-ghost" onClick={() => requireLogin(() => void handleExplain())} disabled={explainBusy}>
                  重新生成
                </button>
              </div>
            ) : null}
          </section>
        </div>

        <div className="flex flex-col gap-5">
          <section className="card-surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-subtitle font-semibold">② 复习计划</h2>
              <span className="text-hint text-muted">日期由遗忘曲线算，不自造</span>
            </div>

            {planError ? (
              <div className="mt-4">
                <ErrorBanner message={planError} onRetry={() => requireLogin(() => void handlePlan())} />
              </div>
            ) : null}

            {planBusy ? (
              <div className="mt-4">
                <LoadingLines text="正在按当前掌握度排出下次复习日并出题…" />
              </div>
            ) : null}

            {!planBusy && !plan ? (
              <>
                <p className="mt-3 text-body text-muted">
                  {explanation
                    ? '按 1 / 3 / 7 天的遗忘曲线排出下次复习日，再出 1-2 道针对这道错题的自测题。'
                    : '先完成上面的错因讲解，再生成复习计划。'}
                </p>
                <button
                  type="button"
                  className="btn-primary mt-4"
                  onClick={() => requireLogin(() => void handlePlan())}
                  disabled={!explanation}
                >
                  生成复习计划
                </button>
              </>
            ) : null}

            {!planBusy && plan ? (
              <div className="mt-4 space-y-4">
                <div className="flex flex-wrap items-center gap-3 rounded-card border border-line bg-canvas/60 px-4 py-3">
                  <div>
                    <p className="text-hint text-muted">下次复习</p>
                    <p className="text-subtitle font-semibold text-ink">{plan.nextReviewAt}</p>
                  </div>
                  {plan.intervalDays > 0 ? (
                    <p className="text-hint text-muted">（{plan.intervalDays} 天后 · 第 {plan.reviewLevel + 1} 轮）</p>
                  ) : null}
                </div>

                <ol className="space-y-3">
                  {plan.quiz.map((item, index) => (
                    <li key={`${index}-${item.q.slice(0, 8)}`} className="rounded-card border border-line px-4 py-3">
                      <p className="text-body leading-6 text-ink">
                        {index + 1}. {item.q}
                      </p>
                      <details className="mt-2">
                        <summary className="cursor-pointer text-hint text-primary">看答案</summary>
                        <p className="mt-1.5 text-body leading-6 text-muted">{item.a}</p>
                      </details>
                    </li>
                  ))}
                </ol>

                <p className="text-hint text-muted">先自己做一遍，再点下面的「我懂了」评分。</p>
                <button type="button" className="btn-ghost" onClick={() => requireLogin(() => void handlePlan())}>
                  换一组自测题
                </button>
              </div>
            ) : null}
          </section>

          <section className="card-surface p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-subtitle font-semibold">③ 复习回写</h2>
              <span className="text-hint text-muted">评分直接写入掌握度</span>
            </div>

            {saveError ? (
              <div className="mt-4">
                <ErrorBanner message={saveError} onRetry={() => requireLogin(() => void handleSave())} />
              </div>
            ) : null}

            {diagnosis ? (
              <div className="mt-4">
                <SuccessHint
                  message={`诊断 #${diagnosis.id} 已保存 · 讲解、自测题与复习日期 ${diagnosis.reviewAt} 同一条记录`}
                />
              </div>
            ) : explanation && plan ? (
              <>
                <p className="mt-3 text-body text-muted">
                  先把讲解与复习计划写进诊断表，再记录这次复习的结果，掌握度才有依据可回看。
                </p>
                <button type="button" className="btn-primary mt-4" onClick={() => requireLogin(() => void handleSave())} disabled={saving}>
                  {saving ? '正在写入…' : '保存讲解与复习计划'}
                </button>
              </>
            ) : (
              <p className="mt-3 text-body text-muted">
                生成讲解与复习计划后，这里会出现「保存」和评分按钮。
              </p>
            )}

            <div className="mt-5 border-t border-line pt-5">
              <p className="text-body font-semibold text-ink">这次复习后，你懂了多少？</p>
              <p className="mt-1 text-hint text-muted">
                分数只影响掌握度与下次复习间隔：高分进下一档，低分退回 1 天后。
              </p>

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
                    onClick={() => requireLogin(() => void handleReview(option.score))}
                    disabled={!canReview}
                    title={option.hint}
                  >
                    {reviewing ? '回写中…' : option.label}
                  </button>
                ))}
              </div>

              {!canReview && !reviewing ? (
                <p className="mt-2 text-hint text-muted">
                  先保存讲解与复习计划，评分才能对上一条诊断记录。
                </p>
              ) : null}

              {outcome ? (
                <div className="mt-4 space-y-3 rounded-card border border-line bg-canvas/60 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2 text-body text-ink">
                    <span className="inline-flex items-center gap-1.5">
                      <i className={`h-2.5 w-2.5 rounded-full ${MASTERY_BAND_DOT[masteryBand(outcome.masteryBefore)]}`} />
                      {outcome.masteryBefore}
                    </span>
                    <span className="text-muted">→</span>
                    <span className="inline-flex items-center gap-1.5 font-semibold">
                      <i className={`h-2.5 w-2.5 rounded-full ${MASTERY_BAND_DOT[masteryBand(outcome.masteryAfter)]}`} />
                      {outcome.masteryAfter}
                    </span>
                    <span className="text-hint text-muted">
                      {MASTERY_BAND_LABEL[masteryBand(outcome.masteryBefore)]}
                      {masteryChanged ? ` → ${MASTERY_BAND_LABEL[masteryBand(outcome.masteryAfter)]}` : '（档位未变）'}
                    </span>
                  </div>
                  <p className="text-hint text-muted">
                    「{outcome.knowledgePointName}」已回写 · 错题 {outcome.mistakesCount} 道 · 下次复习{' '}
                    {outcome.nextReviewAt}
                  </p>
                  <div className="flex flex-wrap items-center gap-3">
                    <Link to="/" className="btn-ghost">
                      去图谱看节点变色
                    </Link>
                    <span
                      className="inline-flex h-6 w-6 items-center justify-center rounded-full text-hint font-semibold text-white"
                      style={{ backgroundColor: MASTERY_BAND_HEX[masteryBand(outcome.masteryAfter)] }}
                      aria-label={`图谱中该节点现在是 ${MASTERY_BAND_LABEL[masteryBand(outcome.masteryAfter)]}`}
                    >
                      {outcome.masteryAfter}
                    </span>
                  </div>
                </div>
              ) : null}
            </div>
          </section>
        </div>
      </div>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
