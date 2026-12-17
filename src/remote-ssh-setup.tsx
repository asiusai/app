import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { SettingsField } from './settings-fields.tsx'
import { Button } from './ui.tsx'

/** Installs the asius-ssh binary for macOS or Linux (src/cli/asius-ssh-install.sh, published by tools/publish-asius-ssh.ts). */
export const ASIUS_SSH_INSTALL = 'curl -fsSL https://dist.asius.ai/asius-ssh/install.sh | sh'

/** An ~/.ssh/config entry. The address goes in ProxyCommand: OpenSSH lowercases host names, addresses are case-sensitive. */
export function sshConfig(address: string, label?: string) {
  const host = (label ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'asius'
  return `Host ${host}\n  User vamos\n  ProxyCommand asius-ssh ${address}`
}

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <Button
      className="settings-copy flex w-full items-start gap-3 py-3 text-left"
      aria-label={`Copy ${label}`}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          clearTimeout(timer.current)
          setCopied(true)
          timer.current = setTimeout(() => setCopied(false), 2000)
        } catch {
          setCopied(false)
        }
      }}
    >
      <pre className="min-w-0 flex-1 overflow-x-auto whitespace-pre font-mono text-xs select-text">{text}</pre>
      {copied ? <Check size={18} aria-hidden="true" className="shrink-0 text-(--sheet-green)" /> : <Copy size={18} aria-hidden="true" className="shrink-0 text-(--sheet-muted)" />}
    </Button>
  )
}

/** Remote SSH over the Asius relay with the same GitHub keys as local SSH (VamOS docs/vamosd.md, "Remote SSH"). */
export function RemoteSshSetup({ address, label }: { address: string; label?: string }) {
  const config = sshConfig(address, label)
  return (
    <SettingsField label="Remote SSH">
      <p className="settings-hint">Connect from anywhere through the Asius relay with your GitHub SSH key. Install asius-ssh on macOS or Linux:</p>
      <CopyBlock label="install command" text={ASIUS_SSH_INSTALL} />
      <p className="settings-hint">Add to ~/.ssh/config, then run ssh {config.split('\n')[0].slice(5)}.</p>
      <CopyBlock label="SSH config" text={config} />
    </SettingsField>
  )
}
