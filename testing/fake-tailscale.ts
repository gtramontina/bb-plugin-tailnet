// A fake machine for tests: the tailscale CLI with an in-memory Serve config,
// plus the ports something listens on. It answers the host entry's calls.
//
// Adapted from bb's official Tailscale plugin
// (plugins/tailscale/src/testing/fake-tailscale.ts), MIT License,
// Copyright (c) 2026 Michael Yong. Its JSON comes from real, anonymised
// `tailscale status --json` and `tailscale serve status --json` output.
import { readFileSync } from "node:fs";
import type { RunResult } from "../contract.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));

export const DNS_NAME = "devbox.tail1234.ts.net";

export class FakeTailscale {
  /** The machine's name in the tailnet of the Tailscale account signed in. */
  dnsName = DNS_NAME;
  installed = true;
  daemonDown = false;
  backendState = "Running";
  version = "1.104.7-tfb3b9b296-g0651cc45e";
  magicDns = true;
  https = true;
  /** What `tailscale serve` prints when it refuses to write, e.g. on Linux without permission. */
  writeError: string | null = null;
  /** `tailscale serve` exits 0 without writing the config. */
  dropWrites = false;
  /** `tailscale serve` writes the config, then the call times out. */
  timeoutAfterWrite = false;
  /** HTTPS port → proxy target; starts with bb's own address, as in the fixture. */
  readonly web = new Map<number, string>(
    Object.entries(fixture("serve-status.json").Web).map(([host, web]) => [
      Number(host.split(":")[1]),
      (web as { Handlers: { "/": { Proxy: string } } }).Handlers["/"].Proxy,
    ]),
  );
  readonly tcpForwards = new Map<number, string>();
  /** Web ports served over plain HTTP (`tailscale serve --http`) rather than HTTPS. */
  readonly http = new Set<number>();
  /** Ports something listens on. */
  readonly listening = new Set<number>();
  /** Every `tailscale serve` call that changes the config. */
  readonly writes: string[][] = [];

  answers({ port }: { port: number }): boolean {
    return this.listening.has(port);
  }

  tailscale({ args }: { args: string[] }): RunResult | null {
    if (!this.installed) return null;
    if (this.daemonDown) {
      return fail("failed to connect to local tailscaled; it doesn't appear to be running");
    }
    const command = args.join(" ");
    if (command === "status --json --peers=false") return ok(JSON.stringify(this.status()));
    if (command === "serve status --json") return ok(JSON.stringify(this.serve()));
    const https = args.find((arg) => arg.startsWith("--https="));
    if (args[0] !== "serve" || https === undefined) return fail(`unexpected: ${command}`);
    this.writes.push(args);
    if (this.writeError !== null) return fail(this.writeError);
    if (this.dropWrites) return ok("");
    const port = Number(https.slice("--https=".length));
    const target = args.at(-1) ?? "";
    if (target === "off") {
      if (!this.web.delete(port)) return fail("error: handler does not exist");
      return ok("");
    }
    if (!args.includes("--bg")) return fail("this fake only runs --bg");
    this.web.set(port, target);
    if (this.timeoutAfterWrite) throw new Error(`tailscale ${command} didn't finish within 15s`);
    return ok(`Available within your tailnet:\n\nhttps://${this.dnsName}:${port}/\n`);
  }

  private status() {
    const status = fixture("status.json");
    status.Version = this.version;
    status.BackendState = this.backendState;
    status.CurrentTailnet.MagicDNSEnabled = this.magicDns;
    status.Self.DNSName = `${this.dnsName}.`;
    status.CertDomains = [this.dnsName];
    if (!this.https) {
      delete status.Self.CapMap.https;
      status.CertDomains = null;
    }
    if (this.backendState === "NeedsLogin") {
      status.CurrentTailnet = null;
      status.Self.DNSName = "";
    }
    return status;
  }

  private serve() {
    if (this.web.size === 0 && this.tcpForwards.size === 0) return {};
    const tcp: Record<string, object> = {};
    const web: Record<string, object> = {};
    for (const [port, target] of this.tcpForwards) tcp[port] = { TCPForward: target };
    for (const [port, proxy] of this.web) {
      tcp[port] = this.http.has(port) ? { HTTP: true } : { HTTPS: true };
      web[`${this.dnsName}:${port}`] = { Handlers: { "/": { Proxy: proxy } } };
    }
    return { TCP: tcp, Web: web };
  }
}

function ok(stdout: string): RunResult {
  return { exitCode: 0, stdout, stderr: "" };
}

function fail(stderr: string): RunResult {
  return { exitCode: 1, stdout: "", stderr: `${stderr}\n` };
}
