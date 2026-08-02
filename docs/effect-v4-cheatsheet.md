# Effect v4 Beta Cheat Sheet

Verified against **`effect@4.0.0-beta.102`** and **`@effect/platform-node@4.0.0-beta.102`** (published tarballs inspected directly, Aug 2026). Cross-checked with the official migration guide at [effect-smol/MIGRATION.md](https://github.com/Effect-TS/effect-smol/blob/main/MIGRATION.md). Target use case: a Node CLI app that streams OpenRouter chat completions to the terminal.

---

## 1. Install

```bash
npm install effect@beta @effect/platform-node@beta
```

- `effect` dist-tags: `latest` = 3.22.1 (v3), **`beta` = 4.0.0-beta.102** (v4).
- In v4, **all ecosystem packages share one version number** and release together. `@effect/platform-node@beta` is also `4.0.0-beta.102` — keep them pinned to the same version.
- Most v3 `@effect/*` packages (**platform, cli, rpc, sql core, experimental, ai, opentelemetry**) were merged into core `effect`. Only platform-/provider-specific packages remain separate: `@effect/platform-node`, `@effect/platform-bun`, `@effect/sql-pg`, `@effect/ai-openai`, `@effect/vitest`, etc.
- APIs still change between betas; re-check `node_modules/effect/dist/*.d.ts` when you bump.

### Import paths (exports map, verified)

| What | v4 import |
|---|---|
| Core (Effect, Layer, Stream, Schema, Data, Fiber, …) | `effect` barrel, or per-module `effect/Effect`, `effect/Stream`, … |
| Platform services (moved from `@effect/platform`) | `effect/FileSystem`, `effect/Path`, `effect/Terminal`, `effect/Stdio`, `effect/PlatformError` |
| HTTP client/server | `effect/unstable/http` (HttpClient, HttpClientRequest, HttpClientResponse, FetchHttpClient, …) |
| CLI | `effect/unstable/cli` (Command, Flag, Argument, Prompt, HelpDoc, CliError, …) |
| SSE / NDJSON codecs | `effect/unstable/encoding` (Sse, Ndjson, Msgpack) |
| Test utilities | `effect/testing` (TestClock, TestConsole, FastCheck) |
| Node platform | `@effect/platform-node` (NodeRuntime, NodeServices, NodeHttpClient, NodeFileSystem, NodeTerminal, NodeStream, NodeSink, …) |

---

## 2. Typed Errors

`Data.TaggedError` works as in v3. The Schema-backed version was renamed: `Schema.TaggedError` → **`Schema.TaggedErrorClass`** (Schema is in core `effect` now).

```ts
import { Data, Effect, Schema } from "effect"

// Plain tagged error (yieldable — you can `yield*` it to fail)
class OpenRouterError extends Data.TaggedError("OpenRouterError")<{
  readonly status: number
  readonly message: string
}> {}

// Schema-backed tagged error (validated fields, serializable)
class MissingApiKey extends Schema.TaggedErrorClass<MissingApiKey>()("MissingApiKey", {
  envVar: Schema.String
}) {}

const program = Effect.gen(function* () {
  yield* new OpenRouterError({ status: 429, message: "rate limited" })
})

// Errors appear in the E channel: Effect<A, OpenRouterError | MissingApiKey, R>
const handled = program.pipe(
  Effect.catchTag("OpenRouterError", (e) => Effect.succeed(`retryable: ${e.status}`)),
  Effect.catchTags({
    MissingApiKey: (e) => Effect.succeed(`set ${e.envVar}`)
  })
)
```

### Renames (v3 → v4)

| v3 | v4 |
|---|---|
| `Effect.catchAll` | `Effect.catch` |
| `Effect.catchAllCause` | `Effect.catchCause` |
| `Effect.catchAllDefect` | `Effect.catchDefect` |
| `Effect.catchTag` / `catchTags` / `catchIf` | unchanged |
| `Effect.catchSome` | `Effect.catchFilter` (uses new `Filter` module) |
| `Effect.tapErrorCause` | `Effect.tapCause` |
| `Effect.either` | `Effect.result` |
| `Either` module | `Result` module (`Result.succeed` / `Result.fail`) |

New in v4: `Effect.catchReason` / `catchReasons` handle a nested `reason` field inside a tagged error (used by AiError-style errors).

---

## 3. Services & Layers

**`Context.Tag` and `Effect.Service` are gone — everything is `Context.Service`.** (Early v4 betas briefly called this `ServiceMap.Service`; it was renamed back to `Context` in April 2026. Treat any `ServiceMap` docs as `Context`.)

```ts
import { Config, Context, Effect, Layer } from "effect"
import { HttpClient } from "effect/unstable/http"

interface OpenRouterShape {
  readonly complete: (prompt: string) => Effect.Effect<string, OpenRouterError>
}

// Class form: the class itself is the tag AND is yieldable
export class OpenRouter extends Context.Service<OpenRouter, OpenRouterShape>()(
  "app/OpenRouter"
) {}

const makeOpenRouter = Effect.gen(function* () {
  const apiKey = yield* Config.string("OPENROUTER_API_KEY")
  const http = yield* HttpClient.HttpClient // dependency captured at construction
  const complete = Effect.fn("OpenRouter.complete")(function* (prompt: string) {
    // ... use `http`, map errors to OpenRouterError
    return "response"
  })
  return OpenRouter.of({ complete })
})

export const OpenRouterLive = Layer.effect(OpenRouter, makeOpenRouter)

// Consuming: yield* the class
const program = Effect.gen(function* () {
  const or = yield* OpenRouter
  return yield* or.complete("hello")
})
```

Notes:

- `Context.Service<Self, Shape>()("id", { make })` optionally takes a `make` effect, exposed as `Service.make` — handy for `Layer.effect(Service, Service.make)`.
- **`Layer.scoped` is removed** → use `Layer.effect`; it supplies the acquisition scope itself. Use `Effect.acquireRelease` inside for resources:

```ts
const PoolLive = Layer.effect(Pool, Effect.acquireRelease(openPool, (p) => p.close))
```

- Composition unchanged: `Layer.provide`, `Layer.provideMerge`, `Layer.mergeAll`, `Layer.succeed`, `Layer.sync`. Layer memoization is by object identity — build parameterized layers once and reuse the constant. (New in v4: memoization also persists across separate `Effect.provide` calls.)
- Test layers: `Layer.succeed(OpenRouter, OpenRouter.of({ complete: () => Effect.succeed("fake") }))`.
- `FiberRef` was replaced by **`Context.Reference`** (a service with a default value; module `effect/References` holds built-ins).

---

## 4. Runtimes & Running a Program

```ts
import { Effect, Layer, ManagedRuntime } from "effect"
import { NodeRuntime, NodeServices, NodeHttpClient } from "@effect/platform-node"

const MainLayer = Layer.mergeAll(
  NodeServices.layer,          // FileSystem | Path | Terminal | Stdio | Crypto | ChildProcessSpawner
  NodeHttpClient.layerUndici,  // HttpClient
  OpenRouterLive.pipe(Layer.provide(NodeHttpClient.layerUndici))
)

// CLI/script entry point — signal handling, exit codes, error reporting:
program.pipe(Effect.provide(MainLayer), NodeRuntime.runMain())
// runMain is curried: runMain()(effect) or runMain(effect) both exist;
// options: { disableErrorReporting, teardown }

// Long-lived host (server/serverless): build once, run many
const runtime = ManagedRuntime.make(MainLayer)
await runtime.runPromise(program)
// runtime.dispose() runs Layer finalizers — only at real shutdown
```

- **`NodeContext.layer` (v3) → `NodeServices.layer` (v4).**
- Direct runners still exist: `Effect.runPromise`, `runPromiseExit`, `runFork`, `runSync` (only for `R = never`).
- New in v4: the core runtime has built-in **fiber keep-alive** — a suspended fiber keeps the Node process alive even without `runMain`. `runMain` is still recommended (SIGINT/SIGTERM interruption, exit codes, error reporting).
- `Runtime` as a v3 concept was reworked; prefer `ManagedRuntime` or the `*With(context)` runners (`Effect.runPromiseWith(context)(effect)`).

---

## 5. Streams

Core model unchanged, but **chunks are now plain arrays** (no `Chunk` in the Stream API) and several constructors were renamed.

```ts
import { Effect, Stream } from "effect"

// Create
const s1 = Stream.make(1, 2, 3)
const s2 = Stream.fromIterable(["a", "b"])
const s3 = Stream.fromAsyncIterable(asyncIter, (e) => new MyError({ cause: e }))
const s4 = Stream.fromReadableStream({
  evaluate: () => response.body!, // web ReadableStream<Uint8Array>
  onError: (e) => new MyError({ cause: e })
})

// Transform bytes → text → lines
const lines = s4.pipe(
  Stream.decodeText,   // Stream<Uint8Array> -> Stream<string>
  Stream.splitLines    // split on newlines
)

// Run
await Effect.runPromise(Stream.runForEach(lines, (line) => Effect.log(line)))
// also: Stream.runCollect (returns Array<A>), Stream.runDrain, Stream.runFold, Stream.runHead
```

### Renames (v3 → v4)

| v3 | v4 |
|---|---|
| `Stream.async` / `asyncEffect` / `asyncPush` / `asyncScoped` | `Stream.callback` |
| `Stream.fromChunk` / `fromChunks` | `Stream.fromArray` / `fromArrays` |
| `Stream.mapChunks` | `Stream.mapArray` |
| `Stream.repeatEffect` | `Stream.fromEffectRepeat` |
| `Stream.catchAll` | `Stream.catch` |
| `Stream.either` | `Stream.result` |
| `Mailbox` | `Queue` (Queue was reworked to absorb Mailbox) |

`Stream.toReadableStream`, `Stream.pipeThroughChannel`, `Stream.tap`, `Stream.mapEffect`, `Stream.merge`, `Stream.take*`, `Stream.interruptWhen` all exist.

---

## 6. Fibers & Concurrency

The `fork` family was renamed and all variants take an options object `{ startImmediately?, uninterruptible? }`. Fiber operations live in the `Fiber` module.

| v3 | v4 |
|---|---|
| `Effect.fork` | **`Effect.forkChild`** (child of current fiber; auto-supervised) |
| `Effect.forkDaemon` | **`Effect.forkDetach`** (detached from parent lifecycle) |
| `Effect.forkScoped` / `forkIn` | unchanged (tied to a `Scope`) |
| `Effect.forkAll`, `forkWithErrorHandler` | removed |

```ts
import { Effect, Fiber } from "effect"

const program = Effect.gen(function* () {
  // structured concurrency: child dies when parent ends
  const fiber = yield* Effect.forkChild(longTask)
  // or start eagerly:
  const eager = yield* longTask.pipe(Effect.forkChild({ startImmediately: true }))

  const result = yield* Fiber.join(fiber)     // await result (re-raises errors)
  yield* Fiber.interrupt(eager)               // cooperative interruption

  // Racing & parallelism
  const winner = yield* Effect.race(taskA, taskB)      // loser interrupted
  const first = yield* Effect.raceAll([a, b, c])
  const results = yield* Effect.all([a, b, c], { concurrency: "unbounded" })
  return { result, winner, first, results }
})
```

- `Fiber.join`, `Fiber.await` (as `awaitAll`/`joinAll` for many), `Fiber.interrupt`, `Fiber.interruptAll`.
- Higher-level managers: `FiberSet`, `FiberMap`, `FiberHandle`, plus new `Latch` and `Semaphore` modules (`Effect.makeSemaphore` → `Semaphore.make`, `Effect.makeLatch` → `Latch.make`).
- `Effect.async` → **`Effect.callback`**; `Effect.zipRight` → `Effect.andThen`; `Effect.zipLeft` → `Effect.tap`.

---

## 7. Platform Services (FileSystem / Path / Terminal / Stdio)

All moved from `@effect/platform` into core `effect`. Each module exports its own service tag (yieldable). Node implementations come from `NodeServices.layer` (or individually: `NodeFileSystem.layer`, `NodeTerminal.layer`, `NodeStdio.layer`, `NodePath` …).

```ts
import { Effect, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { Terminal } from "effect/Terminal"
import { Stdio } from "effect/Stdio"

const program = Effect.gen(function* () {
  const fs = yield* FileSystem
  const path = yield* Path
  const terminal = yield* Terminal
  const stdio = yield* Stdio

  const cfg = yield* fs.readFileString(path.join(".", "config.json"))
  yield* fs.writeFileString("out.txt", "hello")

  yield* terminal.display("no trailing newline")  // write to stdout
  const answer = yield* terminal.readLine          // read a line (fails with QuitError on ctrl-c)

  // Stdio: raw stdio as streams/sinks
  // stdio.args: Effect<ReadonlyArray<string>>   (process argv — the CLI module uses this)
  // stdio.stdin: Stream<Uint8Array>
  // stdio.stdout() / stdio.stderr(): Sink<void, string | Uint8Array>
  yield* Stream.make("streamed ", "to ", "stdout\n").pipe(
    Stream.run(stdio.stdout())
  )
})
// Provide with: Effect.provide(program, NodeServices.layer)
```

Platform errors are typed as `PlatformError` from `effect/PlatformError` (v3's `@effect/platform/Error`). `Console.log` (from `effect`) is still the simplest line-print.

---

## 8. HTTP Client (with streaming)

Module: `effect/unstable/http`. Node backend layers from `@effect/platform-node`'s `NodeHttpClient`: `layerUndici` (recommended), `layerNodeHttp`, `layerFetch`.

```ts
import { Effect, Schema, Stream } from "effect"
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse
} from "effect/unstable/http"

const chatStream = (apiKey: string, prompt: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient

    const request = HttpClientRequest.post(
      "https://openrouter.ai/api/v1/chat/completions"
    ).pipe(
      HttpClientRequest.bearerToken(apiKey),
      HttpClientRequest.bodyJsonUnsafe({
        model: "openai/gpt-5.6-luna",
        stream: true,
        messages: [{ role: "user", content: prompt }]
      })
      // for schema-validated bodies use HttpClientRequest.bodyJson (returns an Effect)
    )

    const response = yield* client.execute(request).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk) // typed HttpClientError on non-2xx
    )

    return response.stream // Stream<Uint8Array, HttpClientError>
  })
```

- Convenience accessors on the client: `client.get(url, options)`, `client.post(...)`, etc. Module-level `HttpClient.get(...)` also exists (requires the `HttpClient` service in R).
- Response body accessors (on the response value): `.json`, `.text`, `.arrayBuffer`, `.stream`, `.formData`.
- Schema decoding: `HttpClientResponse.schemaBodyJson(schema)` decodes the JSON body; `schemaJson(schema)` decodes `{ status, headers, body }`.
- `HttpClientResponse.stream(effect)` flattens an `Effect<HttpClientResponse>` directly into a `Stream<Uint8Array>` — nice one-liner:

```ts
const bytes = HttpClientResponse.stream(client.execute(request))
```

### Decoding an OpenAI-style SSE stream

OpenRouter/OpenAI streaming responses are Server-Sent Events (`data: {...}\n\n`, terminated by `data: [DONE]`). v4 ships an SSE codec in `effect/unstable/encoding`:

```ts
import { Sse } from "effect/unstable/encoding"

const tokens = bytes.pipe(
  Stream.decodeText,
  Stream.pipeThroughChannel(Sse.decode()), // Stream<Sse.Event> ({ event, data, id })
  Stream.takeWhile((event) => event.data !== "[DONE]"),
  Stream.map((event) => JSON.parse(event.data)),
  Stream.map((chunk) => chunk.choices?.[0]?.delta?.content ?? "")
)
```

⚠ semi-verified: `Sse.decode()` returning a `Channel` whose input is text chunks is confirmed from the typings, and `Stream.pipeThroughChannel` matches its types; I did not run this end-to-end. Note `Sse.decode` emits SSE `retry:` directives as a typed `Retry` failure — handle or ignore with `Stream.catchTag("Retry", ...)` if the API sends them. A simpler codec-free alternative: `Stream.decodeText` + `Stream.splitLines` + filter lines starting with `data: `.

Printing tokens as they arrive:

```ts
yield* tokens.pipe(
  Stream.runForEach((token) => terminal.display(token))
)
```

---

## 9. CLI Module

Module: `effect/unstable/cli` (was the separate `@effect/cli` package — that package has **no v4 release**; do not install it). **Renames: `Options` → `Flag`, `Args` → `Argument`, `ValidationError` → `CliError`, `BuiltInOptions` → `GlobalFlag`.**

```ts
import { Effect, Layer } from "effect"
import { Argument, Command, Flag } from "effect/unstable/cli"
import { NodeRuntime, NodeServices, NodeHttpClient } from "@effect/platform-node"

const ask = Command.make(
  "ask",
  {
    model: Flag.string("model").pipe(
      Flag.withAlias("m"),
      Flag.withDefault("deepseek/deepseek-v4-flash-0731"),
      Flag.withDescription("OpenRouter model id")
    ),
    apiKey: Flag.redacted("api-key").pipe(
      Flag.withFallbackConfig(Config.redacted("OPENROUTER_API_KEY"))
    ),
    verbose: Flag.boolean("verbose"),
    prompt: Argument.string("prompt") // positional; .pipe(Argument.variadic) for many
  },
  // handler receives the fully-typed, parsed config
  (config) =>
    Effect.gen(function* () {
      // config.model: string, config.apiKey: Redacted<string>,
      // config.verbose: boolean, config.prompt: string
    })
).pipe(Command.withDescription("Ask a model via OpenRouter"))

// Subcommands compose:
const root = Command.make("orx").pipe(Command.withSubcommands([ask]))

// Command.run reads argv from the Stdio service; returns
// Effect<void, E | CliError, R | Environment>
// where Environment = FileSystem | Path | Terminal | ChildProcessSpawner | Stdio
const MainLayer = Layer.mergeAll(NodeServices.layer, NodeHttpClient.layerUndici)

Command.run(root, { version: "1.0.0" }).pipe(
  Effect.provide(MainLayer),
  NodeRuntime.runMain()
)
```

- Flag constructors: `string`, `boolean`, `integer`, `float`, `date`, `choice`, `path`, `file`, `directory`, `redacted`, `fileText`, `fileSchema`, `keyValuePair`. Combinators: `withAlias`, `withDefault`, `withDescription`, `optional`, `withFallbackConfig` (env var fallback), `withFallbackPrompt` (interactive fallback), `withSchema`, `map`, `filter`.
- `Argument` mirrors most of these plus `Argument.variadic`.
- Nested config objects are allowed in `Command.make` and produce nested parsed values.
- `Command.withHandler` attaches a handler separately; `Command.provide` / `provideEffect` inject services into handlers; `Command.runWith(command, config)` takes an explicit argv array; `Command.wizard` builds args interactively; `Prompt` module for interactive prompts.
- Help, `--version`, and shell `Completions` are built in via `GlobalFlag`s.

---

## 10. v3 → v4 Gotchas Grab-Bag

- **`Effect.gen` and `pipe` are unchanged.** The mental model (Effect/Layer/Stream/Schema) is the same; naming and packaging changed.
- **Old docs say `ServiceMap`** for services in early v4 betas — it's `Context` again since beta ~April 2026.
- **Schema was rewritten** (biggest migration hurdle): filters became checks — `Schema.Number.pipe(Schema.int(), Schema.positive())` → `Schema.Number.check(Schema.isInt(), Schema.isGreaterThan(0))`; `Schema.pattern(r)` → `Schema.isPattern(r)`; `ParseResult` → `SchemaIssue` / `SchemaParser`; `Schema.TaggedError` → `Schema.TaggedErrorClass`; class APIs use `Schema.ErrorClass` / similar. Consult [migration/schema.md](https://github.com/Effect-TS/effect-smol/blob/main/migration/schema.md) when doing anything nontrivial with Schema.
- **`Either` → `Result`**, `Option.fromNullable` → `Option.fromNullishOr`.
- **Cause is flattened** in v4 (no nested Sequential/Parallel tree traversal the same way).
- **`Chunk` is out of the Stream API** — chunks are `ReadonlyArray`.
- `Effect.async` → `Effect.callback`; `Stream.async*` → `Stream.callback`.
- `Layer.scoped` → `Layer.effect` (scope is built in).
- `Effect.fork` → `Effect.forkChild`; `Effect.forkDaemon` → `Effect.forkDetach`.
- v3's auto-generated service layers (`.Default` from `Effect.Service`) are gone — build layers explicitly (`Layer.effect(Tag, make)`); Node platform layers are named `.layer` / `.layerUndici` etc.
- Full mechanical rename map (290 module mappings, 53 API renames): [migration/v3-to-v4.md](https://github.com/Effect-TS/effect-smol/blob/main/migration/v3-to-v4.md). The v4 source repo is [Effect-TS/effect-smol](https://github.com/Effect-TS/effect-smol); the fastest source of truth is always `node_modules/effect/dist/*.d.ts` in your installed pin.
