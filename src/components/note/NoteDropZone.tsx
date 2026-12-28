﻿import { useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'

interface NoteDropZoneProps {
  busy: boolean
  /** 已选图片的预览地址：有值时在上传框内直接显示这张图片 */
  previewUrl: string | null
  onSelectFile: (file: File) => void
}

/** 笔记图片上传区：只负责选文件，读图与调模型由页面完成 */
export default function NoteDropZone({ busy, previewUrl, onSelectFile }: NoteDropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const cameraRef = useRef<HTMLInputElement>(null)
  /** 手机端（粗指针或窄视口）才分「拍照识别 / 从相册选择」两个入口 */
  const [mobileEntry] = useState(
    () => window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768,
  )

  const handleChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 清空 value，允许重复选择同一张图片
    event.target.value = ''
    if (file) onSelectFile(file)
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (busy) return
    const file = event.dataTransfer.files?.[0]
    if (file) onSelectFile(file)
  }

  return (
    <div>
      <div
        onDragOver={(event) => event.preventDefault()}
        onDrop={handleDrop}
        className="mt-5 flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line bg-canvas/60 px-6 py-8 text-center"
      >
        {previewUrl ? (
          <>
            <img
              src={previewUrl}
              alt="已上传的笔记图片"
              className="max-h-64 w-auto max-w-full rounded-lg border border-line object-contain"
            />
            <p className="text-body text-muted">{busy ? '正在识别图片…' : '已上传图片'}</p>
            {mobileEntry ? (
              <div className="flex w-full flex-wrap justify-center gap-2">
                <button type="button" className="btn-primary min-h-[44px] flex-1 justify-center" onClick={() => cameraRef.current?.click()} disabled={busy}>
                  拍照识别
                </button>
                <button type="button" className="btn-ghost min-h-[44px] flex-1 justify-center" onClick={() => inputRef.current?.click()} disabled={busy}>
                  从相册选择
                </button>
              </div>
            ) : (
              <button type="button" className="btn-ghost" onClick={() => inputRef.current?.click()} disabled={busy}>
                重新选择
              </button>
            )}
          </>
        ) : (
          <>
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
              <rect x="6.5" y="10.5" width="27" height="20" rx="4" stroke="#B7BDB9" strokeWidth="1.4" />
              <circle cx="15" cy="18" r="2.6" stroke="#B7BDB9" strokeWidth="1.4" />
              <path d="M9 27l7-6 5 4 4.5-3.5L33 27" stroke="#B7BDB9" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <p className="text-body text-muted">{busy ? '正在识别图片…' : '上传图片'}</p>
            {mobileEntry ? (
              <div className="flex w-full flex-wrap justify-center gap-2">
                <button type="button" className="btn-primary min-h-[44px] flex-1 justify-center" onClick={() => cameraRef.current?.click()} disabled={busy}>
                  拍照识别
                </button>
                <button type="button" className="btn-ghost min-h-[44px] flex-1 justify-center" onClick={() => inputRef.current?.click()} disabled={busy}>
                  从相册选择
                </button>
              </div>
            ) : (
              <button type="button" className="btn-ghost" onClick={() => inputRef.current?.click()} disabled={busy}>
                选择图片
              </button>
            )}
          </>
        )}
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={handleChange}
        />
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={handleChange}
        />
      </div>
    </div>
  )
}
