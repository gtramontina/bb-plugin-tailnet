// The wire contracts: the server's calls to the host entry on each machine,
// and the Settings section's calls to the server, plus the words both ends show.
import { defineRpcContract } from "@get-bb/plugin-sdk";
import { z } from "zod";

export const portSchema = z.number().int().min(1).max(65535);

const runResultSchema = z
  .object({ exitCode: z.number().int(), stdout: z.string(), stderr: z.string() })
  .strict();

export type RunResult = z.infer<typeof runResultSchema>;

export const hostContract = defineRpcContract({
  /** Runs the tailscale CLI with these arguments; null when it isn't installed. */
  tailscale: {
    input: z.object({ args: z.array(z.string()) }).strict(),
    output: runResultSchema.nullable(),
  },
  /** Whether something answers on the port at 127.0.0.1 or ::1. */
  listening: {
    input: z.object({ port: portSchema }).strict(),
    output: z.boolean(),
  },
});

/** Changes to shares mark this tag stale, so open Settings pages refresh. */
export const SHARES_TAG = "shares";

const sharedPortSchema = z.object({
  url: z.string(),
  port: portSchema,
  target: z.string(),
  owner: z.enum(["tailnet", "bb", "outside"]),
  /** The thread that owns one of Tailnet's shares; null for anything else. */
  thread: z.object({ id: z.string(), title: z.string() }).nullable(),
  /** The command that removes the mapping by hand; null for bb's own address and foreground sessions. */
  remove: z.string().nullable(),
});

export type SharedPort = z.infer<typeof sharedPortSchema>;

const machineSharesSchema = z.object({
  hostId: z.string(),
  machine: z.string(),
  status: z.enum(["ready", "problem", "offline"]),
  /** What keeps Tailscale from sharing there (OFFLINE when offline); null when it is ready. */
  problem: z.string().nullable(),
  shares: z.array(sharedPortSchema),
});

export type MachineShares = z.infer<typeof machineSharesSchema>;

// The words `bb tailnet shares` and the Settings section both use.
export const READY = "Tailscale is ready";
export const OFFLINE = "Offline. Its shares come back when it reconnects.";

/** A row's label; null for one of Tailnet's shares that a thread owns, shown as that thread. */
export function ownerLabel(row: SharedPort): string | null {
  if (row.owner === "bb") return "bb's own address";
  if (row.owner === "outside") return "Set up outside bb";
  return row.thread === null ? "Shared outside a thread" : null;
}

export const rpcContract = defineRpcContract({
  /** What Tailscale Serve shares on every machine, as `bb tailnet shares` lists it. */
  shares: {
    input: z.null(),
    output: z.object({ machines: z.array(machineSharesSchema) }),
    tags: () => [SHARES_TAG],
  },
  /** Stops a share Tailnet created, as `bb tailnet unexpose` does. */
  stop: {
    input: z.object({ hostId: z.string(), port: portSchema }).strict(),
    output: z.object({ machine: z.string(), port: portSchema }),
  },
});
