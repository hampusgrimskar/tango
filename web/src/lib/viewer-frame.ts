import { createContext } from "react"

/** What the viewer's top row (components/viewer-header.tsx) needs from the app around it. */
export interface ViewerFrame {
  /** It is the leftmost or rightmost column: the title bar's buttons lie over its row. */
  start: boolean
  end: boolean
  /** The chat shows beside it. */
  beside: boolean
  /** Switches between beside the chat and in its place (making room for both if needed); absent where there is no such switch. */
  onBeside?: () => void
  onClose: () => void
  /** The covered chat waits for the user's answer. */
  waiting: boolean
}

export const ViewerFrameContext = createContext<ViewerFrame>({
  start: false,
  end: false,
  beside: false,
  onClose: () => {},
  waiting: false,
})
