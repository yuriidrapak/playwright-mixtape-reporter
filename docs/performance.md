# Performance

The rendering benchmark measures synthetic rendering cost. It does not establish
the reporter's total overhead for a terminal or test suite.

## Runtime budgets

- One unreferenced animation timer targeting 120 fps, or about 8.33 ms between
  deadlines by default. Skip missed deadlines and frames
  under stdout backpressure. Patch changed cells and avoid synchronous filesystem
  work in animation. Static/CI output does not animate.
- Fit the live panel to terminal height while retaining completed results in
  scrollback. Preserve Unicode/grapheme widths when optimizing layout.
- Poll optional metrics about once per second, with at most 16 concurrent reads
  and 4 KiB per snapshot. Retain byte counts rather than request bodies or
  unbounded history. Dispose timers and listeners idempotently.
- Write diagnostics incrementally at completion through a private temporary file,
  then replace the destination atomically. Avoid full-output buffer copies.
  Playwright still retains its own test results; incremental writing does not
  bound the memory used by an arbitrarily noisy suite.
- Restore cursor, input listeners and raw mode on normal teardown. Forced
  termination can prevent cleanup.
- Run optional integrations after terminal cleanup, outside animation ticks.
  Their latency adds to teardown: AI defaults to a 30-second timeout, followed
  by Slack/Teams requests in parallel with 10-second timeouts. Dry runs invoke
  neither AI nor delivery.

## Measure a change

```sh
npm run bench
npm run check
npm run test:browser # for browser/metrics changes
```

`scripts/benchmark.ts` measures color rendering and text diffing for ten workers
at a reference interval of 120 ms and 0, 1, 32 and 64 workers on a simulated
120 fps timeline.
The 64-worker workload includes full lanes and compact pages. Each case reports
median and p95 time, mean patch text bytes per frame and the target interval.
It excludes timer scheduling, terminal writes, metrics polling, Playwright
execution, diagnostics and integrations.
Compare before/after on the same machine, runtime and workload. Avoid brittle
millisecond CI thresholds on shared runners.

For end-to-end claims, also compare representative API/browser suites with the
reporter disabled, static, animated and with metrics enabled. Record elapsed time,
peak RSS, output volume, retries and workload; repeat runs to distinguish changes
from normal variation.

Preview six and ten workers, resize the terminal, and check long Unicode titles,
retries, retained scrollback and cursor restoration. Preserve output filtering and
file privacy while optimizing. See [development](development.md) for the full
validation workflow.
