import { useCallback, useEffect, useRef, useState } from 'react'
import { DEMO_DEVICE_PUBLIC_KEY } from './demo-device.ts'
import { registrationStatus } from './service-registration.ts'
import { serverUrls, usesHostedServices } from './server-urls.ts'

const idle = { refresh: async (): Promise<boolean | undefined> => undefined, complete: () => {} }

export function useDeviceRegistration(device: string, enabled: boolean) {
  const [registered, setRegistered] = useState<boolean>()
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const actions = useRef(idle)
  useEffect(() => {
    setRegistered(device === DEMO_DEVICE_PUBLIC_KEY ? true : undefined)
    setError('')
    setChecking(false)
    if (!enabled || device === DEMO_DEVICE_PUBLIC_KEY || !usesHostedServices(serverUrls)) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let pending: Promise<boolean> | undefined
    let finished = false
    const refresh = (): Promise<boolean> => {
      if (finished) return Promise.resolve(true)
      if (pending) return pending
      clearTimeout(timer)
      setChecking(true)
      setError('')
      pending = registrationStatus(device, AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]))
        .then((value) => {
          controller.signal.throwIfAborted()
          finished = value
          setRegistered(value)
          return value
        })
        .catch((failure) => {
          if (!controller.signal.aborted) setError('Cannot check service activation. Check your internet connection and retry.')
          throw failure
        })
        .finally(() => {
          pending = undefined
          if (!controller.signal.aborted) {
            setChecking(false)
            if (!finished) timer = setTimeout(() => void refresh().catch(() => {}), 30_000)
          }
        })
      return pending
    }
    actions.current = {
      refresh,
      complete: () => {
        finished = true
        controller.abort()
        clearTimeout(timer)
        setRegistered(true)
        setChecking(false)
        setError('')
      },
    }
    void refresh().catch(() => {})
    return () => {
      controller.abort()
      clearTimeout(timer)
      actions.current = idle
    }
  }, [device, enabled])
  const refresh = useCallback(() => actions.current.refresh(), [])
  const complete = useCallback(() => actions.current.complete(), [])
  return { registered, error, checking, refresh, complete }
}

export type DeviceRegistrationState = ReturnType<typeof useDeviceRegistration>
