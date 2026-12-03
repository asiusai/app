import { AutosaveField } from './settings-fields.tsx'
import { defaultServerUrls, normalizeServerUrls, saveServerUrls, serverUrls } from './server-urls.ts'

export function ServerSettings() {
  return (
    <AutosaveField
      label="API URL"
      type="url"
      autoCapitalize="none"
      autoCorrect="off"
      spellCheck={false}
      value={serverUrls.api}
      placeholder={defaultServerUrls.api}
      onSave={(api) => {
        const fallback = serverUrls.api || serverUrls.storage ? serverUrls.storage : defaultServerUrls.storage
        const urls = normalizeServerUrls({ api, storage: api.trim() ? fallback : '' })
        if (urls.api === serverUrls.api && urls.storage === serverUrls.storage) return
        saveServerUrls(urls)
        window.location.reload()
      }}
    />
  )
}
