import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import PageShell from '../components/layout/PageShell'
import { useAuthState } from '../lib/auth'
import { deleteMistake, fetchMistakes } from '../lib/mistakes'
import type { AsyncState, MistakeRecord } from '../lib/types'

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN')
}

/** 历史错题：先按学科分卡片，点开再看该学科的错题列表 */
export default function MistakeArchivePage() {
  const { user, ready } = useAuthState()
  const [state, setState] = useState<AsyncState<MistakeRecord[]>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [selectedSubject, setSelectedSubject] = useState<string | null>(null)
  const [confirmingId, setConfirmingId] = useState<number | null>(null)
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [deleteError, setDeleteError] = useState<{ id: number; message: string } | null>(null)

  const isGuest = ready && user === null

  useEffect(() => {
    if (!ready) return
    if (isGuest) {
      setState({ status: 'success', data: [] })
      return
    }
    let alive = true
    setState({ status: 'loading' })
    fetchMistakes()
      .then((data) => {
        if (alive) setState({ status: 'success', data })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : '读取失败',
        })
      })
    return () => {
      alive = false
    }
  }, [attempt, ready, isGuest, user?.id])

  const records = state.status === 'success' ? state.data : []
  const groups = new Map<string, MistakeRecord[]>()
  records.forEach((record) => {
    const subject = record.subject?.trim() || '未分类'
    groups.set(subject, [...(groups.get(subject) ?? []), record])
  })
  const subjects = [...groups.entries()]
  const currentRecords = selectedSubject === null ? [] : groups.get(selectedSubject) ?? []

  /** 两段式删除：第一次点变成「确认删除」，再点一次才真正删 */
  const handleDeleteClick = (record: MistakeRecord) => {
    if (deletingId !== null) return
    if (confirmingId !== record.id) {
      setConfirmingId(record.id)
      setDeleteError(null)
      return
    }
    setDeletingId(record.id)
    deleteMistake(record.id)
      .then(() => {
        try {
          window.localStorage.removeItem(`zhimai.review-records:${record.id}`)
        } catch {
          // 本地复习记录清不掉不影响删除结果
        }
        const remaining = records.filter((item) => item.id !== record.id)
        setState({ status: 'success', data: remaining })
        const subject = record.subject?.trim() || '未分类'
        if (!remaining.some((item) => (item.subject?.trim() || '未分类') === subject)) {
          setSelectedSubject(null)
        }
      })
      .catch((error: unknown) => {
        setDeleteError({
          id: record.id,
          message: error instanceof Error ? error.message : '删除失败',
        })
      })
      .finally(() => {
        setConfirmingId(null)
        setDeletingId(null)
      })
  }

  return (
    <PageShell
      title="历史错题"
      backTo={{ to: '/mistakes/new', label: '返回我的错题本' }}
      scene="mistake"
    >
      {state.status === 'loading' ? (
        <p className="text-body text-muted">正在读取…</p>
      ) : null}

      {state.status === 'error' ? (
        <div className="flex items-center gap-3">
          <p className="text-body text-mastery-red">读取失败</p>
          <button type="button" className="btn-ghost" onClick={() => setAttempt((value) => value + 1)}>
            重试
          </button>
        </div>
      ) : null}

      {state.status === 'success' && records.length === 0 ? (
        <p className="text-body text-muted">暂无错题</p>
      ) : null}

      {state.status === 'success' && records.length > 0 && selectedSubject === null ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {subjects.map(([subject, items]) => (
            <button
              key={subject}
              type="button"
              className="card-surface flex items-center justify-between gap-3 p-5 text-left transition-transform hover:-translate-y-0.5"
              onClick={() => setSelectedSubject(subject)}
            >
              <span className="text-subtitle font-semibold text-ink">{subject}</span>
              <span className="text-hint text-muted">{items.length} 道</span>
            </button>
          ))}
        </div>
      ) : null}

      {state.status === 'success' && selectedSubject !== null ? (
        <div>
          <button type="button" className="btn-ghost" onClick={() => setSelectedSubject(null)}>
            返回学科卡片
          </button>

          <div className="mt-4 space-y-3">
            {currentRecords.map((record) => (
              <article key={record.id} className="rounded-card border border-line bg-canvas/60 p-4">
                <p className="whitespace-pre-wrap text-body leading-6 text-ink">{record.content}</p>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-hint text-muted">
                  <span>知识点：{record.knowledgePointName}</span>
                  <span>错因：{record.errorType ?? '未填写'}</span>
                  <span>录入时间：{formatTime(record.createdAt)}</span>
                </div>
                <div className="mt-3 flex items-center justify-between gap-3">
                  <Link
                    to={`/mistakes/${record.id}/diagnose`}
                    className="inline-flex text-hint text-primary transition-colors hover:text-primary-dark"
                  >
                    讲解与复习 →
                  </Link>
                  <div className="flex flex-col items-end gap-1">
                    <button
                      type="button"
                      className="text-hint text-mastery-red hover:underline disabled:opacity-50"
                      onClick={() => handleDeleteClick(record)}
                      disabled={deletingId !== null}
                    >
                      {deletingId === record.id
                        ? '删除中…'
                        : confirmingId === record.id
                          ? '确认删除'
                          : '删除'}
                    </button>
                    {deleteError?.id === record.id ? (
                      <p className="text-hint text-mastery-red">删除失败：{deleteError.message}</p>
                    ) : null}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </div>
      ) : null}
    </PageShell>
  )
}
