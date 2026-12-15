/** 草稿统一存 localStorage，前缀固定为 draft:，提交成功后才清除 */
const PREFIX = 'draft:'

export function readDraft(key: string): string {
  try {
    return window.localStorage.getItem(`${PREFIX}${key}`) ?? ''
  } catch {
    // 隐私模式或存储被禁用时退化成纯内存编辑，不影响当前操作
    return ''
  }
}

/** 传空字符串即清除该草稿 */
export function writeDraft(key: string, value: string): void {
  try {
    if (value) window.localStorage.setItem(`${PREFIX}${key}`, value)
    else window.localStorage.removeItem(`${PREFIX}${key}`)
  } catch {
    // 同上：写不进存储不该打断用户
  }
}
