﻿import { useCallback, useEffect, useRef, useState } from 'react'
import type { ChangeEvent, DragEvent } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { useKnowledgePoints } from '../features/graph/useKnowledgePoints'
import { requireLogin, useAuthState } from '../lib/auth'
import { readDraft, writeDraft } from '../lib/draft-store'
import { compressImageIfNeeded } from '../lib/image'
import { confirmMistake, fetchMistakes, matchMistake, recognizeMistakeImage } from '../lib/mistakes'
import type {
  AsyncState,
  ConfirmMistakeOutcome,
  ConfirmMistakeRequest,
  MistakeErrorType,
  MistakeMatchResult,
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

export default function MistakeNewPage() {
  const [question, setQuestion] = useState(() => readDraft(DRAFT_KEY))
  const [recognized, setRecognized] = useState<{ text: string; from: string } | null>(null)
  const [ocrBusy, setOcrBusy] = useState(false)
  const [pendingOcrFile, setPendingOcrFile] = useState<File | null>(null)
  const [matchState, setMatchState] = useState<AsyncState<MistakeMatchResult>>({ status: 'idle' })
  const [selectedPointId, setSelectedPointId] = useState<number | null>(null)
  const [customReason, setCustomReason] = useState('')
  const [newPoint, setNewPoint] = useState<NewKnowledgePointDraft | null>(null)
  /** 低置信度下的取舍：默认挂到已有知识点，只有用户主动切到新建才建新节点 */
  const [lowMode, setLowMode] = useState<'attach' | 'new'>('attach')
  const [errorType, setErrorType] = useState<MistakeErrorType>('概念不清')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<ConfirmMistakeOutcome | null>(null)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const cameraInputRef = useRef<HTMLInputElement>(null)
  /** 手机端（粗指针或窄视口）才分「拍照识别 / 从相册选择」两个入口 */
  const [mobileEntry] = useState(
    () => window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768,
  )
  const navigate = useNavigate()
  const { state: knowledgeState, reload: reloadKnowledge } = useKnowledgePoints()
  const { user, ready } = useAuthState()

  const isGuest = ready && user === null
  const points = user !== null && knowledgeState.status === 'success' ? knowledgeState.data : []
  const matchResult = isGuest ? null : matchState.status === 'success' ? matchState.data : null
  const matching = matchState.status === 'loading'
  const selectedCandidate = matchResult?.candidates.find(
    (candidate) => candidate.knowledgePointId === selectedPointId,
  )
  const customSelection = selectedPointId !== null && !selectedCandidate
  const canMatch = question.trim().length > 0 && !ocrBusy && !matching && !saving

  useEffect(() => {
    writeDraft(DRAFT_KEY, question)
  }, [question])

  const closeToast = useCallback(() => setToast(null), [])

  /** 刚挂载成功的错题优先，否则取最近录入的一道（后端按 id DESC 返回） */
  const handleEnterDiagnose = () => {
    if (saved?.mistake.id) {
      navigate(`/mistakes/${saved.mistake.id}/diagnose`)
      return
    }

    requireLogin(() => {
      void (async () => {
        try {
          const list = await fetchMistakes()
          const first = list[0]
          if (first) navigate(`/mistakes/${first.id}/diagnose`)
          else setToast({ tone: 'error', message: '暂无错题' })
        } catch (error) {
          setToast({ tone: 'error', message: error instanceof Error ? error.message : '读取错题失败' })
        }
      })()
    })
  }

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

  /** 识别成功即填入题干并自动匹配，不需要手动采用识别结果 */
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
      // 手机拍的大图先压缩，识别用压缩后的这份
      const prepared = await compressImageIfNeeded(file)
      const dataUrl = await readFileAsDataUrl(prepared)
      const text = await recognizeMistakeImage(dataUrl, prepared.type)
      const cleanText = text.trim()
      if (!cleanText) throw new Error('图片中没有识别出题目文字，请换一张更清晰的图片')
      setRecognized({ text: cleanText, from: file.name })
      setPendingOcrFile(null)
      updateQuestion(cleanText)
      await handleMatch(cleanText)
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
    if (file) requireLogin(() => void runImageOcr(file))
  }

  /** 拍照与相册两个入口共用同一套读图识别流程 */
  const handlePickFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    // 清空 value，同一张图可以再选一次
    event.target.value = ''
    if (file) requireLogin(() => void runImageOcr(file))
  }

  /** 匹配只产生建议，成功也不会写库；sourceText 可指定题干来源 */
  const handleMatch = async (sourceText: string = question) => {
    if (sourceText.trim().length === 0 || matching || saving) return
    setMatchState({ status: 'loading' })
    setSaved(null)
    setSelectedPointId(null)
    setCustomReason('')
    setNewPoint(null)
    try {
      const result = await matchMistake(sourceText.trim())
      setMatchState({ status: 'success', data: result })
      if (result.tier === 'high') {
        setSelectedPointId(result.candidates[0]?.knowledgePointId ?? null)
      }
      if (result.tier === 'low') {
        // 低置信度也先走「挂到已有知识点」：有候选就默认选最高分那条，没有就留空让用户自己选
        setLowMode('attach')
        setSelectedPointId(result.candidates[0]?.knowledgePointId ?? null)
        // 新知识点草稿先存着，用户切到「新建知识点」时才展示表单
        setNewPoint(result.newPoint)
      }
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
    if (matchResult.tier === 'low' && lowMode === 'new') {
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
        setToast({ tone: 'error', message: '请先选择一个已有知识点，或点「新建知识点」' })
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
      reloadKnowledge()
      setToast({
        tone: 'success',
        message:
          request.newPoint !== null
            ? `已新建知识点「${outcome.mistake.knowledgePointName}」并挂载错题，知识森林新增一朵小花`
            : `已挂到「${outcome.mistake.knowledgePointName}」，该知识点错题数现为 ${outcome.knowledgePointMistakesCount}`,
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
      title="我的错题本"
      backTo={{ to: '/', label: '返回知识森林' }}
      scene="mistake"
    >
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section className="card-surface p-6">
          <h2 className="text-subtitle font-semibold">拍照 / 上传错题图片</h2>
          <p className="mt-1 text-hint text-muted">支持 JPG / PNG / WEBP，单张不超过 10MB</p>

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
            {mobileEntry ? (
              <div className="flex w-full flex-wrap justify-center gap-2">
                <button
                  type="button"
                  className="btn-primary min-h-[44px] flex-1 justify-center"
                  onClick={() => cameraInputRef.current?.click()}
                  disabled={ocrBusy || matching || saving}
                >
                  {ocrBusy ? '识别中…' : '拍照识别'}
                </button>
                <button
                  type="button"
                  className="btn-ghost min-h-[44px] flex-1 justify-center"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={ocrBusy || matching || saving}
                >
                  从相册选择
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn-ghost"
                onClick={() => fileInputRef.current?.click()}
                disabled={ocrBusy || matching || saving}
              >
                {ocrBusy ? '识别中…' : '拍照 / 选择图片'}
              </button>
            )}
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={handlePickFile}
            />
            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              className="hidden"
              onChange={handlePickFile}
            />
          </div>

          {pendingOcrFile && !ocrBusy ? (
            <div className="mt-4 rounded-card border border-mastery-red/30 bg-[#FBEFED] p-4" role="alert">
              <p className="text-body text-mastery-red">图片「{pendingOcrFile.name}」尚未识别成功，已为你保留。</p>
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

          <button type="button" className="btn-primary mt-4 w-full justify-center" onClick={() => void handleMatch()} disabled={!canMatch}>
            {matching ? '正在比对知识点…' : '匹配知识点'}
          </button>
        </section>

        <section className="card-surface flex flex-col p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-subtitle font-semibold">粘贴错题题干</h2>
              <p className="mt-1 text-hint text-muted">字数不得超过2000</p>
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
        </section>
      </div>

      <section className="card-surface mt-5 p-6">
        <div>
          <h2 className="text-subtitle font-semibold">核对匹配知识点</h2>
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
            暂无匹配结果，点击「匹配知识点」查看匹配知识点
          </div>
        ) : null}

        {matchState.status === 'loading' ? (
          <div className="mt-4 space-y-3" role="status" aria-live="polite">
            <div className="h-4 w-2/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-4/5 animate-pulse rounded bg-line" />
            <div className="h-4 w-3/5 animate-pulse rounded bg-line" />
          </div>
        ) : null}

        {matchState.status === 'error' ? (
          <div className="mt-4 rounded-card border border-mastery-red/30 bg-[#FBEFED] p-4">
            <p className="text-body text-mastery-red">{matchState.message}</p>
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

            {matchResult.tier === 'low' ? (
              <div className="rounded-card border border-line bg-canvas/60 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-body font-medium text-ink">低置信度：优先挂到已有知识点，确实都不合适再新建</p>
                  <span className="rounded-full border border-line bg-white px-2.5 py-1 text-hint text-muted">最高匹配 {matchResult.confidence}%</span>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={lowMode === 'attach' ? 'btn-primary' : 'btn-ghost'}
                    onClick={() => setLowMode('attach')}
                    disabled={saving}
                  >
                    挂到已有知识点
                  </button>
                  <button
                    type="button"
                    className={lowMode === 'new' ? 'btn-primary' : 'btn-ghost'}
                    onClick={() => setLowMode('new')}
                    disabled={saving}
                  >
                    新建知识点（新增一朵小花）
                  </button>
                </div>

                {lowMode === 'attach' ? (
                  <div className="mt-4 space-y-4">
                    {matchResult.candidates.length > 0 ? (
                      <div role="radiogroup" aria-label="候选知识点" className="space-y-3">
                        <p className="text-body text-ink">选中一个已有知识点</p>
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
                                name="low-knowledge-candidate"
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

                    <div className="rounded-card border border-line bg-canvas/60 p-4">
                      <label htmlFor="low-custom-point" className="text-body font-medium text-ink">改挂到其他已有知识点</label>
                      <select
                        id="low-custom-point"
                        className="mt-2 w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                        value={customSelection ? selectedPointId?.toString() ?? '' : ''}
                        onChange={(event) => {
                          setSelectedPointId(
                            event.target.value
                              ? Number(event.target.value)
                              : matchResult.candidates[0]?.knowledgePointId ?? null,
                          )
                          setCustomReason('')
                        }}
                        disabled={saving || knowledgeState.status !== 'success'}
                      >
                        <option value="">不选，使用上方候选</option>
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

                    {customSelection ? (
                      <div>
                        <label htmlFor="low-custom-reason" className="text-body font-medium text-ink">人工改挂理由（必填）</label>
                        <textarea
                          id="low-custom-reason"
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
                  </div>
                ) : newPoint ? (
                  <div className="mt-4">
                    <p className="text-body font-medium text-ink">新建知识点（确认后会在知识森林新增一朵小花）</p>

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
                    {points.length === 0 ? null : (
                      <>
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
                ) : (
                  <p className="mt-3 text-hint text-mastery-red">新知识点草稿缺失，请重新匹配</p>
                )}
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
                  className="mt-1.5 block w-full rounded-lg border border-line bg-white p-2.5 text-body text-ink"
                >
                  {ERROR_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
                </select>
              </div>
              <div className="flex flex-wrap gap-2 max-md:flex-col">
                <button type="button" className="btn-ghost max-md:w-full max-md:justify-center" onClick={() => void handleMatch()} disabled={!canMatch}>重新匹配</button>
                <button
                  type="button"
                  className="btn-primary max-md:w-full max-md:justify-center"
                  onClick={() => {
                    if (matchResult.tier === 'low') requireLogin(() => void handleConfirm())
                    else void handleConfirm()
                  }}
                  disabled={saving}
                >
                  {saving
                    ? '正在写入…'
                    : matchResult.tier === 'low' && lowMode === 'new'
                      ? '确认新建知识点并挂载'
                      : '确认挂载'}
                </button>
              </div>
            </div>
          </div>
        ) : null}
      </section>

      <section className="card-surface mt-5 p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-subtitle font-semibold">历史错题</h2>
            <p className="mt-1 text-hint text-muted">点击查看历史记录</p>
          </div>
          <Link to="/mistakes" className="btn-primary">查看历史错题</Link>
        </div>
      </section>

      <section className="mt-5 flex justify-end">
        <button type="button" className="btn-primary" onClick={handleEnterDiagnose}>进入讲解</button>
      </section>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
