// A minimal stand-in for the Orca worker API, so the hook runs under plain `node --test`.
// Orca's own kit (`orca/testing` mountWorker) is more faithful; use it where the Orca install
// ships it (the Nix package of Orca 1.4.269 does not include resources/plugins).

type Decision = { kind: 'continue'; event: unknown } | { kind: 'deny'; reason: string }
type Handler = (event: any, next: (event: any) => unknown) => unknown

export interface FakeWorker {
  calls: { method: string; params: unknown }[]
  logs: string[]
  fire(hook: string, event: unknown): Promise<Decision>
}

export function mountFake(
  activate: (orca: any) => void,
  results: Record<string, unknown>
): FakeWorker {
  const handlers = new Map<string, Handler>()
  const calls: FakeWorker['calls'] = []
  const logs: string[] = []
  const NEXT = Symbol('next')
  const orca = {
    hooks: { on: (hook: string, handler: Handler) => handlers.set(hook, handler) },
    host: {
      call: async (method: string, params: unknown) => {
        calls.push({ method, params })
        if (!(method in results)) throw new Error(`unknown_method: ${method}`)
        return results[method]
      }
    },
    log: (message: string) => logs.push(message)
  }
  activate(orca)
  return {
    calls,
    logs,
    async fire(hook, event) {
      const handler = handlers.get(hook)
      if (!handler) throw new Error(`no handler for ${hook}`)
      const result = (await handler(event, (e: unknown) => ({ [NEXT]: e }))) as any
      if (result === undefined) return { kind: 'continue', event }
      if (result && NEXT in result) return { kind: 'continue', event: result[NEXT] }
      if (result && typeof result.deny === 'string') return { kind: 'deny', reason: result.deny }
      throw new Error(`unexpected hook result: ${JSON.stringify(result)}`)
    }
  }
}
