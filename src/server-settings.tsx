import { useState } from 'react'
import { defaultServerUrls, saveServerUrls, serverUrls } from './server-urls.ts'
import { Button } from './ui.tsx'

export function ServerSettings() {
  const [values, setValues] = useState({ ...serverUrls })
  const [error, setError] = useState('')
  const changed = values.api !== serverUrls.api || values.storage !== serverUrls.storage
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        try {
          saveServerUrls(values)
          window.location.reload()
        } catch (error) {
          setError(error instanceof Error ? error.message : 'Could not save server URLs.')
        }
      }}
    >
      <h2 className="px-1 text-sm font-medium text-zinc-500">Servers</h2>
      {(['api', 'storage'] as const).map((service) => (
        <label key={service} className="flex flex-col gap-2 px-1 text-sm">
          {service === 'api' ? 'API URL' : 'Storage URL'}
          <input
            type="url"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            value={values[service]}
            placeholder={defaultServerUrls[service]}
            onChange={(event) => {
              setValues({ ...values, [service]: event.target.value })
              setError('')
            }}
            className="min-h-11 min-w-0 rounded-xl border border-white/10 bg-white/[0.025] px-3 text-sm"
          />
        </label>
      ))}
      <p className="px-1 text-xs leading-5 text-zinc-500">Use matching ApiHost and StorageHost values on the device. Leave both URLs empty for Bluetooth only. Saving reloads the app.</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => setValues({ api: '', storage: '' })}>
          Bluetooth only
        </Button>
        <Button type="submit" variant="primary" disabled={!changed}>
          Save
        </Button>
        <Button
          variant="secondary"
          disabled={values.api === defaultServerUrls.api && values.storage === defaultServerUrls.storage}
          onClick={() => {
            setValues({ ...defaultServerUrls })
            setError('')
          }}
        >
          Use defaults
        </Button>
      </div>
      {error && (
        <p role="alert" className="px-1 text-sm text-red-400">
          {error}
        </p>
      )}
    </form>
  )
}
