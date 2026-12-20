import { formatCurrency } from '@/lib/balance'
import type { RegisterStore } from './registerStore'

export function Toolbar({ store, title }: { store: RegisterStore; title: string }) {
  const cut = store.cutId ? store.transactions.find((t) => t.id === store.cutId) : null
  const copied = store.copyId ? store.transactions.find((t) => t.id === store.copyId) : null
  return (
    <div className="toolbar">
      <h1>{title}</h1>
      <div className="controls">
        <label>
          Order{' '}
          <select
            aria-label="Register order"
            value={store.order}
            onChange={(e) => store.setOrder(e.target.value as 'oldest' | 'newest')}
          >
            <option value="oldest">Oldest first</option>
            <option value="newest">Newest first</option>
          </select>
        </label>
        <label>
          <input type="checkbox" checked={store.locked} onChange={(e) => store.setLocked(e.target.checked)} /> Locked month
        </label>
        <button type="button" onClick={store.growRows}>Add 50 rows</button>
        <span className="meta">
          {store.transactions.length} entries · {store.displayCount} display rows · opening{' '}
          {formatCurrency(store.register.opening_balance)}
        </span>
      </div>
      {store.viewActive && (
        <p className="notice" role="status">Sort or filter is on. It's a view only: your order and every balance stay as they are. Rows can't be moved until you clear it.</p>
      )}
      <p className="hint">Rows: click a row number to select the whole row (or press Shift+Space in a cell), then Ctrl+X to cut it or Ctrl+C to copy it. Select the row it should go above and press Ctrl+V. Right-click a row for the same choices.</p>
      {copied && (
        <p className="notice" role="status">
          Copied: “{copied.description}”. Select a row and press Ctrl+V to paste a copy above it, or Escape to cancel.
        </p>
      )}
      {cut && (
        <p className="notice" role="status">
          Cut: “{cut.description}”. Select a row and press Ctrl+V to move it above that row, or Escape to cancel.
        </p>
      )}
    </div>
  )
}

export function AuditPanel({ store }: { store: RegisterStore }) {
  return (
    <aside className="audit" aria-label="Save calls">
      <h2>Save calls (stand-in for the audit path)</h2>
      <ol>
        {store.audit.map((a) => (
          <li key={a.at + a.detail}><code>{a.call}</code> {a.detail}</li>
        ))}
      </ol>
    </aside>
  )
}
