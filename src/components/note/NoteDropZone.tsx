import { useRef } from 'react'
import type { ChangeEvent, DragEvent } from 'react'

interface NoteDropZoneProps {
  busy: boolean
  recognized: { text: string; from: string } | null
  onSelectFile: (file: File) => void
  onUseRecognized: () => void
  onAppendRecognized: () => void
  onDiscardRecognized: () => void
}

/** 笔记图片上传区：只负责选文件与展示识别结果，读图与调模型由页面完成 */
export default function NoteDropZone({
  busy,
  recognized,
  onSelectFile,
  onUseRecognized,
  onAppendRecognized,
  onDiscardRecognized,
}: NoteDropZoneProps) {
  const inputRef = useRef<HTMLInputElement>(null)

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
        className="mt-5 flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line bg-canvas/60 px-6 py-12 text-center"
      >
        <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
          <rect x="6.5" y="10.5" width="27" height="20" rx="4" stroke="#B7BDB9" strokeWidth="1.4" />
          <circle cx="15" cy="18" r="2.6" stroke="#B7BDB9" strokeWidth="1.4" />
          <path d="M9 27l7-6 5 4 4.5-3.5L33 27" stroke="#B7BDB9" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
        <p className="text-body text-muted">{busy ? '正在识别图片…' : '把笔记图片拖到这里'}</p>
        <button type="button" className="btn-ghost" onClick={() => inputRef.current?.click()} disabled={busy}>
          选择图片
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={handleChange}
        />
      </div>

      <p className="mt-3 text-hint text-muted">
        图片通过硅基流动的 Qwen3 VL 转成文字，识别结果会先给你确认，再决定是否用作笔记内容。
      </p>

      {recognized ? (
        <div className="mt-4 rounded-card border border-line bg-canvas/60 p-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-hint text-muted">识别结果（{recognized.from}）</p>
            <button
              type="button"
              className="text-hint text-muted transition-colors hover:text-primary"
              onClick={onDiscardRecognized}
            >
              丢弃
            </button>
          </div>
          <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-sans text-body leading-7 text-ink">
            {recognized.text}
          </pre>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-ghost" onClick={onUseRecognized}>
              用作笔记内容
            </button>
            <button type="button" className="btn-ghost" onClick={onAppendRecognized}>
              追加到笔记
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
