import { useSyncExternalStore } from 'react'
import { getStatus, subscribe } from './offline/sync'

const version = () => getStatus().dataVersion

/** Goes up when a slow load that was answered from saved data has brought in something newer: load again. */
export const useDataVersion = (): number => useSyncExternalStore(subscribe, version)
