import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxItem } from '../data/offline/store'
import type { SyncStatus as Status } from '../data/offline/sync'
import SyncStatus, { SyncingNote } from './SyncStatus'
import { changes } from './syncCopy'

const m = vi.hoisted(() => ({
  listeners: new Set<(s: unknown) => void>(),
  status: {} as unknown,
  dismissFailed: vi.fn(() => Promise.resolve()),
}))
vi.mock('../data/offline/sync', () => ({
  subscribe: (fn: (s: unknown) => void) => (m.listeners.add(fn), fn(m.status), () => m.listeners.delete(fn)),
  dismissFailed: m.dismissFailed,
  snapshot: () => Promise.resolve({ meds: [{ id: 'm1', name: 'Aspirin' }], schedules: [], doses: [], profile: null }),
}))

const base: Status = { online: true, syncing: false, pending: 0, failed: [], needsSignIn: false, dataVersion: 0, outdated: false, }
const set = (s: Partial<Status>) => {
  m.status = { ...base, ...s }
  act(() => m.listeners.forEach((fn) => fn(m.status)))
}
const failed = (seq: number): OutboxItem => ({
  seq, state: 'failed', tries: 1, error: 'medication not found',
  op: { opId: `o${seq}`, at: '', kind: 'addStock', medId: 'm1', qty: 5 },
})

beforeEach(() => {
  m.status = base
  m.dismissFailed.mockClear()
})

describe('SyncStatus', () => {
  it('hidden when online and empty', () => {
    const { container } = render(<SyncStatus />)
    expect(container.textContent).toBe('')
  })

  it('shows offline with pending count', () => {
    render(<SyncStatus />)
    set({ online: false, pending: 2 })
    expect(screen.getByRole('status').textContent).toBe('Offline — 2 changes waiting')
    set({ online: false, pending: 1 })
    expect(screen.getByRole('status').textContent).toBe('Offline — 1 change waiting')
  })

  it('shows offline with nothing waiting', () => {
    render(<SyncStatus />)
    set({ online: false })
    expect(screen.getByRole('status').textContent).toBe('Offline')
  })

  it('adds no line under the header while syncing, so Today rows stay put (MT-154)', () => {
    const { container } = render(<SyncStatus />)
    set({ syncing: true, pending: 1 })
    expect(container.textContent).toBe('')
  })

  it('header note shows syncing while pending changes are sent, then clears', () => {
    render(<SyncingNote />)
    expect(screen.getByRole('status').textContent).toBe('')
    set({ syncing: true, pending: 1 })
    expect(screen.getByRole('status').textContent).toBe('Syncing…')
    set({ syncing: false, pending: 0 })
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('header note stays empty when offline or signed out', () => {
    render(<SyncingNote />)
    set({ online: false, syncing: true, pending: 1 })
    expect(screen.getByRole('status').textContent).toBe('')
    set({ needsSignIn: true, syncing: true, pending: 1 })
    expect(screen.getByRole('status').textContent).toBe('')
  })

  it('shows sign in again when needsSignIn', () => {
    render(<SyncStatus />)
    set({ needsSignIn: true, pending: 1 })
    expect(screen.getByRole('status').textContent).toBe('Sign in again to sync')
  })

  it('failed items can be dismissed', async () => {
    render(<SyncStatus />)
    set({ failed: [failed(7)] })
    fireEvent.click(screen.getByRole('button', { name: "1 change couldn't sync" }))
    expect(await screen.findByText(/Add stock · Aspirin/)).toBeTruthy()
    expect(screen.getByText(/medication not found/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(m.dismissFailed).toHaveBeenCalledWith(7)
  })

  it('changes() pluralizes', () => {
    expect(changes(1)).toBe('1 change')
    expect(changes(3)).toBe('3 changes')
  })
})

it('says when the data on screen could not be updated (MT-199)', () => {
  render(<SyncStatus />)
  set({ outdated: true })
  expect(screen.getByRole('status').textContent).toBe("Couldn't update. Showing saved data.")
  set({ online: false, outdated: true })
  expect(screen.getByRole('status').textContent).toBe('Offline')
})
