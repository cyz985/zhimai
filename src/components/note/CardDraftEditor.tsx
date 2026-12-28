import type { NoteCardDraft } from '../../lib/types'

interface CardDraftEditorProps {
  draft: NoteCardDraft
  index: number
  disabled: boolean
  onChange: (next: NoteCardDraft) => void
  onRemove: () => void
}

const inputClass =
  'w-full rounded-lg border border-line bg-canvas/60 px-3 py-2 text-body text-ink placeholder:text-muted/60'

/** 与 Rust 侧清洗规则保持一致：核心要点 2-4 条 */
const MIN_KEY_POINTS = 2
const MAX_KEY_POINTS = 4

/** 单张知识卡草稿的编辑器：只接收 props，不发起任何请求 */
export default function CardDraftEditor({
  draft,
  index,
  disabled,
  onChange,
  onRemove,
}: CardDraftEditorProps) {
  /** 核心要点按条编辑：2-4 条，删到只剩 1 条时不再允许删除 */
  const updateKeyPoint = (position: number, value: string) => {
    onChange({
      ...draft,
      keyPoints: draft.keyPoints.map((item, itemIndex) => (itemIndex === position ? value : item)),
    })
  }

  const addKeyPoint = () => {
    if (draft.keyPoints.length >= MAX_KEY_POINTS) return
    onChange({ ...draft, keyPoints: [...draft.keyPoints, ''] })
  }

  const removeKeyPoint = (position: number) => {
    if (draft.keyPoints.length <= 1) return
    onChange({ ...draft, keyPoints: draft.keyPoints.filter((_, itemIndex) => itemIndex !== position) })
  }

  /** 前置知识点用顿号 / 逗号分隔编辑，入库时由 Rust 按名称解析 */
  const updatePrerequisites = (raw: string) => {
    const names = raw
      .split(/[、,，;；]/)
      .map((name) => name.trim())
      .filter((name) => name.length > 0)
    onChange({ ...draft, prerequisites: names })
  }

  return (
    <article className="rounded-card border border-line bg-paper p-4">
      <header className="flex items-start justify-between gap-3">
        <span className="rounded-full bg-primary-soft px-2.5 py-1 text-hint text-primary-dark">
          卡片 {index + 1}
        </span>
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          className="text-hint text-muted transition-colors hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
        >
          移除这张
        </button>
      </header>

      <div className="mt-3 space-y-3">
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px]">
          <div>
            <label htmlFor={`card-name-${index}`} className="field-label">
              知识点名称
            </label>
            <input
              id={`card-name-${index}`}
              type="text"
              value={draft.name}
              disabled={disabled}
              onChange={(event) => onChange({ ...draft, name: event.target.value })}
              className={`mt-1.5 ${inputClass}`}
            />
          </div>
          <div>
            <label htmlFor={`card-subject-${index}`} className="field-label">
              学科
            </label>
            <input
              id={`card-subject-${index}`}
              type="text"
              list="card-subject-options"
              value={draft.subject}
              maxLength={20}
              disabled={disabled}
              placeholder="生物"
              onChange={(event) => onChange({ ...draft, subject: event.target.value })}
              className={`mt-1.5 ${inputClass}`}
            />
            <datalist id="card-subject-options">
              <option value="生物" />
              <option value="数学" />
              <option value="物理" />
            </datalist>
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between gap-3">
            <span className="field-label">核心要点（{MIN_KEY_POINTS}-{MAX_KEY_POINTS} 条）</span>
            <button
              type="button"
              onClick={addKeyPoint}
              disabled={disabled || draft.keyPoints.length >= MAX_KEY_POINTS}
              className="text-hint text-muted transition-colors hover:text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              添加一条
            </button>
          </div>
          <ul className="mt-1.5 space-y-2">
            {draft.keyPoints.map((point, position) => (
              <li key={`${draft.name}-point-${position}`} className="flex items-center gap-2">
                <input
                  type="text"
                  value={point}
                  disabled={disabled}
                  placeholder={`第 ${position + 1} 条要点`}
                  aria-label={`第 ${position + 1} 条核心要点`}
                  onChange={(event) => updateKeyPoint(position, event.target.value)}
                  className={inputClass}
                />
                <button
                  type="button"
                  onClick={() => removeKeyPoint(position)}
                  disabled={disabled || draft.keyPoints.length <= 1}
                  aria-label={`删除第 ${position + 1} 条要点`}
                  className="shrink-0 text-hint text-muted transition-colors hover:text-accent disabled:opacity-40"
                >
                  删除
                </button>
              </li>
            ))}
          </ul>
          {draft.keyPoints.length < MIN_KEY_POINTS ? (
            <p className="mt-1 text-hint text-muted">
              建议至少写 {MIN_KEY_POINTS} 条，才能覆盖一个完整知识点。
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={`card-memory-${index}`} className="field-label">
            记忆提示
          </label>
          <input
            id={`card-memory-${index}`}
            type="text"
            value={draft.memoryHint}
            disabled={disabled}
            placeholder="没有把握可以留空"
            onChange={(event) => onChange({ ...draft, memoryHint: event.target.value })}
            className={`mt-1.5 ${inputClass}`}
          />
        </div>

        <div>
          <label htmlFor={`card-prerequisite-${index}`} className="field-label">
            前置知识点
          </label>
          <input
            id={`card-prerequisite-${index}`}
            type="text"
            value={draft.prerequisites.join('、')}
            disabled={disabled}
            onChange={(event) => updatePrerequisites(event.target.value)}
            className={`mt-1.5 ${inputClass}`}
          />
        </div>

        {draft.sourceQuote ? (
          <div className="rounded-lg border border-line bg-canvas/50 px-3 py-2">
            <p className="text-hint text-muted">笔记原句</p>
            <p className="mt-1 text-body leading-6 text-muted">{draft.sourceQuote}</p>
          </div>
        ) : null}
      </div>
    </article>
  )
}
