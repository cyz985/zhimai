import { Navigate, Route, Routes } from 'react-router-dom'
import GraphPage from './pages/GraphPage'
import MistakeNewPage from './pages/MistakeNewPage'
import NoteImportPage from './pages/NoteImportPage'

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<GraphPage />} />
      <Route path="/notes/import" element={<NoteImportPage />} />
      <Route path="/mistakes/new" element={<MistakeNewPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
