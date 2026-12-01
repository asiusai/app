import { useEffect, useRef, useState } from 'react'
import { Globe, LoaderCircle } from 'lucide-react'
import type { DeviceRegistrationState } from './use-device-registration.ts'
import { Button, Popover } from './ui.tsx'

export function InternetConnection({ connected, bluetoothConnected, registration, onSetup }: { connected: boolean; bluetoothConnected: boolean; registration: DeviceRegistrationState; onSetup: () => void }) {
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
  return (
    <div className="relative">
      <Button
        aria-label="Internet connection"
        aria-expanded={open}
        title={connected ? 'Device connected over internet' : 'Device not connected over internet'}
        className={`relative z-20 grid size-11 touch-manipulation place-items-center rounded-full active:bg-white/10 ${connected ? 'text-emerald-400' : 'text-zinc-600'}`}
        onClick={() => (open ? close() : void check())}
      >
        {open && registration.checking ? <LoaderCircle size={19} className="animate-spin" /> : <Globe size={19} strokeWidth={1.75} />}
      </Button>
      <Popover ariaLabel="Internet details" open={open} onClose={close} className="absolute right-0 top-[calc(100%+0.5rem)] z-20 w-72 rounded-2xl border border-white/10 bg-zinc-900 p-4 shadow-xl">
        <div role="status" className="text-sm font-semibold">
          {connected ? 'Internet connected' : registration.checking ? 'Checking service activation...' : registration.registered === false ? 'Activate Asius services' : 'Internet disconnected'}
        </div>
        {!connected ? (
          <>
            <p className="mt-2 text-xs text-zinc-400">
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
