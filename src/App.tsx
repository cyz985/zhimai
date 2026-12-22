import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import CoverOverlay from './components/cover/CoverOverlay'
import { openAuthDialog, refreshCurrentUser, useAuthState } from './lib/auth'
import { isTauriRuntime } from './lib/db'
import { fetchApiKeyStatus } from './lib/settings'
import AuthPage from './pages/AuthPage'
import CardListPage from './pages/CardListPage'
import GraphPage from './pages/GraphPage'
import MistakeDiagnosePage from './pages/MistakeDiagnosePage'
import MistakeNewPage from './pages/MistakeNewPage'
import NoteImportPage from './pages/NoteImportPage'
import ReviewPage from './pages/ReviewPage'
import SettingsPage from './pages/SettingsPage'

const COVER_KEY = 'zhimai:cover-played'

/** 只有第一次启动才播放开场；存储不可用时直接进主界面，不拿封面挡路 */
function shouldPlayCover(): boolean {
  try {
    return window.localStorage.getItem(COVER_KEY) !== 'true'
  } catch {
    return false
  }
}

/**
 * 首次启动引导：本机没有任何可用 Key 时（刚装好安装包的同学），
 * 直接落到设置页并提示「请先填写 API Key」，避免点任何 AI 按钮都只报未配置。
 * 只检查一次，之后用户自己点「设置」进出即可。
 */
function FirstRunKeyGuide() {
  const navigate = useNavigate()
  const location = useLocation()
  const checked = useRef(false)

  useEffect(() => {
    if (checked.current || !isTauriRuntime()) return
    checked.current = true
    const pathname = location.pathname

    void (async () => {
      try {
        const status = await fetchApiKeyStatus()
        if (!status.deepseekConfigured && pathname !== '/settings') {
          navigate('/settings', { replace: true })
        }
      } catch {
        // 读不到本地配置不阻断使用，用户仍可从图谱页右上角进入设置
      }
    })()
  }, [location.pathname, navigate])

  return null
}

export default function App() {
  const [coverVisible, setCoverVisible] = useState(shouldPlayCover)
  const { user, ready, dialogOpen } = useAuthState()
  const autoPrompted = useRef(false)

  useEffect(() => {
    void refreshCurrentUser()
  }, [])

  // 每次启动最多自动弹一次；关闭后保持游客浏览，不在路由切换时反复弹出
  useEffect(() => {
    if (!ready || user || coverVisible || autoPrompted.current) return
    autoPrompted.current = true
    if (!dialogOpen) openAuthDialog()
  }, [coverVisible, dialogOpen, ready, user])

  // 播完或被跳过都记为已播放，下次启动直接进图谱
  const dismissCover = useCallback(() => {
    try {
      window.localStorage.setItem(COVER_KEY, 'true')
    } catch {
      // 存储被禁用时本次仍正常进入主界面，只是下次会再播一次
    }
    setCoverVisible(false)
  }, [])

  return (
    <>
      <FirstRunKeyGuide />
      <Routes>
        <Route path="/" element={<GraphPage />} />
        <Route path="/cards" element={<CardListPage />} />
        <Route path="/notes/import" element={<NoteImportPage />} />
        <Route path="/mistakes/new" element={<MistakeNewPage />} />
        <Route path="/mistakes/:id/diagnose" element={<MistakeDiagnosePage />} />
        <Route path="/review" element={<ReviewPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      {dialogOpen ? <AuthPage /> : null}
      {coverVisible ? <CoverOverlay onDone={dismissCover} /> : null}
    </>
  )
}
