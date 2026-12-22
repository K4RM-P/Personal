/**
 * Browser demo of Vantis POS. Runs the app's real screens, preload API, IPC handlers and business
 * rules against an in-memory database. See docs/demo.md.
 */
import './shims/globals'
import '../preload/index'
import ReactDOM from 'react-dom/client'
import { registerAllHandlers } from '../main/ipc'
import { setPackagedBuild } from '../main/ordering/adapters/registry'
import { App } from '../renderer/src/App'
import { createDemoDatabase } from './seed'
import { registerUpdateHandlers } from './stubs/updateHandlers'
import { DemoChrome } from './ui/DemoChrome'
import './demo.css'

async function start(): Promise<void> {
  // Nothing carries over between visits, not even display preferences.
  localStorage.clear()
  sessionStorage.clear()

  const db = await createDemoDatabase()
  setPackagedBuild(false) // offers the app's built-in practice supplier, which sends nothing
  registerAllHandlers(db)
  registerUpdateHandlers()

  ReactDOM.createRoot(document.getElementById('demo-chrome')!).render(<DemoChrome />)
  ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
}

void start()
