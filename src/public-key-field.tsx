import { Copy } from 'lucide-react'
import { useState } from 'react'
import { Button } from './ui.tsx'

export function PublicKeyField({ publicKey, owner }: { publicKey: string; owner: 'app' | 'device' }) {
  const [copyStatus, setCopyStatus] = useState('')
  return (
    <div>
      <Button
        className="flex min-h-11 w-full items-center gap-3 rounded-xl bg-white/[0.04] px-3 py-2 text-left"
        aria-label={`Copy ${owner} public key`}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(publicKey)
            setCopyStatus('Copied')
          } catch {
            setCopyStatus('Could not copy. Select the key to copy it manually.')
          }
        }}
      >
        <span className="min-w-0 flex-1">
          <span className="mb-1 block text-xs text-zinc-500">Public key</span>
          <span className="block select-text break-all font-mono text-xs leading-5">{publicKey}</span>
        </span>
        <Copy size={17} className="shrink-0 text-zinc-400" />
      </Button>
      {copyStatus ? (
        <p role="status" className="mt-1 text-xs text-zinc-500">
          {copyStatus}
        </p>
      ) : null}
    </div>
  )
}
