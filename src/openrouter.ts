import {
  Config,
  Context,
  Data,
  Effect,
  Layer,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/unstable/encoding";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";

// --- Typed errors: these show up in the E channel of every method below ---

export class MissingApiKey extends Data.TaggedError("MissingApiKey")<{
  readonly envVar: string;
}> {}

export class OpenRouterError extends Data.TaggedError("OpenRouterError")<{
  readonly cause: unknown;
}> {}

interface ChatOptions {
  readonly model: string;
  readonly prompt: string;
}

interface CompletionChunk {
  readonly choices?: ReadonlyArray<{
    readonly delta?: { readonly content?: string; readonly reasoning?: string };
  }>;
}

// Reasoning models stream a thinking phase before the answer; tag tokens so
// the UI can render them differently
export interface Token {
  readonly kind: "reasoning" | "content";
  readonly text: string;
}

interface Completion {
  readonly choices?: ReadonlyArray<{
    readonly message?: { readonly content?: string };
  }>;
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

const make = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;

  // Read lazily (per request) so commands like --help never need a key;
  // a missing env var is a *typed* failure, not a thrown exception
  const apiKey = Config.schema(Schema.String, "OPENROUTER_API_KEY").pipe(
    Effect.map((key) => Redacted.make(key)),
    Effect.mapError(() => new MissingApiKey({ envVar: "OPENROUTER_API_KEY" })),
  );

  const buildRequest = (
    key: Redacted.Redacted,
    options: ChatOptions,
    stream: boolean,
  ) =>
    HttpClientRequest.post(
      "https://openrouter.ai/api/v1/chat/completions",
    ).pipe(
      HttpClientRequest.bearerToken(key),
      HttpClientRequest.bodyJsonUnsafe({
        model: options.model,
        stream,
        messages: [{ role: "user", content: options.prompt }],
      }),
    );

  const execute = (options: ChatOptions, stream: boolean) =>
    Effect.gen(function* () {
      const key = yield* apiKey;
      return yield* client.execute(buildRequest(key, options, stream)).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.mapError((cause) => new OpenRouterError({ cause })),
      );
    });

  const chunkToken = (data: string): Token => {
    const chunk: CompletionChunk = JSON.parse(data);
    const delta = chunk.choices?.[0]?.delta;
    const content = delta?.content ?? "";
    return content.length > 0
      ? { kind: "content", text: content }
      : { kind: "reasoning", text: delta?.reasoning ?? "" };
  };

  // Streaming completion: HTTP response bytes -> text -> SSE events -> tokens
  const tokens = (options: ChatOptions) =>
    HttpClientResponse.stream(execute(options, true)).pipe(
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.takeWhile((event) => event.data !== "[DONE]"),
      Stream.map((event) => chunkToken(event.data)),
      Stream.filter((token) => token.text.length > 0),
      Stream.mapError((error) =>
        error._tag === "MissingApiKey" || error._tag === "OpenRouterError"
          ? error
          : new OpenRouterError({ cause: error }),
      ),
    );

  // Non-streaming completion, used by `race`
  const complete = (options: ChatOptions) =>
    Effect.gen(function* () {
      const response = yield* execute(options, false);
      const body = yield* response.text.pipe(
        Effect.mapError((cause) => new OpenRouterError({ cause })),
      );
      const completion: Completion = JSON.parse(body);
      return completion.choices?.[0]?.message?.content ?? "";
    });

  return { tokens, complete };
});

export const OpenRouterLive = Layer.effect(OpenRouter, make);
