import type { createApi } from './api.js'
import type { createAutosave } from './autosave.js'
import type { createWorkspaceEvents } from './events.js'
import type { createLifecycle } from './lifecycle.js'
import type { createNoteList } from './note-list.js'
import type { createPluginHost } from './plugin-host.js'
import type { createWriteCoordinator } from './write-coordinator.js'
import type { PluginHost } from '../plugins/types'

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  signal?: AbortSignal
  timeoutMs?: number
}

type WorkspaceContracts = {
  api: (path: string, options?: RequestOptions) => Promise<unknown>
  autosave: {
    scheduleSave(): void
    performSave(): Promise<void>
    disposeAutosave(): void
  }
  events: {
    handleChange(change: { type: string; noteId?: string }): void
    refreshChanges(): Promise<unknown>
    connectEvents(): void
    disconnectEvents(): void
  }
  lifecycle: { start(): void; ready(): void }
  list: { bindNoteList(signal: AbortSignal): () => void }
  plugins: { host: PluginHost }
  writes: {
    flushSave(): Promise<void>
    runExternalWrite(operation: () => Promise<unknown>): Promise<unknown>
    savedThen(action: () => unknown): Promise<unknown>
  }
}

type CheckWorkspace<Modules extends WorkspaceContracts> = Modules

export type WorkspaceModules = CheckWorkspace<{
  api: ReturnType<typeof createApi>
  autosave: ReturnType<typeof createAutosave>
  events: ReturnType<typeof createWorkspaceEvents>
  lifecycle: ReturnType<typeof createLifecycle>
  list: ReturnType<typeof createNoteList>
  plugins: ReturnType<typeof createPluginHost>
  writes: ReturnType<typeof createWriteCoordinator>
}>
