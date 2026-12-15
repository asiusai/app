import { describe, expect, it } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { BluetoothPairing, bluetoothStepStates } from './pairing-page.tsx'

describe('Bluetooth pairing steps', () => {
  it('highlights the step the app knows', () => {
    expect(bluetoothStepStates({ status: 'idle' })).toEqual(['active', 'todo', 'todo', 'todo'])
    expect(bluetoothStepStates({ status: 'connecting' })).toEqual(['done', 'done', 'active', 'active'])
    expect(bluetoothStepStates({ status: 'error', errorStage: 'code' })).toEqual(['done', 'done', 'error', 'todo'])
    expect(bluetoothStepStates({ status: 'error' })).toEqual(['done', 'error', 'todo', 'todo'])
  })

  it('shows the error in the failed step only', () => {
    const html = renderToStaticMarkup(<BluetoothPairing pairing={{ status: 'error', error: 'Device pairing mode is off.', errorStage: 'mode' }} onSelect={() => {}} />)
    expect(html.match(/role="alert"/g)?.length).toBe(1)
    expect(html.indexOf('Device pairing mode is off.')).toBeLessThan(html.indexOf('Select the device'))
    expect(html).not.toMatch(/comma/i)
    expect(html).toContain('Select device')
  })
})
