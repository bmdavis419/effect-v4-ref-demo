# effect-v4-demo

A small CLI (`orx`) built on the **Effect v4 beta** that talks to [OpenRouter](https://openrouter.ai), designed to show off Effect's best primitives in ~200 lines. Everything ships from the core `effect` package — the CLI, HTTP client, and SSE codec are all built-in modules in v4.

## Setup

```bash
pnpm install
export OPENROUTER_API_KEY=sk-or-...
```

## Usage

```bash
# Stream a completion to the terminal (spinner until the first token arrives)
pnpm orx ask "why do people like effect so much?"

# Pick a model, tee the response to a file
pnpm orx ask "explain fibers in one paragraph" -m anthropic/claude-3.5-haiku --out answer.md

# Race two models; the slower request is interrupted mid-flight
pnpm orx race "one-line haiku about structured concurrency"

# Free stuff from the CLI module
pnpm orx --help
pnpm orx ask --wizard
```

## What each primitive looks like here

| Primitive | Where |
|---|---|
| **Typed errors** | `MissingApiKey` / `OpenRouterError` in `src/openrouter.ts` — they appear in the service's error channel and are handled with `Effect.catchTags` at the entry point |
| **Streams** | HTTP response bytes → `Stream.decodeText` → `Sse.decode()` → chat tokens, printed as they arrive |
| **HTTP** | `effect/unstable/http` built-in client with the Undici backend from `@effect/platform-node` |
| **CLI** | `effect/unstable/cli` — `Command`, `Flag`, `Argument`; help, wizard mode, and shell completions come free |
| **Platform** | `Terminal` for raw stdout writes, `FileSystem` for `--out` |
| **Fibers & forks** | The spinner runs on an `Effect.forkChild` fiber, raced against a `Latch` that opens on the first token |
| **Runtimes & layers** | One `MainLayer` (`NodeServices` + `NodeHttpClient` + `OpenRouterLive`) run by `NodeRuntime.runMain` |

## Layout

- `src/openrouter.ts` — the `OpenRouter` service (`Context.Service`), its typed errors, and the `Layer`
- `src/spinner.ts` — an effect that spins forever; interruption + `ensuring` clears the line
- `src/main.ts` — CLI commands and the layer wiring / entry point
- `docs/effect-v4-cheatsheet.md` — verified v4 API cheat sheet (import paths, renames from v3, gotchas)

## Scripts

- `pnpm check` — typecheck
- `pnpm format` — prettier
