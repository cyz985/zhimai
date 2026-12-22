import { Link } from 'react-router-dom'
import PageShell from '../components/layout/PageShell'
import { useKnowledgeCards } from '../features/graph/useKnowledgeCards'
import { openAuthDialog, useAuthState } from '../lib/auth'
import { MASTERY_THRESHOLDS, MAX_KNOWLEDGE_POINTS } from '../lib/constants'
import type { AsyncState, KnowledgeCard } from '../lib/types'

type MasteryTone = 'weak' | 'half' | 'solid'

/** 掌握度 → 文案与配色：阈值只取自 lib/constants.ts */
function masteryTone(mastery: number): MasteryTone {
  if (mastery < MASTERY_THRESHOLDS.weak) return 'weak'
  if (mastery < MASTERY_THRESHOLDS.solid) return 'half'
  return 'solid'
}

const TONE_STYLE: Record<MasteryTone, { label: string; className: string }> = {
  weak: { label: '薄弱', className: 'border-mastery-red/25 bg-mastery-red/10 text-mastery-red' },
  half: { label: '半懂', className: 'border-mastery-yellow/25 bg-mastery-yellow/10 text-mastery-yellow' },
  solid: { label: '已掌握', className: 'border-mastery-green/25 bg-mastery-green/10 text-mastery-green' },
}

/** 单张知识卡：只接收 props，不发请求，列表数据由页面统一取 */
function KnowledgeCardItem({ card }: { card: KnowledgeCard }) {
  const tone = TONE_STYLE[masteryTone(card.mastery)]

  return (
    <article className="card-surface flex flex-col p-5">
      <header className="flex items-start justify-between gap-3">
        <h2 className="text-subtitle font-semibold text-ink">{card.name}</h2>
        <span className={`shrink-0 rounded-full border px-2.5 py-1 text-hint ${tone.className}`}>
          {tone.label} · {card.mastery}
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
    </article>
  )
}

export default function CardListPage() {
  const { state: fetchedState, reload } = useKnowledgeCards()
  const { user, ready } = useAuthState()
  const isGuest = ready && user === null
  const state: AsyncState<KnowledgeCard[]> = !ready
    ? { status: 'loading' }
    : isGuest
      ? { status: 'success', data: [] }
      : fetchedState

  return (
    <PageShell
      title="知识卡"
      description="每张卡都是一页笔记沉淀下来的知识点：核心要点、记忆提示与自测题都在这里。"
      backTo={{ to: '/', label: '返回知识图谱' }}
      scene="none"
      actions={
        <>
          {state.status === 'success' ? (
            <span className="text-hint text-muted">
              {state.data.length} / {MAX_KNOWLEDGE_POINTS} 张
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
          <p className="mt-3 text-hint text-muted">正在读取本地知识卡…</p>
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
          <p className="max-w-[420px] text-body text-muted">
            {isGuest
              ? '游客可以浏览界面，但知识卡只归属于登录账号；这里不会展示 demo 或其他账号的数据。'
              : '还没有知识卡，先导入一段笔记试试。拍照识别或直接粘贴文字，AI 会整理成可编辑的卡片。'}
          </p>
          {isGuest ? (
            <button type="button" className="btn-primary" onClick={() => openAuthDialog()}>登录/注册</button>
          ) : (
            <Link to="/notes/import" className="btn-primary">去导入笔记</Link>
          )}
        </div>
      ) : null}

      {state.status === 'success' && state.data.length > 0 ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {state.data.map((card) => (
            <KnowledgeCardItem key={card.id} card={card} />
          ))}
        </div>
      ) : null}
    </PageShell>
  )
}
