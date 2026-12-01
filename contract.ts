// The wire contracts: the server's calls to the host entry on each machine,
// and the Settings section's calls to the server.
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

const machineSharesSchema = z.object({
  hostId: z.string(),
  machine: z.string(),
  /** What keeps Tailscale from sharing there ("offline" included); null when it is ready. */
  problem: z.string().nullable(),
  shares: z.array(
    z.object({
      url: z.string(),
      port: portSchema,
      target: z.string(),
      owner: z.enum(["tailnet", "bb", "outside"]),
      threadId: z.string().nullable(),
      threadTitle: z.string().nullable(),
    }),
  ),
});

export type MachineShares = z.infer<typeof machineSharesSchema>;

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
