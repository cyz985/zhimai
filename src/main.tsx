import React from 'react'
import ReactDOM from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import App from './App'
import './styles/index.css'

const rootElement = document.getElementById('root')
if (!rootElement) {
  throw new Error('找不到 #root 挂载节点，index.html 可能被修改')
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    {/* 桌面应用使用 HashRouter：打包后走 tauri:// 协议，无需服务端路由回退 */}
    <HashRouter>
      <App />
    </HashRouter>
  </React.StrictMode>,
)
