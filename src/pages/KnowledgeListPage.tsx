import PageShell from '../components/layout/PageShell'
import { useKnowledgePoints } from '../features/graph/useKnowledgePoints'
import { openAuthDialog, useAuthState } from '../lib/auth'
import { isUnassessed, masteryBand } from '../lib/constants'
import type { KnowledgePointNode } from '../lib/types'

interface SubjectGroup {
  subject: string
  points: KnowledgePointNode[]
}

/** 按学科分组：学科之间、学科内都按中文排序，只用于罗列名称 */
function groupBySubject(points: KnowledgePointNode[]): SubjectGroup[] {
  const groups = new Map<string, KnowledgePointNode[]>()
  for (const point of points) {
    const list = groups.get(point.subject)
    if (list) list.push(point)
    else groups.set(point.subject, [point])
  }
  return [...groups.entries()]
    .map(([subject, items]) => ({
      subject,
      points: [...items].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')),
    }))
    .sort((a, b) => a.subject.localeCompare(b.subject, 'zh-CN'))
}

/** 首页统计卡的去处：只按学科罗列知识点名称，不展示掌握度等细节 */
export default function KnowledgeListPage({ kind }: { kind: 'basic' | 'weak' }) {
  const { state, reload } = useKnowledgePoints()
  const { user, ready } = useAuthState()
  const isGuest = ready && user === null
  const points = state.status === 'success' ? state.data : []
  // 与首页统计卡同一口径，数量才能对得上
  const filtered = points.filter((point) =>
    kind === 'basic'
      ? isUnassessed(point.mastery) || masteryBand(point.mastery) === 'solid'
      : !isUnassessed(point.mastery) && masteryBand(point.mastery) !== 'solid',
  )
  const groups = groupBySubject(filtered)

  return (
    <PageShell
      title={kind === 'basic' ? '基础知识点' : '薄弱知识点'}
      backTo={{ to: '/', label: '返回知识森林' }}
    >
      {state.status === 'loading' || state.status === 'idle' ? (
        <div className="card-surface p-6" role="status" aria-live="polite">
          <div className="space-y-3">
            <div className="h-3.5 w-4/5 animate-pulse rounded bg-line" />
            <div className="h-3.5 w-full animate-pulse rounded bg-line" />
            <div className="h-3.5 w-2/3 animate-pulse rounded bg-line" />
          </div>
          <p className="mt-3 text-hint text-muted">正在读取知识点…</p>
        </div>
      ) : null}

      {state.status === 'error' ? (
        <div className="card-surface flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <p className="text-subtitle font-semibold text-ink">知识点读取失败</p>
          <p className="max-w-[460px] text-body text-muted">{state.message}</p>
          <button type="button" className="btn-primary" onClick={reload}>
            重试
          </button>
        </div>
      ) : null}

      {isGuest ? (
        <div className="card-surface flex flex-col items-center justify-center gap-4 px-6 py-16 text-center">
          <p className="text-subtitle font-semibold text-ink">登录后查看</p>
          <p className="max-w-[460px] text-body text-muted">
            游客可以逛逛界面，但知识点只归属于登录账号。
          </p>
          <button type="button" className="btn-primary" onClick={() => openAuthDialog()}>
            登录/注册
          </button>
        </div>
      ) : null}

      {!isGuest && state.status === 'success' && groups.length === 0 ? (
        <div className="card-surface flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <p className="text-body text-muted">{kind === 'basic' ? '暂无基础知识点' : '暂无薄弱知识点'}</p>
        </div>
      ) : null}

      {!isGuest && state.status === 'success' && groups.length > 0 ? (
        <div className="space-y-3">
          {groups.map((group) => (
            <section key={group.subject} className="card-surface p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-subtitle font-semibold text-ink">{group.subject}</h2>
                <span className="text-hint text-muted">{group.points.length} 个</span>
              </div>
              <ul className="mt-3 flex flex-wrap gap-2">
                {group.points.map((point) => (
                  <li
                    key={point.id}
                    className="rounded-full border border-line bg-canvas px-3 py-1 text-body text-ink"
                  >
                    {point.name}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : null}
    </PageShell>
  )
}
