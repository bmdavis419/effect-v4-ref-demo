import { expect, it } from "@effect/vitest";
import { ConfigProvider, Effect, Fiber, Layer, Result } from "effect";
import { TestClock } from "effect/testing";
import { HttpClient, HttpClientResponse } from "effect/unstable/http";
import { OpenRouterLive } from "../src/openrouter-live.js";
import { OpenRouter } from "../src/openrouter.js";

const completionBody = JSON.stringify({
  choices: [{ message: { content: "retried successfully" } }],
});

const makeClient = (respond: (attempt: number) => Response) => {
  let attempts = 0;
  return {
    client: HttpClient.make((request) =>
      Effect.sync(() =>
        HttpClientResponse.fromWeb(request, respond(attempts++)),
      ),
    ),
    attempts: () => attempts,
  };
};

const liveLayer = (client: HttpClient.HttpClient) =>
  OpenRouterLive.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient, client)),
  );

const withConfig = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({ OPENROUTER_API_KEY: "test-key" }),
      ),
    ),
  );

it.effect("retries transient 429 responses with the test clock", () =>
  Effect.gen(function* () {
    const stub = makeClient((attempt) =>
      attempt < 2
        ? new Response("rate limited", { status: 429 })
        : new Response(completionBody, {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
    );

    const completion = withConfig(
      Effect.gen(function* () {
        const openRouter = yield* OpenRouter;
        return yield* openRouter.complete({
          model: "test/model",
          prompt: "hello",
        });
      }),
    ).pipe(Effect.provide(liveLayer(stub.client)));

    const fiber = yield* completion.pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("10 seconds");

    expect(yield* Fiber.join(fiber)).toBe("retried successfully");
    expect(stub.attempts()).toBe(3);
  }),
);

it.effect("exposes missing configuration as MissingApiKey", () =>
  Effect.gen(function* () {
    const stub = makeClient(
      () => new Response(completionBody, { status: 200 }),
    );
    const result = yield* Effect.gen(function* () {
      const openRouter = yield* OpenRouter;
      return yield* openRouter.complete({
        model: "test/model",
        prompt: "hello",
      });
    }).pipe(
      Effect.result,
      Effect.provide(liveLayer(stub.client)),
      Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({}))),
    );

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure._tag).toBe("MissingApiKey");
    }
    expect(stub.attempts()).toBe(0);
  }),
);

it.effect("wraps an exhausted transient response as OpenRouterError", () =>
  Effect.gen(function* () {
    const stub = makeClient(() => new Response("unavailable", { status: 503 }));
    const completion = withConfig(
      Effect.gen(function* () {
        const openRouter = yield* OpenRouter;
        return yield* openRouter.complete({
          model: "test/model",
          prompt: "hello",
        });
      }),
    ).pipe(Effect.result, Effect.provide(liveLayer(stub.client)));

    const fiber = yield* completion.pipe(
      Effect.forkChild({ startImmediately: true }),
    );
    yield* TestClock.adjust("10 seconds");
    const result = yield* Fiber.join(fiber);

    expect(Result.isFailure(result)).toBe(true);
    if (Result.isFailure(result)) {
      expect(result.failure._tag).toBe("OpenRouterError");
    }
    expect(stub.attempts()).toBe(4);
  }),
);
