import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import PageShell from '../components/layout/PageShell'
import { useKnowledgeCards } from '../features/graph/useKnowledgeCards'
import { openAuthDialog, useAuthState } from '../lib/auth'
import { MASTERY_BAND_HEX, MASTERY_BAND_LABEL, isUnassessed, masteryBand } from '../lib/constants'
import { deleteKnowledgePoint } from '../lib/knowledge'
import type { AsyncState, KnowledgeCard } from '../lib/types'

/** 单张知识卡：只接收 props，不发请求，列表数据由页面统一取 */
function KnowledgeCardItem({
  card,
  highlighted,
  onDeleted,
}: {
  card: KnowledgeCard
  highlighted: boolean
  onDeleted: () => void
}) {
  const band = masteryBand(card.mastery)
  const unassessed = isUnassessed(card.mastery)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  /** 两段式删除：第一次点变成「确认删除」，再点一次才真正删 */
  const handleDelete = () => {
    if (deleting) return
    if (!confirming) {
      setConfirming(true)
      setError(null)
      return
    }
    setDeleting(true)
    deleteKnowledgePoint(card.id)
      .then((outcome) => {
        outcome.deletedMistakeIds.forEach((id) => {
          try {
            window.localStorage.removeItem(`zhimai.review-records:${id}`)
          } catch {
            // 本地复习记录清不掉不影响删除结果
          }
        })
        onDeleted()
      })
      .catch((failure: unknown) => {
        setError(failure instanceof Error ? failure.message : '删除失败')
      })
      .finally(() => setDeleting(false))
  }

  return (
    <article id={`card-${card.id}`} className={`card-surface flex flex-col p-5${highlighted ? ' is-focused' : ''}`}>
      <header className="flex items-start justify-between gap-3">
        <h2 className="text-subtitle font-semibold text-ink">{card.name}</h2>
        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-canvas/60 px-2.5 py-1 text-hint text-ink">
          <i
            className="h-3 w-4 -rotate-12 rounded-[70%_30%_70%_30%]"
            style={{ backgroundColor: unassessed ? '#F4D98A' : MASTERY_BAND_HEX[band] }}
          />
          {unassessed ? (
            <span>未测评</span>
          ) : (
            <>
              <span>{MASTERY_BAND_LABEL[band]}</span>
              <span className="font-semibold">{card.mastery}</span>
            </>
          )}
        </span>
      </header>
      <p className="mt-1 text-hint text-muted">来源：{card.source}</p>

      <div className="mt-3">
        <p className="text-hint text-muted">核心要点</p>
        <ul className="mt-1.5 space-y-1.5 text-body leading-7 text-ink">
          {card.keyPoints.map((point) => (
            <li key={`${card.id}-point-${point}`} className="flex gap-2">
              <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary/50" />
              <span>{point}</span>
            </li>
          ))}
        </ul>
      </div>

      {card.memoryHint ? (
        <div className="mt-3 rounded-lg border border-line bg-primary-soft px-3 py-2">
          <p className="text-hint text-primary-dark">记忆提示</p>
          <p className="mt-0.5 text-body text-primary-dark">{card.memoryHint}</p>
        </div>
      ) : null}

      {card.quiz.length > 0 ? (
        <div className="mt-3">
          <p className="text-hint text-muted">自测题</p>
          <ul className="mt-1.5 space-y-2">
            {card.quiz.map((item) => (
              <li
                key={`${card.id}-quiz-${item.q}`}
                className="rounded-lg border border-line bg-canvas/50 px-3 py-2"
              >
                <p className="text-body text-ink">{item.q}</p>
                <details className="mt-1">
                  <summary className="cursor-pointer text-hint text-primary">看答案</summary>
                  <p className="mt-1 text-body text-muted">{item.a}</p>
                </details>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {card.sourceQuote ? (
        <p className="mt-3 border-t border-line pt-2 text-hint text-muted">笔记原句：{card.sourceQuote}</p>
      ) : null}

      <div className="mt-4 flex items-center justify-end gap-3 border-t border-line pt-3">
        <button
          type="button"
          className="text-hint text-mastery-red hover:underline disabled:opacity-50"
          onClick={handleDelete}
          disabled={deleting}
        >
          {deleting ? '删除中…' : confirming ? '确认删除' : '删除'}
        </button>
      </div>
      {error ? <p className="mt-1 text-hint text-mastery-red">删除失败：{error}</p> : null}
    </article>
  )
}

export default function CardListPage() {
  const { state: fetchedState, reload } = useKnowledgeCards()
  const { user, ready } = useAuthState()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [focusedId, setFocusedId] = useState<number | null>(null)
  /** 已定位过的错题卡：跳学科页后 effect 会重跑，靠它避免反复滚动 */
  const locatedId = useRef<string | null>(null)
  const isGuest = ready && user === null
  const state: AsyncState<KnowledgeCard[]> = !ready
    ? { status: 'loading' }
    : isGuest
      ? { status: 'success', data: [] }
      : fetchedState
  const cards = state.status === 'success' ? state.data : null
  const subjectParam = searchParams.get('subject')
  const pointParam = searchParams.get('point')

  // 学科分组：空学科归到「未分类」，分组顺序跟随卡片列表（id DESC）
  const groups = new Map<string, KnowledgeCard[]>()
  for (const card of cards ?? []) {
    const subject = card.subject.trim() || '未分类'
    const bucket = groups.get(subject)
    if (bucket) bucket.push(card)
    else groups.set(subject, [card])
  }
  const subjects = [...groups.entries()]
  const currentCards = subjectParam === null ? [] : groups.get(subjectParam) ?? []

  // 从养护单跳过来：先切到目标卡片所在学科，等页面渲染完再滚动并短暂高亮
  useEffect(() => {
    if (!pointParam || !cards) return
    const target = cards.find((card) => String(card.id) === pointParam)
    if (!target) return
    const targetSubject = target.subject.trim() || '未分类'
    if (subjectParam !== targetSubject) {
      setSearchParams({ subject: targetSubject, point: String(target.id) })
      return
    }
    if (locatedId.current === pointParam) return
    locatedId.current = pointParam
    document.getElementById(`card-${target.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setFocusedId(target.id)
    const timer = window.setTimeout(() => setFocusedId(null), 2000)
    return () => window.clearTimeout(timer)
  }, [pointParam, subjectParam, cards, setSearchParams])

  return (
    <PageShell
      title="知识卡"
      showAccount={false}
      backTo={{ to: '/', label: '返回知识森林' }}
      scene="graph"
      actions={
        <>
          {state.status === 'success' ? (
            <span className="text-hint text-muted">
              {state.data.length} 张
            </span>
          ) : null}
          <Link to="/notes/import" className="btn-primary">
            导入笔记
          </Link>
        </>
      }
    >
      {state.status === 'loading' || state.status === 'idle' ? (
        <div className="card-surface p-6" role="status" aria-live="polite">
          <div className="space-y-3">
            <div className="h-4 w-1/4 animate-pulse rounded bg-line" />
            <div className="h-4 w-3/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-line" />
          </div>
          <p className="mt-3 text-hint text-muted">正在读取…</p>
        </div>
      ) : null}

      {state.status === 'error' ? (
        <div className="card-surface flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <p className="text-subtitle font-semibold text-ink">知识卡读取失败</p>
          <p className="max-w-[460px] text-body text-muted">{state.message}</p>
          <button type="button" className="btn-ghost" onClick={reload}>
            重试
          </button>
        </div>
      ) : null}

      {state.status === 'success' && state.data.length === 0 ? (
        <div className="card-surface flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <svg width="120" height="96" viewBox="0 0 120 96" fill="none" aria-hidden="true">
            <rect x="20" y="16" width="58" height="68" rx="6" fill="#FFFFFF" stroke="#E3E1DB" strokeWidth="1.5" />
            <rect x="34" y="26" width="48" height="58" rx="6" fill="#FFFFFF" stroke="#DCD9D1" strokeWidth="1.5" />
            <path d="M44 42h28M44 52h28M44 62h18" stroke="#E3E1DB" strokeWidth="1.5" strokeLinecap="round" />
            <circle cx="92" cy="76" r="9" fill="#E7EFEC" stroke="#2F6A5E" strokeWidth="1.4" />
            <path d="M88 76h8M92 72v8" stroke="#2F6A5E" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
          <h2 className="text-subtitle font-semibold text-ink">{isGuest ? '登录后查看你的知识点' : '还没有知识卡'}</h2>
          {isGuest ? (
            <button type="button" className="btn-primary" onClick={() => openAuthDialog()}>登录/注册</button>
          ) : (
            <Link to="/notes/import" className="btn-primary">去导入笔记</Link>
          )}
        </div>
      ) : null}

      {state.status === 'success' && state.data.length > 0 && subjectParam === null ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {subjects.map(([subject, items]) => (
            <button
              key={subject}
              type="button"
              className="card-surface flex items-center justify-between gap-3 p-5 text-left transition-transform hover:-translate-y-0.5"
              onClick={() => navigate(`/cards?subject=${encodeURIComponent(subject)}`)}
            >
              <span className="text-subtitle font-semibold text-ink">{subject}</span>
              <span className="text-hint text-muted">{items.length} 张</span>
            </button>
          ))}
        </div>
      ) : null}

      {state.status === 'success' && subjectParam !== null ? (
        <div>
          <button type="button" className="btn-ghost" onClick={() => navigate('/cards')}>
            返回学科卡片
          </button>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            {currentCards.map((card) => (
              <KnowledgeCardItem
                key={card.id}
                card={card}
                highlighted={focusedId === card.id}
                onDeleted={() => {
                  if (currentCards.length <= 1) navigate('/cards')
                  else reload()
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
    </PageShell>
  )
}
