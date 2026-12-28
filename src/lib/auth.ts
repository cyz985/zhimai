import { useSyncExternalStore } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { isTauriRuntime } from './db'

/** 后端 users 表的对外投影：只有 id 与用户名，密码哈希不出后端 */
export interface UserAccount {
  id: number
  username: string
}

export interface AuthState {
  /** null = 游客：能逛界面，但看不到任何归属数据 */
  user: UserAccount | null
  /** 首次读取 config.json 是否完成，完成前不弹登录页，避免启动闪烁 */
  ready: boolean
  /** 登录 / 注册弹层是否打开 */
  dialogOpen: boolean
}

// 登录态只保留这一份：页面、弹层、写操作门控都订阅它，
// 登录成功后所有列表通过 hooks 重新取数，不会出现「A 页已登录、B 页还是游客」。
let state: AuthState = { user: null, ready: false, dialogOpen: false }
const listeners = new Set<() => void>()
/** 游客触发写操作时暂存的动作，登录成功后自动接着执行 */
let pendingAction: (() => void) | null = null

function setState(next: AuthState): void {
  state = next
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useAuthState(): AuthState {
  return useSyncExternalStore(subscribe, () => state)
}

/** 只关心用户 id 的页面 / hooks 用这个，避免订阅整个弹层状态 */
export function useAuthUser(): UserAccount | null {
  return useSyncExternalStore(subscribe, () => state.user)
}

function toMessage(error: unknown): string {
  if (typeof error === 'string') return error
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') return message
  }
  return '未知错误'
}

/**
 * 启动时读一次当前用户：浏览器预览 / 读取失败都按游客处理，不阻塞界面。
 * 返回值是最新一次 get_current_user 的结果，调用方可以直接据它判断登录态，
 * 不必依赖挂载时那次异步刷新留在内存里的旧状态。
 */
export async function refreshCurrentUser(): Promise<UserAccount | null> {
  if (!isTauriRuntime()) {
    setState({ ...state, user: null, ready: true })
    return null
  }
  try {
    const user = await invoke<UserAccount | null>('get_current_user')
    setState({ ...state, user, ready: true })
    return user
  } catch {
    setState({ ...state, user: null, ready: true })
    return null
  }
}

/** 打开登录 / 注册弹层；onSuccess 用于登录后自动继续被打断的操作 */
export function openAuthDialog(onSuccess?: () => void): void {
  pendingAction = onSuccess ?? null
  setState({ ...state, dialogOpen: true })
}

/** 关闭弹层 = 游客浏览：不写入任何登录态，数据仍为空 */
export function closeAuthDialog(): void {
  pendingAction = null
  setState({ ...state, dialogOpen: false })
}

/**
 * 写操作门控：已登录直接执行；游客先弹登录页，输入内容保留在原页面，
 * 登录成功后自动执行原动作（pendingAction），用户不必重填一遍。
 */
export function requireLogin(action: () => void): void {
  if (state.user) {
    action()
    return
  }
  openAuthDialog(action)
}

/** 注册：只建账号，不自动登录，由界面引导去登录 */
export async function registerAccount(username: string, password: string): Promise<UserAccount> {
  try {
    return await invoke<UserAccount>('register', { username, password })
  } catch (error) {
    throw new Error(toMessage(error))
  }
}

/** 登录：后端写 config.json 的 current_user，这里同步内存态并继续被打断的动作 */
export async function loginAccount(username: string, password: string): Promise<UserAccount> {
  let user: UserAccount
  try {
    user = await invoke<UserAccount>('login', { username, password })
  } catch (error) {
    throw new Error(toMessage(error))
  }

  const action = pendingAction
  pendingAction = null
  setState({ user, ready: true, dialogOpen: false })
  action?.()
  return user
}

/** 退出：后端只清 current_user，数据库数据原样保留，界面回到游客空状态 */
export async function logoutAccount(): Promise<void> {
  try {
    await invoke('logout')
  } catch (error) {
    throw new Error(toMessage(error))
  }
  pendingAction = null
  setState({ ...state, user: null, dialogOpen: false })
}
