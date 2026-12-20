import { useCallback, useEffect, useRef, useState } from "react"
import { FitAddon } from "@xterm/addon-fit"
import { Terminal } from "@xterm/xterm"
import "@xterm/xterm/css/xterm.css"
import { RotateCcwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { wsUrl } from "@/lib/api"
import { useIsDark } from "@/lib/use-is-dark"

/**
 * The colours of the terminal, from the --tg-term-* tokens (index.css): always dark, also in light
 * mode. The ANSI colours are for the programs' own output.
 */
function terminalTheme() {
  const style = getComputedStyle(document.documentElement)
  const v = (name: string) => style.getPropertyValue(`--tg-term-${name}`).trim()
  return {
    background: v("bg"),
    foreground: v("text"),
    cursor: v("text"),
    cursorAccent: v("bg"),
    selectionBackground: v("selection"),
    black: v("black"),
    red: v("red"),
    green: v("green"),
    yellow: v("yellow"),
    blue: v("blue"),
    magenta: v("magenta"),
    cyan: v("cyan"),
    white: v("white"),
    brightBlack: v("bright-black"),
    brightRed: v("bright-red"),
    brightGreen: v("bright-green"),
    brightYellow: v("bright-yellow"),
    brightBlue: v("bright-blue"),
    brightMagenta: v("bright-magenta"),
    brightCyan: v("bright-cyan"),
    brightWhite: v("bright-white"),
  }
}

/** How long to wait for the shell to start before saying that something is wrong. */
const START_TIMEOUT_MS = 5000

type State = "connecting" | "running" | "ended" | "offline"

interface TerminalPanelProps {
  /** The folder a new shell starts in (the conversation's working directory). */
  cwd: string
  /** The panel is on screen (it stays mounted, with its shell, while another panel is shown). */
  visible: boolean
}

/** A shell in the working folder, drawn with xterm.js and run by the server in a pseudo-terminal. */
export function TerminalPanel({ cwd, visible }: TerminalPanelProps) {
  const host = useRef<HTMLDivElement>(null)
  const term = useRef<Terminal | null>(null)
  const fit = useRef<FitAddon | null>(null)
  const socket = useRef<WebSocket | null>(null)
  const cwdRef = useRef(cwd)
  useEffect(() => {
    cwdRef.current = cwd
  }, [cwd])
  const dark = useIsDark()
  const [state, setState] = useState<State>("connecting")
  const [shell, setShell] = useState("")

  /** Opens a connection and starts a shell in it (also again after the shell ended). */
  const connect = useCallback(() => {
    const terminal = term.current
    if (!terminal) return
    socket.current?.close()
    const ws = new WebSocket(wsUrl("/term"))
    socket.current = ws
    setState("connecting")
    // A connection that is accepted but never starts a shell (for example a dev proxy that does
    // not forward /term) must not leave a dead cursor: say so after a few seconds.
    const timer = setTimeout(() => {
      if (socket.current !== ws || ws.readyState === WebSocket.CLOSED) return
      terminal.write(
        "\r\n\x1b[31mThe terminal did not start. Is the server running and up to date?\x1b[0m\r\n"
      )
      setState((s) => (s === "connecting" ? "offline" : s))
    }, START_TIMEOUT_MS)
    ws.onopen = () => {
      fit.current?.fit()
      ws.send(
        JSON.stringify({
          type: "start",
          cols: terminal.cols,
          rows: terminal.rows,
          cwd: cwdRef.current,
        })
      )
    }
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data))
      switch (message.type) {
        case "started":
          clearTimeout(timer)
          setShell(message.shell)
          setState("running")
          terminal.focus()
          break
        case "output":
          terminal.write(message.data)
          break
        case "exit":
          terminal.write(
            `\r\n\x1b[2m[Process exited with code ${message.code}]\x1b[0m\r\n`
          )
          setState("ended")
          break
        case "error":
          clearTimeout(timer)
          terminal.write(`\r\n\x1b[31m${message.message}\x1b[0m\r\n`)
          setState("ended")
          break
      }
    }
    ws.onclose = () => {
      clearTimeout(timer)
      if (socket.current === ws)
        setState((s) => (s === "ended" ? s : "offline"))
    }
  }, [])

  // The terminal and its connection live as long as the panel is mounted.
  useEffect(() => {
    const element = host.current
    if (!element) return
    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      fontSize: 13,
      scrollback: 5000,
      allowProposedApi: false,
      theme: terminalTheme(),
    })
    const fitAddon = new FitAddon()
    terminal.loadAddon(fitAddon)
    terminal.open(element)
    term.current = terminal
    fit.current = fitAddon
    const input = terminal.onData((data) => {
      const ws = socket.current
      if (ws?.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "input", data }))
    })
    const resize = terminal.onResize(({ cols, rows }) => {
      const ws = socket.current
      if (ws?.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "resize", cols, rows }))
    })
    // Fit when the panel is shown or resized; hidden, it has no size to fit to.
    const observer = new ResizeObserver(() => {
      if (element.offsetWidth > 0 && element.offsetHeight > 0) fitAddon.fit()
    })
    observer.observe(element)
    connect()
    return () => {
      observer.disconnect()
      input.dispose()
      resize.dispose()
      const ws = socket.current
      socket.current = null
      ws?.close()
      terminal.dispose()
      term.current = null
      fit.current = null
    }
  }, [connect])

  useEffect(() => {
    if (term.current) term.current.options.theme = terminalTheme()
  }, [dark])

  useEffect(() => {
    if (visible) term.current?.focus()
  }, [visible])

  return (
    <section
      aria-label="Terminal"
      className="flex h-full w-full min-w-0 flex-col overflow-hidden bg-background"
    >
      <header className="flex items-center justify-between gap-2 border-b py-1 pr-1 pl-3">
        <h2 className="font-medium">
          Terminal{" "}
          {shell && (
            <span className="font-normal text-muted-foreground">{shell}</span>
          )}
        </h2>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="New terminal"
            title="Start a new shell in the working folder"
            onClick={connect}
          >
            <RotateCcwIcon />
          </Button>
        </div>
      </header>
      <div className="relative min-h-0 flex-1 bg-tg-term-bg">
        <div className="absolute inset-0 p-2">
          <div ref={host} className="h-full w-full" />
        </div>
        {(state === "ended" || state === "offline") && (
          <div className="absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-md border border-tg-term-text/15 bg-tg-term-bg/95 px-2 py-1 text-xs text-tg-term-text">
            <span className="text-tg-term-text/70">
              {state === "ended" ? "The shell ended." : "Disconnected."}
            </span>
            <Button
              size="xs"
              variant="outline"
              onClick={connect}
              className="border-tg-term-text/20 bg-transparent text-tg-term-text hover:bg-tg-term-text/10 hover:text-tg-term-text"
            >
              Start a new shell
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}
