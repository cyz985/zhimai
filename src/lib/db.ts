import { invoke } from '@tauri-apps/api/core'
import type { DbHealth } from './types'

/** 在普通浏览器里跑 Vite dev server 时没有 Tauri 注入，需要提前识别 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Rust 侧错误统一为 { kind, message, retryable }，这里只取可读文案 */
function toMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (isRecord(error) && typeof error.message === 'string') return error.message
  return '未知错误'
}

/**
 * 读取本地 SQLite 健康状态（数据库文件路径、已建表、知识点数量）。
 * 该调用同时是「数据库连接可用」的冒烟测试。
 */
export async function fetchDbHealth(): Promise<DbHealth> {
  if (!isTauriRuntime()) {
    throw new Error('当前在浏览器中预览，未连接本地数据库')
  }
  try {
    return await invoke<DbHealth>('db_health')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}
