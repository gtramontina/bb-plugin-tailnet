// Host entry: runs on every machine bb drives. It finds the tailscale CLI and
// runs it, and checks what listens on a port. All the rules live on the server.
//
// CLI lookup adapted from bb's official Tailscale plugin
// (plugins/tailscale/src/tailscale-cli.ts), MIT License, Copyright (c) 2026 Michael Yong.
import { execFile } from "node:child_process";
import { access, constants } from "node:fs/promises";
import { connect } from "node:net";
import path from "node:path";
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { hostContract, type RunResult } from "./contract.js";

export function tailscaleHost({ env = process.env, timeoutMs = 15_000 } = {}) {
  return experimental_defineHostEntry({
    contract: hostContract,
    handlers: {
      async tailscale({ args }) {
        const file = await findCli(env);
        return file === null ? null : run(file, args, timeoutMs);
      },
      async listening({ port }) {
        const [ipv4, ipv6] = await Promise.all([
          answers("127.0.0.1", port),
          answers("::1", port),
        ]);
        return { ipv4, ipv6 };
      },
    },
  });
}

export default tailscaleHost();

/** The tailscale CLI's path; null when it isn't installed. */
async function findCli(env: NodeJS.ProcessEnv): Promise<string | null> {
  for (const file of candidates(env)) {
    if (await executable(file)) return file;
  }
  return null;
}

// Plugin workers don't get the launcher's PATH, so look in the usual places.
function candidates(env: NodeJS.ProcessEnv): string[] {
  const override = env.BB_TAILSCALE_CLI?.trim();
  if (override) return [override];
  switch (process.platform) {
    case "darwin":
      return [
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/usr/local/bin/tailscale",
        "/opt/homebrew/bin/tailscale",
      ];
    case "win32":
      return [
        path.win32.join(env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe"),
      ];
    default:
      return ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  }
}

async function executable(file: string): Promise<boolean> {
  try {
    await access(file, process.platform === "win32" ? constants.F_OK : constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function run(file: string, args: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        // The Mac App Store build only acts as a CLI with this set.
        env: { ...process.env, TAILSCALE_BE_CLI: "1" },
      },
      (error, stdout, stderr) => {
        if (error === null) return resolve({ exitCode: 0, stdout, stderr });
        if (typeof error.code === "number") {
          return resolve({ exitCode: error.code, stdout, stderr });
        }
        reject(
          error.killed
            ? new Error(`tailscale ${args.join(" ")} didn't finish within ${timeoutMs / 1000}s`)
            : error,
        );
      },
    );
  });
}

function answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}
