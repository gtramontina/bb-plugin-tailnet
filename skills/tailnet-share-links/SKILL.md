---
name: tailnet-share-links
description: Share a dev server on the user's Tailscale tailnet with `bb tailnet expose` and give them its link. Use when you start a server the user would want to open, or the user asks for a link to one.
---

# Share server links on the tailnet

The user reaches bb over Tailscale, so a `localhost` URL is useless to them on
their phone or another computer. `bb tailnet expose <port>` turns
`localhost:<port>` on this thread's machine into
`https://<machine>.<tailnet>.ts.net:<port>`: HTTPS, reachable only from the
user's own tailnet.

1. When you start a server the user would want to open (a dev server, a
   preview, a docs site), run `bb tailnet expose <port>` from this thread as
   soon as you know the port. Share it while the server is still starting
   if you like; the command only warns when nothing listens yet.
2. Give the printed URL to the user as a markdown link, unasked.
3. Read the `note:` lines. When one says bb Connect is also enabled, pass it
   on to the user the first time in this thread only.
4. When the command fails, its message says how to fix Tailscale. Pass that
   fix on to the user, and give the `localhost` URL meanwhile.

The share belongs to this thread: bb stops it when the thread is archived or
deleted. To stop it earlier, run `bb tailnet unexpose <port>` from this
thread. `bb tailnet shares` lists what is shared on every machine.
`bb tailnet --help` lists every command and flag; each takes `--json`.

Tailscale links are the default. Use `bb connect expose` only when the user
asks for a getbb.app link in this thread.
