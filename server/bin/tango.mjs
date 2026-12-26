// The `tango` command agents run to start and message subsessions (server/src/subsessions.ts).
// It only passes its arguments to the Tango server that runs the calling session.

const usage = `Usage:
  tango --session <key> spawn <connector> [--model <model>] [--effort <level>] '<prompt>'
  tango --session <key> send <subsession id> '<message>'`

function fail(message) {
  console.error(message)
  process.exit(1)
}

const args = process.argv.slice(2)
const options = {}
const words = []
for (let i = 0; i < args.length; i++) {
  const name = ["--session", "--model", "--effort"].find((n) => args[i] === n)
  if (!name) words.push(args[i])
  else if (i + 1 < args.length) options[name.slice(2)] = args[++i]
  else fail(usage)
}
const [action, target, text, ...rest] = words
const key = options.session
// The key starts with the port of the server that made it.
const port = Number(key?.split(".")[0])
if (!port || !["spawn", "send"].includes(action) || !target || !text || rest.length > 0) fail(usage)

const response = await fetch(`http://127.0.0.1:${port}/api/subsessions`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ key, action, target, text, model: options.model, effort: options.effort }),
}).catch((error) => fail(`Could not reach Tango: ${error.cause?.message ?? error.message}`))
const body = await response.json().catch(() => ({}))
if (!response.ok) fail(body.error ?? `Tango answered ${response.status}`)
console.log(body.message)
