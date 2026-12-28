import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'
import type { CreateCardsOutcome, KnowledgeCard, KnowledgePointNode, NoteCardDraft } from './types'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Rust 侧错误统一为 { kind, message, retryable }，这里只取可读文案 */
function toMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (isRecord(error) && typeof error.message === 'string') return error.message
  return '未知错误'
}

function assertRuntime(): void {
  if (!isTauriRuntime()) {
    throw new Error('当前在浏览器中预览，知识卡功能需要在桌面应用内使用')
  }
}

/** 笔记正文 → 知识卡草稿。只调模型，不写库；返回空数组表示这段文字拆不出知识点 */
export async function structureNote(text: string): Promise<NoteCardDraft[]> {
  assertRuntime()
  try {
    return await invoke<NoteCardDraft[]>('ai_structure_note', { text })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 用户确认后写库：Rust 侧单事务完成去重、插入与前置关系解析，数量不设上限 */
export async function createKnowledgeCards(cards: NoteCardDraft[]): Promise<CreateCardsOutcome> {
  assertRuntime()
  try {
    return await invoke<CreateCardsOutcome>('create_knowledge_cards', { cards })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 删除知识点：后端连带删除下面的错题与诊断，并返回这些错题 id */
export async function deleteKnowledgePoint(
  pointId: number,
): Promise<{ deletedMistakeIds: number[] }> {
  assertRuntime()
  try {
    return await invoke<{ deletedMistakeIds: number[] }>('delete_knowledge_point', { pointId })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 图谱节点列表：首页据此渲染节点与前置连线 */
export async function fetchKnowledgePoints(): Promise<KnowledgePointNode[]> {
  assertRuntime()
  try {
    return await invoke<KnowledgePointNode[]>('list_knowledge_points')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 知识卡列表：含核心要点、记忆提示与自测题，供列表页完整展示 */
export async function fetchKnowledgeCards(): Promise<KnowledgeCard[]> {
  assertRuntime()
  try {
    return await invoke<KnowledgeCard[]>('list_knowledge_cards')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}
