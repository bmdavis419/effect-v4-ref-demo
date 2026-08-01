# AGENTS.md

## Cursor Cloud specific instructions

`effect-v4-demo` is a single TypeScript ESM CLI (`orx`) that streams LLM chat
completions from the OpenRouter API. There is **no local server, database, or
port** — it is an on-demand CLI process that makes outbound HTTPS calls to
`openrouter.ai`. Dependencies are managed with pnpm (see `package.json` /
`pnpm-lock.yaml`); the startup update script already runs `pnpm install`.

Scripts are defined in `package.json` (`orx`, `check`, `format`). There is no
`build` or `test` script — verify changes with `pnpm check` (typecheck) and by
running the CLI (`pnpm orx ...`).

Non-obvious caveats:

- Real completions require the `OPENROUTER_API_KEY` env var (also read from a
  `.env` fallback). Commands that don't hit the API — `pnpm orx --help`,
  `pnpm orx ask --wizard`, and `pnpm check` — work without a key. A missing key
  surfaces as a typed `MissingApiKey` error, not a crash.
- The default model ids baked into `ask`/`race`
  (`deepseek/deepseek-v4-flash-0731`) are fictional placeholders and will 404.
  Always pass a real OpenRouter model, e.g.
  `pnpm orx ask "hi" -m openai/gpt-4o-mini` or
  `pnpm orx race "hi" --left openai/gpt-4o-mini --right anthropic/claude-3.5-haiku`.
