import { useEffect } from 'react'

export type ToastTone = 'success' | 'error'

interface ToastProps {
  tone: ToastTone
  message: string
  onClose: () => void
}

const TONE_STYLE: Record<ToastTone, string> = {
  success: 'border-primary/30 bg-primary-soft text-primary-dark',
  error: 'border-mastery-red/30 bg-[#FBEFED] text-mastery-red',
}

/** 轻量提示条：调用失败时浮出，5 秒自动消失，不阻塞用户继续编辑内容 */
export default function Toast({ tone, message, onClose }: ToastProps) {
  useEffect(() => {
    const timer = window.setTimeout(onClose, 5000)
    return () => window.clearTimeout(timer)
  }, [message, onClose])

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-8 z-50 flex justify-center px-6">
      <div
        role="status"
        aria-live="polite"
        className={`pointer-events-auto flex max-w-[560px] items-start gap-3 rounded-card border px-4 py-3 shadow-card ${TONE_STYLE[tone]}`}
      >
        <p className="text-body leading-6">{message}</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭提示"
          className="mt-0.5 shrink-0 text-hint opacity-70 transition-opacity hover:opacity-100"
        >
          ✕
        </button>
      </div>
    </div>
  )
}
