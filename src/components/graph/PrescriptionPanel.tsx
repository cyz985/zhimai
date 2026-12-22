import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchKnowledgePrescription } from '../../lib/diagnoses'
import { recommendSearchWords } from '../../lib/ai'
import { bilibiliSearchUrl, openInBrowser } from '../../lib/shell'
import { MASTERY_BAND_HEX, MASTERY_BAND_LABEL, masteryBand } from '../../lib/constants'
import type { AsyncState, KnowledgePointNode, KnowledgePrescription, MasteryHistoryPoint } from '../../lib/types'

interface PrescriptionPanelProps {
  point: KnowledgePointNode | null
  onClose: () => void
}

function formatDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value.slice(0, 10) : date.toLocaleDateString('zh-CN')
}

function MasteryTrajectory({ history }: { history: MasteryHistoryPoint[] }) {
  const width = 320
  const left = 22
  const right = 22
  const usableWidth = width - left - right
  const coordinates = history.map((item, index) => ({
    item,
    x: history.length === 1 ? width / 2 : left + (usableWidth * index) / (history.length - 1),
    y: 94 - item.mastery * 0.72,
  }))
  const polyline = coordinates.map(({ x, y }) => `${x},${y}`).join(' ')
  const latest = history[history.length - 1]

  return (
    <div>
      <svg viewBox={`0 0 ${width} 118`} className="mt-2 h-auto w-full" role="img" aria-label={`掌握度轨迹，当前 ${latest?.mastery ?? 0} 分`}>
        {[20, 56, 94].map((y) => (
          <line key={y} x1={left} y1={y} x2={width - right} y2={y} stroke="#E4E2D8" strokeWidth="1" strokeDasharray="3 5" />
        ))}
        {coordinates.length > 1 ? (
          <polyline points={polyline} fill="none" stroke="#486F58" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        ) : null}
        {coordinates.map(({ item, x, y }, index) => (
          <g key={`${item.createdAt}-${index}`}>
            <circle cx={x} cy={y} r="4.5" fill={MASTERY_BAND_HEX[masteryBand(item.mastery)]} stroke="#FFFFFF" strokeWidth="1.5">
              <title>{`${formatDate(item.createdAt)}：掌握度 ${item.mastery}`}</title>
            </circle>
            {index === coordinates.length - 1 ? (
              <text x={Math.min(x, width - 48)} y={Math.max(y - 10, 13)} className="fill-ink text-[11px] font-semibold">
                {item.mastery}
              </text>
            ) : null}
          </g>
        ))}
        <text x={left} y="113" className="fill-muted text-[10px]">初始</text>
        <text x={width - right} y="113" textAnchor="end" className="fill-muted text-[10px]">最近复习</text>
      </svg>
      <p className="text-hint text-muted">
        {history.length === 1 ? '还没有复习回写，完成一次复习后会出现新的轨迹点。' : `已记录 ${history.length - 1} 次掌握度变化。`}
      </p>
    </div>
  )
}

/**
 * 看讲解：点了才请 AI 给 2~3 个 B 站搜索词，再用系统默认浏览器打开搜索结果。
 * AI 失败时用知识点名兜底，这里的词按钮永远可点。
 */
function ExplainLinks({ name, subject }: { name: string; subject: string }) {
  const [expanded, setExpanded] = useState(false)
  const [words, setWords] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [openError, setOpenError] = useState('')

  const loadWords = useCallback(async () => {
    setLoading(true)
    setFailed(false)
    setOpenError('')
    try {
      const recommended = await recommendSearchWords(name, subject)
      if (recommended.length === 0) throw new Error('没有拿到可用搜索词')
      setWords(recommended)
    } catch {
      // 兜底：AI 不可用也给出一个能跳的词，不让按钮变成死的
      setFailed(true)
      setWords([name])
    } finally {
      setLoading(false)
    }
  }, [name, subject])

  const handleToggle = () => {
    if (expanded) {
      setExpanded(false)
      return
    }
    setExpanded(true)
    if (words.length === 0) void loadWords()
  }

  const handleOpen = async (word: string) => {
    setOpenError('')
    try {
      await openInBrowser(bilibiliSearchUrl(word))
    } catch (error) {
      setOpenError(error instanceof Error ? error.message : '打开浏览器失败，请检查系统默认浏览器设置')
    }
  }

  return (
    <div className="border-t border-primary/15 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-hint text-muted">还想听人讲？去 B 站找一节</span>
        <button type="button" className="btn-ghost px-3 py-1.5 text-hint" onClick={handleToggle} aria-expanded={expanded}>
          {expanded ? '收起' : '看讲解'}
        </button>
      </div>

      {expanded ? (
        <div className="mt-2 space-y-2">
          {loading ? (
            <p className="flex items-center gap-2 text-hint text-muted" role="status" aria-live="polite">
              <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-primary/25 border-t-primary" aria-hidden="true" />
              正在按这个知识点找 B 站搜索词…
            </p>
          ) : null}

          {!loading && failed ? (
            <button type="button" className="text-hint text-clay hover:underline" onClick={() => void loadWords()}>
              推荐失败，点击重试
            </button>
          ) : null}

          {!loading && words.length > 0 ? (
            <>
              <div className="flex flex-wrap gap-2">
                {words.map((word) => (
                  <button
                    key={word}
                    type="button"
                    className="btn-ghost max-w-[200px] px-3 py-1.5 text-hint"
                    onClick={() => void handleOpen(word)}
                    title={`在 B 站搜索：${word}`}
                  >
                    <span className="truncate">{word}</span>
                    <span aria-hidden="true">↗</span>
                  </button>
                ))}
              </div>
              <p className="text-hint text-muted">
                {failed
                  ? 'AI 推荐暂时不可用，先用知识点名搜索；点上面的词会用系统默认浏览器打开 B 站。'
                  : '点任意词，会用系统默认浏览器打开 B 站的搜索结果。'}
              </p>
            </>
          ) : null}

          {openError ? (
            <p className="text-hint text-mastery-red" role="alert">
              {openError}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function PrescriptionContent({ data }: { data: KnowledgePrescription }) {
  const diagnosis = data.latestDiagnosis
  const reviewMistakeId = diagnosis?.mistakeId ?? data.symptoms[0]?.mistakeId
  const band = masteryBand(data.mastery)

  return (
    <>
      <div className="border-b border-line px-6 pb-5 pr-24 pt-6">
        <p className="text-hint text-muted">{data.subject} · 知识点处方单</p>
        <h2 id="prescription-title" className="mt-1 text-page font-semibold text-ink">{data.name}</h2>
        <span className="mt-3 inline-flex rounded-full border border-line bg-canvas px-3 py-1.5 text-hint font-medium text-ink">
          掌握度 {data.mastery} · {MASTERY_BAND_LABEL[band]}
        </span>
      </div>

      <div className="space-y-6 px-6 py-5">
        <section aria-labelledby="symptom-heading">
          <div className="flex items-center justify-between gap-3">
            <h3 id="symptom-heading" className="text-body font-semibold text-ink">症状</h3>
            <span className="text-hint text-muted">错题 {data.mistakesCount} 道</span>
          </div>
          {data.symptoms.length > 0 ? (
            <ul className="mt-2 space-y-2">
              {data.symptoms.map((symptom) => (
                <li key={symptom.mistakeId} className="rounded-lg border border-line bg-canvas/70 p-3">
                  <p className="line-clamp-3 whitespace-pre-wrap text-body leading-6 text-ink">{symptom.content}</p>
                  <p className="mt-1.5 text-hint text-muted">{symptom.errorType ?? '未分类'} · {formatDate(symptom.createdAt)}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 rounded-lg border border-dashed border-line p-3 text-hint text-muted">尚未记录错题症状，可以先记一道错题。</p>
          )}
        </section>

        <section aria-labelledby="diagnosis-heading">
          <h3 id="diagnosis-heading" className="text-body font-semibold text-ink">诊断</h3>
          {diagnosis ? (
            <div className="mt-2 rounded-lg border border-line bg-canvas/70 p-3">
              <p className="text-body font-medium text-ink">{diagnosis.causeType || '复习记录'} · 理解度 {diagnosis.understandingScore}/5</p>
              <p className="mt-1 whitespace-pre-wrap text-body leading-6 text-muted">{diagnosis.causeDetail || '本次记录未填写错因说明。'}</p>
            </div>
          ) : (
            <p className="mt-2 rounded-lg border border-dashed border-line p-3 text-hint text-muted">还没有诊断记录。进入讲解与复习后，这里会显示真实诊断。</p>
          )}
        </section>

        <section aria-labelledby="prescription-heading">
          <div className="flex items-center justify-between gap-3">
            <h3 id="prescription-heading" className="text-body font-semibold text-ink">处方</h3>
            <span className="text-hint text-muted">
              {data.nextReviewAt ? `下次复习 ${data.nextReviewAt}` : '尚未安排复习'}
            </span>
          </div>
          <div className="mt-2 space-y-3 rounded-lg border border-primary/20 bg-primary-soft/60 p-3.5">
            <p className="whitespace-pre-wrap text-body leading-6 text-ink">
              {diagnosis?.explanation || '先查看核心要点，再通过一道错题生成针对性的讲解与复习计划。'}
            </p>
            {(diagnosis?.memoryTip || data.memoryHint) ? (
              <p className="border-t border-primary/15 pt-2 text-body text-primary-dark">
                记忆提示：{diagnosis?.memoryTip || data.memoryHint}
              </p>
            ) : null}
            {reviewMistakeId ? (
              <Link to={`/mistakes/${reviewMistakeId}/diagnose`} className="btn-primary mt-1 w-full justify-center">
                {diagnosis ? '继续讲解与复习' : '生成讲解与复习'}
              </Link>
            ) : (
              <Link to="/mistakes/new" className="btn-primary mt-1 w-full justify-center">记录第一道错题</Link>
            )}
            <ExplainLinks name={data.name} subject={data.subject} />
          </div>
        </section>

        <section aria-labelledby="trajectory-heading">
          <h3 id="trajectory-heading" className="text-body font-semibold text-ink">掌握度轨迹</h3>
          <MasteryTrajectory history={data.masteryHistory} />
        </section>
      </div>
    </>
  )
}

export default function PrescriptionPanel({ point, onClose }: PrescriptionPanelProps) {
  const [state, setState] = useState<AsyncState<KnowledgePrescription>>({ status: 'idle' })
  const [attempt, setAttempt] = useState(0)
  const pointId = point?.id
  const open = point !== null

  useEffect(() => {
    if (pointId === undefined) {
      setState({ status: 'idle' })
      return
    }
    let alive = true
    setState({ status: 'loading' })
    fetchKnowledgePrescription(pointId)
      .then((data) => {
        if (alive) setState({ status: 'success', data })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setState({ status: 'error', message: error instanceof Error ? error.message : '处方单读取失败' })
      })
    return () => {
      alive = false
    }
  }, [pointId, attempt])

  useEffect(() => {
    if (!open) return
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleEscape)
    return () => window.removeEventListener('keydown', handleEscape)
  }, [onClose, open])

  const retry = useCallback(() => setAttempt((value) => value + 1), [])

  return (
    <>
      {open ? <button type="button" aria-label="关闭处方单" className="prescription-backdrop" onClick={onClose} /> : null}
      <aside
        className={`prescription-panel ${open ? 'is-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-hidden={!open}
        aria-labelledby="prescription-title"
      >
        {point ? (
          <div className="relative h-full overflow-y-auto">
            <button type="button" autoFocus className="btn-ghost absolute right-4 top-4 z-10 px-3 py-1.5" onClick={onClose} aria-label="关闭处方单">
              关闭
            </button>
            {state.status === 'loading' || state.status === 'idle' ? (
              <div className="space-y-4 px-6 py-8" role="status" aria-live="polite">
                <div className="h-5 w-2/5 animate-pulse rounded bg-line" />
                <div className="h-8 w-4/5 animate-pulse rounded bg-line" />
                <div className="h-24 animate-pulse rounded-card bg-canvas" />
                <div className="h-24 animate-pulse rounded-card bg-canvas" />
                <p className="text-hint text-muted">正在读取症状、诊断与掌握度轨迹…</p>
              </div>
            ) : null}
            {state.status === 'error' ? (
              <div className="px-6 py-10" role="alert">
                <h2 id="prescription-title" className="text-subtitle font-semibold text-ink">处方单读取失败</h2>
                <p className="mt-3 text-body text-muted">{state.message}</p>
                <button type="button" className="btn-primary mt-5" onClick={retry}>重试读取</button>
              </div>
            ) : null}
            {state.status === 'success' ? <PrescriptionContent data={state.data} /> : null}
          </div>
        ) : null}
      </aside>
    </>
  )
}
