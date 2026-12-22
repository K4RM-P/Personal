import * as React from 'react'
import { LoginScreen as AppLoginScreen } from '../../renderer/src/screens/LoginScreen'
import { PinHint } from './PinHint'

export function LoginScreen(): React.JSX.Element {
  return (
    <>
      <AppLoginScreen />
      <PinHint />
    </>
  )
}
