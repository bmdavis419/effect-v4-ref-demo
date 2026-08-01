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
import { OpenRouter, OpenRouterLive, type Token } from "./openrouter.js";
import { spinner } from "./spinner.js";

const dim = (text: string) => `\x1b[2m${text}\x1b[0m`;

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
      Flag.withDefault("anthropic/claude-3.5-haiku"),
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

const orx = Command.make("orx").pipe(
  Command.withDescription("Effect v4 demo: OpenRouter from the terminal"),
  Command.withSubcommands([ask, race]),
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
