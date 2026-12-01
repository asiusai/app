import { expect, it } from 'bun:test'
import { sortRoutes } from './route-list.ts'
import { RouteState } from './storage/schema.ts'
const route = (id: string, time: number) => RouteState.parse({ v: 2, owner: '1'.repeat(44), routeId: id, createdAt: time, updatedAt: time })
it('sorts counters newest first despite missing or corrected wall time', () => {
  const older = route('0000000f--1234567890', 9000),
    newer = route('00000010--1234567890', 0)
  expect(sortRoutes([older, newer]).map((r) => r.routeId)).toEqual([newer.routeId, older.routeId])
})
it('deduplicates pages', () => {
  const r = route('00000001--1234567890', 0)
  expect(sortRoutes([r, r])).toHaveLength(1)
})
