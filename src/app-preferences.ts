import { useEffect, useState } from 'react'
import { systemIsDark, useSystemDark } from './system-theme.ts'
export const APP_THEME_STORAGE_KEY = 'asius-theme'

export const APP_DISTANCE_UNIT_STORAGE_KEY = 'asius-distance-unit'

export type ThemePreference = 'system' | 'light' | 'dark'

export type DistanceUnit = 'km' | 'mi'

export const themeOverride = (() => {
  const value = new URLSearchParams(window.location.search).get('theme')
  return value === 'light' || value === 'dark' ? value : undefined
})()

export const savedThemePreference = (): ThemePreference => {
  const saved = localStorage.getItem(APP_THEME_STORAGE_KEY)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

export const themeFromPreference = (preference: ThemePreference) => themeOverride ?? (preference === 'system' ? (systemIsDark() ? 'dark' : 'light') : preference)

export const applyPageTheme = (theme: 'light' | 'dark') => {
  const background = theme === 'light' ? '#f4f4f5' : '#09090b'
  document.documentElement.dataset.theme = theme
  document.documentElement.style.colorScheme = theme
  document.documentElement.style.backgroundColor = background
  document.body.style.backgroundColor = background
  // Keep the supported schemes static; the selected scheme belongs in CSS.
  document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')?.setAttribute('content', background)
}

export function useAppPreferences() {
  const [themePreference, setThemePreference] = useState<ThemePreference>(savedThemePreference)
  const systemDark = useSystemDark()
  const [distanceUnit, setDistanceUnit] = useState<DistanceUnit>(() => (localStorage.getItem(APP_DISTANCE_UNIT_STORAGE_KEY) === 'mi' ? 'mi' : 'km'))
  const resolvedTheme = themeOverride ?? (themePreference === 'system' ? (systemDark ? 'dark' : 'light') : themePreference)
  useEffect(() => {
    localStorage.setItem(APP_THEME_STORAGE_KEY, themePreference)
  }, [themePreference])

  useEffect(() => {
    localStorage.setItem(APP_DISTANCE_UNIT_STORAGE_KEY, distanceUnit)
  }, [distanceUnit])

  return { themePreference, setThemePreference, distanceUnit, setDistanceUnit, resolvedTheme }
}
