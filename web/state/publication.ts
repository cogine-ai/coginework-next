import type { ActionOf, Command } from '../../src/protocol/commands.ts'
import type { Home, Artifact } from '../../src/protocol/views.ts'
import { RemoteError } from '../../src/protocol/client.ts'
import { envelope } from '../../src/protocol/envelope.ts'
import { read, save, scope } from './drafts.ts'
import { client } from './session.ts'

type Operation = ActionOf<'artifact.publish'>
export type PublicationRequest = Command & { action: Operation }
export function publicationRequest(
  home: Home,
  artifact: Artifact,
  version: number,
  rootId: string,
  path: string,
): PublicationRequest {
  const action: Operation = {
    kind: 'artifact.publish',
    artifactId: artifact.id,
    taskId: artifact.taskId,
    version,
    rootId,
    path,
  }
  return { ...envelope(home, action), action }
}

// A disk copy is a command, not a download. Persist the exact choice before
// sending and only ever reconcile it when reopening the dialog.
export function publicationLog(home: Home, artifact: Artifact) {
  const key = scope(home) + '.publication.' + artifact.id
  function current() {
    const cmd = read<PublicationRequest | undefined>(sessionStorage, key, undefined)
    if (
      cmd?.action?.kind !== 'artifact.publish' ||
      cmd.action.artifactId !== artifact.id ||
      cmd.action.taskId !== artifact.taskId ||
      cmd.generation !== home.generation ||
      cmd.spaceId !== home.spaceId ||
      typeof cmd.action.path !== 'string' ||
      typeof cmd.action.rootId !== 'string' ||
      typeof cmd.commandId !== 'string' ||
      !Number.isInteger(cmd.action.version)
    )
      return
    return cmd
  }
  function clear(cmd: PublicationRequest) {
    if (current()?.commandId === cmd.commandId) save(sessionStorage, key, null)
  }
  async function submit(cmd: PublicationRequest) {
    save(sessionStorage, key, cmd)
    try {
      return (await client.dispatch(cmd)).publicationId
    } catch (error) {
      if (
        error instanceof RemoteError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 408
      ) {
        clear(cmd)
        throw error
      }
      // A dropped reply can arrive after the file and the receipt were written.
      return
    }
  }
  return { current, clear, submit }
}
