import {
  Config,
  Effect,
  Layer,
  Redacted,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { Sse } from "effect/unstable/encoding";
import {
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/unstable/http";
import {
  MissingApiKey,
  OpenRouter,
  OpenRouterError,
  type ChatOptions,
  type Token,
} from "./openrouter.js";

interface CompletionChunk {
  readonly error?: {
    readonly message?: string;
    readonly code?: number | string;
    readonly metadata?: unknown;
  };
  readonly choices?: ReadonlyArray<{
    readonly delta?: { readonly content?: string; readonly reasoning?: string };
  }>;
}

interface Completion {
  readonly choices?: ReadonlyArray<{
    readonly message?: { readonly content?: string };
  }>;
}

const retrySchedule = Schedule.exponential("250 millis").pipe(
  Schedule.jittered,
);

const make = Effect.gen(function* () {
  const client = (yield* HttpClient.HttpClient).pipe(
    HttpClient.retryTransient({
      // Completion POSTs can be processed and billed after an ambiguous
      // transport failure, so only retry explicit transient HTTP responses.
      retryOn: "response-only",
      times: 3,
      schedule: retrySchedule,
    }),
  );

  // Read lazily (per request) so commands like --help never need a key;
  // a missing env var is a typed failure, not a thrown exception.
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
        Effect.timeout("30 seconds"),
        Effect.mapError((cause) => new OpenRouterError({ cause })),
      );
    });

  const chunkToken = (data: string) =>
    Effect.try({
      try: () => {
        const chunk: CompletionChunk = JSON.parse(data);
        if (chunk.error !== undefined) {
          throw new OpenRouterError({ cause: chunk.error });
        }
        const delta = chunk.choices?.[0]?.delta;
        const content = delta?.content ?? "";
        return content.length > 0
          ? ({ kind: "content", text: content } satisfies Token)
          : ({
              kind: "reasoning",
              text: delta?.reasoning ?? "",
            } satisfies Token);
      },
      catch: (cause) =>
        cause instanceof OpenRouterError
          ? cause
          : new OpenRouterError({ cause }),
    });

  const tokens = (options: ChatOptions) =>
    HttpClientResponse.stream(execute(options, true)).pipe(
      Stream.decodeText,
      Stream.pipeThroughChannel(Sse.decode()),
      Stream.takeWhile((event) => event.data !== "[DONE]"),
      Stream.mapEffect((event) => chunkToken(event.data)),
      Stream.filter((token) => token.text.length > 0),
      Stream.mapError((error) =>
        error._tag === "MissingApiKey" || error._tag === "OpenRouterError"
          ? error
          : new OpenRouterError({ cause: error }),
      ),
    );

  const complete = (options: ChatOptions) =>
    Effect.gen(function* () {
      const response = yield* execute(options, false);
      const body = yield* response.text.pipe(
        Effect.mapError((cause) => new OpenRouterError({ cause })),
      );
      const completion: Completion = JSON.parse(body);
      return completion.choices?.[0]?.message?.content ?? "";
    });

  return OpenRouter.of({ tokens, complete });
});

export const OpenRouterLive = Layer.effect(OpenRouter, make);
