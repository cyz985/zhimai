import { useCallback, useEffect, useState } from 'react'
import Toast from '../components/feedback/Toast'
import type { ToastTone } from '../components/feedback/Toast'
import PageShell from '../components/layout/PageShell'
import { fetchApiKeyStatus, saveApiKeys, testDeepSeekKey } from '../lib/settings'
import type { ApiKeyStatus, AsyncState, KeySource } from '../lib/types'

const SOURCE_LABEL: Record<KeySource, string> = {
  config: '来自本地配置文件',
  env: '来自 .env 环境变量',
  missing: '未配置',
}

const SOURCE_STYLE: Record<KeySource, string> = {
  config: 'border-primary/30 bg-primary-soft text-primary-dark',
  env: 'border-line bg-canvas text-muted',
  missing: 'border-mastery-red/25 bg-mastery-red/10 text-mastery-red',
}

interface KeyFieldProps {
  id: string
  label: string
  badge: string
  placeholder: string
  hint: string
  value: string
  masked: string
  source: KeySource
  visible: boolean
  disabled: boolean
  onChange: (value: string) => void
  onToggleVisible: () => void
}

/** 单个 Key 输入框：默认密码态，已保存的值只以「头尾打码」形式出现在占位符里 */
function KeyField({
  id,
  label,
  badge,
  placeholder,
  hint,
  value,
  masked,
  source,
  visible,
  disabled,
  onChange,
  onToggleVisible,
}: KeyFieldProps) {
  const configured = source !== 'missing'

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="field-label">
          {label}
        </label>
        <span className="rounded-full border border-line bg-canvas px-2 py-0.5 text-hint text-muted">{badge}</span>
        <span className={`rounded-full border px-2 py-0.5 text-hint ${SOURCE_STYLE[source]}`}>
          {configured ? `已配置 · ${SOURCE_LABEL[source]}` : SOURCE_LABEL[source]}
        </span>
      </div>

      <div className="mt-2 flex items-stretch gap-2">
        <input
          id={id}
          type={visible ? 'text' : 'password'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={configured ? `已保存：${masked}（留空保持不变）` : placeholder}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          className="min-w-0 flex-1 rounded-lg border border-line bg-canvas/60 px-3.5 py-2.5 font-mono text-body text-ink placeholder:font-sans placeholder:text-muted/70 disabled:cursor-not-allowed disabled:text-muted"
        />
        <button
          type="button"
          onClick={onToggleVisible}
          aria-pressed={visible}
          aria-label={visible ? `隐藏${label}` : `显示${label}`}
          className="btn-ghost shrink-0 px-3 py-2"
        >
          {visible ? '隐藏' : '显示'}
        </button>
      </div>

      <p className="mt-1.5 field-hint">{hint}</p>
    </div>
  )
}

export default function SettingsPage() {
  const [status, setStatus] = useState<AsyncState<ApiKeyStatus>>({ status: 'loading' })
  const [deepseekKey, setDeepseekKey] = useState('')
  const [siliconflowKey, setSiliconflowKey] = useState('')
  const [deepseekVisible, setDeepseekVisible] = useState(false)
  const [siliconflowVisible, setSiliconflowVisible] = useState(false)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [toast, setToast] = useState<{ tone: ToastTone; message: string } | null>(null)

  const closeToast = useCallback(() => setToast(null), [])

  const reload = useCallback(async () => {
    try {
      const next = await fetchApiKeyStatus()
      setStatus({ status: 'success', data: next })
    } catch (error) {
      setStatus({
        status: 'error',
        message: error instanceof Error ? error.message : '读取本地配置失败',
      })
    }
  }, [])

  useEffect(() => {
    void reload()
  }, [reload])

  const current = status.status === 'success' ? status.data : null
  const dirty = deepseekKey.trim().length > 0 || siliconflowKey.trim().length > 0
  const canTest = deepseekKey.trim().length > 0 || current?.deepseekConfigured === true
  const busy = saving || testing

  /** 保存：留空的字段保持原值，保存后立即生效，不需要重启应用 */
  const handleSave = async () => {
    if (!dirty || busy) return
    setSaving(true)
    try {
      const next = await saveApiKeys({
        deepseekApiKey: deepseekKey.trim(),
        siliconflowApiKey: siliconflowKey.trim(),
      })
      setStatus({ status: 'success', data: next })
      setDeepseekKey('')
      setSiliconflowKey('')
      setDeepseekVisible(false)
      setSiliconflowVisible(false)
      setToast({ tone: 'success', message: `已保存到 ${next.configPath}，立即生效，无需重启` })
    } catch (error) {
      // 保存失败不动输入框，用户改完可以再点一次
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '保存失败，请稍后重试',
      })
    } finally {
      setSaving(false)
    }
  }

  /** 测试连接：优先用输入框里还没保存的 Key，没填就用当前生效的那一份 */
  const handleTest = async () => {
    if (busy) return
    setTesting(true)
    try {
      const result = await testDeepSeekKey(deepseekKey.trim() || undefined)
      setToast({ tone: result.ok ? 'success' : 'error', message: result.message })
    } catch (error) {
      setToast({
        tone: 'error',
        message: error instanceof Error ? error.message : '测试连接失败，请稍后重试',
      })
    } finally {
      setTesting(false)
    }
  }

  return (
    <PageShell
      title="设置"
      description="在这里填写你自己的 API Key。Key 只保存在本机，用于调用 DeepSeek 与硅基流动。"
      backTo={{ to: '/', label: '返回知识图谱' }}
      actions={
        <span className="text-hint text-muted">
          {status.status === 'loading' ? '正在读取本地配置…' : null}
        </span>
      }
    >
      <div className="mx-auto flex w-full max-w-[760px] flex-col gap-5">
        {current && !current.deepseekConfigured ? (
          <div className="rounded-card border border-accent/30 bg-accent/5 p-4">
            <p className="text-body font-semibold text-accent">请先填写 API Key</p>
            <p className="mt-1 text-body text-muted">
              没有 DeepSeek Key 时，生成知识卡、错题讲解、复习计划都无法使用。填好点「保存」即生效，不用重启。
            </p>
          </div>
        ) : null}

        {status.status === 'error' ? (
          <div className="card-surface flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-body text-mastery-red">读取本地配置失败：{status.message}</p>
            <button type="button" className="btn-ghost" onClick={() => void reload()}>
              重试
            </button>
          </div>
        ) : null}

        <section className="card-surface flex flex-col gap-6 p-6">
          <div>
            <h2 className="text-subtitle font-semibold">API Key</h2>
            <p className="mt-1 text-hint text-muted">
              Key 会写入本地配置文件 {current ? current.configPath : 'D:\\zhimai-data\\config.json'}；设置页保存的 Key 优先于 .env。
            </p>
          </div>

          <KeyField
            id="deepseek-api-key"
            label="DeepSeek API Key"
            badge="必填 · 文字生成"
            placeholder="sk-..."
            hint="用于生成知识卡、错题讲解、复习计划。请到你自己的 DeepSeek 账号申请并自行付费。"
            value={deepseekKey}
            masked={current?.deepseekMasked ?? ''}
            source={current?.deepseekSource ?? 'missing'}
            visible={deepseekVisible}
            disabled={saving}
            onChange={setDeepseekKey}
            onToggleVisible={() => setDeepseekVisible((previous) => !previous)}
          />

          <KeyField
            id="siliconflow-api-key"
            label="硅基流动 API Key"
            badge="可选 · 拍照识别"
            placeholder="sk-..."
            hint="只有拍照识别笔记或错题时才用得上；不填也能用全部文字功能。"
            value={siliconflowKey}
            masked={current?.siliconflowMasked ?? ''}
            source={current?.siliconflowSource ?? 'missing'}
            visible={siliconflowVisible}
            disabled={saving}
            onChange={setSiliconflowKey}
            onToggleVisible={() => setSiliconflowVisible((previous) => !previous)}
          />

          <div className="flex flex-wrap items-center gap-3 border-t border-line pt-5">
            <button
              type="button"
              className="btn-primary"
              onClick={() => void handleSave()}
              disabled={!dirty || busy}
            >
              {saving ? '正在保存…' : '保存'}
            </button>
            <button
              type="button"
              className="btn-ghost"
              onClick={() => void handleTest()}
              disabled={busy || !canTest}
            >
              {testing ? '正在测试…' : '测试连接'}
            </button>
            <span className="text-hint text-muted">
              {dirty
                ? '保存只写入本机 config.json，不会上传到任何服务器'
                : '输入新的 Key 才能保存；留空表示保持现有 Key 不变'}
            </span>
          </div>

          {!canTest ? (
            <p className="-mt-3 text-hint text-muted">先填写 Key 或完成一次保存，才能测试连接。</p>
          ) : null}
        </section>

        <section className="card-surface p-6">
          <h2 className="text-subtitle font-semibold">关于这个 Key</h2>
          <ul className="mt-3 list-disc space-y-2 pl-5 text-body text-muted">
            <li>这个 Key 需要你自己申请、自己付费：知脉不提供共享 Key，也不代付额度。</li>
            <li>
              Key 只保存在本机
              <span className="mx-1 font-mono text-ink">{current ? current.configPath : 'config.json'}</span>
              下，不会上传；该文件已写进 .gitignore，不会被提交到仓库。
            </li>
            <li>界面上只显示头尾，完整 Key 不会回显；即使是本应用也只在你点「测试连接」时使用它。</li>
            <li>DeepSeek 返回鉴权失败时，先来这里确认 Key 是否复制完整、是否有对应模型的权限。</li>
          </ul>
        </section>
      </div>

      {toast ? <Toast tone={toast.tone} message={toast.message} onClose={closeToast} /> : null}
    </PageShell>
  )
}
