import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'
import type { ApiKeyStatus, ConnectionTest } from './types'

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
    throw new Error('当前在浏览器中预览，API Key 需要在桌面应用内配置')
  }
}

/** 读取 Key 状态：只拿到是否已配置、打码值与来源，完整 Key 不会回传前端 */
export async function fetchApiKeyStatus(): Promise<ApiKeyStatus> {
  assertRuntime()
  try {
    return await invoke<ApiKeyStatus>('get_api_key_status')
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 保存 Key：留空的字段保持不变（后端按「未填写」处理） */
export async function saveApiKeys(input: {
  deepseekApiKey?: string
  siliconflowApiKey?: string
}): Promise<ApiKeyStatus> {
  assertRuntime()
  try {
    return await invoke<ApiKeyStatus>('save_api_keys', {
      deepseekApiKey: input.deepseekApiKey ?? null,
      siliconflowApiKey: input.siliconflowApiKey ?? null,
    })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/**
 * 测试连接：传了 apiKey 就用输入框里还没保存的值试，
 * 没传则用当前生效的 Key（可能来自 config.json，也可能来自 .env）。
 */
export async function testDeepSeekKey(apiKey?: string): Promise<ConnectionTest> {
  assertRuntime()
  try {
    return await invoke<ConnectionTest>('test_deepseek_connection', {
      apiKey: apiKey ?? null,
    })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}
