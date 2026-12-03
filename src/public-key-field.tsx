import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SettingsField } from './settings-fields.tsx'
import { Button } from './ui.tsx'

export function PublicKeyField({ publicKey, owner }: { publicKey: string; owner: 'app' | 'device' }) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'error'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <SettingsField label="Public key">
      <Button
        className="settings-copy flex w-full items-center gap-3 text-left"
        aria-label={`Copy ${owner} public key`}
        onClick={async (event) => {
          const button = event.currentTarget
          try {
            await navigator.clipboard.writeText(publicKey)
            if (!button.isConnected) return
            clearTimeout(timer.current)
            setStatus('copied')
            timer.current = setTimeout(() => setStatus('idle'), 2000)
          } catch {
            clearTimeout(timer.current)
            setStatus('error')
          }
        }}
      >
        <span className="public-key-text">{publicKey}</span>
        {status === 'copied' ? <Check size={18} aria-hidden="true" className="shrink-0 text-(--sheet-green)" /> : <Copy size={18} aria-hidden="true" className="shrink-0 text-(--sheet-muted)" />}
      </Button>
      <span className="sr-only" role="status">
        {status === 'copied' ? 'Public key copied' : ''}
      </span>
      {status === 'error' && (
        <p role="alert" className="settings-error">
          Could not copy. Select the key to copy it manually.
        </p>
      )}
    </SettingsField>
  )
}
