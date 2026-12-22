/** Demo cash drawer: says what would happen and records it for the No sale report. */
import type { DrawerContext } from '../../main/hardware/cashDrawer'
import type { DrawerReason, DrawerResult } from '../../shared/drawer'
import { demoUi } from '../ui/demoUi'

export async function openDrawer(
  reason: DrawerReason,
  context: DrawerContext
): Promise<DrawerResult> {
  const message = 'Demo: the cash drawer would open now.'
  await context.db.drawerEvent.create({
    data: {
      reason,
      userId: context.userId ?? null,
      referenceId: context.referenceId ?? null,
      note: context.note ?? null,
      transport: 'demo',
      ok: true,
      message
    }
  })
  demoUi.toast(message)
  return { ok: true, message }
}

export function openDrawerInBackground(reason: DrawerReason, context: DrawerContext): void {
  void openDrawer(reason, context)
}
