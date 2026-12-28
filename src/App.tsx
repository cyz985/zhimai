import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import CoverOverlay from './components/cover/CoverOverlay'
import { openAuthDialog, refreshCurrentUser, useAuthState } from './lib/auth'
import type { UserAccount } from './lib/auth'
import { isTauriRuntime } from './lib/db'
import { listDueReviews } from './lib/diagnoses'
import { fetchApiKeyStatus } from './lib/settings'
import type { DueReview } from './lib/types'
import AuthPage from './pages/AuthPage'
import CardListPage from './pages/CardListPage'
import GraphPage from './pages/GraphPage'
import KnowledgeListPage from './pages/KnowledgeListPage'
import MistakeArchivePage from './pages/MistakeArchivePage'
import MistakeDiagnosePage from './pages/MistakeDiagnosePage'
import MistakeNewPage from './pages/MistakeNewPage'
import NoteImportPage from './pages/NoteImportPage'
import ReviewPage from './pages/ReviewPage'
import SettingsPage from './pages/SettingsPage'

const REDUCE_MOTION_KEY = 'zhimai:reduce-motion'

function readMotionPreference(): boolean {
  try {
    return window.localStorage.getItem(REDUCE_MOTION_KEY) === 'true'
  } catch {
    return false
  }
}

type KeySetupNoticeProps = {
  coverVisible: boolean
  authDialogOpen: boolean
}

function KeySetupNotice({ coverVisible, authDialogOpen }: KeySetupNoticeProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const [keyMissing, setKeyMissing] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  useEffect(() => {
    if (!isTauriRuntime()) return
    let cancelled = false

    void (async () => {
      try {
        const status = await fetchApiKeyStatus()
        if (!cancelled) setKeyMissing(!status.deepseekConfigured)
      } catch {
        // 配置读取失败时不弹提醒，也不阻断主界面
      }
    })()

    return () => {
      cancelled = true
    }
  }, [])

  if (
    !isTauriRuntime() ||
    !keyMissing ||
    dismissed ||
    coverVisible ||
    authDialogOpen ||
    location.pathname === '/settings'
  ) {
    return null
  }

  return (
    <aside
      aria-label="API Key 配置提醒"
      className="card-surface"
      style={{
        position: 'fixed',
        right: 24,
        bottom: 24,
        zIndex: 20,
        display: 'flex',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <span>尚未配置 API Key，AI 功能暂不可用</span>
      <button type="button" onClick={() => navigate('/settings')}>
        去设置
      </button>
      <button
        type="button"
        aria-label="关闭 API Key 配置提醒"
        onClick={() => setDismissed(true)}
      >
        ×
      </button>
    </aside>
  )
}

type ReviewReminderProps = {
  user: UserAccount | null
  ready: boolean
  coverVisible: boolean
  authDialogOpen: boolean
}

/** 到期复习的应用内提醒：只在首页、登录后、且不在封面/登录弹层时出现 */
function ReviewReminder({ user, ready, coverVisible, authDialogOpen }: ReviewReminderProps) {
  const navigate = useNavigate()
  const location = useLocation()
  const [due, setDue] = useState<{ item: DueReview; total: number } | null>(null)
  // 本次会话已提醒过的批次：同一批到期项不反复弹
  const dismissedKey = useRef('')

  useEffect(() => {
    if (
      !isTauriRuntime() ||
      !ready ||
      !user ||
      coverVisible ||
      authDialogOpen ||
      location.pathname !== '/'
    ) {
      setDue(null)
      return
    }

    let cancelled = false

    void (async () => {
      try {
        const data = await listDueReviews()
        if (cancelled) return
        const first = data[0]
        if (!first) {
          setDue(null)
          return
        }
        const key = `${user.id}:${data.map((item) => item.id).join(',')}:${first.nextReviewAt}`
        if (key === dismissedKey.current) {
          setDue(null)
          return
        }
        dismissedKey.current = key
        setDue({ item: first, total: data.length })
      } catch {
        // 到期列表读不到时不打扰用户，也不阻断主界面
      }
    })()

    return () => {
      cancelled = true
    }
  }, [user?.id, ready, coverVisible, authDialogOpen, location.pathname])

  if (!due) return null

  return (
    <aside aria-label="复习提醒" className="card-surface review-reminder">
      <span>
        该复习《{due.item.name}》了
        {due.total > 1 ? `等 ${due.total} 个知识点` : ''}
      </span>
      <button
        type="button"
        onClick={() => {
          setDue(null)
          navigate('/review')
        }}
      >
        去复习
      </button>
      <button type="button" aria-label="关闭复习提醒" onClick={() => setDue(null)}>
        ×
      </button>
    </aside>
  )
}

export default function App() {
  const [coverVisible, setCoverVisible] = useState(true)
  const [reducedMotion, setReducedMotion] = useState(readMotionPreference)
  const { user, ready, dialogOpen } = useAuthState()
  const autoPrompted = useRef(false)

  useEffect(() => {
    void refreshCurrentUser()
  }, [])

  // 每次启动最多自动弹一次：封面期间不弹；弹之前再用最新一次 get_current_user 结果判定，
  // 避免挂载时那次异步刷新还没回来、把已登录用户误判成游客
  useEffect(() => {
    if (coverVisible || autoPrompted.current) return
    autoPrompted.current = true

    let cancelled = false

    void (async () => {
      const current = await refreshCurrentUser()
      // 已保存的登录态有效时绝不自动弹层，只有确认是游客才弹这一次
      if (cancelled || current) return
      openAuthDialog()
    })()

    return () => {
      cancelled = true
    }
  }, [coverVisible])

  const dismissCover = useCallback(() => {
    setCoverVisible(false)
  }, [])

  const toggleMotion = useCallback(() => {
    setReducedMotion((previous) => {
      const next = !previous
      try {
        window.localStorage.setItem(REDUCE_MOTION_KEY, String(next))
      } catch {
        // 存储不可用时，开关仍在本次会话生效
      }
      return next
    })
  }, [])

  return (
    <>
      <div className={`min-h-full ${reducedMotion ? 'motion-reduced' : ''}`}>
        <KeySetupNotice coverVisible={coverVisible} authDialogOpen={dialogOpen} />
        <ReviewReminder
          user={user}
          ready={ready}
          coverVisible={coverVisible}
          authDialogOpen={dialogOpen}
        />
        <Routes>
          <Route path="/" element={<GraphPage />} />
          <Route path="/cards" element={<CardListPage />} />
          <Route path="/points/basic" element={<KnowledgeListPage kind="basic" />} />
          <Route path="/points/weak" element={<KnowledgeListPage kind="weak" />} />
          <Route path="/notes/import" element={<NoteImportPage />} />
          <Route path="/mistakes/new" element={<MistakeNewPage />} />
          <Route path="/mistakes" element={<MistakeArchivePage />} />
          <Route path="/mistakes/:id/diagnose" element={<MistakeDiagnosePage />} />
          <Route path="/review" element={<ReviewPage />} />
          <Route
            path="/settings"
            element={<SettingsPage reducedMotion={reducedMotion} onToggleMotion={toggleMotion} />}
          />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
      {dialogOpen ? <AuthPage /> : null}
      {coverVisible ? <CoverOverlay onDone={dismissCover} /> : null}
    </>
  )
}
