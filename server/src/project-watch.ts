import watcher from "@parcel/watcher"

/**
 * Folders and files the watcher does not report: git's object store (it changes on every commit
 * and holds no news for the tree), packages in node_modules. The same as VS Code's default
 * `files.watcherExclude`, and git's lock file (created and removed by every git command). Git's index, HEAD and refs are reported: a stage, a commit or a checkout
 * changes the marks of the tree without touching a file.
 */
const IGNORE = ["**/.git/objects/**", "**/.git/subtree-cache/**", "**/.git/index.lock", "**/node_modules/*/**", "**/.hg/store/**"]

export type ProjectEvent = watcher.Event

export interface ProjectWatch {
  close(): Promise<void>
}

/**
 * Reports everything created, changed or deleted in the folders and in the folders under them,
 * as the operating system tells it (FSEvents, inotify, ReadDirectoryChangesW), in batches. A
 * folder that cannot be watched (gone, no permission, no more watches) is left out: the tree
 * still looks again when the window gets the focus.
 */
export async function watchProject(folders: string[], onEvents: (events: ProjectEvent[]) => void): Promise<ProjectWatch> {
  const subscriptions: watcher.AsyncSubscription[] = []
  for (const folder of folders) {
    try {
      subscriptions.push(
        await watcher.subscribe(
          folder,
          (error, events) => {
            if (!error && events.length > 0) onEvents(events)
          },
          { ignore: IGNORE }
        )
      )
    } catch {
      // Left out, see above.
    }
  }
  return {
    close: async () => {
      await Promise.all(subscriptions.map((s) => s.unsubscribe().catch(() => undefined)))
    },
  }
}
