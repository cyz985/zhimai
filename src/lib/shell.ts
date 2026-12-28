import { openUrl } from '@tauri-apps/plugin-opener'
import { isTauriRuntime } from './db'

/** B 站综合搜索：v2 只拼这一个地址，词全部走 encodeURIComponent，避免中文与符号出错 */
export function bilibiliSearchUrl(keyword: string): string {
  return `https://search.bilibili.com/all?keyword=${encodeURIComponent(keyword)}`
}

/**
 * 用系统默认浏览器打开外部链接。
 * 电脑端与安卓端都走 opener 插件调起系统浏览器；浏览器预览时退回新标签页，不出现「点了没反应」的死按钮。
 */
export async function openInBrowser(url: string): Promise<void> {
  if (!isTauriRuntime()) {
    window.open(url, '_blank', 'noopener,noreferrer')
    return
  }
  await openUrl(url)
}
