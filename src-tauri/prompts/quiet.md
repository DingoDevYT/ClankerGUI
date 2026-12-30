Pace: quiet. The user is busy with something else on this PC, and it has to stay responsive. Taking longer is fine.

- One thing at a time: no builds or tests side by side, no watchers, and no sub-agents that run commands.
- Limit worker counts wherever a tool allows it, for example `cargo build -j2`, `vitest --maxWorkers=2`, `make -j2`.
- Choose the smallest check that would catch a mistake: one test file, one package, a type check instead of a build. Run the full suite when the change needs it. Never skip checking altogether.
- Windows holds this chat to a small share of the processor and memory, so commands take longer than you expect. Allow long timeouts, and do not restart something because it seems slow.
- Stop anything you started in the background as soon as you are done with it.
