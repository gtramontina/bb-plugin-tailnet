# Tailnet

**Tailnet lets bb agents share the dev servers they start on your Tailscale
tailnet: `localhost:3000` becomes `https://<machine>.<tailnet>.ts.net:3000`,
and the agent hands you the link.** Open it from your phone or any other
device on your tailnet. Each share belongs to the thread that made it and goes
away when the thread is archived or deleted.

It replaces `bb connect expose` (getbb.app links) for people who reach bb over
Tailscale. Shares are HTTPS and reachable only from your tailnet: never public,
never plain HTTP.

## Requirements

- bb 0.50 or newer.
- Tailscale 1.70 or newer on every machine whose servers you share, signed in,
  with **MagicDNS** and **HTTPS certificates** turned on in your tailnet's
  [DNS settings](https://login.tailscale.com/admin/dns).
- macOS or Linux. Windows should work but is untested; see
  [Windows: needs confirmation](https://github.com/gtramontina/bb-plugin-tailnet/issues/1).
- Linux: Tailscale only lets root, its operator user, or the user tailscaled
  runs as change Serve. Run `sudo tailscale set --operator=$USER` once.

## Install

```sh
bb plugin install https://github.com/gtramontina/bb-plugin-tailnet
```

To reach bb itself over Tailscale, use bb's official Tailscale plugin
(`bb--tailscale`, built into bb); Tailnet only shares your dev servers. If you don't use getbb.app, disable bb Connect so
agents don't get two sets of sharing instructions:

```sh
bb plugin disable connect
```

## Use

Agents share the servers they start without being asked, through the bundled
`tailnet-share-links` skill. You can also run the commands yourself:

| Command | Does |
|---|---|
| `bb tailnet expose <port>` | Shares the port on the thread's machine and prints its URL |
| `bb tailnet unexpose <port>` | Stops a share Tailnet created |
| `bb tailnet unexpose --all` | Stops every share Tailnet created, on every machine |
| `bb tailnet shares` | Lists what Tailscale Serve shares on every machine |

Every command takes `--json`. Settings › Tailnet shows the same list, with a
**Stop** button on the shares Tailnet made.

Tailnet only touches what it created. It refuses a port Tailscale Serve
already uses for something else, such as bb's own address or a mapping you
made by hand, and leaves those alone.

Shares survive bb restarts. Before you uninstall Tailnet, stop its shares:

```sh
bb tailnet unexpose --all
```

## Troubleshooting

- **The link doesn't open on the Mac that runs the server.** macOS's firewall
  blocks it when it blocks incoming connections for Tailscale's network
  extension, either in "Block all incoming connections" mode or through a
  "Block incoming connections" rule for the extension. Other devices are
  unaffected. Allow the extension in System Settings › Network › Firewall ›
  Options, or open the link from another device.
- **A command fails.** Its message says how to fix Tailscale: install it,
  start it, sign in, turn on MagicDNS or HTTPS certificates, or update it.

## Develop

```sh
npm install
npm test            # vitest: CLI, events, RPC and the Settings section, over a fake Tailscale
npm run typecheck
bb plugin install . # then `bb plugin dev` to rebuild and reload on save
```

Tests never run real Tailscale: `testing/fake-tailscale.ts` keeps an in-memory
Serve config built from real, anonymised `tailscale status --json` and
`tailscale serve status --json` output. `docs/SPEC.md` is the design.

---

Not affiliated with Tailscale Inc. Tailscale is a registered trademark of Tailscale Inc.
