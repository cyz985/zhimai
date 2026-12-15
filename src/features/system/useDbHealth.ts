import { useEffect, useState } from 'react'
import { fetchDbHealth } from '../../lib/db'
import type { DbState } from '../../lib/types'

/** 数据库连接冒烟测试：进入主界面时确认本地文件数据库可用 */
export function useDbHealth(): DbState {
  const [state, setState] = useState<DbState>({ status: 'checking' })

  useEffect(() => {
    let alive = true

    fetchDbHealth()
      .then((health) => {
        if (alive) setState({ status: 'ready', health })
      })
      .catch((error: unknown) => {
        if (!alive) return
        setState({
          status: 'unavailable',
          message: error instanceof Error ? error.message : '数据库连接失败',
        })
      })

    return () => {
      alive = false
    }
  }, [])

  return state
}
