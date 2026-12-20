import type { ChangedFile } from "@/lib/agent"

/** How each kind of change is shown in a file list. */
export const STATUS: Record<
  ChangedFile["status"],
  { letter: string; label: string; className: string }
> = {
  M: {
    letter: "M",
    label: "Modified",
    className: "text-tg-text-faint",
  },
  A: {
    letter: "A",
    label: "Added",
    className: "text-tg-diff-add",
  },
  D: {
    letter: "D",
    label: "Deleted",
    className: "text-tg-diff-del",
  },
  "?": {
    letter: "N",
    label: "New file (not added to git yet)",
    className: "text-tg-diff-add",
  },
  U: {
    letter: "!",
    label: "Conflict",
    className: "text-tg-diff-del",
  },
}
