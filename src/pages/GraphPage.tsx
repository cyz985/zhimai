import { Link } from 'react-router-dom'
import { useKnowledgePoints } from '../features/graph/useKnowledgePoints'
import { useDbHealth } from '../features/system/useDbHealth'
import { MASTERY_BAND_HEX, MAX_KNOWLEDGE_POINTS, masteryBand } from '../lib/constants'
import type { DbState, KnowledgePointNode } from '../lib/types'

const VIEW_WIDTH = 840
const VIEW_HEIGHT = 440
/** 节点最多 30 个，超过 10 个字的名字在图里会互相压住，先截断 */
const MAX_LABEL_CHARS = 10

function LogoMark() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <rect width="34" height="34" rx="10" fill="#2F6A5E" />
      <circle cx="12" cy="13" r="3" fill="#F7F6F3" />
      <circle cx="23" cy="11" r="2.2" fill="#BFD8D1" />
      <circle cx="17" cy="23" r="3.6" fill="#F7F6F3" />
      <path d="M13.6 15.4 16.2 20M21.2 12.4 18.4 20.6" stroke="#F7F6F3" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}

function EmptyGraph() {
  return (
    <svg width="248" height="170" viewBox="0 0 248 170" fill="none" aria-hidden="true">
      <path d="M82 58 150 44M74 70 104 116M160 54 138 112" stroke="#DCD9D1" strokeWidth="1.5" strokeDasharray="4 5" />
      <circle cx="74" cy="54" r="15" fill="#FFFFFF" stroke="#E3E1DB" />
      <circle cx="74" cy="54" r="4" fill="#C99A3E" />
      <circle cx="160" cy="42" r="11" fill="#FFFFFF" stroke="#E3E1DB" />
      <circle cx="160" cy="42" r="3" fill="#C0503F" />
      <circle cx="112" cy="126" r="19" fill="#FFFFFF" stroke="#E3E1DB" />
      <circle cx="112" cy="126" r="5" fill="#4C8C5A" />
      <circle cx="196" cy="112" r="6" fill="#FFFFFF" stroke="#E3E1DB" />
    </svg>
  )
}

function Legend() {
  const items = [
    { color: 'bg-mastery-red', label: '薄弱' },
    { color: 'bg-mastery-yellow', label: '半懂' },
    { color: 'bg-mastery-green', label: '掌握' },
  ]

  return (
    <div className="flex flex-wrap items-center gap-5 text-hint text-muted">
      <span className="text-ink">节点颜色 = 掌握度</span>
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5">
          <i className={`h-2.5 w-2.5 rounded-full ${item.color}`} />
          {item.label}
        </span>
      ))}
      <span className="inline-flex items-center gap-1.5">
        <i className="h-3.5 w-3.5 rounded-full border border-line" />
        节点大小 = 错题数
      </span>
    </div>
  )
}

function DbStatus({ state }: { state: DbState }) {
  if (state.status === 'checking') {
    return <span className="text-hint text-muted">正在检查本地数据库…</span>
  }

  if (state.status === 'ready') {
    return (
      <span className="inline-flex items-center gap-2 text-hint text-muted" title={state.health.path}>
        <i className="h-2 w-2 rounded-full bg-mastery-green" />
        本地数据库已连接 · zhimai.db · {state.health.tables.length} 张表 · 知识点 {state.health.knowledgeCount} 个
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

/** 掌握度 → 颜色：档位与色值只在 lib/constants.ts 定义 */
function masteryColor(mastery: number): string {
  return MASTERY_BAND_HEX[masteryBand(mastery)]
}

function shortenName(name: string): string {
  return name.length > MAX_LABEL_CHARS ? `${name.slice(0, MAX_LABEL_CHARS)}…` : name
}

interface PlacedNode {
  node: KnowledgePointNode
  x: number
  y: number
  radius: number
}

/**
 * 环形布局：知识点数量有 30 个上限，环形排布足够稳，
 * 也不引入力导向库（项目不允许新增动画/图形依赖）。
 */
function placeNodes(points: KnowledgePointNode[]): PlacedNode[] {
  const total = points.length
  const centerX = VIEW_WIDTH / 2
  const centerY = VIEW_HEIGHT / 2
  const ringRadius = Math.min(300, 96 + total * 9)
  const step = total > 0 ? (Math.PI * 2) / total : 0

  return points.map((node, index) => {
    // 从正上方开始排，视觉上更稳；只有一个节点时直接落在圆心
    const angle = -Math.PI / 2 + step * index
    return {
      node,
      x: total === 1 ? centerX : centerX + Math.cos(angle) * ringRadius,
      y: total === 1 ? centerY : centerY + Math.sin(angle) * ringRadius,
      radius: 20 + Math.min(node.mistakesCount, 4) * 2.5,
    }
  })
}

function KnowledgeGraph({ points }: { points: KnowledgePointNode[] }) {
  const placed = placeNodes(points)
  const positions = new Map(placed.map((item) => [item.node.id, item]))

  return (
    <svg
      viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
      className="h-full w-full"
      role="img"
      aria-label={`知识图谱，共 ${points.length} 个知识点`}
    >
      {placed.map((item) => {
        const prerequisiteId = item.node.prerequisiteId
        if (prerequisiteId === null) return null
        const parent = positions.get(prerequisiteId)
        if (!parent) return null
        return (
          <line
            key={`edge-${item.node.id}`}
            x1={parent.x}
            y1={parent.y}
            x2={item.x}
            y2={item.y}
            stroke="#DCD9D1"
            strokeWidth={1.4}
            strokeDasharray="4 5"
          />
        )
      })}

      {placed.map((item) => (
        <g key={item.node.id}>
          <title>{`${item.node.name}｜掌握度 ${item.node.mastery}｜错题 ${item.node.mistakesCount} 道`}</title>
          <circle cx={item.x} cy={item.y} r={item.radius} fill={masteryColor(item.node.mastery)} opacity={0.14} />
          <circle
            cx={item.x}
            cy={item.y}
            r={item.radius}
            fill="none"
            stroke={masteryColor(item.node.mastery)}
            strokeWidth={1.8}
          />
          {/* 圈内数字是颜色的冗余信息：不靠颜色也能读出掌握度 */}
          <text x={item.x} y={item.y + 4} textAnchor="middle" fontSize={12} fontWeight={600} fill="#1F2422">
            {item.node.mastery}
          </text>
          <text x={item.x} y={item.y + item.radius + 16} textAnchor="middle" fontSize={11} fill="#6B736F">
            {shortenName(item.node.name)}
          </text>
        </g>
      ))}
    </svg>
  )
}

function GraphPanel() {
  const { state, reload } = useKnowledgePoints()

  if (state.status === 'loading' || state.status === 'idle') {
    return (
      <section className="card-surface flex min-h-[360px] flex-1 items-center justify-center">
        <div className="w-64 space-y-3" role="status" aria-live="polite">
          <div className="h-4 w-3/5 animate-pulse rounded bg-line" />
          <div className="h-4 w-4/5 animate-pulse rounded bg-line" />
          <div className="h-4 w-2/5 animate-pulse rounded bg-line" />
          <p className="pt-2 text-center text-hint text-muted">正在读取本地知识点…</p>
        </div>
      </section>
    )
  }

  if (state.status === 'error') {
    return (
      <section className="card-surface flex min-h-[360px] flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
        <p className="text-subtitle font-semibold text-ink">知识点读取失败</p>
        <p className="max-w-[460px] text-body text-muted">{state.message}</p>
        <button type="button" className="btn-ghost" onClick={reload}>
          重试
        </button>
      </section>
    )
  }

  if (state.data.length === 0) {
    return (
      <section className="card-surface relative flex min-h-[360px] flex-1 items-center justify-center overflow-hidden">
        <div
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: 'radial-gradient(#E3E1DB 1px, transparent 1px)',
            backgroundSize: '22px 22px',
            opacity: 0.55,
          }}
        />
        <div className="relative flex flex-col items-center text-center">
          <EmptyGraph />
          <h2 className="mt-6 text-subtitle font-semibold">知识图谱还是一片空白</h2>
          <p className="mt-2 max-w-[420px] text-body text-muted">
            拍下第一页笔记，知识点会在这里长出来；做题出错后把错题挂上来，节点会跟着掌握度变色。
          </p>
          <div className="mt-6 flex items-center gap-3">
            <Link to="/notes/import" className="btn-primary">
              从一页笔记开始
            </Link>
            <Link to="/mistakes/new" className="btn-ghost">
              先记一道错题
            </Link>
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="card-surface relative flex min-h-[420px] flex-1 flex-col overflow-hidden">
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage: 'radial-gradient(#E3E1DB 1px, transparent 1px)',
          backgroundSize: '22px 22px',
          opacity: 0.45,
        }}
      />
      <div className="relative flex flex-wrap items-center justify-between gap-3 border-b border-line px-6 py-3.5">
        <div>
          <h2 className="text-subtitle font-semibold">知识图谱</h2>
          <p className="mt-0.5 text-hint text-muted">圈内数字是掌握度，圈越大错题越多</p>
        </div>
        <div className="flex items-center gap-3">
          <span className="text-hint text-muted">
            {state.data.length} / {MAX_KNOWLEDGE_POINTS} 个知识点
          </span>
          <Link to="/notes/import" className="btn-ghost">
            继续导入
          </Link>
        </div>
      </div>
      <div className="relative flex-1 px-6 py-4">
        <KnowledgeGraph points={state.data} />
      </div>
    </section>
  )
}

export default function GraphPage() {
  const dbState = useDbHealth()

  return (
    <div className="flex min-h-full flex-col">
      <header className="border-b border-line bg-canvas">
        <div className="mx-auto flex w-full max-w-[1180px] flex-wrap items-center justify-between gap-4 px-10 py-5">
          <div className="flex items-center gap-3">
            <LogoMark />
            <div>
              <p className="text-subtitle font-semibold tracking-tight">知脉</p>
              <p className="text-hint text-muted">把笔记变成知识卡，让薄弱点自己浮出来</p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <Link to="/cards" className="btn-ghost">
              知识卡
            </Link>
            <Link to="/notes/import" className="btn-primary">
              导入笔记
            </Link>
            <Link to="/mistakes/new" className="btn-ghost">
              记录错题
            </Link>
            <Link to="/settings" className="btn-ghost">
              设置
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-[1180px] flex-1 flex-col gap-4 px-10 py-8">
        <GraphPanel />

        <footer className="flex flex-wrap items-center justify-between gap-3 px-1">
          <Legend />
          <DbStatus state={dbState} />
        </footer>
      </main>
    </div>
  )
}
