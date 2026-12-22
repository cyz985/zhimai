import { useCallback, useEffect, useState } from 'react'
import { useAuthUser } from '../../lib/auth'
import { fetchKnowledgePoints } from '../../lib/knowledge'
import type { AsyncState, KnowledgePointNode } from '../../lib/types'

/** 首页取数：进入图谱页时读一次本地知识点，失败可重试 */
export function useKnowledgePoints(): {
  state: AsyncState<KnowledgePointNode[]>
  reload: () => void
} {
  const [state, setState] = useState<AsyncState<KnowledgePointNode[]>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const user = useAuthUser()

  useEffect(() => {
    let alive = true
    setState({ status: 'loading' })

    fetchKnowledgePoints()
      .then((data) => {
        if (alive) setState({ status: 'success', data })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setState({
          status: 'error',
          message: error instanceof Error ? error.message : '读取知识点失败',
        })
      })

    return () => {
      alive = false
    }
  }, [attempt, user?.id])

  const reload = useCallback(() => setAttempt((value) => value + 1), [])

  return { state, reload }
}
