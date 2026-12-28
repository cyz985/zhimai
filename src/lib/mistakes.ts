import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'
import type {
  ConfirmMistakeOutcome,
  ConfirmMistakeRequest,
  MistakeMatchResult,
  MistakeRecord,
} from './types'

function toMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return '未知错误'
}

function assertRuntime(): void {
  if (!isTauriRuntime()) {
    throw new Error('当前在浏览器中预览，错题功能需要在桌面应用内使用')
  }
}

/** Qwen3 VL 只识别题干；识别提示词固定在后端常量中 */
export async function recognizeMistakeImage(base64: string, mimeType: string): Promise<string> {
  assertRuntime()
  try {
    return await invoke<string>('ai_recognize_mistake', {
      imageBase64: base64,
      mimeType,
    })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** DeepSeek 生成三档匹配建议，不写数据库 */
export async function matchMistake(text: string): Promise<MistakeMatchResult> {
  assertRuntime()
  try {
    return await invoke<MistakeMatchResult>('ai_match_mistake', { text })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 用户确认后才写入错题与知识点关联 */
export async function confirmMistake(
  request: ConfirmMistakeRequest,
): Promise<ConfirmMistakeOutcome> {
  assertRuntime()
  try {
    return await invoke<ConfirmMistakeOutcome>('confirm_mistake', { request })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

export async function fetchMistakes(): Promise<MistakeRecord[]> {
  assertRuntime()
  try {
    return await invoke<MistakeRecord[]>('list_mistakes')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 删除一道错题：后端会连带删除诊断并回退知识点错题数 */
export async function deleteMistake(mistakeId: number): Promise<void> {
  assertRuntime()
  try {
    await invoke<void>('delete_mistake', { mistakeId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 用户选定错因后写入，之后页面只显示结果 */
export async function setMistakeErrorType(mistakeId: number, errorType: string): Promise<void> {
  assertRuntime()
  try {
    await invoke<void>('set_mistake_error_type', { mistakeId, errorType })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}
