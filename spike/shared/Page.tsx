import { createRoot } from 'react-dom/client'
import { StrictMode, type ComponentType } from 'react'
import { useRegisterStore, type RegisterStore } from './registerStore'
import { Toolbar, AuditPanel } from './Toolbar'
import './spike.css'

// ?entries=N seeds N fabricated transactions (default 60; try 220 for a full month)
const params = new URLSearchParams(location.search)
const ENTRIES = Math.max(0, Math.min(1000, Number(params.get('entries') ?? 60) || 0))

function Page({ title, Grid }: { title: string; Grid: ComponentType<{ store: RegisterStore }> }) {
  const store = useRegisterStore(ENTRIES)
  // Test hook for the probe: which rows are entries and which are blank display rows
  ;(window as unknown as { __spikeStore?: RegisterStore }).__spikeStore = store
  return (
    <div className="page">
      <div className="main">
        <Toolbar store={store} title={title} />
        <Grid store={store} />
      </div>
      <AuditPanel store={store} />
    </div>
  )
}

export function mount(title: string, Grid: ComponentType<{ store: RegisterStore }>) {
  performance.mark('spike-mount-start')
  createRoot(document.getElementById('root')!).render(
    <StrictMode><Page title={title} Grid={Grid} /></StrictMode>,
  )
}
