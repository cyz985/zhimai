import { useCallback, useEffect, useState } from 'react'
import { useAuthUser } from '../../lib/auth'
import { fetchKnowledgeCards } from '../../lib/knowledge'
import type { AsyncState, KnowledgeCard } from '../../lib/types'

/** 知识卡列表取数：进入页面读一次，失败可重试，不缓存第二份知识数据 */
export function useKnowledgeCards(): {
  state: AsyncState<KnowledgeCard[]>
  reload: () => void
} {
  const [state, setState] = useState<AsyncState<KnowledgeCard[]>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const user = useAuthUser()

  useEffect(() => {
    let alive = true
    setState({ status: 'loading' })

    fetchKnowledgeCards()
      .then((data) => {
        if (alive) setState({ status: 'success', data })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : '读取知识卡失败',
        })
      })

    return () => {
      alive = false
    }
  }, [attempt, user?.id])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])

  return { state, reload }
}
