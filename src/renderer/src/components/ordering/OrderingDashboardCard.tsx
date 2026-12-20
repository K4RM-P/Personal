import * as React from 'react'
import { AlertCircle, FileEdit, Send, Truck } from 'lucide-react'
import type { OrderingDashboardDTO } from '@shared/orderingTypes'
import { Card, CardHeader, CardTitle } from '../ui/Card'

export function OrderingDashboardCard(): React.JSX.Element | null {
  const [d, setD] = React.useState<OrderingDashboardDTO | null>(null)
  React.useEffect(() => {
    void window.api.ordering
      .dashboard()
      .then(setD)
      .catch(() => setD(null))
  }, [])
  if (!d) return null
  const items = [
    { icon: FileEdit, label: 'Drafts waiting', value: d.drafts },
    { icon: Send, label: 'Orders out', value: d.ordersOut },
    { icon: AlertCircle, label: 'Backorders', value: d.backorders }
  ]
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Truck className="icon-5" aria-hidden="true" />
          Ordering
        </CardTitle>
      </CardHeader>
      <div className="flex flex-wrap gap-6">
        {items.map((i) => (
          <div key={i.label} className="flex items-center gap-2">
            <i.icon className="icon-5 text-[var(--muted-foreground)]" aria-hidden="true" />
            <div>
              <div className="text-2xl font-semibold tabular-nums">{i.value}</div>
              <div className="text-xs text-[var(--muted-foreground)]">{i.label}</div>
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}
