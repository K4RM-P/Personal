import * as React from 'react'
import { PRACTICE_CHANGED_EVENT } from '@shared/practice'

export function usePracticeState(): { enabled: boolean; sales: number } {
  const [state, setState] = React.useState({ enabled: false, sales: 0 })
  React.useEffect(() => {
    const load = (): void => {
      window.api?.practice
        ?.get()
        .then(setState)
        .catch(() => undefined)
    }
    load()
    window.addEventListener(PRACTICE_CHANGED_EVENT, load)
    return () => window.removeEventListener(PRACTICE_CHANGED_EVENT, load)
  }, [])
  return state
}
