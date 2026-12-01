# Working on bb-plugin-tailnet

A bb plugin that shares dev servers on a Tailscale tailnet. `docs/SPEC.md` is
the source of truth: read it first, and ask the user before deviating from it.

## How to work

- **Load bb's `bb-plugin-authoring` skill** before writing plugin code, and
  follow its references (testing, CLI, host entry, settings sections). Don't
  guess SDK APIs.
- **Ponytail mode** (`/ponytail`, full) all the time: the smallest change that
  fully solves the task. Keep the codebase boring: few patterns, one module per
  concern, every feature more of the same.
- **Test first** (`/tdd`). Test through the plugin's real entry points: the
  CLI and events via `createFakePluginHost`, the host entry via
  `experimental_createHostEntryHarness`, and the Settings section via bb's
  frontend testing API.
- **Fake Tailscale in tests.** A fake CLI keeps an in-memory Serve config. Build
  its fixtures from real `tailscale status --json` and `tailscale serve status
  --json` output, with names anonymised. Tests never run real Tailscale.
- **Real Tailscale changes** (`tailscale serve …` writes) only during the
  manual check, with the user.
- **Reload after every build.** A build replaces the app's chunks, and the
  copy bb already loaded still points at the old ones ("plugin tailnet
  crashed", a 404 on `chunks/…`). Run `bb plugin reload tailnet` after every
  `bb plugin build`, before any live check.
- The scaffold's example todo list and `example-todos` skill are placeholders:
  replace them.

## Milestone gates

After each milestone in `docs/SPEC.md`:

1. `/simplify`
2. `/code-review` (spec = `docs/SPEC.md`, base = the previous milestone's
   commit)
3. `/ponytail-review`

Fix what they find, then report to the user before starting the next
milestone.

## Git and publishing

- Small commits, each on green tests.
- The GitHub repo stays private. Don't make it public, tag a release or publish
  to the marketplace without the user's go-ahead.
