/**
 * What a server does on its own, without anyone who waits for it (a reply that ends, a transcript
 * that is stored, a session that is deleted): so that closing the server can wait for it.
 */
export class Work {
  private readonly running = new Set<Promise<unknown>>()

  /** Runs on its own; a failure is logged, with `failure` before it. */
  track(work: Promise<unknown>, failure: string) {
    const done: Promise<unknown> = work
      .catch((error: unknown) => console.error(`${failure}:`, error instanceof Error ? error.message : error))
      .finally(() => this.running.delete(done))
    this.running.add(done)
  }

  /** Resolves once nothing runs any more, also what was started meanwhile; after `ms` at the latest. */
  async done(ms: number) {
    let timer: NodeJS.Timeout | undefined
    let late = false
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        late = true
        resolve()
      }, ms)
    })
    while (this.running.size > 0 && !late) await Promise.race([Promise.all(this.running), timeout])
    clearTimeout(timer)
  }
}
