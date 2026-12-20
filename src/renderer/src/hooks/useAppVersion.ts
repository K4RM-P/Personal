import * as React from 'react'

/** Installed app version, shown in the footer/header for every role. */
export function useAppVersion(): string | null {
  const [version, setVersion] = React.useState<string | null>(null)
  React.useEffect(() => {
    window.api.app
      .getVersion()
      .then(setVersion)
      .catch(() => setVersion(null))
  }, [])
  return version
}
