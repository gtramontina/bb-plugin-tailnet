// The typed calls the server makes to the host entry on each machine.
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
  /** Which loopback addresses answer on a port. */
  listening: {
    input: z.object({ port: portSchema }).strict(),
    output: z.object({ ipv4: z.boolean(), ipv6: z.boolean() }).strict(),
  },
});
