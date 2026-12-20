import * as React from 'react'
import { Truck } from 'lucide-react'
import { useCurrentUser } from '../context/CurrentUserContext'
import { OrderPad } from '../components/ordering/OrderPad'
import { PurchaseOrders } from '../components/ordering/PurchaseOrders'
import { Receiving } from '../components/ordering/Receiving'
import { OrderingReports } from '../components/ordering/OrderingReports'
import { FOCUS_RING } from '../components/ordering/ui'
import { cn } from '../lib/utils'

type Tab = 'pad' | 'orders' | 'receiving' | 'reports'

export function OrderingScreen(): React.JSX.Element {
  const { user } = useCurrentUser()
  const isManager = user?.role === 'MANAGER'
  const [tab, setTab] = React.useState<Tab>('pad')
  const [poId, setPoId] = React.useState<number | null>(null)
  const [receivePoId, setReceivePoId] = React.useState<number | null>(null)

  const tabs: { id: Tab; label: string }[] = [
    { id: 'pad', label: 'Order pad' },
    ...(isManager
      ? ([
          { id: 'orders', label: 'Orders' },
          { id: 'receiving', label: 'Receiving' },
          { id: 'reports', label: 'Reports' }
        ] as { id: Tab; label: string }[])
      : [])
  ]

  return (
    <div className="space-y-4 p-6">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-bold text-[var(--foreground)]">
          <Truck className="icon-5" aria-hidden="true" />
          Ordering
        </h1>
        <p className="text-sm text-[var(--muted-foreground)]">
          Suggested reorders, purchase orders and receiving for front-store items. Dispensary
          ordering stays in your dispensing system.
        </p>
      </div>
      <div className="flex flex-wrap gap-1 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] p-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={cn(
              'min-h-11 rounded-[var(--radius)] px-4 text-xs font-semibold',
              tab === t.id
                ? 'bg-[var(--primary)] text-[var(--primary-foreground)]'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]',
              FOCUS_RING
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'pad' && (
        <OrderPad
          isManager={isManager}
          onOpenPo={(id) => {
            setPoId(id)
            setTab('orders')
          }}
        />
      )}
      {tab === 'orders' && isManager && (
        <PurchaseOrders
          selectedId={poId}
          onSelect={setPoId}
          onReceive={(id) => {
            setReceivePoId(id)
            setTab('receiving')
          }}
        />
      )}
      {tab === 'receiving' && isManager && (
        <Receiving key={receivePoId ?? 'none'} initialPoId={receivePoId} />
      )}
      {tab === 'reports' && isManager && <OrderingReports />}
    </div>
  )
}
