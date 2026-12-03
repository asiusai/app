const locales = () => (typeof navigator === 'undefined' ? undefined : [...(navigator.languages ?? [])])
export const formatTime = (date: Date, timeZone?: string) => date.toLocaleTimeString(locales(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone })
export const formatDateTime = (date: Date) => date.toLocaleString(locales(), { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
export const formatRouteDateTime = (date: Date) =>
  `${date.getDate()}. ${date.toLocaleDateString('en-GB', { month: 'long' })} ${date.getFullYear()}, ${date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`

export function formatRouteDay(date: Date, today = new Date()) {
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  const day = date.toDateString() === today.toDateString() ? 'Today' : date.toDateString() === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString('en-GB', { weekday: 'long' })
  return `${day}, ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(date.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) })}`
}
