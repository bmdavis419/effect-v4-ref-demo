# effect-v4-demo

A small CLI (`orx`) built on the **Effect v4 beta** that talks to [OpenRouter](https://openrouter.ai), designed to show off Effect's best primitives in ~200 lines. Everything ships from the core `effect` package — the CLI, HTTP client, and SSE codec are all built-in modules in v4.

## Setup

```bash
pnpm install
cp .env.example .env
# Add your OpenRouter key to .env
```

`OPENROUTER_API_KEY` can also be set in the process environment. Environment
variables take precedence over `.env`.

## Usage

```bash
# Stream a completion to the terminal (spinner until the first token arrives)
pnpm orx ask "why do people like effect so much?"

# Pick a model, tee the response to a file
pnpm orx ask "explain fibers in one paragraph" -m openai/gpt-5.6-luna --out answer.md

# Race two models; the slower request is interrupted mid-flight
pnpm orx race "one-line haiku about structured concurrency"

# Compare several models with at most two requests running at once
pnpm orx compare "explain Effect layers"

# Supply a custom model list after the prompt
pnpm orx compare "explain Effect layers" deepseek/deepseek-v4-flash-0731 openai/gpt-5.6-luna

# Free stuff from the CLI module
pnpm orx --help
pnpm orx ask --wizard
```

Press Ctrl-C during `ask` to interrupt the request. If `--out` was supplied,
the partial answer is saved before the program exits.

## What each primitive looks like here

| Primitive                  | Where                                                                                                                                                              |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Typed errors**           | `MissingApiKey` / `OpenRouterError` in `src/openrouter.ts` — they appear in the service's error channel and are handled with `Effect.catchTags` at the entry point |
| **Streams**                | HTTP response bytes → `Stream.decodeText` → `Sse.decode()` → chat tokens, printed as they arrive                                                                   |
| **HTTP**                   | `effect/unstable/http` built-in client with the Undici backend from `@effect/platform-node`; transient responses are retried with exponential backoff and jitter   |
| **CLI**                    | `effect/unstable/cli` — `Command`, `Flag`, `Argument`; help, wizard mode, and shell completions come free                                                          |
| **Platform**               | `Terminal` for raw stdout writes, `FileSystem` for `--out`                                                                                                         |
| **Fibers & forks**         | The spinner runs on an `Effect.forkChild` fiber, raced against a `Latch` that opens on the first token                                                             |
| **Concurrency**            | `compare` uses `Effect.all(..., { concurrency: 2 })`; `race` interrupts the losing request                                                                         |
| **Schedules & resilience** | `HttpClient.retryTransient` composes a jittered exponential `Schedule`; response acquisition has a typed 30-second timeout                                         |
| **Interruption**           | `Effect.onInterrupt` saves the partial transcript when Ctrl-C interrupts `ask`                                                                                     |
| **Runtimes & layers**      | One `MainLayer` (`NodeServices` + `NodeHttpClient` + `OpenRouterLive`) run by `NodeRuntime.runMain`; tests swap in `OpenRouterMock`                                |
| **Deterministic tests**    | `@effect/vitest`, `TestClock`, and a mock service layer test delays and retries instantly without sleeping or making network calls                                 |

## Layout

- `src/openrouter.ts` — the `OpenRouter` service contract (`Context.Service`) and typed errors
- `src/openrouter-live.ts` — HTTP/SSE implementation, retry schedule, and timeout
- `src/openrouter-mock.ts` — deterministic in-memory implementation for tests
- `src/spinner.ts` — an effect that spins forever; interruption + `ensuring` clears the line
- `src/main.ts` — CLI commands and the layer wiring / entry point
- `test/` — mock-layer and live-layer tests driven by `TestClock`
- `docs/effect-v4-cheatsheet.md` — verified v4 API cheat sheet (import paths, renames from v3, gotchas)

## Scripts

- `pnpm check` — typecheck
- `pnpm format` — prettier
- `pnpm test` — run the deterministic Effect test suite
