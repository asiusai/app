import type { RouteState } from './storage/schema.ts'

export type AvailableRoute = { routeId: string; createdAt: number; hosted: RouteState }

export const sortRoutes = (hosted: RouteState[]): AvailableRoute[] => {
  const routes = new Map<string, AvailableRoute>()
  for (const route of hosted) routes.set(route.routeId, { routeId: route.routeId, createdAt: route.createdAt, hosted: route })
  return [...routes.values()].sort((a, b) => b.routeId.localeCompare(a.routeId))
}
