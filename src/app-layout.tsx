import { Check, Plus } from 'lucide-react'
import { type ReactNode } from 'react'
import { Button } from './ui.tsx'
export const BluetoothErrorMessage = ({ message, detail }: { message: string; detail?: string }) => (
  <div role="alert" className="mt-2 text-sm text-red-400">
    <p>{message}</p>
    {detail ? (
      <details className="mt-2 text-xs text-[var(--sheet-muted)]">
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
      {subtitle ? <div className="mt-1 flex min-w-0 text-sm font-medium text-[var(--sheet-muted)]">{subtitle}</div> : null}
    </div>
    {rightSide ? <div className="ml-auto">{rightSide}</div> : null}
  </div>
)

export const DevicePickerMenu = ({
  peers,
  selected,
  nameFor,
  logoFor,
  detailFor,
  onSelect,
  onPair,
  onClose,
}: {
  peers: string[]
  selected: string
  nameFor: (peer: string) => string
  logoFor: (peer: string) => ReactNode
  detailFor: (peer: string) => ReactNode
  onSelect: (peer: string) => void
  onPair: () => void
  onClose: () => void
}) => (
  <>
    <Button aria-label="Close device picker" className="device-picker-scrim" onClick={onClose} />
    <div className="device-picker-menu" role="dialog" aria-label="Choose device">
      <span className="device-picker-grab" aria-hidden="true" />
      <div className="device-picker-list">
        {peers.map((peer) => (
          <Button key={peer} aria-pressed={peer === selected} className="device-picker-row" onClick={() => onSelect(peer)}>
            {logoFor(peer)}
            <span className="device-picker-copy">
              <span className="device-picker-name">{nameFor(peer)}</span>
              <span className="device-picker-detail">{detailFor(peer)}</span>
            </span>
            {peer === selected ? <Check size={18} className="device-picker-check" /> : null}
          </Button>
        ))}
      </div>
      <Button className="device-picker-add" onClick={onPair}>
        <Plus size={18} /> Add a device
      </Button>
    </div>
  </>
)
