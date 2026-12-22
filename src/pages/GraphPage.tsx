import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import KnowledgeForest from '../components/graph/KnowledgeForest'
import PrescriptionPanel from '../components/graph/PrescriptionPanel'
import AccountStatus from '../components/layout/AccountStatus'
import { useKnowledgePoints } from '../features/graph/useKnowledgePoints'
import { useDbHealth } from '../features/system/useDbHealth'
import { openAuthDialog, useAuthState } from '../lib/auth'
import { MASTERY_BAND_HEX, MASTERY_BAND_LABEL, MASTERY_THRESHOLDS, MAX_KNOWLEDGE_POINTS, masteryBand } from '../lib/constants'
import type { MasteryBand } from '../lib/constants'
import type { AsyncState, DbState, KnowledgePointNode } from '../lib/types'

const REDUCE_MOTION_KEY = 'zhimai:reduce-motion'
const LEGEND_BANDS: MasteryBand[] = ['weak', 'fair', 'solid']

function readMotionPreference(): boolean {
  try {
    return window.localStorage.getItem(REDUCE_MOTION_KEY) === 'true'
  } catch {
    return false
  }
}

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

function Legend() {
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-hint text-muted" aria-label="叶片掌握度图例">
      <span className="font-medium text-ink">叶片颜色 + 数字 = 掌握度</span>
      {LEGEND_BANDS.map((band) => (
        <span key={band} className="inline-flex items-center gap-1.5">
          <i className="h-3 w-4 -rotate-12 rounded-[70%_30%_70%_30%]" style={{ backgroundColor: MASTERY_BAND_HEX[band] }} />
          {MASTERY_BAND_LABEL[band]}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <i className="h-4 w-5 rounded-[50%] border border-dashed border-mastery-red" />
        虚线光环 = 需要优先复习
      </span>
      <span className="inline-flex items-center gap-1.5">
        <i className="h-0 w-5 border-t border-forest" />
        实线 = 前置关系
      </span>
      <span className="inline-flex items-center gap-1.5">
        <i className="h-0 w-5 border-t border-dashed border-moss" />
        虚线 = 已确认关联
      </span>
    </div>
  )
}

function DbStatus({ state, showKnowledgeCount }: { state: DbState; showKnowledgeCount: boolean }) {
  if (state.status === 'checking') return <span className="text-hint text-muted">正在检查本地数据库…</span>
  if (state.status === 'ready') {
    return (
      <span className="inline-flex items-center gap-2 text-hint text-muted" title={state.health.path}>
        <i className="h-2 w-2 rounded-full bg-mastery-green" />
        本地数据库已连接 · {state.health.tables.length} 张表
        {showKnowledgeCount ? ` · 知识点 ${state.health.knowledgeCount} 个` : ''}
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-2 text-hint text-accent" title={state.message}>
      <i className="h-2 w-2 rounded-full bg-accent" />
      {state.message}
    </span>
  )
}

/** 统计卡图标 = 树上知识点的那朵奶白小花，花芯用各卡语义色区分，和知识森林同一套视觉语言。 */
function StatsBloom({ gradientId }: { gradientId: string }) {
  return (
    <svg viewBox="0 0 48 52" className="h-9 w-9" fill="none" aria-hidden="true">
      <defs>
        <radialGradient id={gradientId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="currentColor" stopOpacity="0.5" />
          <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* 柔和光晕，用各卡的语义色 */}
      <circle cx="24" cy="26" r="22" fill={`url(#${gradientId})`} />
      {/* 五瓣奶白小花 */}
      <g fill="#FFFDF5" fillOpacity="0.97">
        <circle cx="24" cy="14" r="7.2" />
        <circle cx="34.4" cy="21.8" r="7.2" />
        <circle cx="30.5" cy="33.8" r="7.2" />
        <circle cx="17.5" cy="33.8" r="7.2" />
        <circle cx="13.6" cy="21.8" r="7.2" />
      </g>
      {/* 花芯用各卡语义色（绿 / 陶土红 / 琥珀黄），外圈同色淡晕让区分更清晰 */}
      <circle cx="24" cy="26" r="9" fill="currentColor" fillOpacity="0.22" />
      <circle cx="24" cy="26" r="6.4" fill="currentColor" />
      <circle cx="21.8" cy="23.8" r="2" fill="#FFFFFF" fillOpacity="0.92" />
    </svg>
  )
}

interface StatsCard {
  label: string
  value: number | null
  note: string
  tone: string
  badge: string
  gradientId: string
  /** 有去处时整张卡变成链接，点击直接进对应汇总页 */
  to?: string
  hint?: string
}

function StatsCards({ state }: { state: AsyncState<KnowledgePointNode[]> }) {
  const points = state.status === 'success' ? state.data : []
  const today = new Date()
  const todayText = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  const dueCount = points.filter((point) => point.nextReviewAt !== null && point.nextReviewAt.slice(0, 10) <= todayText).length
  const weakCount = points.filter((point) => masteryBand(point.mastery) === 'weak').length
  const ready = state.status === 'success'
  const cards: StatsCard[] = [
    { label: '知识点总数', value: ready ? points.length : null, note: `上限 ${MAX_KNOWLEDGE_POINTS} 个`, tone: 'text-forest', badge: 'bg-mist/80', gradientId: 'stats-total-leaf' },
    { label: '薄弱点数', value: ready ? weakCount : null, note: `掌握度低于 ${MASTERY_THRESHOLDS.weak}`, tone: 'text-clay', badge: 'bg-clay/10', gradientId: 'stats-weak-leaf' },
    { label: '待复习数', value: ready ? dueCount : null, note: '今天及以前到期', tone: 'text-amber-soft', badge: 'bg-amber-soft/10', gradientId: 'stats-due-leaf', to: '/review', hint: '去复习 →' },
  ]

  return (
    <section className="grid gap-3 sm:grid-cols-3" aria-label="知识点统计" aria-busy={state.status === 'loading'}>
      {cards.map((card) => {
        const body = (
          <>
            <div className="min-w-0">
              <h2 className="text-body font-medium text-muted">{card.label}</h2>
              <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-hint text-muted">
                {card.note}
                {card.hint ? <span className="text-amber-soft">{card.hint}</span> : null}
              </p>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <span className={`stats-leaf-badge ${card.tone} ${card.badge}`}>
                <StatsBloom gradientId={card.gradientId} />
              </span>
              <p className={`text-[32px] font-semibold leading-none tracking-tight ${card.tone}`} aria-label={card.value === null ? `${card.label}暂不可用` : `${card.label}${card.value}`}>
                {card.value ?? '—'}
              </p>
            </div>
          </>
        )

        return (
          <article key={card.label} className="card-surface stats-card">
            {card.to ? (
              <Link
                to={card.to}
                className="flex h-full items-center justify-between gap-3 px-5 py-4"
                title="打开今日复习"
              >
                {body}
              </Link>
            ) : (
              <div className="flex h-full items-center justify-between gap-3 px-5 py-4">{body}</div>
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
          <p className="mt-2 max-w-[460px] text-body text-muted">
            {isGuest
              ? '游客可以自由逛逛界面；这里不展示 demo 或其他账号的数据。登录后，你的知识图谱与待复习内容才会出现在这里。'
              : '拍下第一页笔记，知识点会长成叶片；做题出错后把错题挂上来，叶片会随真实掌握度变化。'}
          </p>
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
          <p className="mt-0.5 text-hint text-muted">一棵树是一门学科，点击叶片查看处方；三棵树同屏，更多学科可横向查看。</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-hint text-muted" role="status">{state.data.length} / {MAX_KNOWLEDGE_POINTS} 个知识点已载入</span>
          <Link to="/notes/import" className="btn-ghost">继续导入</Link>
        </div>
      </div>
      <div className="forest-stage min-h-[510px]">
        <div className="forest-motes" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((mote) => <i key={mote} className={`forest-mote forest-mote-${mote}`} />)}
        </div>
        <KnowledgeForest points={state.data} selectedId={selectedId} onSelect={onSelect} />
      </div>
      <div className="border-t border-moss/20 bg-paper/55 px-5 py-3">
        <Legend />
      </div>
    </section>
  )
}

export default function GraphPage() {
  const dbState = useDbHealth()
  const { state: fetchedState, reload } = useKnowledgePoints()
  const { user, ready } = useAuthState()
  const [selectedPoint, setSelectedPoint] = useState<KnowledgePointNode | null>(null)
  const [reducedMotion, setReducedMotion] = useState(readMotionPreference)
  const isGuest = ready && user === null
  const state: AsyncState<KnowledgePointNode[]> = !ready
    ? { status: 'loading' }
    : isGuest
      ? { status: 'success', data: [] }
      : fetchedState
  const closePrescription = useCallback(() => setSelectedPoint(null), [])

  useEffect(() => {
    if (!user) setSelectedPoint(null)
  }, [user])

  const toggleMotion = () => {
    setReducedMotion((previous) => {
      const next = !previous
      try {
        window.localStorage.setItem(REDUCE_MOTION_KEY, String(next))
      } catch {
        // 存储不可用时，开关仍在当前页面生效。
      }
      return next
    })
  }

  return (
    <div className={`page-scene page-scene-graph min-h-full ${reducedMotion ? 'motion-reduced' : ''}`}>
      <header className="border-b border-moss/20 bg-paper/70">
        <div className="mx-auto flex w-full max-w-[1240px] flex-wrap items-center justify-between gap-4 px-6 py-5 lg:px-10">
          <div className="flex items-center gap-3">
            <LogoMark />
            <div>
              <p className="text-subtitle font-semibold tracking-tight">知脉 · 知识森林</p>
              <p className="text-hint text-muted">让每一门学科长成一棵树，让薄弱点清晰可见</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link to="/cards" className="btn-ghost">知识卡</Link>
            <Link to="/notes/import" className="btn-primary">导入笔记</Link>
            <Link to="/mistakes/new" className="btn-ghost">记录错题</Link>
            <Link to="/settings" className="btn-ghost">设置</Link>
            <AccountStatus />
            <button type="button" className="btn-ghost" aria-pressed={reducedMotion} onClick={toggleMotion}>
              {reducedMotion ? '已减少动效' : '减少动效'}
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1240px] flex-col gap-4 px-6 py-6 lg:px-10">
        <StatsCards state={state} />
        <GraphPanel state={state} selectedId={selectedPoint?.id ?? null} onSelect={setSelectedPoint} onRetry={reload} isGuest={isGuest} />
        <footer className="flex flex-wrap items-center justify-between gap-3 px-1">
          <p className="text-hint text-muted">叶片和连线均来自本地真实数据，不会自动补齐学科或关联。</p>
          <DbStatus state={dbState} showKnowledgeCount={user !== null} />
        </footer>
      </main>

      <PrescriptionPanel point={user ? selectedPoint : null} onClose={closePrescription} />
    </div>
  )
}
