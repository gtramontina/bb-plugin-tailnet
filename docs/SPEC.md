# Tailnet: spec

**Tailnet lets bb agents share the dev servers they start on your Tailscale
tailnet: `localhost:3000` becomes `https://<machine>.<tailnet>.ts.net:3000`.
Each share belongs to the thread that made it and goes away with it.** It
replaces `bb connect expose` (getbb.app links) for people who reach bb over
Tailscale. Reaching bb itself is out of scope: bb's official Tailscale plugin
(`bb--tailscale`) does that.

The rest of this document supports that statement:

1. [What a share is](#1-what-a-share-is)
2. [Commands](#2-commands)
3. [Lifecycle](#3-lifecycle)
4. [Agents](#4-agents)
5. [Settings section](#5-settings-section)
6. [Platforms and Tailscale facts](#6-platforms-and-tailscale-facts)
7. [Out of scope](#7-out-of-scope)
8. [Architecture notes](#8-architecture-notes)
9. [Milestones and acceptance](#9-milestones-and-acceptance)

Status: agreed with the user on 2026-12-01 in a design interview. Change it only
with the user's agreement.

## 1. What a share is

- **HTTPS, tailnet only, same port.** `tailscale serve --bg --yes
  --https=<port> http://localhost:<port>`. Since 1.70 Tailscale keeps a
  `localhost` target as given, and its proxy dials it with Go's resolver, so it
  reaches a server on `127.0.0.1` or `::1` (a bare port target always proxies
  to `127.0.0.1`).
- **Never public, never plain HTTP.** No Funnel, no `--http`, no port
  remapping.
- **Only touches what it created.** The plugin keeps a record per share
  (machine, the machine's Tailscale DNS name, port, target, thread or none,
  created at). Serve config belongs to the Tailscale account signed in, so the
  DNS name tells which account a share was made under. It refuses a port that
  Tailscale Serve already maps to something else (bb's own address, a mapping
  made by hand, another tool) and says what uses it. `unexpose` only removes
  mappings the plugin created and that still match its record.
- **Nothing listening is allowed, with a warning.** Agents often share before
  the server finishes starting.
- **Idempotent.** Sharing a port the plugin already shares returns the existing
  URL; the share stays with the thread that created it.
- **Verify, don't trust exit codes.** `tailscale serve` can exit 0 without
  writing config, or block when HTTPS is off. Every CLI call has a timeout, and
  every write is checked with `tailscale serve status --json`.

## 2. Commands

One top-level command, `bb tailnet`, used by agents and people:

| Command | Does |
|---|---|
| `bb tailnet expose <port>` | Shares the port, prints the URL and any notices |
| `bb tailnet unexpose <port>` | Stops a share the plugin created |
| `bb tailnet unexpose --all` | Stops every share the plugin created, on every machine |
| `bb tailnet shares` | Lists the same rows as the Settings section (all machines) |

- Every command takes `--json`.
- **Which machine:** the calling thread's machine (thread → environment →
  host). Without a thread, the server's machine.
- **Notices on `expose`:** "nothing is listening on <port> yet"; and, when the
  `connect` plugin is running, "bb Connect is also enabled, so agents may get
  conflicting sharing instructions; disable it with `bb plugin disable connect`
  if you don't use getbb.app." Detection: call the connect plugin over plugin
  RPC (`bb.sdk.plugins.callRpc`); any failure means "not running". Verify the
  method during the build.
- **Errors say how to fix them:** Tailscale not installed, not running, signed
  out; MagicDNS off; HTTPS certificates off (link the admin console); Linux
  without permission (`sudo tailscale set --operator=$USER`); Windows when
  another user controls Tailscale.

## 3. Lifecycle

- **A share belongs to its thread** and is removed when the thread is archived
  or deleted. Unarchiving does not bring it back.
- **Startup reconcile.** Plugin events are not replayed, so on start the plugin
  removes shares whose thread was archived or deleted meanwhile, drops records
  whose mapping disappeared, and drops records for removed machines
  (`experimental_host.deleted`). It only reconciles records whose DNS name
  matches the machine's current one; records made under another Tailscale
  account wait until that account is active again.
- **Shares survive restarts.** `bb.onDispose` fires the same way for reload,
  disable, removal and shutdown, so the plugin never cleans up there. The README
  tells people to run `bb tailnet unexpose --all` before uninstalling.
- **Shares made outside a thread** stay until someone removes them.
- **Offline machine:** its records stay and are reconciled when it returns.

## 4. Agents

- **Skill `skills/tailnet-share-links/SKILL.md`.** When an agent starts a server
  the user would want to open, it shares it with `bb tailnet expose` and gives
  the link without being asked, like bb's `share-server-links` skill did for
  getbb.app. It uses its own name because bb resolves same-name skills by
  plugin id, alphabetically, and `connect` would win.
- **Connect conflict.** Tailscale links are the default. The agent passes on the
  Connect notice once per thread, not on every share. It uses `bb connect
  expose` only when the user asks for a getbb.app link in that thread. There is
  no "preferred sharing method" setting.

## 5. Settings section

One section on the plugin's Settings page (`app.slots.settingsSection`), built
from bb's settings primitives and matching bb's own settings pages:

- **Per machine:** a heading with bb's status dot (ready, problem or offline)
  and a refresh button, and one line under it: "Tailscale is ready", what to
  fix (full contrast, without repeating the machine's name, links as links),
  or "Offline. Its shares come back when it reconnects." A machine that is
  offline or where Tailscale isn't ready shows only that line, not its
  mappings. A ready machine with none of Tailnet's shares says "Nothing shared
  on <machine> yet".
- **Tailnet's shares first,** live from `tailscale serve status --json` on
  every machine, joined with the plugin's records. Each row: the port as its
  title (`:5340`), the clickable URL with bb's copy button, and one owner line:
  "Shared by thread · <title>" (the title links to the thread with
  `useBbNavigate().experimental_threadHref(id)`, a real link: a click opens the
  thread, Cmd-click opens it in a split; its accessible name is "Thread:
  <title>"), or "Shared outside a thread".
- **Stop** (same code as `unexpose`) only on Tailnet's shares, on the row's
  line at every width with a hit area of at least 44px. It shows "Stopping…",
  then a bb toast "Stopped sharing :<port> on <machine>" (no undo), and moves
  focus to the next row's Stop, or to the machine's heading when none is left.
- **Mappings Tailnet doesn't manage** fold into one quiet line per machine
  ("2 more mappings Tailnet doesn't manage") that opens to each one, read-only:
  "bb's own address" or "Set up outside bb", and where it forwards to. bb's own
  address says "Managed by bb's Tailscale plugin", linking to that plugin's
  Settings page (it is how the user's phone reaches bb, so no removal hint);
  the others say how to remove them (`tailscale serve --https=<port> off`, or
  `--http`/`--tcp` to match how it was made). `bb tailnet shares --json`
  carries the same command as `remove`, null for bb's own address.
- A failed refresh says so and keeps the last list. With no machines, the
  section draws nothing.
- No setup button and no getbb.app button.

## 6. Platforms and Tailscale facts

- **macOS and Linux** are supported. **Windows** is included but untested: the
  README says so and links a "Windows: needs confirmation" GitHub issue.
- **Minimum Tailscale:** 1.70, the first that keeps a `localhost` target as
  given (1.52 to 1.68 rewrite it to `127.0.0.1`).
- **Find the CLI by absolute path** (plugin workers don't get the launcher's
  PATH). `BB_TAILSCALE_CLI` overrides, as in the official plugin.
  - macOS: `/Applications/Tailscale.app/Contents/MacOS/Tailscale` (the App
    Store build needs `TAILSCALE_BE_CLI=1`), `/usr/local/bin/tailscale`,
    `/opt/homebrew/bin/tailscale`.
  - Linux: `/usr/bin/tailscale`, `/usr/local/bin/tailscale`.
  - Windows: `C:\Program Files\Tailscale\tailscale.exe`.
- **Preflight** from `tailscale status --json`: `BackendState == "Running"`,
  `Self.DNSName`, `CurrentTailnet.MagicDNSEnabled`, HTTPS in `Self.CapMap`, and
  a non-empty `CertDomains`.
- **Permissions.**
  - Linux: Serve changes need root, the operator user, or the same uid as
    tailscaled. Error: "Access denied: serve config denied … To not require
    root, use 'sudo tailscale set --operator=$USER' once."
  - Windows: no admin needed, but only the user who controls Tailscale can
    change it ("already in use", "running in server mode").
- **macOS firewall:** a Mac can't open its own shares when its firewall blocks
  incoming connections for Tailscale's network extension, either in "Block all
  incoming connections" mode or through a per-app "Block incoming connections"
  rule for the extension. Other devices are unaffected. Fix: allow the
  extension in System Settings › Network › Firewall › Options, or run `sudo
  /usr/libexec/ApplicationFirewall/socketfilterfw --unblockapp
  /Library/SystemExtensions/<uuid>/io.tailscale.ipn.macsys.network-extension.systemextension`.
  The user's Mac (devbox) now allows it, so shares can be checked from it.

## 7. Out of scope

- Reaching bb itself, machine access, `BB_APP_URL`: the official
  `bb--tailscale` plugin.
- Public sharing (Funnel), plain HTTP, port remapping.
- Starting or supervising dev servers.
- Turning getbb.app off.

## 8. Architecture notes

- **Server entry:** the `bb tailnet` CLI (`bb.cli.register`), RPC for the
  Settings section, thread events, share records (`bb.storage`), and the Connect
  check.
- **Host entry (`bb.host`):** runs `tailscale` on each machine with `execFile`
  and timeouts. The server calls it with
  `bb.hosts.experimental_client(...).call(method, input, { hostId })` (30 s
  default timeout).
- **Reuse before reinventing.** bb's official plugin is MIT-licensed. Read
  `get-bb/bb` `plugins/tailscale/src/` (`tailscale-cli.ts` for CLI lookup,
  `serve-config.ts` for parsing, `testing/fake-tailscale.ts` for the fake CLI)
  and adapt what fits, with attribution.

## 9. Milestones and acceptance

**Milestone 1: sharing.** CLI (`expose`, `unexpose`, `--all`, `shares`,
`--json`), host entry, share records, thread lifecycle and startup reconcile,
the skill, the Connect notice.

**Milestone 2: Settings section and release prep.** The Settings section; README
(what and why, requirements, Windows caveat, "use bb's official Tailscale
plugin to reach bb", "disable connect if you don't use getbb.app", "run
`unexpose --all` before uninstalling", "a Mac whose firewall blocks incoming
connections for Tailscale's network extension can't open its own shares;
allow the extension, or open them from another device"); GitHub Actions CI (type check and tests
on Linux); the Windows issue.

**After each milestone:** `/simplify`, then `/code-review` (spec = this file),
then `/ponytail-review`. Fix what they find, then report to the user.

**Manual check before going public**, on devbox with the user's phone:

1. An agent starts a dev server in a thread and shares it; it opens on the
   phone.
2. Restart bb: the share survives.
3. Archive the thread: the share disappears, also from `tailscale serve status`.
4. Settings: the share appears under its machine, titled by its port, with a
   working thread link, copy button and Stop (which shows "Stopping…", then a
   toast, and moves focus on); "2 more mappings Tailnet doesn't manage" opens
   to bb's own `:38886` ("bb's own address") and `:3070` ("Set up outside
   bb"), read-only, each with its target and how to remove it.
5. `bb tailnet expose 38886` refuses, saying bb uses that port.

**Publishing:** the repo stays private until the manual check passes and the
user agrees. Then: public, MIT, a `v0.1.0` tag, listed with bb's
`publish-a-plugin` skill.
