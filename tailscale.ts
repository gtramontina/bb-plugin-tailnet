// Tailscale on one machine, through the host entry: is it ready, what does
// Serve map, and change a mapping. Failures say how to fix them.
//
// Parsing adapted from bb's official Tailscale plugin
// (plugins/tailscale/src/serve-config.ts), MIT License, Copyright (c) 2026 Michael Yong.
import { PluginCliError } from "@get-bb/plugin-sdk";
import { z } from "zod";
import type { RunResult } from "./contract.js";

export interface Machine {
  name: string;
  tailscale(args: string[]): Promise<RunResult | null>;
}

const ADMIN_DNS = "https://login.tailscale.com/admin/dns";

const statusSchema = z.object({
  Version: z.string(),
  BackendState: z.string(),
  Self: z
    .object({ DNSName: z.string(), CapMap: z.record(z.string(), z.unknown()).nullish() })
    .nullish(),
  CurrentTailnet: z.object({ MagicDNSEnabled: z.boolean() }).nullish(),
  CertDomains: z.array(z.string()).nullish(),
});

const serveSchema = z.object({
  TCP: z
    .record(z.string(), z.object({ HTTP: z.boolean().optional(), TCPForward: z.string().optional() }))
    .nullish(),
  Web: z
    .record(
      z.string(),
      z.object({
        Handlers: z.record(z.string(), z.object({ Proxy: z.string().optional() })).nullish(),
      }),
    )
    .nullish(),
  Foreground: z
    .record(z.string(), z.object({ TCP: z.record(z.string(), z.unknown()).nullish() }))
    .nullish(),
});

/** Checks that Tailscale can share on this machine and returns its DNS name. */
export async function dnsName(machine: Machine): Promise<string> {
  const { dnsName, problem } = await readiness(machine);
  if (problem !== null || dnsName === null) {
    throw failure(problem ?? `Tailscale has no DNS name on ${machine.name}.`);
  }
  return dnsName;
}

/**
 * The machine's DNS name in the tailnet of the Tailscale account signed in
 * (null when Tailscale can't say), and what keeps it from sharing (null when nothing does).
 */
export async function readiness(machine: Machine): Promise<{ dnsName: string | null; problem: string | null }> {
  const { name } = machine;
  const result = await run(machine, ["status", "--json", "--peers=false"]);
  if (result.exitCode !== 0 && result.stdout.trim() === "") {
    return {
      dnsName: null,
      problem: `Tailscale isn't running on ${name} (${firstLine(result.stderr)}). Start it, then try again.`,
    };
  }
  const status = statusSchema.parse(JSON.parse(result.stdout));
  const dns = status.Self?.DNSName.replace(/\.$/, "") || null;
  return { dnsName: dns, problem: problemWith(status, name, dns) };
}

function problemWith(status: z.infer<typeof statusSchema>, name: string, dns: string | null): string | null {
  const version = status.Version.split("-")[0] ?? "";
  const [major = 0, minor = 0] = version.split(".").map(Number);
  // 1.70 is the first to keep a `localhost` target as is, so its proxy reaches 127.0.0.1 or ::1.
  if (major < 1 || (major === 1 && minor < 70)) {
    return `Tailscale ${version} on ${name} is too old; Tailnet needs 1.70 or newer. Update it, then try again.`;
  }
  if (status.BackendState === "NeedsLogin") {
    return `Tailscale is signed out on ${name}. Sign in, then try again.`;
  }
  if (status.BackendState !== "Running") {
    return `Tailscale isn't running on ${name} (${status.BackendState}). Start it, then try again.`;
  }
  if (!status.CurrentTailnet?.MagicDNSEnabled || dns === null) {
    return `MagicDNS is off in your tailnet. Turn on MagicDNS at ${ADMIN_DNS}, then try again.`;
  }
  // CapMap.https is present with a null value when HTTPS is on.
  if (!("https" in (status.Self?.CapMap ?? {})) || !status.CertDomains?.length) {
    return `HTTPS certificates are off in your tailnet. Turn on HTTPS certificates at ${ADMIN_DNS}, then try again.`;
  }
  return null;
}

export interface ServeMapping {
  /** What Serve sends the port to: a proxy URL, or a description. */
  target: string;
  /** The command that removes it; null for a foreground session, which ends when it stops. */
  remove: string | null;
}

/** What Tailscale Serve maps each port to. */
export async function serveTargets(machine: Machine): Promise<Map<number, ServeMapping>> {
  const text = (await check(machine, ["serve", "status", "--json"])).stdout.trim();
  const config = serveSchema.parse(text === "" ? {} : JSON.parse(text));
  const tcp = config.TCP ?? {};
  const off = (port: number) => `tailscale serve --${tcp[port]?.HTTP ? "http" : "https"}=${port} off`;
  const mappings = new Map<number, ServeMapping>();
  for (const [key, entry] of Object.entries(tcp)) {
    const port = Number(key);
    mappings.set(
      port,
      entry.TCPForward
        ? { target: `TCP ${entry.TCPForward}`, remove: `tailscale serve --tcp=${port} off` }
        : { target: "another Serve handler", remove: off(port) },
    );
  }
  for (const [host, web] of Object.entries(config.Web ?? {})) {
    const port = Number(host.slice(host.lastIndexOf(":") + 1));
    mappings.set(port, { target: web.Handlers?.["/"]?.Proxy ?? "another Serve handler", remove: off(port) });
  }
  for (const session of Object.values(config.Foreground ?? {})) {
    for (const port of Object.keys(session.TCP ?? {})) {
      mappings.set(Number(port), { target: "a foreground tailscale serve session", remove: null });
    }
  }
  return mappings;
}

/** Maps an HTTPS port to a target, or removes it with "off", then checks Serve took it. */
export async function serve(machine: Machine, port: number, target: string): Promise<void> {
  const off = target === "off";
  await check(
    machine,
    off ? ["serve", "--yes", `--https=${port}`, "off"] : ["serve", "--bg", "--yes", `--https=${port}`, target],
  );
  const now = (await serveTargets(machine)).get(port)?.target;
  if (off ? now !== undefined : now !== target) {
    throw failure(
      `Tailscale didn't ${off ? "stop sharing" : "share"} port ${port} on ${machine.name}: \`tailscale serve status\` doesn't show the change. Try again.`,
    );
  }
}

export function serveUrl(dnsName: string, port: number): string {
  return port === 443 ? `https://${dnsName}` : `https://${dnsName}:${port}`;
}

async function check(machine: Machine, args: string[]): Promise<RunResult> {
  const result = await run(machine, args);
  if (result.exitCode === 0) return result;
  const { name } = machine;
  if (/access denied/i.test(result.stderr)) {
    throw failure(`Tailscale on ${name} doesn't let bb change Serve. Run \`sudo tailscale set --operator=$USER\` once on ${name}, then try again.`);
  }
  if (/already in use|server mode/i.test(result.stderr)) {
    throw failure(`Another Windows user controls Tailscale on ${name}, so only they can change it. Run bb as that user, then try again.`);
  }
  throw failure(`tailscale ${args.join(" ")} failed on ${name}: ${firstLine(result.stderr) || firstLine(result.stdout)}`);
}

async function run(machine: Machine, args: string[]): Promise<RunResult> {
  const result = await machine.tailscale(args);
  if (result === null) {
    throw failure(`Tailscale isn't installed on ${machine.name}. Install it from https://tailscale.com/download, then try again.`);
  }
  return result;
}

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim() !== "")?.trim() ?? "";
}

function failure(message: string): PluginCliError {
  return new PluginCliError(message, { code: "tailscale" });
}
