import { Gauge, Leaf, Zap } from 'lucide-react'
import { SegmentedControl } from './ui.tsx'

const options = [
  { value: 2, label: 'Relaxed', icon: <Leaf size={15} className="personality-relaxed" aria-hidden="true" /> },
  { value: 1, label: 'Standard', icon: <Gauge size={15} className="personality-standard" aria-hidden="true" /> },
  { value: 0, label: 'Aggressive', icon: <Zap size={15} className="personality-aggressive" aria-hidden="true" /> },
]

export function DrivingPersonality(props: { value?: number; disabled: boolean; onChange: (value: number) => void }) {
  return <SegmentedControl ariaLabel="Driving personality" className="driving-personality" options={options} {...props} />
}
