import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const sync = vi.hoisted(() => ({ saved: true, dataChanged: vi.fn(), markSlow: vi.fn(), serverChanged: vi.fn() }))
const boot = vi.hoisted(() => ({ finish: [] as (() => void)[] }))
vi.mock('./boot', () => ({ bootSession: () => new Promise<void>((r) => boot.finish.push(r)) }))
vi.mock('./offline/sync', () => ({
  hasSavedData: () => Promise.resolve(sync.saved),
  dataChanged: sync.dataChanged,
  markSlow: sync.markSlow,
  serverChanged: sync.serverChanged,
}))
import { useBoot } from './useBoot'

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
const finish = (n: number) => act(async () => boot.finish[n]())

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  sync.saved = true
  boot.finish = []
})
afterEach(() => vi.useRealTimers())

it('waits for quick startup work, then shows the screens once', async () => {
  const { result } = renderHook(() => useBoot('u1'))
  await wait(500)
  expect(result.current.phase).toBe('loading')
  await finish(0)
  expect(result.current.phase).toBe('ready')
  await wait(20_000)
  expect(result.current.phase).toBe('ready')
  expect(sync.dataChanged).not.toHaveBeenCalled()
})

it('shows saved data after a second and reloads the screens when startup work finishes', async () => {
  const { result } = renderHook(() => useBoot('u1'))
  await wait(1000)
  expect(result.current.phase).toBe('ready')
  expect(sync.markSlow).toHaveBeenCalled()
  await finish(0)
  expect(sync.serverChanged).toHaveBeenCalled()
  expect(sync.dataChanged).toHaveBeenCalledTimes(1)
})

it('with nothing saved, offers a retry after 10 s; the retry can then succeed', async () => {
  sync.saved = false
  const { result } = renderHook(() => useBoot('u1'))
  await wait(9_000)
  expect(result.current.phase).toBe('loading')
  await wait(1_000)
  expect(result.current.phase).toBe('stalled')
  await finish(0) // every step gave up: still nothing to show
  expect(result.current.phase).toBe('stalled')
  act(() => result.current.retry())
  expect(result.current.phase).toBe('loading')
  await finish(1)
  expect(result.current.phase).toBe('ready')
})

it('a stalled startup that gets its data after all shows the screens', async () => {
  sync.saved = false
  const { result } = renderHook(() => useBoot('u1'))
  await wait(10_000)
  sync.saved = true
  await finish(0)
  expect(result.current.phase).toBe('ready')
})
