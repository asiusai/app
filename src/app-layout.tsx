import { Check, Plus } from 'lucide-react'
import { type ReactNode } from 'react'
import { Button } from './ui.tsx'
export const BluetoothErrorMessage = ({ message, detail }: { message: string; detail?: string }) => (
  <div role="alert" className="mt-2 text-sm text-red-400">
    <p>{message}</p>
    {detail ? (
      <details className="mt-2 text-xs text-zinc-500">
        <summary className="cursor-pointer">Technical details</summary>
        <p className="mt-1 break-words">{detail}</p>
      </details>
    ) : null}
  </div>
)

export const AppHeader = ({ title, subtitle, icon, rightSide, stats = false }: { title: ReactNode; subtitle?: ReactNode; icon: ReactNode; rightSide?: ReactNode; stats?: boolean }) => (
  <div className={`app-header-row ${stats ? 'app-header-stats' : ''} flex h-14 gap-2.5 ${subtitle ? 'items-start' : 'items-center'}`}>
    <div className="grid h-14 w-9 shrink-0 place-items-center">{icon}</div>
    <div className="min-w-0 flex-1">
      <div className="truncate text-2xl font-semibold">{title}</div>
      {subtitle ? <div className="mt-1 flex min-w-0 text-sm font-medium text-zinc-500">{subtitle}</div> : null}
    </div>
    {rightSide ? <div className="ml-auto">{rightSide}</div> : null}
  </div>
)

export const DevicePickerMenu = ({
  peers,
  selected,
  nameFor,
  modelFor,
  onSelect,
  onPair,
  onClose,
}: {
  peers: string[]
  selected: string
  nameFor: (peer: string) => string
  modelFor: (peer: string) => string | undefined
  onSelect: (peer: string) => void
  onPair: () => void
  onClose: () => void
}) => (
  <>
    <Button aria-label="Close device picker" className="fixed inset-x-0 bottom-0 top-[var(--device-header-height,5rem)] z-10 bg-black/25 backdrop-blur-md" onClick={onClose} />
    <div className="device-picker-menu fixed inset-x-0 top-[var(--device-header-height,5rem)] z-20 max-h-[70dvh] overflow-y-auto rounded-b-3xl border-b border-white/10 bg-zinc-900 p-4 shadow-xl" role="dialog" aria-label="Choose device">
      <div className="mx-auto grid max-w-3xl gap-2">
        {peers.map((peer) => (
          <Button
            key={peer}
            aria-pressed={peer === selected}
            className={`flex min-h-18 w-full items-center gap-4 rounded-2xl px-4 py-3 text-left transition ${peer === selected ? 'bg-blue-500/10' : 'active:bg-white/5'}`}
            onClick={() => onSelect(peer)}
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-base font-semibold">{nameFor(peer)}</span>
              {modelFor(peer) ? <span className="mt-1 block text-xs text-zinc-500">{modelFor(peer)}</span> : null}
            </span>
            {peer === selected ? <Check size={20} className="shrink-0 text-blue-400" /> : null}
          </Button>
        ))}
        <Button className="mt-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl text-sm font-medium text-blue-400 active:bg-blue-500/10" onClick={onPair}>
          <Plus size={18} /> Pair new device
        </Button>
      </div>
    </div>
  </>
)
