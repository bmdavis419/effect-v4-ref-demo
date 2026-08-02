import { Effect, Layer, Stream } from "effect";
import { OpenRouter, type ChatOptions, type Token } from "./openrouter.js";

const scriptedTokens = (prompt: string): ReadonlyArray<Token> => [
  { kind: "reasoning", text: "Inspecting the prompt... " },
  { kind: "reasoning", text: "choosing a concise answer." },
  { kind: "content", text: `Mock response to: ${prompt}` },
];

const delayFor = (model: string) =>
  50 +
  ([...model].reduce((total, char) => total + char.charCodeAt(0), 0) % 200);

const tokens = ({ prompt }: ChatOptions) =>
  Stream.fromIterable(scriptedTokens(prompt)).pipe(
    Stream.mapEffect((token) =>
      Effect.sleep("25 millis").pipe(Effect.as(token)),
    ),
  );

const complete = ({ model, prompt }: ChatOptions) =>
  Effect.sleep(`${delayFor(model)} millis`).pipe(
    Effect.as(`[${model}] Mock response to: ${prompt}`),
  );

export const OpenRouterMock = Layer.succeed(
  OpenRouter,
  OpenRouter.of({ tokens, complete }),
);
