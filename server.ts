// Tailnet: shares the dev servers bb agents start on your Tailscale tailnet.
// See docs/SPEC.md. This file wires the `bb tailnet` CLI, the Settings
// section's RPC and the lifecycle events to the share rules in shares.ts.
import {
  PluginCliError,
  cliCommand,
  defineCli,
  experimental_PluginRpcRefusal,
  type BbPluginApi,
} from "@get-bb/plugin-sdk";
import { z } from "zod";
import { portSchema, rpcContract } from "./contract.js";
import { createShares } from "./shares.js";

const json = { type: "boolean", description: "Print JSON" } as const;

const CONNECT_NOTICE =
  "bb Connect is also enabled, so agents may get conflicting sharing instructions; disable it with `bb plugin disable connect` if you don't use getbb.app.";

export default async function plugin(bb: BbPluginApi) {
  const shares = createShares(bb);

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

  bb.cli.register(
    defineCli({
      name: "tailnet",
      summary: "Share dev servers on your Tailscale tailnet",
      description:
        "Shares a local port at https://<machine>.<tailnet>.ts.net:<port>, reachable only from your tailnet. A share belongs to the thread that made it and goes away when that thread is archived or deleted.",
      commands: {
        expose: cliCommand({
          summary: "Share a port on the calling thread's machine and print its URL",
          positionals: [{ name: "port", description: "Local port the server listens on", required: true }],
          options: { json },
          async run({ positionals, options }, ctx) {
            const port = parsePort(positionals.port);
            const hostId = await shares.hostOf(ctx.threadId);
            const [shared, connect] = await Promise.all([
              shares.expose(hostId, port, ctx.threadId ?? null),
              connectRunning(),
            ]);
            const result = { ...shared, notices: connect ? [...shared.notices, CONNECT_NOTICE] : shared.notices };
            return output(options.json, result, [
              result.url,
              ...result.notices.map((notice) => `note: ${notice}`),
            ]);
          },
        }),
        unexpose: cliCommand({
          summary: "Stop a share Tailnet created (--all: every share, on every machine)",
          positionals: [{ name: "port", description: "Shared port to stop" }],
          options: { all: { type: "boolean", description: "Stop every share on every machine" }, json },
          async run({ positionals, options }, ctx) {
            if (options.all === (positionals.port !== undefined)) {
              throw new PluginCliError("Give a port or --all.", { code: "usage" });
            }
            if (!options.all) {
              const hostId = await shares.hostOf(ctx.threadId);
              const result = await shares.unexpose(hostId, parsePort(positionals.port!));
              return output(options.json, result, [`Stopped sharing port ${result.port} on ${result.machine}.`]);
            }
            const result = await shares.unexposeAll();
            const lines = [
              ...result.stopped.map((s) => `Stopped sharing port ${s.port} on ${s.machine}.`),
              ...result.failed.map((f) => `Couldn't stop port ${f.port}: ${f.error}`),
            ];
            return {
              ...output(options.json, result, lines.length > 0 ? lines : ["Tailnet isn't sharing anything."]),
              exitCode: result.failed.length > 0 ? 1 : 0,
            };
          },
        }),
        shares: cliCommand({
          summary: "List what Tailscale Serve shares on every machine",
          options: { json },
          async run({ options }) {
            const machines = await shares.list();
            return output(
              options.json,
              { machines },
              machines.flatMap((m) => [
                `${m.machine}: ${m.problem ?? "Tailscale is ready"}`,
                ...m.shares.map((s) => `  ${s.url}  ${describe(s)}`),
              ]),
            );
          },
        }),
      },
    }),
  );

  bb.rpc.register(rpcContract, {
    shares: async () => ({ machines: await shares.list() }),
    async stop({ hostId, port }) {
      try {
        return await shares.unexpose(hostId, port);
      } catch (error) {
        // An expected refusal (not shared, offline, Tailscale not ready) says how to fix it.
        if (error instanceof PluginCliError) {
          throw new experimental_PluginRpcRefusal({ code: "conflict", message: error.message });
        }
        throw error;
      }
    },
  });

  const removeThreadShares = ({ thread }: { thread: { id: string } }) =>
    shares.reconcile((share) => share.threadId === thread.id);
  bb.events.on("thread.archived", removeThreadShares);
  bb.events.on("thread.deleted", removeThreadShares);
  bb.events.on("experimental_host.deleted", ({ host }) =>
    shares.reconcile((share) => share.hostId === host.id),
  );

  // Events aren't replayed, so catch up on start, and when a machine comes back.
  bb.background.service("reconcile", {
    async start(signal) {
      const unsubscribe = bb.sdk.subscribe({
        event: "host:changed",
        callback: ({ id, changes }) => {
          if (id !== undefined && changes.includes("host-connected")) {
            void shares.reconcile((share) => share.hostId === id);
          }
        },
      });
      void shares.reconcile();
      if (!signal.aborted) {
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
      }
      unsubscribe();
    },
  });
}

function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || !portSchema.safeParse(port).success) {
    throw new PluginCliError(`"${value}" isn't a port; give a number from 1 to 65535.`, { code: "usage" });
  }
  return port;
}

function describe(row: { owner: string; threadId: string | null; threadTitle: string | null }): string {
  if (row.owner === "bb") return "bb";
  if (row.owner === "outside") return "added outside bb";
  if (row.threadId === null) return "shared outside a thread";
  return `shared by thread "${row.threadTitle ?? "untitled"}" (${row.threadId})`;
}

function output(asJson: boolean, value: unknown, lines: string[]) {
  return { exitCode: 0, stdout: `${asJson ? JSON.stringify(value) : lines.join("\n")}\n` };
}
