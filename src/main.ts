import {
  ConfigProvider,
  Console,
  Duration,
  Effect,
  Fiber,
  Latch,
  Layer,
  Option,
  Ref,
  Result,
  Stream,
} from "effect";
import {
  NodeHttpClient,
  NodeRuntime,
  NodeServices,
} from "@effect/platform-node";
import { FileSystem } from "effect/FileSystem";
import { Terminal } from "effect/Terminal";
import { Argument, Command, Flag } from "effect/unstable/cli";
import { OpenRouterLive } from "./openrouter-live.js";
import {
  OpenRouter,
  type OpenRouterError,
  type MissingApiKey,
  type Token,
} from "./openrouter.js";
import { spinner } from "./spinner.js";

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;
const defaultModels = [
  "deepseek/deepseek-v4-flash-0731",
  "openai/gpt-5.6-luna",
] as const;

const describeError = (error: OpenRouterError | MissingApiKey) =>
  error._tag === "MissingApiKey"
    ? `missing ${error.envVar}`
    : String(error.cause);

// orx ask "why is the sky blue" --model deepseek/deepseek-v4-flash-0731 --out answer.md
const ask = Command.make(
  "ask",
  {
    model: Flag.string("model").pipe(
      Flag.withAlias("m"),
      Flag.withDefault("deepseek/deepseek-v4-flash-0731"),
      Flag.withDescription("OpenRouter model id"),
    ),
    out: Flag.string("out").pipe(
      Flag.withDescription("Also write the full response to this file"),
      Flag.optional,
    ),
    prompt: Argument.string("prompt"),
  },
  ({ model, out, prompt }) =>
    Effect.gen(function* () {
      const openRouter = yield* OpenRouter;
      const terminal = yield* Terminal;
      const fs = yield* FileSystem;

      // Fork a spinner fiber; the latch opening (first token) wins the race
      // and interrupts it. Structured concurrency cleans it up on failure too.
      const firstToken = yield* Latch.make();
      const spin = yield* Effect.forkChild(
        Effect.race(spinner(`asking ${model}`), firstToken.await),
      );

      const transcript = yield* Ref.make("");
      const lastKind = yield* Ref.make<Token["kind"]>("content");

      const savePartial = Effect.gen(function* () {
        const text = yield* Ref.get(transcript);
        const destination = Option.getOrElse(out, () => "not saved");
        yield* Option.match(out, {
          onNone: () => Effect.void,
          onSome: (path) => fs.writeFileString(path, text),
        });
        yield* terminal.display(
          `\ninterrupted — partial response (${text.length} chars, ${destination})\n`,
        );
      }).pipe(Effect.ignore);

      yield* openRouter.tokens({ model, prompt }).pipe(
        Stream.tap(() =>
          firstToken.open.pipe(Effect.andThen(Fiber.await(spin))),
        ),
        Stream.tap((token) =>
          token.kind === "content"
            ? Ref.update(transcript, (text) => text + token.text)
            : Effect.void,
        ),
        // Reasoning models think out loud first: render that dimmed, then
        // separate it from the actual answer
        Stream.runForEach((token) =>
          Effect.gen(function* () {
            const previous = yield* Ref.getAndSet(lastKind, token.kind);
            if (token.kind === "reasoning") {
              yield* terminal.display(dim(token.text));
            } else {
              if (previous === "reasoning") yield* terminal.display("\n\n");
              yield* terminal.display(token.text);
            }
          }),
        ),
        Effect.onInterrupt(() => savePartial),
      );
      yield* terminal.display("\n");

      yield* Option.match(out, {
        onNone: () => Effect.void,
        onSome: (path) =>
          Ref.get(transcript).pipe(
            Effect.flatMap((text) => fs.writeFileString(path, text)),
            Effect.andThen(terminal.display(`saved to ${path}\n`)),
          ),
      });
    }),
).pipe(Command.withDescription("Stream a chat completion to the terminal"));

// orx race "one-line haiku about fibers" --left ... --right ...
const race = Command.make(
  "race",
  {
    left: Flag.string("left").pipe(
      Flag.withDefault("deepseek/deepseek-v4-flash-0731"),
      Flag.withDescription("First contender model"),
    ),
    right: Flag.string("right").pipe(
      Flag.withDefault("openai/gpt-5.6-luna"),
      Flag.withDescription("Second contender model"),
    ),
    prompt: Argument.string("prompt"),
  },
  ({ left, right, prompt }) =>
    Effect.gen(function* () {
      const openRouter = yield* OpenRouter;
      const terminal = yield* Terminal;

      const contender = (model: string) =>
        openRouter
          .complete({ model, prompt })
          .pipe(Effect.map((text) => ({ model, text })));

      const done = yield* Latch.make();
      const spin = yield* Effect.forkChild(
        Effect.race(spinner(`racing ${left} vs ${right}`), done.await),
      );

      // Both requests run concurrently; the loser is interrupted mid-flight
      const [duration, winner] = yield* Effect.timed(
        Effect.race(contender(left), contender(right)),
      );

      yield* done.open;
      yield* Fiber.await(spin);

      yield* terminal.display(
        `${winner.model} answered first in ${Duration.format(duration)}\n\n${winner.text}\n`,
      );
    }),
).pipe(
  Command.withDescription("Race two models; slower request gets interrupted"),
);

// orx compare "explain Effect layers" model-a model-b model-c
const compare = Command.make(
  "compare",
  {
    prompt: Argument.string("prompt"),
    models: Argument.string("models").pipe(Argument.variadic()),
  },
  ({ models, prompt }) =>
    Effect.gen(function* () {
      const openRouter = yield* OpenRouter;
      const terminal = yield* Terminal;
      const selected = models.length > 0 ? models : defaultModels;

      const done = yield* Latch.make();
      const spin = yield* Effect.forkChild(
        Effect.race(
          spinner(`comparing ${selected.length} models (concurrency: 2)`),
          done.await,
        ),
      );

      const results = yield* Effect.all(
        selected.map((model) =>
          openRouter.complete({ model, prompt }).pipe(
            Effect.timed,
            Effect.result,
            Effect.map((result) => ({ model, result })),
          ),
        ),
        { concurrency: 2 },
      );

      yield* done.open;
      yield* Fiber.await(spin);

      for (const { model, result } of results) {
        yield* terminal.display(`\n${model}\n${"─".repeat(model.length)}\n`);
        if (Result.isSuccess(result)) {
          const [duration, text] = result.success;
          yield* terminal.display(
            `${dim(Duration.format(duration))}\n${text}\n`,
          );
        } else {
          yield* terminal.display(`failed: ${describeError(result.failure)}\n`);
        }
      }
    }),
).pipe(
  Command.withDescription(
    "Run several models with bounded concurrency and compare their answers",
  ),
);

const orx = Command.make("orx").pipe(
  Command.withDescription("Effect v4 demo: OpenRouter from the terminal"),
  Command.withSubcommands([ask, race, compare]),
);

// Adds .env as a config *fallback*: real environment variables still win,
// and a missing .env file is fine (empty provider). Reading the file needs
// the FileSystem service, hence the NodeServices dependency.
const DotEnvFallback = ConfigProvider.layerAdd(
  ConfigProvider.fromDotEnv().pipe(
    Effect.catch(() => Effect.succeed(ConfigProvider.fromUnknown({}))),
  ),
).pipe(Layer.provide(NodeServices.layer));

const MainLayer = Layer.mergeAll(
  NodeServices.layer,
  OpenRouterLive.pipe(Layer.provide(NodeHttpClient.layerUndici)),
  DotEnvFallback,
);
Command.run(orx, { version: "0.1.0" }).pipe(
  Effect.provide(MainLayer),
  Effect.catchTags({
    MissingApiKey: (error) =>
      Console.error(
        `missing api key: set ${error.envVar} in your environment`,
      ).pipe(Effect.andThen(Effect.sync(() => void (process.exitCode = 1)))),
    OpenRouterError: (error) =>
      Console.error("openrouter request failed:", error.cause).pipe(
        Effect.andThen(Effect.sync(() => void (process.exitCode = 1))),
      ),
  }),
  NodeRuntime.runMain(),
);
