import { useState } from 'react'
import SkeletonNotice from '../components/feedback/SkeletonNotice'
import PageShell from '../components/layout/PageShell'

const MAX_CHARS = 2000

export default function MistakeNewPage() {
  const [question, setQuestion] = useState('')

  return (
    <PageShell
      title="记录错题"
      description="拍下或粘贴做错的题，AI 会判断它属于哪个知识点，并给出错在哪、怎么想的讲解。"
      backTo={{ to: '/', label: '返回知识图谱' }}
    >
      <SkeletonNotice>当前为项目骨架：错题录入页面已就位，识别、匹配与讲解能力将在 v2 迭代接入。</SkeletonNotice>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]">
        <section className="card-surface p-6">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-subtitle font-semibold">错题图片</h2>
            <span className="rounded-full border border-line bg-canvas px-2.5 py-1 text-hint text-muted">v2 接入</span>
          </div>

          <div className="mt-5 flex flex-col items-center justify-center gap-3 rounded-card border border-dashed border-line bg-canvas/60 px-6 py-14 text-center">
            <svg width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
              <rect x="7.5" y="7.5" width="25" height="25" rx="5" stroke="#B7BDB9" strokeWidth="1.4" />
              <path d="M15 20.5l3.5 3.5L26 16.5" stroke="#B7BDB9" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <p className="text-body text-muted">拍下题目，或把图片拖进来</p>
            <button type="button" className="btn-ghost" disabled title="图片识别（Qwen3 VL）将在 v2 迭代接入">
              选择图片
            </button>
          </div>

          <div className="mt-5 rounded-lg border border-line bg-canvas/60 px-4 py-3">
            <p className="text-body font-medium text-ink">匹配分三档，不会黑箱自动挂载</p>
            <ul className="mt-2 space-y-1.5 text-hint text-muted">
              <li>置信度 ≥ 80%：给出建议知识点，一键确认即可挂载</li>
              <li>置信度 50%–80%：列出候选知识点，由你选择挂到哪个</li>
              <li>置信度 &lt; 50%：生成新知识点草稿，你确认后才入库</li>
            </ul>
          </div>
        </section>

        <section className="card-surface p-6">
          <div className="flex items-start justify-between gap-3">
            <h2 className="text-subtitle font-semibold">题干</h2>
            <span className="text-hint text-muted">
              {question.length} / {MAX_CHARS}
            </span>
          </div>

          <textarea
            value={question}
            onChange={(event) => setQuestion(event.target.value.slice(0, MAX_CHARS))}
            rows={9}
            placeholder={'粘贴题目文本，或先拍照识别再修改，例如：\n已知二叉树的先序序列为 ABDECF，中序序列为 DBEAFC，求后序序列。'}
            className="mt-4 w-full resize-y rounded-lg border border-line bg-canvas/60 p-3.5 text-body leading-7 text-ink placeholder:text-muted/60"
          />

          <div className="mt-2 flex items-center justify-between text-hint text-muted">
            <span>图片和题干至少填一项</span>
            <button
              type="button"
              onClick={() => setQuestion('')}
              className="transition-colors hover:text-primary disabled:cursor-not-allowed disabled:text-muted/50"
              disabled={question.length === 0}
            >
              清空
            </button>
          </div>

          <button
            type="button"
            className="btn-primary mt-4 w-full justify-center"
            disabled
            title="错题匹配（DeepSeek）将在 v2 迭代接入"
          >
            匹配知识点
          </button>
          <p className="mt-2 text-center text-hint text-muted">
            骨架版本暂不调用模型：接入后会先给出候选知识点与置信度、理由，你确认后才挂载并生成讲解。
          </p>
        </section>
      </div>
    </PageShell>
  )
}
