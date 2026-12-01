// Shares: the plugin's record of each mapping it created, and the rules for
// creating, stopping, listing and reconciling them.
import { PluginCliError, experimental_BbHttpError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { OFFLINE, SHARES_TAG, hostContract, portSchema, type MachineShares, type SharedPort } from "./contract.js";
import { dnsName, readiness, serve, serveTargets, serveUrl, type Machine } from "./tailscale.js";

const shareSchema = z.object({
  hostId: z.string(),
  /** The machine's name in the tailnet the share was made in; Serve config is per Tailscale account. */
  dnsName: z.string(),
  port: portSchema,
  target: z.string(),
  threadId: z.string().nullable(),
  createdAt: z.number(),
});

export type Share = z.infer<typeof shareSchema>;

type Host = { id: string; name: string; status: string };

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function createShares(bb: BbPluginApi) {
  const client = bb.hosts.experimental_client({ contract: hostContract });
  const kv = bb.storage.kv;
  const key = (hostId: string, port: number) => `share:${hostId}:${port}`;

  // One change at a time, so two threads sharing at once don't race on Serve
  // or the records. After a change, open Settings pages refresh once.
  let queue: Promise<unknown> = Promise.resolve();
  let changed = false;
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work).finally(() => {
      if (changed) bb.rpc.experimental_invalidate([SHARES_TAG]);
      changed = false;
    });
    queue = result.catch(() => {});
    return result;
  }
  function save(share: Share): Promise<void> {
    changed = true;
    return kv.set(key(share.hostId, share.port), share);
  }
  function forget(hostId: string, port: number): Promise<void> {
    changed = true;
    return kv.delete(key(hostId, port));
  }

  async function records(): Promise<Share[]> {
    const values = await Promise.all((await kv.list("share:")).map((k) => kv.get(k)));
    return values.flatMap((value) => {
      const parsed = shareSchema.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    });
  }

  async function record(hostId: string, port: number): Promise<Share | null> {
    const parsed = shareSchema.safeParse(await kv.get(key(hostId, port)));
    return parsed.success ? parsed.data : null;
  }

  function machine(host: Host): Machine {
    if (host.status !== "connected") {
      throw new PluginCliError(`${host.name} is offline; try again when it's back.`, {
        code: "machine_offline",
      });
    }
    return {
      name: host.name,
      tailscale: (args) => client.call("tailscale", { args }, { hostId: host.id }),
    };
  }

  async function serverHostId(): Promise<string> {
    const { primaryHostId } = await bb.sdk.system.config();
    if (primaryHostId === null) throw new Error("bb doesn't know the server's machine yet");
    return primaryHostId;
  }

  /** Who made the mapping Serve has from a port to this target: Tailnet (per its record), bb itself, or someone else. */
  async function ownerOf(
    hostId: string,
    target: string,
    share: Share | undefined,
  ): Promise<SharedPort["owner"]> {
    if (share?.target === target) return "tailnet";
    const url = URL.parse(target);
    const bbItself =
      url !== null &&
      LOOPBACK.has(url.hostname) &&
      url.port === new URL(bb.server.loopbackBaseUrl).port &&
      hostId === (await serverHostId());
    return bbItself ? "bb" : "outside";
  }

  function otherAccount(m: Machine, share: Share): PluginCliError {
    return new PluginCliError(
      `Tailnet shared port ${share.port} on ${m.name} under another Tailscale account (${share.dnsName}). Switch ${m.name} back to that account to change it.`,
      { code: "other_account" },
    );
  }

  async function threadGone(threadId: string): Promise<boolean> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.archivedAt !== null || thread.deletedAt !== null;
    } catch (error) {
      if (error instanceof experimental_BbHttpError && error.status === 404) return true;
      throw error;
    }
  }

  async function threadTitle(threadId: string): Promise<string> {
    const thread = await bb.sdk.threads.get({ threadId }).catch(() => null);
    return thread?.title ?? thread?.titleFallback ?? "Untitled thread";
  }

  async function unexpose(hostId: string, port: number) {
    const m = machine(await bb.sdk.hosts.get({ hostId }));
    const share = await record(hostId, port);
    if (share === null) {
      throw new PluginCliError(`Tailnet isn't sharing port ${port} on ${m.name}.`, {
        code: "not_shared",
        hint: "Run `bb tailnet shares` to see what is shared.",
      });
    }
    if (share.dnsName !== (await dnsName(m))) throw otherAccount(m, share);
    // Only remove the mapping while it is still the one Tailnet made.
    if ((await serveTargets(m)).get(port)?.target === share.target) await serve(m, port, "off");
    await forget(hostId, port);
    return { machine: m.name, port };
  }

  return {
    /** The calling thread's machine; without a thread, the server's. */
    async hostOf(threadId: string | undefined): Promise<string> {
      if (threadId === undefined) return serverHostId();
      const { environmentId } = await bb.sdk.threads.get({ threadId });
      if (environmentId === null) return serverHostId();
      return (await bb.sdk.environments.get({ environmentId })).hostId;
    },

    expose: (hostId: string, port: number, threadId: string | null) =>
      serial(async () => {
        const m = machine(await bb.sdk.hosts.get({ hostId }));
        const dns = await dnsName(m);
        const [targets, share, listening] = await Promise.all([
          serveTargets(m),
          record(hostId, port),
          client.call("listening", { port }, { hostId }),
        ]);
        if (share !== null && share.dnsName !== dns) throw otherAccount(m, share);
        const current = targets.get(port)?.target;
        // The existing mapping, or the one to create: `localhost` reaches a server on 127.0.0.1 or ::1.
        const target = current ?? `http://localhost:${port}`;
        const owner = await ownerOf(hostId, target, share ?? undefined);
        if (owner === "bb") {
          throw new PluginCliError(`bb uses port ${port} on ${m.name} for its own address. Pick another port.`, {
            code: "port_in_use",
          });
        }
        if (current === undefined) {
          // Record first: if Tailscale applies the mapping but the call still fails, Tailnet still owns it.
          await save({ hostId, dnsName: dns, port, target, threadId, createdAt: Date.now() });
          try {
            await serve(m, port, target);
          } catch (error) {
            // Drop the record unless the mapping made it into Serve after all (or Serve can't say).
            const applied = await serveTargets(m).then((now) => now.get(port)?.target === target, () => true);
            if (!applied) await forget(hostId, port);
            throw error;
          }
        } else if (owner === "outside") {
          if (share !== null) await forget(hostId, port); // its mapping was replaced
          throw new PluginCliError(
            `Port ${port} on ${m.name} is already shared to ${current}, set up outside bb. Pick another port.`,
            { code: "port_in_use" },
          );
        }
        const notices = listening ? [] : [`nothing is listening on ${port} yet`];
        return { url: serveUrl(dns, port), machine: m.name, port, notices };
      }),

    unexpose: (hostId: string, port: number) => serial(() => unexpose(hostId, port)),

    unexposeAll: () =>
      serial(async () => {
        const stopped: { machine: string; port: number }[] = [];
        const failed: { hostId: string; port: number; error: string }[] = [];
        for (const share of await records()) {
          try {
            stopped.push(await unexpose(share.hostId, share.port));
          } catch (error) {
            failed.push({ hostId: share.hostId, port: share.port, error: messageOf(error) });
          }
        }
        return { stopped, failed };
      }),

    /** Every machine with what Tailscale Serve maps there, joined with the records. */
    async list(): Promise<MachineShares[]> {
      const [hosts, shares] = await Promise.all([bb.sdk.hosts.list(), records()]);
      return Promise.all(
        hosts.map(async (host) => {
          const base = { hostId: host.id, machine: host.name };
          if (host.status !== "connected") return { ...base, status: "offline", problem: OFFLINE, shares: [] };
          try {
            // Listed under the machine's name, so its messages needn't repeat it.
            const m = { ...machine(host), name: "this machine" };
            const reading = serveTargets(m); // alongside the readiness check, whose message wins
            reading.catch(() => {});
            const dns = await dnsName(m);
            const targets = [...(await reading)].sort(([a], [b]) => a - b);
            const rows = await Promise.all(
              targets.map(async ([port, { target, remove }]) => {
                const share = shares.find((s) => s.hostId === host.id && s.dnsName === dns && s.port === port);
                const owner = await ownerOf(host.id, target, share);
                const threadId = owner === "tailnet" ? (share?.threadId ?? null) : null;
                return {
                  url: serveUrl(dns, port),
                  port,
                  target,
                  owner,
                  thread: threadId === null ? null : { id: threadId, title: await threadTitle(threadId) },
                  // bb's own address is how its users reach bb: its Tailscale plugin manages it.
                  remove: owner === "bb" ? null : remove,
                };
              }),
            );
            return { ...base, status: "ready", problem: null, shares: rows };
          } catch (error) {
            return { ...base, status: "problem", problem: messageOf(error), shares: [] };
          }
        }),
      );
    },

    /**
     * Brings records in line with the world: drops records for removed machines
     * and for mappings that disappeared, and stops shares whose thread is
     * archived or deleted. Offline machines, and shares made under another
     * Tailscale account, wait until they're back. Never rejects: what it
     * can't do now, it logs and leaves for next time.
     */
    reconcile: (only: (share: Share) => boolean = () => true) =>
      serial(async () => {
        const shares = (await records()).filter(only);
        if (shares.length === 0) return;
        const hosts = new Map((await bb.sdk.hosts.list()).map((host) => [host.id, host]));
        for (const hostId of new Set(shares.map((share) => share.hostId))) {
          const host = hosts.get(hostId);
          const mine = shares.filter((share) => share.hostId === hostId);
          try {
            if (host === undefined) {
              for (const share of mine) await forget(hostId, share.port);
            } else if (host.status === "connected") {
              const m = machine(host);
              const [{ dnsName: dns, problem }, targets] = await Promise.all([readiness(m), serveTargets(m)]);
              for (const share of mine) {
                if (share.dnsName !== dns) continue;
                if (targets.get(share.port)?.target === share.target) {
                  if (share.threadId !== null && (await threadGone(share.threadId))) {
                    await serve(m, share.port, "off");
                    await forget(hostId, share.port);
                  }
                } else if (problem === null) {
                  // A missing mapping only means it's gone while Tailscale is up and signed in.
                  await forget(hostId, share.port);
                }
              }
            }
          } catch (error) {
            bb.log.warn(`Couldn't reconcile shares on ${host?.name ?? hostId}: ${messageOf(error)}`);
          }
        }
      }).catch((error: unknown) => bb.log.warn(`Couldn't reconcile shares: ${messageOf(error)}`)),
  };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
