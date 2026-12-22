import { useState } from "react"

import { useFolderPicker } from "@/components/folder-picker"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { Project } from "@/lib/agent"

/**
 * Adding a folder to a project: `start` opens the folder picker, then the user is asked whether
 * they trust it. `trusting` is true while that question is open.
 */
export function useAddFolder(project: Project | null, onAdd: (id: string, path: string) => void) {
  /** The folder picked to add, waiting for the user to trust it. */
  const [trusting, setTrusting] = useState<string | null>(null)
  const folders = useFolderPicker({
    title: "Add a folder",
    description: "Its agents may read and change the files in it. Tango adds nothing to it.",
    action: "Add this folder",
  })

  return {
    trusting: trusting !== null,
    start: () => project && folders.pick(project.root, (path) => setTrusting(path)),
    dialogs: (
      <>
        <Dialog open={project !== null && trusting !== null} onOpenChange={(open) => !open && setTrusting(null)}>
          {project && trusting && (
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle>Do you trust this folder?</DialogTitle>
                <DialogDescription>
                  The agents of {project.name} may read and change the files in it, and run commands there.
                </DialogDescription>
              </DialogHeader>
              <p className="truncate font-mono text-xs" title={trusting}>
                {trusting}
              </p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setTrusting(null)}>
                  Cancel
                </Button>
                <Button
                  onClick={() => {
                    onAdd(project.id, trusting)
                    setTrusting(null)
                  }}
                >
                  Trust and add
                </Button>
              </DialogFooter>
            </DialogContent>
          )}
        </Dialog>
        {folders.dialog}
      </>
    ),
  }
}
