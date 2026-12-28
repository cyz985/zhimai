import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import AccountStatus from './AccountStatus'

interface PageShellProps {
  title: string
  description?: string
  backTo?: { to: string; label: string }
  actions?: ReactNode
  /** 主题背景：不传=与图谱页一致的浅水彩底；mistake=错题页纸页底纹；none=纯色 */
  scene?: 'graph' | 'mistake' | 'none'
  /** 是否在右上角显示账号状态，默认显示；知识卡页传 false 隐藏 */
  showAccount?: boolean
  children: ReactNode
}

/** 内页统一骨架：返回入口 + 标题 + 内容区，不做固定悬浮导航栏 */
export default function PageShell({ title, description, backTo, actions, scene, showAccount, children }: PageShellProps) {
  const sceneClass = scene === 'mistake'
    ? 'page-scene page-scene-mistake'
    : scene === 'none'
      ? ''
      : 'page-scene page-scene-graph'
  return (
    <div className={`flex min-h-full flex-col ${sceneClass}`}>
      <header className="border-b border-moss/20 bg-paper/70">
        <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 px-10 py-5 max-md:px-4 max-md:py-3">
          {backTo ? (
            <Link
              to={backTo.to}
              className="inline-flex w-fit items-center gap-1.5 text-hint text-muted transition-colors hover:text-primary"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path
                  d="M9.5 3.5 5 8l4.5 4.5"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {backTo.label}
            </Link>
          ) : null}
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <h1 className="text-page font-semibold tracking-tight text-ink">{title}</h1>
              {description ? <p className="mt-1.5 max-w-[620px] text-body text-muted">{description}</p> : null}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-3">
              {actions}
              {showAccount !== false ? <AccountStatus /> : null}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1180px] flex-1 px-10 py-8 max-md:px-4 max-md:pt-4">{children}</main>
    </div>
  )
}
