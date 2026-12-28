import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import KnowledgeForest from '../components/graph/KnowledgeForest'
import PrescriptionPanel from '../components/graph/PrescriptionPanel'
import { useKnowledgePoints } from '../features/graph/useKnowledgePoints'
import { openAuthDialog, useAuthState } from '../lib/auth'
import { isUnassessed, masteryBand } from '../lib/constants'
import type { AsyncState, KnowledgePointNode } from '../lib/types'

function LogoMark() {
  return (
    <span className="block h-[38px] w-[38px] shrink-0 overflow-hidden rounded-xl border border-moss/20 bg-paper shadow-sm">
      <img src="/assets/brand-leaf-256.png" alt="" className="h-full w-full object-cover" />
    </span>
  )
}

function EmptyForest() {
  return (
    <svg width="260" height="180" viewBox="0 0 260 180" fill="none" aria-hidden="true">
      <path d="M38 151Q130 137 222 151" stroke="#C7CEBC" strokeWidth="2" strokeLinecap="round" />
      <path d="M127 143c4-31-3-56 4-86" stroke="#A68B68" strokeWidth="9" strokeLinecap="round" />
      <path d="M130 111 99 83M130 91l28-26M130 70l-15-22" stroke="#A68B68" strokeWidth="4" strokeLinecap="round" />
      <ellipse cx="96" cy="79" rx="23" ry="13" transform="rotate(35 96 79)" fill="#DDE6D2" />
      <ellipse cx="160" cy="61" rx="23" ry="13" transform="rotate(-35 160 61)" fill="#E8DFC0" />
      <ellipse cx="113" cy="43" rx="21" ry="12" transform="rotate(55 113 43)" fill="#E8CFC5" />
      <path d="M61 148q4-13 8 0M186 146q4-15 8 0" stroke="#9EAE8E" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

interface StatsCard {
  label: string
  value: number | null
  tone: string
  /** 有去处时整张卡变成链接，点击直接进对应汇总页 */
  to?: string
}

function StatsCards({ state }: { state: AsyncState<KnowledgePointNode[]> }) {
  const points = state.status === 'success' ? state.data : []
  const ready = state.status === 'success'
  // 未测评还没有分数，先算进基础；达到掌握档的同样归基础
  const basicCount = points.filter(
    (point) => isUnassessed(point.mastery) || masteryBand(point.mastery) === 'solid',
  ).length
  const weakCount = points.filter(
    (point) => !isUnassessed(point.mastery) && masteryBand(point.mastery) !== 'solid',
  ).length
  const planCount = points.filter((point) => point.nextReviewAt !== null).length
  const cards: StatsCard[] = [
    { label: '基础知识点', value: ready ? basicCount : null, tone: 'text-forest', to: '/points/basic' },
    { label: '薄弱知识点', value: ready ? weakCount : null, tone: 'text-clay', to: '/points/weak' },
    { label: '待复习知识点', value: ready ? planCount : null, tone: 'text-amber-soft', to: '/review' },
  ]

  return (
    <section className="grid gap-3 max-md:grid-cols-3 max-md:gap-2 sm:grid-cols-3" aria-label="知识点统计" aria-busy={state.status === 'loading'}>
      {cards.map((card) => {
        const body = (
          <>
            <h2 className="text-body font-medium text-muted max-md:whitespace-nowrap max-md:text-hint">{card.label}</h2>
            <p
              className={`text-[32px] font-semibold leading-none tracking-tight max-md:text-[24px] ${card.tone}`}
              aria-label={card.value === null ? `${card.label}暂不可用` : `${card.label}${card.value}`}
            >
              {card.value ?? '—'}
            </p>
          </>
        )

        return (
          <article key={card.label} className="card-surface stats-card">
            {card.to ? (
              <Link to={card.to} className="flex h-full items-center justify-between gap-3 px-5 py-4 max-md:flex-col max-md:items-start max-md:justify-center max-md:gap-1.5 max-md:px-3 max-md:py-3">
                {body}
              </Link>
            ) : (
              <div className="flex h-full items-center justify-between gap-3 px-5 py-4 max-md:flex-col max-md:items-start max-md:justify-center max-md:gap-1.5 max-md:px-3 max-md:py-3">{body}</div>
            )}
          </article>
        )
      })}
    </section>
  )
}

interface GraphPanelProps {
  state: AsyncState<KnowledgePointNode[]>
  selectedId: number | null
  onSelect: (point: KnowledgePointNode) => void
  onRetry: () => void
  isGuest: boolean
}

function GraphPanel({ state, selectedId, onSelect, onRetry, isGuest }: GraphPanelProps) {
  if (state.status === 'loading' || state.status === 'idle') {
    return (
      <section className="card-surface flex min-h-[510px] items-center justify-center">
        <div className="w-64 space-y-3" role="status" aria-live="polite">
          <div className="h-4 w-3/5 animate-pulse rounded bg-line" />
          <div className="h-4 w-4/5 animate-pulse rounded bg-line" />
          <div className="h-4 w-2/5 animate-pulse rounded bg-line" />
          <p className="pt-2 text-center text-hint text-muted">正在唤醒知识森林…</p>
        </div>
      </section>
    )
  }

  if (state.status === 'error') {
    return (
      <section className="card-surface flex min-h-[510px] flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-subtitle font-semibold text-ink">知识森林读取失败</p>
        <p className="max-w-[460px] text-body text-muted">{state.message}</p>
        <button type="button" className="btn-primary" onClick={onRetry}>重试读取</button>
      </section>
    )
  }

  if (state.data.length === 0) {
    return (
      <section className="forest-stage flex min-h-[510px] items-center justify-center px-6">
        <div className="relative z-[1] flex flex-col items-center text-center">
          <EmptyForest />
          <h2 className="mt-5 text-subtitle font-semibold">{isGuest ? '登录后查看你的知识点' : '知识森林还在等待第一颗种子'}</h2>
          {isGuest ? (
            <p className="mt-2 max-w-[460px] text-body text-muted">
              游客可以自由逛逛界面；这里不展示 demo 或其他账号的数据。登录后，你的知识图谱与待复习内容才会出现在这里。
            </p>
          ) : null}
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            {isGuest ? (
              <button type="button" className="btn-primary" onClick={() => openAuthDialog()}>登录/注册</button>
            ) : (
              <>
                <Link to="/notes/import" className="btn-primary">从一页笔记开始</Link>
                <Link to="/mistakes/new" className="btn-ghost">先记一道错题</Link>
              </>
            )}
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="card-surface overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-moss/20 bg-paper/55 px-5 py-3.5">
        <div>
          <h2 className="text-subtitle font-semibold">知识森林</h2>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-hint text-muted" role="status">已导入 {state.data.length} 个知识点</span>
          <Link to="/notes/import" className="btn-ghost">继续导入</Link>
        </div>
      </div>
      <div className="forest-stage min-h-[510px]">
        <div className="forest-motes" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((mote) => <i key={mote} className={`forest-mote forest-mote-${mote}`} />)}
        </div>
        <KnowledgeForest points={state.data} selectedId={selectedId} onSelect={onSelect} />
      </div>
    </section>
  )
}

export default function GraphPage() {
  const { state: fetchedState, reload } = useKnowledgePoints()
  const { user, ready } = useAuthState()
  const [selectedPoint, setSelectedPoint] = useState<KnowledgePointNode | null>(null)
  const isGuest = ready && user === null
  const state: AsyncState<KnowledgePointNode[]> = !ready
    ? { status: 'loading' }
    : isGuest
      ? { status: 'success', data: [] }
      : fetchedState
  const closePrescription = useCallback(() => setSelectedPoint(null), [])
  const points = state.status === 'success' ? state.data : []

  useEffect(() => {
    if (!user) setSelectedPoint(null)
  }, [user])

  return (
    <div className="page-scene page-scene-graph min-h-full">
      <header className="border-b border-moss/20 bg-paper/70">
        <div className="mx-auto flex w-full max-w-[1240px] flex-wrap items-center justify-between gap-4 px-6 py-5 max-md:px-4 max-md:py-3 lg:px-10">
          <div className="flex items-center gap-3">
            <LogoMark />
            <p className="text-subtitle font-semibold tracking-tight">知脉 · 知识森林</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/notes/import" className="btn-primary">笔记导入</Link>
            <Link to="/cards" className="btn-ghost">知识卡</Link>
            <Link to="/mistakes/new" className="btn-ghost">错题本</Link>
            <Link to="/settings" className="btn-ghost">设置</Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1240px] flex-col gap-4 px-6 py-6 max-md:px-4 max-md:pt-4 lg:px-10">
        <StatsCards state={state} />
        <GraphPanel state={state} selectedId={selectedPoint?.id ?? null} onSelect={setSelectedPoint} onRetry={reload} isGuest={isGuest} />
      </main>

      <PrescriptionPanel point={user ? selectedPoint : null} points={points} onClose={closePrescription} />
    </div>
  )
}
