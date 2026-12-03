import { useEffect, useRef, useState } from 'react'
import { LoaderCircle, Signal, Wifi, WifiOff } from 'lucide-react'
import type { DeviceRegistrationState } from './use-device-registration.ts'
import { Button, Popover } from './ui.tsx'

export function InternetConnection({
  connected,
  bluetoothConnected,
  cellular = false,
  registration,
  onSetup,
}: {
  connected: boolean
  bluetoothConnected: boolean
  cellular?: boolean
  registration: DeviceRegistrationState
  onSetup: () => void
}) {
  const [open, setOpen] = useState(false)
  const attempt = useRef(0)
  useEffect(
    () => () => {
      attempt.current++
    },
    [],
  )
  const close = () => {
    attempt.current++
    setOpen(false)
  }
  const check = async () => {
    const current = ++attempt.current
    setOpen(true)
    if (connected) return
    try {
      if ((await registration.refresh()) === false && bluetoothConnected && current === attempt.current) {
        close()
        onSetup()
      }
    } catch {
      // The shared registration state shows the error and permits a retry.
    }
  }
  // Without internet there is nothing to show, unless Asius services need the user's action.
  if (!connected && !open && registration.registered !== false && !registration.error) return null
  return (
    <div className="relative">
      <Button
        aria-label="Internet connection"
        aria-expanded={open}
        title={connected ? 'Device connected over internet' : 'Device not connected over internet'}
        className={`home-link-button ${connected ? 'is-connected' : ''}`}
        onClick={() => (open ? close() : void check())}
      >
        {open && registration.checking ? <LoaderCircle size={15} className="animate-spin" /> : !connected ? <WifiOff size={15} /> : cellular ? <Signal size={15} /> : <Wifi size={15} />}
      </Button>
      <Popover ariaLabel="Internet details" open={open} onClose={close} className="absolute left-0 top-[calc(100%+0.5rem)] z-30 w-72">
        <div role="status" className="text-sm font-semibold">
          {connected ? 'Internet connected' : registration.checking ? 'Checking service activation...' : registration.registered === false ? 'Activate Asius services' : 'Internet disconnected'}
        </div>
        {!connected ? (
          <>
            <p className="mt-2 text-xs text-[var(--sheet-muted)]">
              {registration.error ||
                (registration.registered === false
                  ? 'Connect over Bluetooth, accept the Asius Terms of Service, and complete verification to enable relay access.'
                  : registration.registered === true
                    ? 'Service activation is complete. Check the device internet connection.'
                    : 'Check the device internet connection and your API settings.')}
            </p>
            {registration.error ? (
              <Button variant="primary" className="mt-3 w-full" disabled={registration.checking} onClick={() => void check()}>
                Retry
              </Button>
            ) : registration.registered === false ? (
              <Button
                variant="primary"
                className="mt-3 w-full"
                disabled={!bluetoothConnected || registration.checking}
                onClick={() => {
                  close()
                  onSetup()
                }}
              >
                Continue setup
              </Button>
            ) : null}
          </>
        ) : null}
      </Popover>
    </div>
  )
}
