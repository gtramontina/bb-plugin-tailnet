import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { systemTailscale, tailscaleHost } from "./host.js";

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((done) => server.close(done))),
  );
});

async function fakeCli(script: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tailnet-host-"));
  const file = path.join(dir, "tailscale");
  await writeFile(file, `#!/bin/sh\n${script}\n`);
  await chmod(file, 0o755);
  return file;
}

function host(env: NodeJS.ProcessEnv, timeoutMs?: number) {
  return experimental_createHostEntryHarness(
    tailscaleHost(systemTailscale({ env, timeoutMs })),
  );
}

async function listen(address: string): Promise<number> {
  const server = createServer();
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, address, done));
  const bound = server.address();
  if (bound === null || typeof bound === "string") throw new Error("no port");
  return bound.port;
}

describe("host entry", () => {
  it("runs the CLI named by BB_TAILSCALE_CLI as an App Store build would need", async () => {
    const cli = await fakeCli(
      'echo "args=$* be_cli=$TAILSCALE_BE_CLI"; echo oops >&2; exit 3',
    );

    const result = await host({ BB_TAILSCALE_CLI: cli }).experimental_call(
      "tailscale",
      { args: ["status", "--json"] },
    );

    expect(result).toEqual({
      exitCode: 3,
      stdout: "args=status --json be_cli=1\n",
      stderr: "oops\n",
    });
  });

  it("reports a missing CLI as not installed", async () => {
    const result = await host({
      BB_TAILSCALE_CLI: "/nowhere/tailscale",
    }).experimental_call("tailscale", { args: ["status", "--json"] });

    expect(result).toBeNull();
  });

  it("gives up on a CLI that hangs", async () => {
    const cli = await fakeCli("sleep 5");

    await expect(
      host({ BB_TAILSCALE_CLI: cli }, 100).experimental_call("tailscale", {
        args: ["serve", "status", "--json"],
      }),
    ).rejects.toThrow("tailscale serve status --json didn't finish within 0.1s");
  });

  it("tells which loopback address answers on a port", async () => {
    const ipv4 = await listen("127.0.0.1");
    const ipv6 = await listen("::1");
    const closed = await listen("127.0.0.1");
    await new Promise((done) => servers.pop()?.close(done));
    const harness = host({});

    expect(await harness.experimental_call("listening", { port: ipv4 })).toEqual({
      ipv4: true,
      ipv6: false,
    });
    expect(await harness.experimental_call("listening", { port: ipv6 })).toEqual({
      ipv4: false,
      ipv6: true,
    });
    expect(await harness.experimental_call("listening", { port: closed })).toEqual({
      ipv4: false,
      ipv6: false,
    });
  });
});
