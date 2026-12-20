import { useCallback, useEffect, useRef, useState } from 'react'

/** 封面由点击进入：不点就一直停留；点击后先播淡出再进主界面。淡出 500ms，与 CSS cover-leave 一致 */
const LEAVE_MS = 520
const COVER_IMAGE = '/assets/森林背景.png'
/** 预渲染的轻微虚化版本：标题出现时用 opacity 交叉淡入，避免运行时 filter blur 掉帧 */
const COVER_SOFT_IMAGE = '/assets/森林背景_虚化.jpg'
/** 用户提供的真实水彩锯齿叶（已抠成透明背景） */
const LEAF_IMAGE = '/assets/飘落叶子.webp'

function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

interface CoverOverlayProps {
  onDone: () => void
}

/**
 * 启动开场封面：铺满水彩森林图，一片真实水彩叶沿弧线飘落、身后拖出一条柔光线，
 * 叶尖扫过标题区时「知脉」随线从左到右丝滑写出。主界面在它下面同时渲染，淡出后自然露出。
 */
export default function CoverOverlay({ onDone }: CoverOverlayProps) {
  const [reduced] = useState(prefersReducedMotion)
  const [leaving, setLeaving] = useState(false)
  const finished = useRef(false)

  const finish = useCallback(() => {
    if (finished.current) return
    finished.current = true
    onDone()
  }, [onDone])

  // 点击进入：先触发淡出动画，动画结束再真正移除封面（关闭动效时直接移除）
  const enter = useCallback(() => {
    if (finished.current) return
    if (reduced) {
      finish()
      return
    }
    setLeaving(true)
    window.setTimeout(finish, LEAVE_MS)
  }, [finish, reduced])

  useEffect(() => {
    // 封面期间锁住底层页面滚动，移除后原样恢复
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [])

  return (
    <div className={`cover-screen${leaving ? ' is-leaving' : ''}`} role="dialog" aria-modal="true" aria-label="知脉开场">
      <div
        className="cover-photo"
        aria-hidden="true"
        style={{ backgroundImage: `url("${encodeURI(COVER_IMAGE)}")` }}
      />
      <div
        className="cover-soft"
        aria-hidden="true"
        style={{ backgroundImage: `url("${encodeURI(COVER_SOFT_IMAGE)}")` }}
      />
      {/* 缓慢飘动的柔光云：贴着水彩天空横向游走，不抢标题 */}
      <div className="cover-clouds" aria-hidden="true">
        <i className="cover-cloud cover-cloud-1" />
        <i className="cover-cloud cover-cloud-2" />
        <i className="cover-cloud cover-cloud-3" />
      </div>
      <div className="cover-wash" aria-hidden="true" />
      <div className="cover-glow" aria-hidden="true" />

      {/* 树冠上的静态摇动叶：同一片真实水彩叶 */}
      <div className="cover-canopy" aria-hidden="true">
        {[1, 2, 3].map((leaf) => (
          <i key={leaf} className={`cover-canopy-leaf cover-canopy-leaf-${leaf}`}>
            <img src={encodeURI(LEAF_IMAGE)} alt="" />
          </i>
        ))}
      </div>

      {/* 叶子飘过拖出的柔光线，从左扫到右；标题沿这条线揭示 */}
      <svg className="cover-trail" viewBox="0 0 1272 718" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="cover-trail-grad" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stopColor="#FBF3C8" stopOpacity="0" />
            <stop offset="0.35" stopColor="#F7E9A8" stopOpacity="0.85" />
            <stop offset="0.75" stopColor="#E4F0B4" stopOpacity="0.9" />
            <stop offset="1" stopColor="#EAF6C8" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path
          className="cover-trail-path"
          d="M 203 144 C 150 210, 300 250, 250 310 C 210 370, 430 400, 548 402 C 700 405, 820 470, 900 560 C 1010 690, 1150 810, 1272 560"
        />
      </svg>

      {/* 单片飘落主叶：外层负责位移+缩放（近大远小），内层 img 负责连续旋转，互不干扰更丝滑 */}
      <div className="cover-fallen-leaf">
        <img src={encodeURI(LEAF_IMAGE)} alt="" />
      </div>

      <div className="cover-motes" aria-hidden="true">
        {[1, 2].map((mote) => (
          <i key={mote} className={`cover-mote cover-mote-${mote}`} />
        ))}
      </div>

      <div className="cover-copy">
        <h1 className="cover-title">知脉</h1>
        <p className="cover-subtitle">走进知识森林，领略知识脉络</p>
      </div>

      {/* 进入引导：底部中央的书法小字 + 双箭头，轻呼吸浮动，点击进入主界面 */}
      <button type="button" className="cover-enter" onClick={enter} aria-label="点击进入知脉">
        <span className="cover-enter-text">点击进入</span>
        <span className="cover-enter-arrow" aria-hidden="true">
          <i />
          <i />
        </span>
      </button>

      <button type="button" className="cover-skip" onClick={enter}>
        跳过
      </button>
    </div>
  )
}
