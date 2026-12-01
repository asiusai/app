import { expect, test } from 'bun:test'
import fixture from '../../native/android/fixtures/live-state.json'
import { LiveStateDecoder } from './live-state.ts'

test('Python state batches reconstruct identically and remove stale services', () => {
  const decoder = new LiveStateDecoder()
  fixture.frames.forEach((frame, index) => expect(decoder.receive('peer', 'bluetooth', frame)).toEqual(fixture.states[index]))
})

test('a lost delta requires a full baseline and late transport traffic cannot roll back state', () => {
  const decoder = new LiveStateDecoder()
  expect(decoder.receive('peer', 'bluetooth', fixture.frames[0])).toEqual(fixture.states[0])
  expect(decoder.receive('peer', 'bluetooth', fixture.frames[2])).toBeUndefined()
  expect(decoder.receive('peer', 'bluetooth', fixture.frames[3])).toEqual(fixture.states[3])
  expect(decoder.receive('peer', 'web', fixture.frames[0])).toBeUndefined()
  expect(decoder.receive('peer', 'bluetooth', fixture.frames[3])).toBeUndefined()
  expect(decoder.receive('other', 'web', fixture.frames[0])).toEqual(fixture.states[0])
  const restart = { ...fixture.frames[0], stream: 'restart', changes: { ...fixture.states[0], bootId: 'boot-b', sampledAt: 1 } }
  expect(decoder.receive('peer', 'web', restart)?.bootId).toBe('boot-b')
  expect(decoder.receive('peer', 'bluetooth', { ...fixture.frames[3], sequence: 99 })).toBeUndefined()
})
