import { useEffect, useState } from "react"

/** The time now (ms), renewed once a second while `active`. */
export function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const tick = () => setNow(Date.now())
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

/** The current time, again every minute (for "5 min ago"); every second while `fast` (a working session's time). */
export function useClock(fast: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), fast ? 1000 : 60_000)
    return () => clearInterval(timer)
  }, [fast])
  return now
}
