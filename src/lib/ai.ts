import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'

export type ChatRole = 'system' | 'user' | 'assistant'

export interface ChatMessage {
  role: ChatRole
  content: string
}

export type AiFailureKind =
  | 'ai_config'
  | 'ai_auth'
  | 'ai_network'
  | 'ai_timeout'
  | 'ai_rate_limit'
  | 'ai_upstream'
  | 'invalid_input'
  | 'unknown'

const KNOWN_KINDS: ReadonlySet<string> = new Set<AiFailureKind>([
  'ai_config',
  'ai_auth',
  'ai_network',
  'ai_timeout',
  'ai_rate_limit',
  'ai_upstream',
  'invalid_input',
  'unknown',
])

/** 调用失败时的统一结构，界面据此决定提示文案与「重试」按钮是否可用 */
export class AiError extends Error {
  readonly kind: AiFailureKind
  readonly retryable: boolean

  constructor(failure: { kind: AiFailureKind; message: string; retryable: boolean }) {
    super(failure.message)
    this.name = 'AiError'
    this.kind = failure.kind
    this.retryable = failure.retryable
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function toKind(value: unknown): AiFailureKind {
  return typeof value === 'string' && KNOWN_KINDS.has(value) ? (value as AiFailureKind) : 'unknown'
}

/** Rust 侧错误是 { kind, message, retryable }，字符串错误则退化为 unknown */
function toAiError(error: unknown): AiError {
  if (error instanceof AiError) return error
  if (isRecord(error)) {
    return new AiError({
      kind: toKind(error.kind),
      message: typeof error.message === 'string' ? error.message : 'AI 调用失败，请稍后重试',
      retryable: error.retryable === true,
    })
  }
  if (typeof error === 'string') {
    return new AiError({ kind: 'unknown', message: error, retryable: true })
  }
  return new AiError({ kind: 'unknown', message: 'AI 调用失败，请稍后重试', retryable: true })
}

function assertRuntime(): void {
  if (!isTauriRuntime()) {
    throw new AiError({
      kind: 'ai_network',
      message: '当前在浏览器中预览，AI 能力需要在桌面应用内使用',
      retryable: false,
    })
  }
}

/**
 * 文本任务（笔记结构化、错题讲解、追问诊断、复习计划共用）。
 * 失败会抛 AiError，调用方不要清空用户的输入，只提示即可。
 */
export async function chatWithDeepSeek(messages: ChatMessage[]): Promise<string> {
  assertRuntime()
  try {
    return await invoke<string>('ai_chat', { messages })
  } catch (error) {
    throw toAiError(error)
  }
}

export interface DescribeImageInput {
  /** 纯 base64，或 data:image/...;base64, 前缀形式均可 */
  base64: string
  mimeType?: string
  prompt?: string
}

/**
 * 图生文：把笔记 / 错题照片转成文字（Qwen3 VL，经硅基流动）。
 * 单张图片上限 10MB，超限会以 invalid_input 返回。
 */
export async function describeImageWithQwen({
  base64,
  mimeType,
  prompt,
}: DescribeImageInput): Promise<string> {
  assertRuntime()
  try {
    return await invoke<string>('ai_describe_image', {
      imageBase64: base64,
      mimeType: mimeType ?? null,
      prompt: prompt ?? null,
    })
  } catch (error) {
    throw toAiError(error)
  }
}

/**
 * B 站搜索词推荐：只负责给词，拼链接与打开浏览器由前端做。
 * 失败时抛 AiError，调用方用知识点名兜底，保证按钮永远可点。
 */
export async function recommendSearchWords(knowledgeName: string, subject: string): Promise<string[]> {
  assertRuntime()
  try {
    const words = await invoke<string[]>('recommend_search_words', {
      knowledgeName,
      subject,
    })
    return words.map((word) => word.trim()).filter((word) => word.length > 0)
  } catch (error) {
    throw toAiError(error)
  }
}

/** 便于界面按类型分支：失败是否值得让用户点重试 */
export function isRetryable(error: unknown): boolean {
  return error instanceof AiError ? error.retryable : false
}
