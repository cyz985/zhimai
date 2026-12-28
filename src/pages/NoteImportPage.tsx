import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import CardDraftEditor from '../components/note/CardDraftEditor'
import NoteDropZone from '../components/note/NoteDropZone'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { AiError, describeImageWithQwen } from '../lib/ai'
import { requireLogin } from '../lib/auth'
import { readDraft, writeDraft } from '../lib/draft-store'
import { compressImageIfNeeded } from '../lib/image'
import { createKnowledgeCards, structureNote } from '../lib/knowledge'
import type { CreateCardsOutcome, NoteCardDraft } from '../lib/types'

const MAX_CHARS = 8000
const MAX_IMAGE_MB = 10
const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']
/** 少于这个字数拆不出知识点，按钮直接禁用并说明原因 */
const MIN_NOTE_CHARS = 10
const DRAFT_KEY = 'note-import'

type BusyChannel = 'text' | 'image' | null

/** 草稿用稳定 key 渲染，避免编辑名称时整张卡重挂载 */
interface DraftEntry {
  key: string
  card: NoteCardDraft
}

type GenerateState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'empty' }
  | { status: 'error'; message: string }
  | { status: 'drafts'; entries: DraftEntry[] }

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('图片读取失败'))
    }
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

export default function NoteImportPage() {
  const [noteText, setNoteText] = useState(() => readDraft(DRAFT_KEY))
  const [busy, setBusy] = useState<BusyChannel>(null)
  /** 最近一次图片识别出的文字：左侧按钮据此重新生成草稿 */
  const [lastOcrText, setLastOcrText] = useState('')
  /** 已选图片预览：上传框内直接显示这张图片 */
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [generate, setGenerate] = useState<GenerateState>({ status: 'idle' })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<CreateCardsOutcome | null>(null)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)

  /** 边写边存草稿：关掉应用再回来，写到一半的笔记还在 */
  useEffect(() => {
    writeDraft(DRAFT_KEY, noteText)
  }, [noteText])

  const closeToast = useCallback(() => setToast(null), [])

  /** 图生文：识别完成即自动拆解知识卡草稿，不依赖右侧文字框 */
  const runImageOcr = async (file: File, mode: 'note' | 'selfcheck') => {
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setToast({ tone: 'error', message: '仅支持 JPG / PNG / WEBP 图片' })
      return
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      setToast({ tone: 'error', message: `图片超过 ${MAX_IMAGE_MB}MB，请压缩或裁剪后再试` })
      return
    }

    setBusy('image')
    try {
      // 手机拍的大图先压缩，识别与预览共用同一份
      const prepared = await compressImageIfNeeded(file)
      const dataUrl = await readFileAsDataUrl(prepared)
      setPreviewUrl(dataUrl)
      const reply = await describeImageWithQwen({ base64: dataUrl, mimeType: prepared.type })
      if (mode === 'note') {
        const cleanText = reply.trim().slice(0, MAX_CHARS)
        setLastOcrText(cleanText)
        if (cleanText.length < MIN_NOTE_CHARS) {
          setGenerate({ status: 'error', message: '图片中没有识别到足够的文字，请换一张更清晰的图片' })
          return
        }
        setGenerate({ status: 'loading' })
        setSaved(null)
        try {
          const cards = await structureNote(cleanText)
          if (cards.length === 0) {
            setGenerate({ status: 'empty' })
            return
          }
          setGenerate({
            status: 'drafts',
            entries: cards.map((card) => ({ key: crypto.randomUUID(), card })),
          })
          setToast({ tone: 'success', message: `已识别图片并生成 ${cards.length} 张知识卡草稿` })
        } catch (error) {
          const message = error instanceof Error ? error.message : '生成知识卡失败，请稍后重试'
          setGenerate({ status: 'error', message })
          setToast({ tone: 'error', message })
        }
      } else {
        setToast({ tone: 'success', message: '图片识别通道连通' })
      }
    } catch (error) {
      const message = error instanceof AiError ? error.message : '图片识别失败，请稍后重试'
      if (mode === 'note') setGenerate({ status: 'error', message })
      setToast({ tone: 'error', message })
    } finally {
      setBusy(null)
    }
  }

  const canGenerate = noteText.trim().length >= MIN_NOTE_CHARS && generate.status !== 'loading' && !saving

  /** 笔记 → 知识卡草稿。失败只提示并保留输入，不清空、不跳页；sourceText 可指定文字来源 */
  const handleGenerate = async (sourceText: string = noteText) => {
    setGenerate({ status: 'loading' })
    setSaved(null)
    try {
      const cards = await structureNote(sourceText)
      if (cards.length === 0) {
        setGenerate({ status: 'empty' })
        return
      }
      setGenerate({
        status: 'drafts',
        entries: cards.map((card) => ({ key: crypto.randomUUID(), card })),
      })
      setToast({ tone: 'success', message: `已生成 ${cards.length} 张知识卡草稿，检查后加入知识卡` })
    } catch (error) {
      setGenerate({
        status: 'error',
        message: error instanceof Error ? error.message : '生成知识卡失败，请稍后重试',
      })
    }
  }

  const updateCard = (entryKey: string, next: NoteCardDraft) => {
    setGenerate((previous) => {
      if (previous.status !== 'drafts') return previous
      return {
        status: 'drafts',
        entries: previous.entries.map((entry) =>
          entry.key === entryKey ? { key: entry.key, card: next } : entry,
        ),
      }
    })
  }

  const removeCard = (entryKey: string) => {
    setGenerate((previous) => {
      if (previous.status !== 'drafts') return previous
      const entries = previous.entries.filter((entry) => entry.key !== entryKey)
      // 全部移完就回到 idle，让用户重新生成或补笔记
      return entries.length === 0 ? { status: 'idle' } : { status: 'drafts', entries }
    })
  }

  /** 用户明确点确认后才写库；失败保留草稿，方便改完再试 */
  const handleConfirm = async () => {
    if (generate.status !== 'drafts') return
    // 名称与要点都去掉首尾空白再校验：避免只输入空格也通过
    const cards = generate.entries
      .map((entry) => entry.card)
      .map((card) => ({
        ...card,
        name: card.name.trim(),
        subject: card.subject.trim() || '生物',
        keyPoints: card.keyPoints.map((point) => point.trim()).filter((point) => point.length > 0),
      }))
      .filter((card) => card.name.length > 0)
    if (cards.length === 0) {
      setToast({ tone: 'error', message: '每张卡都需要一个知识点名称' })
      return
    }
    const insufficient = cards.findIndex((card) => card.keyPoints.length < 2)
    if (insufficient >= 0) {
      setToast({
        tone: 'error',
        message: `第 ${insufficient + 1} 张卡的核心要点不足 2 条，补全后再入库`,
      })
      return
    }

    setSaving(true)
    try {
      const outcome = await createKnowledgeCards(cards)
      setSaved(outcome)
      setGenerate({ status: 'idle' })
      setNoteText('')
      writeDraft(DRAFT_KEY, '')
      setToast({
        tone: 'success',
        message: `已入库 ${outcome.created.length} 个知识点，当前共 ${outcome.total} 个`,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : '写入知识点库失败，请稍后重试'
      setToast({ tone: 'error', message })
    } finally {
      setSaving(false)
    }
  }

  return (
    <PageShell
      title="笔记导入"
      backTo={{ to: '/', label: '返回知识森林' }}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section className="card-surface flex flex-col p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-subtitle font-semibold">上传笔记图片</h2>
              <p className="mt-1 text-hint text-muted">支持 JPG / PNG / WEBP，单张不超过 10MB</p>
            </div>
          </div>

          <NoteDropZone
            busy={busy === 'image'}
            previewUrl={previewUrl}
            onSelectFile={(file) => requireLogin(() => void runImageOcr(file, 'note'))}
          />

          <button
            type="button"
            className="btn-primary mt-auto w-full justify-center"
            onClick={() => requireLogin(() => void handleGenerate(lastOcrText || noteText))}
            disabled={!(lastOcrText.trim().length >= MIN_NOTE_CHARS || canGenerate)}
          >
            {generate.status === 'loading' ? '正在生成…' : '生成知识卡'}
          </button>
        </section>

        <section className="card-surface flex flex-col p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-subtitle font-semibold">输入笔记文字</h2>
              <p className="mt-1 text-hint text-muted">字数范围10-8000</p>
            </div>
          </div>

          <textarea
            value={noteText}
            onChange={(event) => setNoteText(event.target.value.slice(0, MAX_CHARS))}
            rows={13}
            placeholder="输入笔记"
            className="mt-5 w-full flex-1 resize-y rounded-lg border border-line bg-canvas/60 p-3.5 text-body leading-7 text-ink placeholder:text-muted/60"
          />

          <div className="mt-2 flex items-center justify-between text-hint text-muted">
            <span>
              {noteText.length} / {MAX_CHARS}
            </span>
            <button
              type="button"
              onClick={() => setNoteText('')}
              className="transition-colors hover:text-primary disabled:cursor-not-allowed disabled:text-muted/50"
              disabled={noteText.length === 0}
            >
              清空
            </button>
          </div>

          <button
            type="button"
            className="btn-primary mt-4 w-full justify-center"
            onClick={() => requireLogin(() => void handleGenerate(noteText))}
            disabled={!canGenerate}
          >
            {generate.status === 'loading' ? '正在生成…' : '生成知识卡'}
          </button>
        </section>
      </div>

      <section className="card-surface mt-5 p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-subtitle font-semibold">确认知识卡</h2>
          </div>
        </div>

        {saved ? (
          <div className="mt-4 rounded-card border border-primary/30 bg-primary-soft p-4">
            <p className="text-body text-primary-dark">
              已写入 {saved.created.length} 个知识点，当前共 {saved.total} 个。
            </p>
            {saved.skippedNames.length > 0 ? (
              <p className="mt-1 text-hint text-primary-dark/80">
                同名已存在、本次跳过：{saved.skippedNames.join('、')}
              </p>
            ) : null}
            <div className="mt-3 flex flex-wrap gap-2">
              <Link to="/cards" className="btn-primary">
                查看知识卡
              </Link>
              <Link to="/" className="btn-ghost">
                去知识图谱看看
              </Link>
              <button type="button" className="btn-ghost" onClick={() => setSaved(null)}>
                继续导入
              </button>
            </div>
          </div>
        ) : null}

        {generate.status === 'idle' ? (
          <p className="mt-4 text-hint text-muted">暂无草稿，点击「生成知识卡」后即可查看</p>
        ) : null}

        {generate.status === 'loading' ? (
          <div className="mt-4 space-y-3" role="status" aria-live="polite">
            <div className="h-4 w-2/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-3/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-line" />
            <p className="text-hint text-muted">正在让 DeepSeek 把这段笔记拆成知识点，通常几秒就好…</p>
          </div>
        ) : null}

        {generate.status === 'empty' ? (
          <div className="mt-4 rounded-card border border-line bg-canvas/60 p-4">
            <p className="text-body text-ink">暂无提取出的知识点，换一张试试</p>
            <button
              type="button"
              className="btn-ghost mt-3"
              onClick={() => requireLogin(() => void handleGenerate())}
              disabled={!canGenerate}
            >
              重新生成
            </button>
          </div>
        ) : null}

        {generate.status === 'error' ? (
          <div className="mt-4 rounded-card border border-mastery-red/30 bg-[#FBEFED] p-4">
            <p className="text-body text-mastery-red">{generate.message}</p>
            <button
              type="button"
              className="btn-ghost mt-3"
              onClick={() => requireLogin(() => void handleGenerate())}
              disabled={!canGenerate}
            >
              重试
            </button>
          </div>
        ) : null}

        {generate.status === 'drafts' ? (
          <div className="mt-4 space-y-3">
            {generate.entries.map((entry, index) => (
              <CardDraftEditor
                key={entry.key}
                draft={entry.card}
                index={index}
                disabled={saving}
                onChange={(next) => updateCard(entry.key, next)}
                onRemove={() => removeCard(entry.key)}
              />
            ))}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-line bg-canvas/60 px-4 py-3">
              <p className="text-hint text-muted">
                共 {generate.entries.length} 张卡待确认 · 确认后写入本地知识点库
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => setGenerate({ status: 'idle' })}
                  disabled={saving}
                >
                  全部丢弃
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => requireLogin(() => void handleConfirm())}
                  disabled={saving}
                >
                  {saving ? '写入中…' : `加入知识卡（${generate.entries.length}）`}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
