import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fetchKnowledgePrescription } from '../../lib/diagnoses'
import { MASTERY_BAND_HEX, MASTERY_BAND_LABEL, isUnassessed, masteryBand } from '../../lib/constants'
import type { AsyncState, KnowledgePointNode, KnowledgePrescription } from '../../lib/types'

interface PrescriptionPanelProps {
  point: KnowledgePointNode | null
  points: KnowledgePointNode[]
  onClose: () => void
}

function formatDate(value: string): string {
  return value.slice(0, 10)
}

function PrescriptionContent({
  data,
  point,
  points,
}: {
  data: KnowledgePrescription
  point: KnowledgePointNode
  points: KnowledgePointNode[]
}) {
  const band = masteryBand(data.mastery)
  const unassessed = isUnassessed(data.mastery)
  const nameOf = (id: number) => points.find((item) => item.id === id)?.name ?? null
  const prerequisiteName = point.prerequisiteId === null ? null : nameOf(point.prerequisiteId)
  const relatedNames = point.relatedIds
    .map((id) => nameOf(id))
    .filter((name): name is string => name !== null)
  const relationText =
    [
      prerequisiteName ? `前置：${prerequisiteName}` : null,
      relatedNames.length > 0 ? `关联：${relatedNames.join('、')}` : null,
    ]
      .filter(Boolean)
      .join(' · ') || '暂无前置 / 关联知识点'

  return (
    <>
      <div className="border-b border-line px-6 pb-5 pr-20 pt-6">
        <p className="text-hint text-muted">{data.subject} · 养护单</p>
        <h2 id="prescription-title" className="mt-1 text-page font-semibold text-ink">{data.name}</h2>
      </div>

      <div className="space-y-5 px-6 py-5">
        <section aria-label="当前掌握度">
          <h3 className="text-body font-semibold text-ink">当前掌握度</h3>
          <span className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-line bg-canvas/60 px-2.5 py-1 text-hint text-ink">
            <i
              className="h-3 w-4 -rotate-12 rounded-[70%_30%_70%_30%]"
              style={{ backgroundColor: unassessed ? '#F4D98A' : MASTERY_BAND_HEX[band] }}
            />
            {unassessed ? (
              <span>未测评</span>
            ) : (
              <>
                <span>{MASTERY_BAND_LABEL[band]}</span>
                <span className="font-semibold">{data.mastery}</span>
              </>
            )}
          </span>
        </section>

        <section aria-label="联系情况">
          <h3 className="text-body font-semibold text-ink">联系情况</h3>
          <div className="mt-2 space-y-1.5 text-hint text-muted">
            <p>
              {data.mistakesCount > 0
                ? `关联错题 ${data.mistakesCount} 道 · 下次复习 ${data.nextReviewAt ? formatDate(data.nextReviewAt) : '尚未安排'}`
                : '暂无错题记录'}
            </p>
            <p>{relationText}</p>
          </div>
        </section>

        <Link to={`/cards?point=${point.id}`} className="btn-primary w-full justify-center">
          查看知识卡
        </Link>
      </div>
    </>
  )
}

export default function PrescriptionPanel({ point, points, onClose }: PrescriptionPanelProps) {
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
        setState({ status: 'error', message: error instanceof Error ? error.message : '养护单读取失败' })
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
      {open ? <button type="button" aria-label="关闭养护单" className="prescription-backdrop" onClick={onClose} /> : null}
      <aside
        className={`prescription-panel ${open ? 'is-open' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-hidden={!open}
        aria-labelledby="prescription-title"
      >
        {point ? (
          <div className="relative">
            <button type="button" autoFocus className="btn-ghost absolute right-4 top-4 z-10 px-3 py-1.5" onClick={onClose} aria-label="关闭养护单">
              关闭
            </button>
            {state.status === 'loading' || state.status === 'idle' ? (
              <div className="space-y-4 px-6 py-8" role="status" aria-live="polite">
                <div className="h-4 w-2/5 animate-pulse rounded bg-line" />
                <div className="h-7 w-4/5 animate-pulse rounded bg-line" />
                <div className="h-16 animate-pulse rounded-card bg-canvas" />
                <div className="h-16 animate-pulse rounded-card bg-canvas" />
                <p className="text-hint text-muted">正在读取掌握情况…</p>
              </div>
            ) : null}
            {state.status === 'error' ? (
              <div className="px-6 py-10" role="alert">
                <h2 id="prescription-title" className="text-subtitle font-semibold text-ink">养护单读取失败</h2>
                <p className="mt-3 text-body text-muted">{state.message}</p>
                <button type="button" className="btn-primary mt-5" onClick={retry}>重试读取</button>
              </div>
            ) : null}
            {state.status === 'success' ? <PrescriptionContent data={state.data} point={point} points={points} /> : null}
          </div>
        ) : null}
      </aside>
    </>
  )
}
