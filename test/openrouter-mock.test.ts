import { expect, layer } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { TestClock } from "effect/testing";
import { OpenRouterMock } from "../src/openrouter-mock.js";
import { OpenRouter } from "../src/openrouter.js";

layer(OpenRouterMock)("OpenRouterMock", (it) => {
  it.effect("streams tagged reasoning and content without real time", () =>
    Effect.gen(function* () {
      const openRouter = yield* OpenRouter;
      const collecting = openRouter
        .tokens({ model: "test/model", prompt: "hello" })
        .pipe(Stream.runCollect);
      const fiber = yield* collecting.pipe(
        Effect.forkChild({ startImmediately: true }),
      );

      yield* TestClock.adjust("1 second");
      const tokens = yield* Fiber.join(fiber);

      expect(tokens).toEqual([
        { kind: "reasoning", text: "Inspecting the prompt... " },
        { kind: "reasoning", text: "choosing a concise answer." },
        { kind: "content", text: "Mock response to: hello" },
      ]);
    }),
  );

  it.effect("returns a deterministic completion", () =>
    Effect.gen(function* () {
      const openRouter = yield* OpenRouter;
      const completing = openRouter.complete({
        model: "test/model",
        prompt: "hello",
      });
      const fiber = yield* completing.pipe(
        Effect.forkChild({ startImmediately: true }),
      );

      yield* TestClock.adjust("1 second");
      const response = yield* Fiber.join(fiber);

      expect(response).toBe("[test/model] Mock response to: hello");
    }),
  );
});
