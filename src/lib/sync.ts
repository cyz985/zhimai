//! 数据同步：把「数据库快照 + 本地复习记录」打包交换，主机与客户端共用这套逻辑。

import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'

const REVIEW_PREFIX = 'zhimai.review-records:'
const BASE_KEY = 'zhimai.sync-base'
const CODE_KEY = 'zhimai.sync-code'
export const SYNC_DONE_KEY = 'zhimai.sync-done'

export interface SyncReply {
  action: 'uploaded' | 'downloaded' | 'insync'
  snapshot: string | null
  serverHash: string
}

export interface SyncRole {
  role: 'host' | 'client'
  code: string | null
}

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
    throw new Error('当前在浏览器中预览，数据同步需要在桌面应用或手机应用内使用')
  }
}

/** FNV-1a：只用来判断快照有没有变化，不做安全用途 */
function fnv1a(input: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function readReviewRecords(): Record<string, string> {
  const records: Record<string, string> = {}
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (!key || !key.startsWith(REVIEW_PREFIX)) continue
      const value = window.localStorage.getItem(key)
      if (value !== null) records[key.slice(REVIEW_PREFIX.length)] = value
    }
  } catch {
    // 隐私模式下读不到本地存储：当作没有复习记录
  }
  return records
}

/** 打一份本机快照：数据库四张表 + 复习记录，hash 用于协商 */
export async function buildLocalSnapshot(): Promise<{
  text: string
  hash: string
  isEmpty: boolean
}> {
  assertRuntime()
  let dbText: string
  try {
    dbText = await invoke<string>('export_backup')
  } catch (error) {
    throw new Error(toMessage(error))
  }
  const tables = (JSON.parse(dbText) as { tables?: Record<string, unknown[]> }).tables ?? {}
  const reviewRecords = readReviewRecords()
  const canonical = JSON.stringify({ tables, reviewRecords })
  const hash = fnv1a(canonical)
  const isEmpty =
    Object.values(tables).every((rows) => !Array.isArray(rows) || rows.length === 0) &&
    Object.keys(reviewRecords).length === 0
  const text = JSON.stringify({
    format: 'zhimai-sync',
    version: 1,
    exportedAt: new Date().toISOString(),
    reviewRecords,
    dbText,
  })
  return { text, hash, isEmpty }
}

/** 把收到的快照写进本机：先导入数据库，再整体替换本地复习记录 */
export async function applySnapshot(text: string): Promise<void> {
  assertRuntime()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('同步数据格式不正确')
  }
  const payload = parsed as {
    format?: unknown
    version?: unknown
    dbText?: unknown
    reviewRecords?: unknown
  }
  const records = payload.reviewRecords
  if (
    payload.format !== 'zhimai-sync' ||
    payload.version !== 1 ||
    typeof payload.dbText !== 'string' ||
    typeof records !== 'object' ||
    records === null ||
    Array.isArray(records)
  ) {
    throw new Error('同步数据格式不正确')
  }

  try {
    await invoke('import_backup', { backup: payload.dbText })
  } catch (error) {
    throw new Error(toMessage(error))
  }

  try {
    const stale: string[] = []
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index)
      if (key && key.startsWith(REVIEW_PREFIX)) stale.push(key)
    }
    stale.forEach((key) => window.localStorage.removeItem(key))
    Object.entries(records as Record<string, unknown>).forEach(([id, value]) => {
      if (typeof value === 'string') window.localStorage.setItem(REVIEW_PREFIX + id, value)
    })
  } catch {
    // 本地存储写失败不影响数据库已经同步完成
  }
}

export function syncBaseHash(): string | null {
  try {
    return window.localStorage.getItem(BASE_KEY)
  } catch {
    return null
  }
}

export function saveSyncBase(hash: string): void {
  try {
    window.localStorage.setItem(BASE_KEY, hash)
  } catch {
    // 记不住基线只影响下次的覆盖判断，不阻塞同步
  }
}

export function storedSyncCode(): string | null {
  try {
    return window.localStorage.getItem(CODE_KEY)
  } catch {
    return null
  }
}

export function saveSyncCode(code: string): void {
  try {
    window.localStorage.setItem(CODE_KEY, code)
  } catch {
    // 存不住就下次再输一次
  }
}

export function clearSyncCode(): void {
  try {
    window.localStorage.removeItem(CODE_KEY)
  } catch {
    // 清不掉也不影响本次提示
  }
}

export async function getSyncRole(): Promise<SyncRole> {
  assertRuntime()
  try {
    return await invoke<SyncRole>('sync_role')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

export async function negotiateLocal(input: {
  contentHash: string
  baseHash: string | null
  isEmpty: boolean
  snapshot: string
}): Promise<SyncReply> {
  assertRuntime()
  try {
    return await invoke<SyncReply>('sync_negotiate_local', {
      contentHash: input.contentHash,
      baseHash: input.baseHash,
      isEmpty: input.isEmpty,
      snapshot: input.snapshot,
    })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

export async function discoverHost(): Promise<string> {
  assertRuntime()
  try {
    return await invoke<string>('sync_discover_host')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

export async function pushRemote(input: {
  host: string
  code: string
  contentHash: string
  baseHash: string | null
  isEmpty: boolean
  snapshot: string
}): Promise<SyncReply> {
  assertRuntime()
  try {
    return await invoke<SyncReply>('sync_push_remote', {
      host: input.host,
      code: input.code,
      contentHash: input.contentHash,
      baseHash: input.baseHash,
      isEmpty: input.isEmpty,
      snapshot: input.snapshot,
    })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}
