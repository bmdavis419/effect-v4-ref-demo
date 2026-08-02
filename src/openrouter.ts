import { Context, Data, Effect, Stream } from "effect";

// --- Typed errors: these show up in the E channel of every method below ---

export class MissingApiKey extends Data.TaggedError("MissingApiKey")<{
  readonly envVar: string;
}> {}

export class OpenRouterError extends Data.TaggedError("OpenRouterError")<{
  readonly cause: unknown;
}> {}

export interface ChatOptions {
  readonly model: string;
  readonly prompt: string;
}

// Reasoning models stream a thinking phase before the answer; tag tokens so
// the UI can render them differently
export interface Token {
  readonly kind: "reasoning" | "content";
  readonly text: string;
}

// --- The service: the class is both the tag and what you `yield*` ---

export class OpenRouter extends Context.Service<
  OpenRouter,
  {
    readonly tokens: (
      options: ChatOptions,
    ) => Stream.Stream<Token, OpenRouterError | MissingApiKey>;
    readonly complete: (
      options: ChatOptions,
    ) => Effect.Effect<string, OpenRouterError | MissingApiKey>;
  }
>()("app/OpenRouter") {}
