import { Duration, Effect } from "effect";
import { Terminal } from "effect/Terminal";

const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * An effect that spins forever. Run it on a forked fiber and interrupt it
 * when you have something better to show; the `ensuring` finalizer clears
 * the line on the way out.
 */
export const spinner = (label: string) =>
  Effect.gen(function* () {
    const terminal = yield* Terminal;
    let frame = 0;
    yield* Effect.suspend(() =>
      terminal.display(`\r${frames[frame++ % frames.length]} ${label}`),
    ).pipe(
      Effect.andThen(Effect.sleep(Duration.millis(80))),
      Effect.forever,
      Effect.ensuring(
        terminal
          .display(`\r${" ".repeat(label.length + 2)}\r`)
          .pipe(Effect.ignore),
      ),
    );
  });
