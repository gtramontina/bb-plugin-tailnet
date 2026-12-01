// Shares: the plugin's record of each mapping it created, and the rules for
// creating, stopping, listing and reconciling them.
import { PluginCliError, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { hostContract, portSchema } from "./contract.js";
import { dnsName, serve, serveTargets, serveUrl, type Machine } from "./tailscale.js";

const shareSchema = z.object({
  hostId: z.string(),
  port: portSchema,
  target: z.string(),
  threadId: z.string().nullable(),
  createdAt: z.number(),
});

export type Share = z.infer<typeof shareSchema>;

const CONNECT_NOTICE =
  "bb Connect is also enabled, so agents may get conflicting sharing instructions; disable it with `bb plugin disable connect` if you don't use getbb.app.";

type Host = { id: string; name: string; status: string };

export function createShares(bb: BbPluginApi) {
  const client = bb.hosts.experimental_client({ contract: hostContract });
  const kv = bb.storage.kv;
  const key = (hostId: string, port: number) => `share:${hostId}:${port}`;

  // One change at a time, so two threads sharing at once don't race on Serve or the records.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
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
      hostId: host.id,
      name: host.name,
      tailscale: (args) => client.call("tailscale", { args }, { hostId: host.id }),
    };
  }

  async function serverHostId(): Promise<string> {
    const { primaryHostId } = await bb.sdk.system.config();
    if (primaryHostId === null) throw new Error("bb doesn't know the server's machine yet");
    return primaryHostId;
  }

  async function isBb(hostId: string, target: string): Promise<boolean> {
    return hostId === (await serverHostId()) && target === new URL(bb.server.loopbackBaseUrl).origin;
  }

  async function connectRunning(): Promise<boolean> {
    try {
      await bb.sdk.plugins.callRpc({
        pluginId: "connect",
        method: "status",
        input: null,
        outputSchema: z.unknown(),
        signal: AbortSignal.timeout(5_000),
      });
      return true;
    } catch {
      return false;
    }
  }

  async function threadGone(threadId: string): Promise<boolean> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.archivedAt !== null || thread.deletedAt !== null;
    } catch (error) {
      if ((error as { status?: unknown }).status === 404) return true;
      throw error;
    }
  }

  async function threadTitle(threadId: string): Promise<string | null> {
    try {
      const thread = await bb.sdk.threads.get({ threadId });
      return thread.title ?? thread.titleFallback;
    } catch {
      return null;
    }
  }

  /** Removes the mapping if it is still the one the record describes, then the record. */
  async function stop(m: Machine, share: Share): Promise<void> {
    if ((await serveTargets(m)).get(share.port) === share.target) {
      await serve(m, share.port, "off");
    }
    await kv.delete(key(share.hostId, share.port));
  }

  const unexpose = (hostId: string, port: number) =>
    serial(async () => {
      const m = machine(await bb.sdk.hosts.get({ hostId }));
      const share = await record(hostId, port);
      if (share === null) {
        throw new PluginCliError(`Tailnet isn't sharing port ${port} on ${m.name}.`, {
          code: "not_shared",
          hint: "Run `bb tailnet shares` to see what is shared.",
        });
      }
      await stop(m, share);
      return { machine: m.name, port };
    });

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
        const url = serveUrl(await dnsName(m), port);
        const current = (await serveTargets(m)).get(port);
        const share = await record(hostId, port);
        const { ipv4, ipv6 } = await client.call("listening", { port }, { hostId });
        if (share === null || share.target !== current) {
          // A record whose mapping is gone or replaced is stale.
          if (share !== null) await kv.delete(key(hostId, port));
          if (current !== undefined) {
            throw new PluginCliError(
              (await isBb(hostId, current))
                ? `bb uses port ${port} on ${m.name} for its own address. Pick another port.`
                : `Port ${port} on ${m.name} is already shared to ${current}, added outside bb. Pick another port.`,
              { code: "port_in_use" },
            );
          }
          const target = !ipv4 && ipv6 ? `http://[::1]:${port}` : `http://127.0.0.1:${port}`;
          await serve(m, port, target);
          await kv.set(key(hostId, port), {
            hostId,
            port,
            target,
            threadId,
            createdAt: Date.now(),
          } satisfies Share);
        }
        const notices: string[] = [];
        if (!ipv4 && !ipv6) notices.push(`nothing is listening on ${port} yet`);
        if (await connectRunning()) notices.push(CONNECT_NOTICE);
        return { url, machine: m.name, port, notices };
      }),

    unexpose,

    async unexposeAll() {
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
    },

    /** Every machine with what Tailscale Serve maps there, joined with the records. */
    async list() {
      const [hosts, shares] = await Promise.all([bb.sdk.hosts.list(), records()]);
      return Promise.all(
        hosts.map(async (host) => {
          const base = { hostId: host.id, machine: host.name };
          if (host.status !== "connected") return { ...base, problem: "offline", shares: [] };
          try {
            const m = machine(host);
            const dns = await dnsName(m);
            const targets = [...(await serveTargets(m))].sort(([a], [b]) => a - b);
            const rows = await Promise.all(
              targets.map(async ([port, target]) => {
                const share = shares.find(
                  (s) => s.hostId === host.id && s.port === port && s.target === target,
                );
                const owner = share ? "tailnet" : (await isBb(host.id, target)) ? "bb" : "outside";
                const threadId = share?.threadId ?? null;
                return {
                  url: serveUrl(dns, port),
                  port,
                  target,
                  owner,
                  threadId,
                  threadTitle: threadId === null ? null : await threadTitle(threadId),
                };
              }),
            );
            return { ...base, problem: null, shares: rows };
          } catch (error) {
            return { ...base, problem: messageOf(error), shares: [] };
          }
        }),
      );
    },

    /**
     * Brings records in line with the world: drops records for removed machines
     * and for mappings that disappeared, and stops shares whose thread is
     * archived or deleted. Offline machines wait until they're back.
     */
    reconcile: (only: (share: Share) => boolean = () => true) =>
      serial(async () => {
        const shares = (await records()).filter(only);
        if (shares.length === 0) return;
        const hosts = new Map((await bb.sdk.hosts.list()).map((host) => [host.id, host]));
        for (const share of shares) {
          const host = hosts.get(share.hostId);
          try {
            if (host === undefined) {
              await kv.delete(key(share.hostId, share.port));
            } else if (host.status === "connected") {
              const m = machine(host);
              if ((await serveTargets(m)).get(share.port) !== share.target) {
                await kv.delete(key(share.hostId, share.port));
              } else if (share.threadId !== null && (await threadGone(share.threadId))) {
                await stop(m, share);
              }
            }
          } catch (error) {
            bb.log.warn(`Couldn't reconcile port ${share.port} on ${host?.name ?? share.hostId}: ${messageOf(error)}`);
          }
        }
      }),
  };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
