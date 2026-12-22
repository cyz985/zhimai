import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent } from 'react'
import { Link } from 'react-router-dom'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { useKnowledgePoints } from '../features/graph/useKnowledgePoints'
import { openAuthDialog, requireLogin, useAuthState } from '../lib/auth'
import { readDraft, writeDraft } from '../lib/draft-store'
import { confirmMistake, fetchMistakes, matchMistake, recognizeMistakeImage } from '../lib/mistakes'
import type {
  AsyncState,
  ConfirmMistakeOutcome,
  ConfirmMistakeRequest,
  MistakeErrorType,
  MistakeMatchResult,
  MistakeRecord,
  NewKnowledgePointDraft,
} from '../lib/types'

const MAX_CHARS = 2000
const MAX_IMAGE_MB = 10
const ACCEPTED_TYPES = ['image/png', 'image/jpeg', 'image/webp']
const DRAFT_KEY = 'mistake-new'
const ERROR_TYPES: MistakeErrorType[] = ['概念不清', '审题失误', '计算失误', '方法不会', '粗心', '其他']

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result)
      else reject(new Error('图片读取失败，请重新选择'))
    }
    reader.onerror = () => reject(new Error('图片读取失败，请重新选择'))
    reader.readAsDataURL(file)
  })
}

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN')
}

export default function MistakeNewPage() {
  const [question, setQuestion] = useState(() => readDraft(DRAFT_KEY))
  const [recognized, setRecognized] = useState<{ text: string; from: string } | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [pendingOcrFile, setPendingOcrFile] = useState<File | null>(null)
  const [matchState, setMatchState] = useState<AsyncState<MistakeMatchResult>>({ status: 'idle' })
  const [selectedPointId, setSelectedPointId] = useState<number | null>(null)
  const [customReason, setCustomReason] = useState('')
  const [newPoint, setNewPoint] = useState<NewKnowledgePointDraft | null>(null)
  const [errorType, setErrorType] = useState<MistakeErrorType>('概念不清')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<ConfirmMistakeOutcome | null>(null)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)
  const [mistakeAttempt, setMistakeAttempt] = useState(0)
  const [mistakesState, setMistakesState] = useState<AsyncState<MistakeRecord[]>>({ status: 'loading' })
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { state: knowledgeState, reload: reloadKnowledge } = useKnowledgePoints()
  const { user, ready } = useAuthState()

  const isGuest = ready && user === null
  const points = user !== null && knowledgeState.status === 'success' ? knowledgeState.data : []
  const matchResult = isGuest ? null : matchState.status === 'success' ? matchState.data : null
  const visibleMistakesState: AsyncState<MistakeRecord[]> = !ready
    ? { status: 'loading' }
    : isGuest
      ? { status: 'success', data: [] }
      : mistakesState
  const matching = matchState.status === 'loading'
  const selectedCandidate = matchResult?.candidates.find(
    (candidate) => candidate.knowledgePointId === selectedPointId,
  )
  const customSelection = selectedPointId !== null && !selectedCandidate
  const canMatch = question.trim().length > 0 && !ocrBusy && !matching && !saving

  useEffect(() => {
    writeDraft(DRAFT_KEY, question)
  }, [question])

  useEffect(() => {
    let alive = true
    setMistakesState({ status: 'loading' })
    fetchMistakes()
      .then((data) => {
        if (alive) setMistakesState({ status: 'success', data })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setMistakesState({
          status: 'error',
          message: error instanceof Error ? error.message : '读取错题记录失败',
        })
      })
    return () => {
      alive = false
    }
  }, [mistakeAttempt, user?.id])

  const closeToast = useCallback(() => setToast(null), [])

  const resetMatch = () => {
    setMatchState({ status: 'idle' })
    setSelectedPointId(null)
    setCustomReason('')
    setNewPoint(null)
  }

  useEffect(() => {
    if (user) return
    resetMatch()
    setSaved(null)
  }, [user])

  const updateQuestion = (value: string) => {
    setQuestion(value.slice(0, MAX_CHARS))
    setSaved(null)
    resetMatch()
  }

  /** 识别失败保留同一 File 供重试，题干、旧识别结果和匹配草稿也都不清空 */
  const runImageOcr = async (file: File) => {
    if (!ACCEPTED_TYPES.includes(file.type)) {
      setToast({ tone: 'error', message: '仅支持 JPG / PNG / WEBP 图片' })
      return
    }
    if (file.size > MAX_IMAGE_MB * 1024 * 1024) {
      setToast({ tone: 'error', message: `图片超过 ${MAX_IMAGE_MB}MB，请压缩或裁剪后再试` })
      return
    }

    setPendingOcrFile(file)
    setOcrBusy(true)
    try {
      const dataUrl = await readFileAsDataUrl(file)
      const text = await recognizeMistakeImage(dataUrl, file.type)
      if (!text.trim()) throw new Error('图片中没有识别出题目文字，请换一张更清晰的图片')
      setRecognized({ text: text.trim(), from: file.name })
      setPendingOcrFile(null)
      setToast({ tone: 'success', message: `题干识别完成，共 ${text.trim().length} 字，请核对后采用` })
    } catch (error) {
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '图片识别失败，请检查网络后重试',
      })
    } finally {
      setOcrBusy(false)
    }
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    if (ocrBusy || matching || saving) return
    const file = event.dataTransfer.files?.[0]
    if (file) void runImageOcr(file)
  }

  /** 匹配只产生建议，成功也不会写库 */
  const handleMatch = async () => {
    if (!canMatch) return
    setMatchState({ status: 'loading' })
    setSaved(null)
    setSelectedPointId(null)
    setCustomReason('')
    setNewPoint(null)
    try {
      const result = await matchMistake(question.trim())
      setMatchState({ status: 'success', data: result })
      if (result.tier === 'high') {
        setSelectedPointId(result.candidates[0]?.knowledgePointId ?? null)
      }
      if (result.tier === 'low') setNewPoint(result.newPoint)
      const message =
        result.tier === 'high'
          ? '已给出高置信度建议，请核对理由后确认'
          : result.tier === 'medium'
            ? '已给出候选知识点，请自行选择挂载位置'
            : '已生成新知识点草稿，请核对内容与关系后确认'
      setToast({ tone: 'success', message })
    } catch (error) {
      const message = error instanceof Error ? error.message : '知识点匹配失败，请稍后重试'
      setMatchState({ status: 'error', message })
      setToast({ tone: 'error', message })
    }
  }

  const updateNewPoint = (patch: Partial<NewKnowledgePointDraft>) => {
    setNewPoint((previous) => (previous ? { ...previous, ...patch } : previous))
  }

  /** 只有这里会调用写库命令；失败后所有匹配结果、选择与编辑内容均保留 */
  const handleConfirm = async () => {
    if (!matchResult || saving) return

    let request: ConfirmMistakeRequest
    if (matchResult.tier === 'low') {
      if (knowledgeState.status !== 'success') {
        setToast({ tone: 'error', message: '已有知识点列表尚未就绪，请先重试加载再确认关系' })
        return
      }
      if (!newPoint) {
        setToast({ tone: 'error', message: '新知识点草稿缺失，请重新匹配' })
        return
      }
      const draft: NewKnowledgePointDraft = {
        ...newPoint,
        name: newPoint.name.trim(),
        subject: newPoint.subject.trim() || '生物',
        keyPoints: newPoint.keyPoints.map((point) => point.trim()).filter(Boolean),
        pitfall: newPoint.pitfall.trim(),
        reason: newPoint.reason.trim(),
        relationReason: newPoint.relationReason.trim(),
      }
      if (!draft.name || draft.keyPoints.length === 0 || !draft.pitfall || !draft.reason) {
        setToast({ tone: 'error', message: '请补全新知识点名称、至少一条要点、易错点和不匹配理由' })
        return
      }
      if ((draft.prerequisiteId !== null || draft.relatedIds.length > 0) && !draft.relationReason) {
        setToast({ tone: 'error', message: '请说明新知识点与已有节点的关系理由' })
        return
      }
      request = {
        content: question.trim(),
        ocrText: recognized?.text ?? '',
        errorType,
        knowledgePointId: null,
        newPoint: draft,
        confidence: matchResult.confidence,
        reason: draft.reason,
      }
    } else {
      if (selectedPointId === null) {
        setToast({ tone: 'error', message: '请先选择一个候选知识点，或改挂到其他知识点' })
        return
      }
      const reason = selectedCandidate?.reason ?? customReason.trim()
      if (!reason) {
        setToast({ tone: 'error', message: '人工改挂需要填写你自己的挂载理由' })
        return
      }
      request = {
        content: question.trim(),
        ocrText: recognized?.text ?? '',
        errorType,
        knowledgePointId: selectedPointId,
        newPoint: null,
        confidence: selectedCandidate?.confidence ?? null,
        reason,
      }
    }

    setSaving(true)
    try {
      const outcome = await confirmMistake(request)
      setSaved(outcome)
      setQuestion('')
      writeDraft(DRAFT_KEY, '')
      setRecognized(null)
      setPendingOcrFile(null)
      resetMatch()
      setMistakeAttempt((attempt) => attempt + 1)
      reloadKnowledge()
      setToast({
        tone: 'success',
        message: `已挂到「${outcome.mistake.knowledgePointName}」，该知识点错题数现为 ${outcome.knowledgePointMistakesCount}`,
      })
    } catch (error) {
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '错题写入失败，输入与草稿已保留，请重试',
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <PageShell
      title="记录错题"
      description="拍照识别或直接粘贴题干，AI 给出带置信度与理由的匹配建议；你确认后才挂载。"
      backTo={{ to: '/', label: '返回知识图谱' }}
      scene="mistake"
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section className="card-surface p-6">
          <h2 className="text-subtitle font-semibold">① 拍照 / 上传错题图片</h2>
          <p className="mt-1 text-hint text-muted">Qwen3 VL 提取题干，支持 JPG / PNG / WEBP，单张不超过 10MB</p>

          <div
            onDragOver={(event) => event.preventDefault()}
            onDrop={handleDrop}
            className="mistake-dropzone mt-5 flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line bg-canvas/60 px-6 py-10 text-center"
          >
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
              <rect x="6.5" y="10.5" width="27" height="20" rx="4" stroke="#B7BDB9" strokeWidth="1.4" />
              <circle cx="15" cy="18" r="2.6" stroke="#B7BDB9" strokeWidth="1.4" />
              <path d="M9 27l7-6 5 4 4.5-3.5L33 27" stroke="#B7BDB9" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <p className="text-body text-muted">{ocrBusy ? '正在识别题干，请保持网络连接…' : '拍照后选择图片，或把错题图片拖到这里'}</p>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => fileInputRef.current?.click()}
              disabled={ocrBusy || matching || saving}
            >
              {ocrBusy ? '识别中…' : '拍照 / 选择图片'}
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(event) => {
                const file = event.target.files?.[0]
                event.target.value = ''
                if (file) void runImageOcr(file)
              }}
            />
          </div>

          {pendingOcrFile && !ocrBusy ? (
            <div className="mt-4 rounded-card border border-mastery-red/30 bg-[#FBEFED] p-4" role="alert">
              <p className="text-body text-mastery-red">图片「{pendingOcrFile.name}」尚未识别成功，已为你保留。</p>
              <p className="mt-1 text-hint text-mastery-red/80">可直接重试同一张图片，无需重新选择；题干和已有识别结果均未清空。</p>
              <button
                type="button"
                className="btn-ghost mt-3"
                onClick={() => void runImageOcr(pendingOcrFile)}
                disabled={matching || saving}
              >
                重试识别
              </button>
            </div>
          ) : null}

          {recognized ? (
            <div className="mt-4 rounded-card border border-line bg-canvas/60 p-4">
              <div className="flex items-center justify-between gap-3">
                <p className="text-hint text-muted">识别结果（{recognized.from}）</p>
                <button type="button" className="text-hint text-muted hover:text-primary" onClick={() => setRecognized(null)}>
                  丢弃
                </button>
              </div>
              <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-sans text-body leading-7 text-ink">
                {recognized.text}
              </pre>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn-ghost" onClick={() => updateQuestion(recognized.text)} disabled={saving}>
                  用作错题干
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => updateQuestion(`${question}${question ? '\n' : ''}${recognized.text}`)}
                  disabled={saving}
                >
                  追加到题干
                </button>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-hint text-muted">识别结果会先展示，不会直接覆盖你正在编辑的题干。</p>
          )}
        </section>

        <section className="card-surface flex flex-col p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-subtitle font-semibold">② 或直接粘贴错题干</h2>
              <p className="mt-1 text-hint text-muted">图片识别和手工输入最终都汇入这里，可修改后再匹配</p>
            </div>
            <span className="shrink-0 text-hint text-muted">{question.length} / {MAX_CHARS}</span>
          </div>
          <textarea
            value={question}
            onChange={(event) => updateQuestion(event.target.value)}
            rows={13}
            maxLength={MAX_CHARS}
            disabled={matching || saving}
            placeholder={'粘贴完整题干与选项，例如：\n已知二叉树的先序序列为 ABDECF，中序序列为 DBEAFC，求后序序列。'}
            className="mistake-question-editor mt-5 w-full flex-1 resize-y rounded-lg border border-line bg-canvas/60 p-3.5 text-body leading-7 text-ink placeholder:text-muted/60 disabled:opacity-70"
          />
          <div className="mt-2 flex items-center justify-between text-hint text-muted">
            <span>题干会自动保存在本机，调用失败也不会清空</span>
            <button
              type="button"
              onClick={() => updateQuestion('')}
              className="transition-colors hover:text-primary disabled:cursor-not-allowed disabled:text-muted/50"
              disabled={!question || matching || saving}
            >
              清空
            </button>
          </div>
          <button type="button" className="btn-primary mt-4 w-full justify-center" onClick={() => void handleMatch()} disabled={!canMatch}>
            {matching ? '正在比对知识点…' : '匹配知识点'}
          </button>
          <p className="mt-2 text-center text-hint text-muted">
            {question.trim() ? '只生成建议，不会自动挂载或写入错题' : '先识别或粘贴题干，再开始匹配'}
          </p>
        </section>
      </div>

      <section className="card-surface mt-5 p-6">
        <div>
          <h2 className="text-subtitle font-semibold">③ 核对匹配并确认挂载</h2>
          <p className="mt-1 text-hint text-muted">高档一键确认，中档自行选择，低档编辑新知识点与关系；任何结果都可改挂。</p>
        </div>

        {saved && !isGuest ? (
          <div className="mt-4 rounded-card border border-primary/30 bg-primary-soft p-4" role="status">
            <p className="text-body font-medium text-primary-dark">错题 #{saved.mistake.id} 已成功挂到「{saved.mistake.knowledgePointName}」</p>
            <p className="mt-1 text-hint text-primary-dark/80">
              错因：{saved.mistake.errorType} · 该知识点错题数：{saved.knowledgePointMistakesCount}
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <Link to={`/mistakes/${saved.mistake.id}/diagnose`} className="btn-primary">生成讲解并复习</Link>
              <Link to="/" className="btn-ghost">查看知识图谱</Link>
              <button type="button" className="btn-ghost" onClick={() => setSaved(null)}>继续录入</button>
            </div>
          </div>
        ) : null}

        {matchState.status === 'idle' && !saved ? (
          <div className="mt-4 rounded-card border border-line bg-canvas/60 p-4 text-hint text-muted">
            还没有匹配结果。完成题干后点「匹配知识点」，这里会展示置信度、理由与确认操作。
          </div>
        ) : null}

        {matchState.status === 'loading' ? (
          <div className="mt-4 space-y-3" role="status" aria-live="polite">
            <div className="h-4 w-2/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-4/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-3/5 animate-pulse rounded bg-line" />
            <p className="text-hint text-muted">DeepSeek 正在逐项比对已有知识点并评估置信度…</p>
          </div>
        ) : null}

        {matchState.status === 'error' ? (
          <div className="mt-4 rounded-card border border-mastery-red/30 bg-[#FBEFED] p-4">
            <p className="text-body text-mastery-red">{matchState.message}</p>
            <p className="mt-1 text-hint text-mastery-red/80">题干和识别内容已保留，没有写入任何数据。</p>
            <button type="button" className="btn-ghost mt-3" onClick={() => void handleMatch()} disabled={!canMatch}>重试匹配</button>
          </div>
        ) : null}

        {matchResult ? (
          <div className="mt-4 space-y-4">
            {matchResult.tier === 'high' && matchResult.candidates[0] ? (
              <div className="rounded-card border border-primary/30 bg-primary-soft p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-body font-medium text-primary-dark">建议挂到「{matchResult.candidates[0].name}」</p>
                  <span className="rounded-full bg-white/70 px-2.5 py-1 text-hint text-primary-dark">高置信度 {matchResult.candidates[0].confidence}%</span>
                </div>
                <p className="mt-2 text-body leading-6 text-primary-dark/85">理由：{matchResult.candidates[0].reason}</p>
              </div>
            ) : null}

            {matchResult.tier === 'medium' ? (
              <div role="radiogroup" aria-label="候选知识点" className="space-y-3">
                <p className="text-body text-ink">中置信度：请选择一个候选，AI 不会替你决定。</p>
                {matchResult.candidates.map((candidate) => (
                  <label
                    key={candidate.knowledgePointId}
                    className={`block cursor-pointer rounded-card border p-4 transition-colors ${
                      selectedPointId === candidate.knowledgePointId ? 'border-primary bg-primary-soft' : 'border-line bg-canvas/60'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      <input
                        type="radio"
                        name="knowledge-candidate"
                        className="mt-1"
                        checked={selectedPointId === candidate.knowledgePointId}
                        onChange={() => {
                          setSelectedPointId(candidate.knowledgePointId)
                          setCustomReason('')
                        }}
                        disabled={saving}
                      />
                      <div>
                        <p className="text-body font-medium text-ink">{candidate.name} · {candidate.confidence}%</p>
                        <p className="mt-1 text-hint leading-6 text-muted">理由：{candidate.reason}</p>
                      </div>
                    </div>
                  </label>
                ))}
              </div>
            ) : null}

            {matchResult.tier !== 'low' ? (
              <div className="rounded-card border border-line bg-canvas/60 p-4">
                <label htmlFor="custom-point" className="text-body font-medium text-ink">需要改挂？选择其他已有知识点</label>
                <select
                  id="custom-point"
                  className="mt-2 w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                  value={customSelection ? selectedPointId?.toString() ?? '' : ''}
                  onChange={(event) => {
                    setSelectedPointId(event.target.value ? Number(event.target.value) : matchResult.tier === 'high' ? matchResult.candidates[0]?.knowledgePointId ?? null : null)
                    setCustomReason('')
                  }}
                  disabled={saving || knowledgeState.status !== 'success'}
                >
                  <option value="">不改挂，使用上方候选</option>
                  {points
                    .filter((point) => !matchResult.candidates.some((candidate) => candidate.knowledgePointId === point.id))
                    .map((point) => <option key={point.id} value={point.id}>{point.name}</option>)}
                </select>
                {knowledgeState.status === 'error' ? (
                  <div className="mt-2 text-hint text-mastery-red">
                    <p>{knowledgeState.message}，暂不能改挂。</p>
                    <button type="button" className="mt-1 underline" onClick={reloadKnowledge}>重试加载知识点</button>
                  </div>
                ) : null}
              </div>
            ) : null}

            {customSelection ? (
              <div>
                <label htmlFor="custom-reason" className="text-body font-medium text-ink">人工改挂理由（必填）</label>
                <textarea
                  id="custom-reason"
                  rows={3}
                  maxLength={600}
                  value={customReason}
                  onChange={(event) => setCustomReason(event.target.value)}
                  disabled={saving}
                  placeholder="说明这道题为什么应挂到你选择的知识点。人工改挂不会沿用其他候选的置信度。"
                  className="mt-2 w-full resize-y rounded-lg border border-line bg-canvas/60 p-3 text-body leading-6 text-ink"
                />
              </div>
            ) : null}

            {matchResult.tier === 'low' && newPoint ? (
              <div className="rounded-card border border-line bg-canvas/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-body font-medium text-ink">低置信度：按新知识点处理</p>
                  <span className="rounded-full border border-line bg-white px-2.5 py-1 text-hint text-muted">最高匹配 {matchResult.confidence}%</span>
                </div>
                <p className="mt-1 text-hint text-muted">新点确认后才入库，掌握度从 20 起步（错题来源属于薄弱）；只有确有关系时才连接，无关时可作为独立知识点保存。</p>

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  <div>
                    <label htmlFor="new-point-name" className="text-hint font-medium text-ink">知识点名称</label>
                    <input
                      id="new-point-name"
                      value={newPoint.name}
                      maxLength={40}
                      onChange={(event) => updateNewPoint({ name: event.target.value })}
                      disabled={saving}
                      className="mt-1.5 w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                    />
                  </div>
                  <div>
                    <label htmlFor="new-point-subject" className="text-hint font-medium text-ink">学科</label>
                    <input
                      id="new-point-subject"
                      value={newPoint.subject}
                      maxLength={20}
                      list="new-point-subject-options"
                      placeholder="生物"
                      onChange={(event) => updateNewPoint({ subject: event.target.value })}
                      disabled={saving}
                      className="mt-1.5 w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                    />
                    <datalist id="new-point-subject-options">
                      <option value="生物" />
                      <option value="数学" />
                      <option value="物理" />
                    </datalist>
                  </div>
                  <div>
                    <label htmlFor="new-point-pitfall" className="text-hint font-medium text-ink">易错点</label>
                    <input
                      id="new-point-pitfall"
                      value={newPoint.pitfall}
                      maxLength={600}
                      onChange={(event) => updateNewPoint({ pitfall: event.target.value })}
                      disabled={saving}
                      className="mt-1.5 w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                    />
                  </div>
                </div>

                <label htmlFor="new-point-keys" className="mt-4 block text-hint font-medium text-ink">核心要点（每行一条）</label>
                <textarea
                  id="new-point-keys"
                  rows={4}
                  value={newPoint.keyPoints.join('\n')}
                  onChange={(event) => updateNewPoint({ keyPoints: event.target.value.split('\n') })}
                  disabled={saving}
                  className="mt-1.5 w-full resize-y rounded-lg border border-line bg-white p-2.5 text-body leading-6 text-ink"
                />

                <label htmlFor="new-point-reason" className="mt-4 block text-hint font-medium text-ink">已有知识点不适合的理由</label>
                <textarea
                  id="new-point-reason"
                  rows={3}
                  maxLength={600}
                  value={newPoint.reason}
                  onChange={(event) => updateNewPoint({ reason: event.target.value })}
                  disabled={saving}
                  className="mt-1.5 w-full resize-y rounded-lg border border-line bg-white p-2.5 text-body leading-6 text-ink"
                />

                {knowledgeState.status === 'success' ? (
                  <div className="mt-4 rounded-lg border border-line bg-white p-3.5">
                    {points.length === 0 ? (
                      <p className="text-hint text-muted">当前知识点库为空，这将作为第一个节点，无需选择前置或相邻关系。</p>
                    ) : (
                      <>
                        {newPoint.prerequisiteId === null && newPoint.relatedIds.length === 0 ? (
                          <p className="mb-3 rounded-lg border border-line bg-canvas/60 p-3 text-hint text-muted" role="status">
                            独立知识点：未建议真实关系，确认后将直接入库，不创建连线；如确有前置或相邻关系，可在下方手动选择。
                          </p>
                        ) : null}
                        <label htmlFor="new-point-prerequisite" className="text-hint font-medium text-ink">前置知识点（可选）</label>
                        <select
                          id="new-point-prerequisite"
                          value={newPoint.prerequisiteId?.toString() ?? ''}
                          onChange={(event) => {
                            const prerequisiteId = event.target.value ? Number(event.target.value) : null
                            setNewPoint((previous) => previous ? {
                              ...previous,
                              prerequisiteId,
                              relatedIds: previous.relatedIds.filter((id) => id !== prerequisiteId),
                            } : previous)
                          }}
                          disabled={saving}
                          className="mt-1.5 w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                        >
                          <option value="">无前置知识点</option>
                          {points.map((point) => <option key={point.id} value={point.id}>{point.name}</option>)}
                        </select>
                        <fieldset className="mt-3">
                          <legend className="text-hint font-medium text-ink">相邻知识点（可多选）</legend>
                          <div className="mt-2 grid gap-2 sm:grid-cols-2">
                            {points.map((point) => (
                              <label key={point.id} className="flex items-center gap-2 text-body text-muted">
                                <input
                                  type="checkbox"
                                  checked={newPoint.relatedIds.includes(point.id)}
                                  disabled={saving || newPoint.prerequisiteId === point.id}
                                  onChange={(event) => {
                                    const relatedIds = event.target.checked
                                      ? [...newPoint.relatedIds, point.id]
                                      : newPoint.relatedIds.filter((id) => id !== point.id)
                                    updateNewPoint({ relatedIds })
                                  }}
                                />
                                {point.name}
                              </label>
                            ))}
                          </div>
                        </fieldset>
                      </>
                    )}
                  </div>
                ) : (
                  <div className="mt-4 rounded-lg border border-mastery-red/30 bg-[#FBEFED] p-3 text-hint text-mastery-red">
                    <p>{knowledgeState.status === 'loading' || knowledgeState.status === 'idle' ? '正在读取已有知识点，完成后才能核对关系。' : knowledgeState.message}</p>
                    {knowledgeState.status === 'error' ? <button type="button" className="mt-1 underline" onClick={reloadKnowledge}>重试加载知识点</button> : null}
                  </div>
                )}

                <label htmlFor="relation-reason" className="mt-4 block text-hint font-medium text-ink">关系建议与理由（选择关系后必填）</label>
                <textarea
                  id="relation-reason"
                  rows={2}
                  maxLength={600}
                  value={newPoint.relationReason}
                  onChange={(event) => updateNewPoint({ relationReason: event.target.value })}
                  disabled={saving || points.length === 0}
                  placeholder="例如：先掌握二叉树遍历，再学习 AVL 的旋转调整。"
                  className="mt-1.5 w-full resize-y rounded-lg border border-line bg-white p-2.5 text-body leading-6 text-ink disabled:opacity-60"
                />
              </div>
            ) : null}

            <div className="flex flex-wrap items-end justify-between gap-3 rounded-card border border-line bg-canvas/60 p-4">
              <div>
                <label htmlFor="error-type" className="text-hint font-medium text-ink">这道题的错因</label>
                <select
                  id="error-type"
                  value={errorType}
                  onChange={(event) => setErrorType(event.target.value as MistakeErrorType)}
                  disabled={saving}
                  className="mt-1.5 block min-w-40 rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                >
                  {ERROR_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost" onClick={() => void handleMatch()} disabled={!canMatch}>重新匹配</button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    if (matchResult.tier === 'low') requireLogin(() => void handleConfirm())
                    else void handleConfirm()
                  }}
                  disabled={saving}
                >
                  {saving ? '正在写入…' : matchResult.tier === 'low' ? '确认新建知识点并挂载' : '确认挂载'}
                </button>
              </div>
            </div>
            <p className="text-right text-hint text-muted">确认后才写入错题，并把目标知识点的错题数 +1。</p>
          </div>
        ) : null}
      </section>

      <section className="card-surface mt-5 p-6">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-subtitle font-semibold">④ 已录入错题</h2>
            <p className="mt-1 text-hint text-muted">每条记录都保留挂载知识点、匹配理由、错因与时间，便于本人复核。</p>
          </div>
          <button type="button" className="btn-ghost shrink-0" onClick={() => setMistakeAttempt((attempt) => attempt + 1)}>刷新</button>
        </div>

        {visibleMistakesState.status === 'loading' ? (
          <div className="mt-4 space-y-3" role="status">
            <div className="h-16 animate-pulse rounded-card bg-canvas" />
            <div className="h-16 animate-pulse rounded-card bg-canvas" />
            <p className="text-hint text-muted">正在读取错题记录…</p>
          </div>
        ) : null}

        {visibleMistakesState.status === 'error' ? (
          <div className="mt-4 rounded-card border border-mastery-red/30 bg-[#FBEFED] p-4">
            <p className="text-body text-mastery-red">{visibleMistakesState.message}</p>
            <button type="button" className="btn-ghost mt-3" onClick={() => setMistakeAttempt((attempt) => attempt + 1)}>重试读取</button>
          </div>
        ) : null}

        {visibleMistakesState.status === 'success' && visibleMistakesState.data.length === 0 ? (
          <div className="mt-4 flex flex-col items-center gap-4 rounded-card border border-dashed border-line bg-canvas/60 px-6 py-10 text-center">
            <p className="text-body text-muted">{isGuest ? '登录后查看你的错题记录，游客状态不展示其他账号的数据' : '还没有错题，先录入一道错题试试'}</p>
            {isGuest ? <button type="button" className="btn-primary" onClick={() => openAuthDialog()}>登录/注册</button> : null}
          </div>
        ) : null}

        {visibleMistakesState.status === 'success' && visibleMistakesState.data.length > 0 ? (
          <div className="mt-4 space-y-3">
            {visibleMistakesState.data.map((mistake) => (
              <article key={mistake.id} className="rounded-card border border-line bg-canvas/60 p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="whitespace-pre-wrap text-body leading-6 text-ink">{mistake.content}</p>
                  <span className="shrink-0 text-hint text-muted">#{mistake.id}</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-hint text-muted">
                  <span>知识点：{mistake.knowledgePointName}</span>
                  <span>错因：{mistake.errorType ?? '未填写'}</span>
                  <span>
                    {mistake.matchConfidence === null ? '人工改挂（无 AI 分数）' : `置信度：${mistake.matchConfidence}%`}
                  </span>
                  <span>{formatTime(mistake.createdAt)}</span>
                </div>
                <details className="mt-2 text-hint text-muted">
                  <summary className="cursor-pointer hover:text-primary">查看挂载理由</summary>
                  <p className="mt-2 whitespace-pre-wrap leading-6">{mistake.matchReason}</p>
                </details>
                {mistake.knowledgePointId === null ? null : (
                  <Link
                    to={`/mistakes/${mistake.id}/diagnose`}
                    className="mt-3 inline-flex text-hint text-primary transition-colors hover:text-primary-dark"
                  >
                    讲解与复习 →
                  </Link>
                )}
              </article>
            ))}
          </div>
        ) : null}
      </section>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
