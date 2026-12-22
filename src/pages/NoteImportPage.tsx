import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import CardDraftEditor from '../components/note/CardDraftEditor'
import NoteDropZone from '../components/note/NoteDropZone'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { AiError, chatWithDeepSeek, describeImageWithQwen } from '../lib/ai'
import { requireLogin } from '../lib/auth'
import { MAX_KNOWLEDGE_POINTS } from '../lib/constants'
import { readDraft, writeDraft } from '../lib/draft-store'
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

/** 待接入能力标记：说明功能存在但尚未实现，不用假按钮冒充 */
function PendingTag({ children }: { children: string }) {
  return (
    <span className="rounded-full border border-line bg-canvas px-2.5 py-1 text-hint text-muted">{children}</span>
  )
}

export default function NoteImportPage() {
  const [noteText, setNoteText] = useState(() => readDraft(DRAFT_KEY))
  const [busy, setBusy] = useState<BusyChannel>(null)
  const [result, setResult] = useState('')
  const [resultLabel, setResultLabel] = useState('')
  const [recognized, setRecognized] = useState<{ text: string; from: string } | null>(null)
  const [generate, setGenerate] = useState<GenerateState>({ status: 'idle' })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<CreateCardsOutcome | null>(null)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)
  const testInputRef = useRef<HTMLInputElement>(null)

  /** 边写边存草稿：关掉应用再回来，写到一半的笔记还在 */
  useEffect(() => {
    writeDraft(DRAFT_KEY, noteText)
  }, [noteText])

  const closeToast = useCallback(() => setToast(null), [])

  /** 图生文：识别结果先给用户确认，不直接改写输入框 */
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
      const dataUrl = await readFileAsDataUrl(file)
      const reply = await describeImageWithQwen({ base64: dataUrl, mimeType: file.type })
      if (mode === 'note') {
        setRecognized({ text: reply, from: file.name })
        setToast({ tone: 'success', message: `识别完成，共 ${reply.length} 字` })
      } else {
        setResult(reply)
        setResultLabel(`Qwen3 VL 识别结果（${file.name}）`)
        setToast({ tone: 'success', message: '图片识别通道连通' })
      }
    } catch (error) {
      const message = error instanceof AiError ? error.message : '图片识别失败，请稍后重试'
      setToast({ tone: 'error', message })
    } finally {
      setBusy(null)
    }
  }

  const runTextCheck = async () => {
    setBusy('text')
    try {
      const content = noteText.trim() || '你好，请用一句话介绍你自己。'
      const reply = await chatWithDeepSeek([
        { role: 'system', content: '你是「知脉」的文本通道自检助手，用一句话回答。' },
        { role: 'user', content },
      ])
      setResult(reply)
      setResultLabel('DeepSeek 文本返回')
      setToast({ tone: 'success', message: '文本通道连通，DeepSeek 已正常响应' })
    } catch (error) {
      const message = error instanceof AiError ? error.message : '文本通道调用失败，请稍后重试'
      setToast({ tone: 'error', message })
    } finally {
      setBusy(null)
    }
  }

  const canGenerate = noteText.trim().length >= MIN_NOTE_CHARS && generate.status !== 'loading' && !saving

  /** 笔记 → 知识卡草稿。失败只提示并保留输入，不清空、不跳页 */
  const handleGenerate = async () => {
    setGenerate({ status: 'loading' })
    setSaved(null)
    try {
      const cards = await structureNote(noteText)
      if (cards.length === 0) {
        setGenerate({ status: 'empty' })
        return
      }
      setGenerate({
        status: 'drafts',
        entries: cards.map((card) => ({ key: crypto.randomUUID(), card })),
      })
      setToast({ tone: 'success', message: `已生成 ${cards.length} 张知识卡草稿，检查后确认入库` })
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

  const handleUseRecognized = () => {
    if (!recognized) return
    setNoteText(recognized.text.slice(0, MAX_CHARS))
    setToast({ tone: 'success', message: '已填入右侧笔记框，可继续编辑' })
  }

  const handleAppendRecognized = () => {
    if (!recognized) return
    setNoteText((previous) => `${previous}${previous ? '\n' : ''}${recognized.text}`.slice(0, MAX_CHARS))
    setToast({ tone: 'success', message: '已追加到右侧笔记框末尾' })
  }

  return (
    <PageShell
      title="导入笔记"
      description="拍照或粘贴课堂笔记，AI 会把它整理成带记忆提示与自测题的知识卡。"
      backTo={{ to: '/', label: '返回知识图谱' }}
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section className="card-surface flex flex-col p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-subtitle font-semibold">① 上传笔记图片</h2>
              <p className="mt-1 text-hint text-muted">支持 JPG / PNG / WEBP，单张不超过 10MB</p>
            </div>
            <PendingTag>识别可用</PendingTag>
          </div>

          <NoteDropZone
            busy={busy === 'image'}
            recognized={recognized}
            onSelectFile={(file) => void runImageOcr(file, 'note')}
            onUseRecognized={handleUseRecognized}
            onAppendRecognized={handleAppendRecognized}
            onDiscardRecognized={() => setRecognized(null)}
          />
        </section>

        <section className="card-surface flex flex-col p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-subtitle font-semibold">② 或者直接粘贴文字</h2>
              <p className="mt-1 text-hint text-muted">一页笔记建议控制在 3 张卡以内，知识点总数上限 {MAX_KNOWLEDGE_POINTS} 个</p>
            </div>
            <PendingTag>DeepSeek 结构化</PendingTag>
          </div>

          <textarea
            value={noteText}
            onChange={(event) => setNoteText(event.target.value.slice(0, MAX_CHARS))}
            rows={13}
            placeholder={'把课堂笔记粘贴到这里，例如：\n光反应在类囊体薄膜上进行，产生 ATP 与 NADPH；暗反应在叶绿体基质中进行，完成碳固定。'}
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
            onClick={() => requireLogin(() => void handleGenerate())}
            disabled={!canGenerate}
          >
            {generate.status === 'loading' ? '正在生成…' : '生成知识卡'}
          </button>
          <p className="mt-2 text-center text-hint text-muted">
            {noteText.trim().length < MIN_NOTE_CHARS
              ? `至少写满 ${MIN_NOTE_CHARS} 个字才能生成知识卡`
              : '生成 1–3 张可编辑的卡片，确认后才写入本地知识点库'}
          </p>
        </section>
      </div>

      <section className="card-surface mt-5 p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-subtitle font-semibold">③ 确认知识卡</h2>
            <p className="mt-1 text-hint text-muted">
              AI 只产出草稿：名称、核心要点、记忆提示、自测题都能改，点「确认入库」才写入本地数据库。
            </p>
          </div>
          <PendingTag>{`节点上限 ${MAX_KNOWLEDGE_POINTS}`}</PendingTag>
        </div>

        {saved ? (
          <div className="mt-4 rounded-card border border-primary/30 bg-primary-soft p-4">
            <p className="text-body text-primary-dark">
              已写入 {saved.created.length} 个知识点，当前共 {saved.total} / {MAX_KNOWLEDGE_POINTS} 个。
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
          <p className="mt-4 text-hint text-muted">
            还没有草稿。写好笔记后点「生成知识卡」，这里会出现可编辑的卡片。
          </p>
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
            <p className="text-body text-ink">这段内容没有拆出可用的知识点。</p>
            <p className="mt-1 text-hint text-muted">补充定义、结论或公式后再试一次；已写的内容不会被清空。</p>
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
                  {saving ? '写入中…' : `确认入库（${generate.entries.length}）`}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      <section className="card-surface mt-5 p-6">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 className="text-subtitle font-semibold">④ AI 通道自检</h2>
            <p className="mt-1 text-hint text-muted">
              验证 DeepSeek 文本通道与 Qwen3 VL 图片识别是否已正确配置；自检只调用模型，不写入任何数据。
            </p>
          </div>
          <PendingTag>调试用</PendingTag>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button type="button" className="btn-ghost" onClick={() => void runTextCheck()} disabled={busy !== null}>
            {busy === 'text' ? '调用中…' : '测试文本通道'}
          </button>
          <button
            type="button"
            className="btn-ghost"
            onClick={() => testInputRef.current?.click()}
            disabled={busy !== null}
          >
            测试图片识别
          </button>
          <input
            ref={testInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void runImageOcr(file, 'selfcheck')
            }}
          />
          <span className="text-hint text-muted">文本通道会用上方输入框的内容。</span>
        </div>

        {result ? (
          <div className="mt-4">
            <p className="text-hint text-muted">{resultLabel}</p>
            <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas/60 p-3.5 text-body leading-7 text-ink">
              {result}
            </pre>
          </div>
        ) : (
          <p className="mt-4 text-hint text-muted">还没有调用结果。失败时会弹出提示，已输入的内容不会被清空。</p>
        )}
      </section>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
