/** The app's own session context, signed in as the demo manager before anything renders. */
import * as React from 'react'
import {
  CurrentUserProvider as AppUserProvider,
  useCurrentUser
} from '../../renderer/src/context/CurrentUserContext'
import { DEMO_MANAGER, DEMO_PIN } from '../constants'

// eslint-disable-next-line react-refresh/only-export-components -- same exports as the original
export { useCurrentUser, useHasRole } from '../../renderer/src/context/CurrentUserContext'

function SignInOnce({ children }: { children: React.ReactNode }): React.JSX.Element | null {
  const { login } = useCurrentUser()
  const [ready, setReady] = React.useState(false)
  React.useEffect(() => {
    void login(DEMO_MANAGER, DEMO_PIN).finally(() => setReady(true))
  }, [login])
  return ready ? <>{children}</> : null
}

export function CurrentUserProvider({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <AppUserProvider>
      <SignInOnce>{children}</SignInOnce>
    </AppUserProvider>
  )
}
