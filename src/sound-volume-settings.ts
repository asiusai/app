type VolumeOptions = {
  callMethod: (method: string, params?: unknown) => Promise<unknown>
  isCurrent: () => boolean
  preview: boolean
  onSaved: (value: number) => void
}

export async function saveSoundVolume(value: number, { callMethod, isCurrent, preview, onSaved }: VolumeOptions): Promise<string> {
  if (!Number.isInteger(value) || value < 10 || value > 100) throw new Error('Choose a volume from 10% to 100%.')
  if (!isCurrent()) throw new Error('Device changed. Try again.')
  const result = await callMethod('saveParams', { params_to_update: { SoundVolume: value } }) as Record<string, string>
  if (result?.SoundVolume !== 'ok') throw new Error(result?.SoundVolume || 'Could not save volume.')
  if (!isCurrent()) return ''
  onSaved(value)
  if (!preview) return 'Saved. Preview is available with ignition off.'
  try {
    const response = await callMethod('previewSound') as { queued?: boolean }
    if (!isCurrent()) return ''
    if (!response?.queued) throw new Error('Preview was not accepted.')
    return 'Saved. Engage sound preview requested.'
  } catch (error) {
    return isCurrent() ? `Volume saved. Preview unavailable: ${error instanceof Error ? error.message : String(error)}` : ''
  }
}
