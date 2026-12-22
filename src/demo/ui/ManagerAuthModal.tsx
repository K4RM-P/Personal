import * as React from 'react'
import { ManagerAuthModal as AppManagerAuthModal } from '../../renderer/src/components/ManagerAuthModal'
import { PinHint } from './PinHint'

export function ManagerAuthModal(
  props: React.ComponentProps<typeof AppManagerAuthModal>
): React.JSX.Element {
  return (
    <>
      <AppManagerAuthModal {...props} />
      <PinHint />
    </>
  )
}
