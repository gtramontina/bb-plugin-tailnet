import { afterEach, describe, expect, it, vi } from "vitest";
import { experimental_BbHttpError, type PluginCliContext } from "@get-bb/plugin-sdk";
import {
  createFakePluginHost,
  makeHostResponse,
  makeThreadResponse,
  type FakePluginHost,
} from "@get-bb/plugin-sdk/testing";
import plugin from "./server.js";
import { DNS_NAME, FakeTailscale } from "./testing/fake-tailscale.js";

const SERVER = "host-server";
const LAPTOP = "host-laptop";
const URL_3000 = `https://${DNS_NAME}:3000`;

type Thread = ReturnType<typeof makeThreadResponse>;

const loaded: FakePluginHost[] = [];

afterEach(async () => {
  for (const host of loaded.splice(0)) await host.harness.lifecycle.dispose();
});

function notFound(): never {
  throw new experimental_BbHttpError({ status: 404, code: "not_found", message: "not found", body: null });
}

/** A bb with two machines: the server's ("devbox") and a laptop, each with Tailscale. */
async function load({ connect = false }: { connect?: boolean } = {}) {
  const machines: Record<string, FakeTailscale> = {
    [SERVER]: new FakeTailscale(),
    [LAPTOP]: new FakeTailscale(),
  };
  machines[LAPTOP]!.web.clear(); // only the server's machine serves bb itself
  const hosts = new Map([
    [SERVER, makeHostResponse({ id: SERVER, name: "devbox", status: "connected" })],
    [LAPTOP, makeHostResponse({ id: LAPTOP, name: "laptop", status: "connected" })],
  ]);
  const environments: Record<string, string> = { env_laptop: LAPTOP, env_server: SERVER };
  const threads = new Map<string, Thread>();
  const thread = (id: string, overrides: Partial<Thread> = {}) => {
    const value = makeThreadResponse({ id, environmentId: "env_laptop", ...overrides });
    threads.set(id, value);
    return value;
  };
  const hostChanges: ((event: unknown) => void)[] = [];
  const fake = createFakePluginHost({
    pluginId: "tailnet",
    sdk: {
      system: { config: async () => ({ primaryHostId: SERVER }) },
      hosts: {
        list: async () => [...hosts.values()],
        get: async ({ hostId }) => hosts.get(hostId) ?? notFound(),
      },
      environments: {
        get: async ({ environmentId }) => ({
          id: environmentId,
          hostId: environments[environmentId] ?? notFound(),
        }),
      },
      threads: { get: async ({ threadId }) => threads.get(threadId) ?? notFound() },
      plugins: {
        callRpc: async ({ pluginId, method }) => {
          if (connect && pluginId === "connect" && method === "status") return {};
          throw new Error(`plugin ${pluginId} isn't running`);
        },
      },
      subscribe: (args) => {
        if (args.event === "host:changed") hostChanges.push(args.callback as never);
        return () => {};
      },
    },
    experimental_callHostRpc: ({ method, input, hostId }) => {
      if (hosts.get(hostId)?.status !== "connected") {
        throw new Error(`machine ${hostId} isn't connected`);
      }
      const machine = machines[hostId]!;
      return method === "tailscale"
        ? machine.tailscale(input as { args: string[] })
        : machine.answers(input as { port: number });
    },
  });
  loaded.push(fake);
  await plugin(fake.bb);
  const { behavior } = fake.harness;
  return {
    ...fake,
    server: machines[SERVER]!,
    laptop: machines[LAPTOP]!,
    hosts,
    threads,
    thread,
    status: (hostId: string, status: "connected" | "disconnected") =>
      hosts.set(hostId, { ...hosts.get(hostId)!, status }),
    hostChanged: (event: unknown) => hostChanges.forEach((callback) => callback(event)),
    cli: (argv: string[], ctx: PluginCliContext = {}) => behavior.runCli(argv, ctx),
    async json(argv: string[], ctx: PluginCliContext = {}) {
      const result = await behavior.runCli([...argv, "--json"], ctx);
      return { ...result, body: JSON.parse(result.stdout) };
    },
  };
}

describe("bb tailnet expose", () => {
  it("shares a port on the calling thread's machine and prints its URL", async () => {
    const bb = await load();
    bb.thread("thr_1");
    bb.laptop.listening.add(3000);

    const result = await bb.cli(["expose", "3000"], { threadId: "thr_1" });

    expect(result).toEqual({ exitCode: 0, stdout: `${URL_3000}\n`, stderr: "" });
    expect(bb.laptop.writes).toEqual([
      ["serve", "--bg", "--yes", "--https=3000", "http://localhost:3000"],
    ]);
    expect(bb.server.writes).toEqual([]);
  });

  it("uses the server's machine outside a thread, or for a thread without an environment", async () => {
    const bb = await load();
    bb.thread("thr_bare", { environmentId: null });

    await bb.cli(["expose", "3000"]);
    await bb.cli(["expose", "4000"], { threadId: "thr_bare" });

    expect([...bb.server.web.keys()]).toEqual([38886, 3000, 4000]);
    expect(bb.laptop.writes).toEqual([]);
  });

  it("prints JSON with --json", async () => {
    const bb = await load();
    bb.server.listening.add(3000);

    const { exitCode, body } = await bb.json(["expose", "3000"]);

    expect(exitCode).toBe(0);
    expect(body).toEqual({ url: URL_3000, machine: "devbox", port: 3000, notices: [] });
  });

  it("shares a port nothing listens on yet, with a warning", async () => {
    const bb = await load();

    const result = await bb.cli(["expose", "3000"]);

    expect(result.stdout).toBe(`${URL_3000}\nnote: nothing is listening on 3000 yet\n`);
    expect(bb.server.web.get(3000)).toBe("http://localhost:3000");
  });

  it("returns the existing URL when the port is already shared", async () => {
    const bb = await load();

    await bb.cli(["expose", "3000"]);
    const again = await bb.json(["expose", "3000"]);

    expect(again.body.url).toBe(URL_3000);
    expect(bb.server.writes).toHaveLength(1);
  });

  it("refuses bb's own port, whether or not Serve maps it", async () => {
    const bb = await load();

    const mapped = await bb.cli(["expose", "38886"]);
    bb.server.web.delete(38886);
    const unmapped = await bb.cli(["expose", "38886"]);

    for (const result of [mapped, unmapped]) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("bb uses port 38886 on devbox for its own address");
    }
    expect(bb.server.writes).toEqual([]);
  });

  it("refuses a port Tailscale Serve maps to something else", async () => {
    const bb = await load();
    bb.server.web.set(8080, "http://127.0.0.1:9999");
    bb.server.tcpForwards.set(2222, "127.0.0.1:22");

    const web = await bb.cli(["expose", "8080"]);
    const tcp = await bb.cli(["expose", "2222"]);

    expect(web.exitCode).toBe(1);
    expect(web.stderr).toContain(
      "Port 8080 on devbox is already shared to http://127.0.0.1:9999, set up outside bb",
    );
    expect(tcp.stderr).toContain("already shared to TCP 127.0.0.1:22");
    expect(bb.server.writes).toEqual([]);
  });

  it("rejects a port that isn't a port", async () => {
    const bb = await load();

    for (const port of ["abc", "0", "65536", "3000.5"]) {
      const result = await bb.cli(["expose", port]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(`"${port}" isn't a port`);
    }
  });

  it.each([
    ["isn't installed", (t: FakeTailscale) => (t.installed = false), "Tailscale isn't installed on devbox. Install it from https://tailscale.com/download"],
    ["isn't running", (t: FakeTailscale) => (t.daemonDown = true), "Tailscale isn't running on devbox (failed to connect to local tailscaled; it doesn't appear to be running). Start it"],
    ["is stopped", (t: FakeTailscale) => (t.backendState = "Stopped"), "Tailscale isn't running on devbox (Stopped). Start it"],
    ["is signed out", (t: FakeTailscale) => (t.backendState = "NeedsLogin"), "Tailscale is signed out on devbox. Sign in"],
    ["is too old", (t: FakeTailscale) => (t.version = "1.68.2-abc"), "Tailscale 1.68.2 on devbox is too old; Tailnet needs 1.70 or newer"],
    ["has MagicDNS off", (t: FakeTailscale) => (t.magicDns = false), "Turn on MagicDNS at https://login.tailscale.com/admin/dns"],
    ["has HTTPS off", (t: FakeTailscale) => (t.https = false), "Turn on HTTPS certificates at https://login.tailscale.com/admin/dns"],
  ])("says how to fix Tailscale when it %s", async (_, breakIt, message) => {
    const bb = await load();
    breakIt(bb.server);

    const result = await bb.cli(["expose", "3000"]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(message);
    expect(bb.server.writes).toEqual([]);
  });

  it.each([
    [
      "Linux without permission",
      "sending serve config: Access denied: serve config denied",
      "Run `sudo tailscale set --operator=$USER` once on devbox",
    ],
    [
      "Windows with another user in control",
      "Tailscale is already in use by another user",
      "Another Windows user controls Tailscale on devbox",
    ],
  ])("says how to fix a refused write on %s", async (_, stderr, message) => {
    const bb = await load();
    bb.server.writeError = stderr;

    const result = await bb.cli(["expose", "3000"]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(message);
  });

  it("still owns a mapping Tailscale applied when the call failed anyway", async () => {
    const bb = await load();
    bb.server.timeoutAfterWrite = true;

    const result = await bb.cli(["expose", "3000"]);
    bb.server.timeoutAfterWrite = false;
    const stop = await bb.cli(["unexpose", "3000"]);

    expect(result.exitCode).toBe(1);
    expect(stop.exitCode).toBe(0);
    expect(bb.server.web.has(3000)).toBe(false);
  });

  it("forgets a share Tailscale refused, so a mapping made by hand later stays out of its hands", async () => {
    const bb = await load();
    bb.server.writeError = "sending serve config: Access denied: serve config denied";
    await bb.cli(["expose", "3000"]);
    bb.server.writeError = null;
    bb.server.web.set(3000, "http://localhost:3000"); // the user shares it by hand

    const result = await bb.cli(["unexpose", "3000"]);

    expect(result.stderr).toContain("Tailnet isn't sharing port 3000");
    expect(bb.server.web.has(3000)).toBe(true);
  });

  it("fails when Tailscale exits 0 without writing the mapping", async () => {
    const bb = await load();
    bb.server.dropWrites = true;

    const result = await bb.cli(["expose", "3000"]);
    bb.server.dropWrites = false;
    const retry = await bb.cli(["expose", "3000"]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Tailscale didn't share port 3000 on devbox");
    expect(retry.exitCode).toBe(0);
    expect(bb.server.writes).toHaveLength(2);
  });

  it("says when the thread's machine is offline", async () => {
    const bb = await load();
    bb.thread("thr_1");
    bb.status(LAPTOP, "disconnected");

    const result = await bb.cli(["expose", "3000"], { threadId: "thr_1" });

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("laptop is offline");
  });

  it("passes on that bb Connect is also enabled", async () => {
    const bb = await load({ connect: true });
    bb.server.listening.add(3000);

    const { body } = await bb.json(["expose", "3000"]);

    expect(body.notices).toEqual([
      "bb Connect is also enabled, so agents may get conflicting sharing instructions; disable it with `bb plugin disable connect` if you don't use getbb.app.",
    ]);
  });
});

describe("bb tailnet unexpose", () => {
  it("stops a share on the calling thread's machine", async () => {
    const bb = await load();
    bb.thread("thr_1");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });

    const result = await bb.cli(["unexpose", "3000"], { threadId: "thr_1" });

    expect(result).toEqual({ exitCode: 0, stdout: "Stopped sharing port 3000 on laptop.\n", stderr: "" });
    expect(bb.laptop.web.has(3000)).toBe(false);
  });

  it("refuses a port Tailnet didn't share", async () => {
    const bb = await load();

    const result = await bb.cli(["unexpose", "38886"]);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Tailnet isn't sharing port 38886 on devbox.");
    expect(bb.server.web.get(38886)).toBe("http://127.0.0.1:38886");
  });

  it("leaves a mapping that no longer matches its record", async () => {
    const bb = await load();
    await bb.cli(["expose", "3000"]);
    bb.server.web.set(3000, "http://127.0.0.1:9999");

    const result = await bb.cli(["unexpose", "3000"]);
    const again = await bb.cli(["unexpose", "3000"]);

    expect(result.exitCode).toBe(0);
    expect(bb.server.web.get(3000)).toBe("http://127.0.0.1:9999");
    expect(again.stderr).toContain("Tailnet isn't sharing port 3000");
  });

  it("stops every share on every machine with --all", async () => {
    const bb = await load();
    bb.thread("thr_1");
    await bb.cli(["expose", "3000"]);
    await bb.cli(["expose", "4000"], { threadId: "thr_1" });

    const { exitCode, body } = await bb.json(["unexpose", "--all"]);

    expect(exitCode).toBe(0);
    expect(body).toEqual({
      stopped: [
        { machine: "laptop", port: 4000 },
        { machine: "devbox", port: 3000 },
      ],
      failed: [],
    });
    expect([...bb.server.web.keys()]).toEqual([38886]);
    expect(bb.laptop.web.size).toBe(0);
  });

  it("keeps what it couldn't stop with --all, and says why", async () => {
    const bb = await load();
    bb.thread("thr_1");
    await bb.cli(["expose", "4000"], { threadId: "thr_1" });
    bb.status(LAPTOP, "disconnected");

    const result = await bb.cli(["unexpose", "--all"]);
    bb.status(LAPTOP, "connected");
    const retry = await bb.cli(["unexpose", "--all"]);

    expect(result).toEqual({
      exitCode: 1,
      stdout: "Couldn't stop port 4000: laptop is offline; try again when it's back.\n",
      stderr: "",
    });
    expect(retry.stdout).toBe("Stopped sharing port 4000 on laptop.\n");
  });

  it("needs a port or --all, not both", async () => {
    const bb = await load();

    for (const argv of [["unexpose"], ["unexpose", "3000", "--all"]]) {
      const result = await bb.cli(argv);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("Give a port or --all.");
    }
  });
});

describe("bb tailnet shares", () => {
  it("lists every machine's mappings and who made them", async () => {
    const bb = await load();
    bb.thread("thr_1", { environmentId: "env_server", title: "Fix login" });
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    await bb.cli(["expose", "4000"]);
    bb.server.web.set(8080, "http://127.0.0.1:8080");
    bb.status(LAPTOP, "disconnected");

    const result = await bb.cli(["shares"]);

    expect(result.stdout).toBe(
      [
        "devbox: Tailscale is ready",
        `  ${URL_3000}  Shared by thread "Fix login" (thr_1)`,
        `  https://${DNS_NAME}:4000  Shared outside a thread`,
        `  https://${DNS_NAME}:8080  Set up outside bb`,
        `  https://${DNS_NAME}:38886  bb's own address`,
        "laptop: Offline. Its shares come back when it reconnects.",
        "",
      ].join("\n"),
    );
  });

  it("says how to remove each mapping Tailnet doesn't manage", async () => {
    const bb = await load();
    bb.server.web.set(8080, "http://127.0.0.1:8080");
    bb.server.web.set(8081, "http://127.0.0.1:8081");
    bb.server.http.add(8081);
    bb.server.tcpForwards.set(2222, "127.0.0.1:22");

    const { body } = await bb.json(["shares"]);

    expect(Object.fromEntries(body.machines[0].shares.map((s: { port: number; remove: string }) => [s.port, s.remove]))).toEqual({
      2222: "tailscale serve --tcp=2222 off",
      8080: "tailscale serve --https=8080 off",
      8081: "tailscale serve --http=8081 off",
      38886: null, // bb's own address: its Tailscale plugin manages it
    });
  });

  it("words a machine's problem without repeating its name", async () => {
    const bb = await load();
    bb.laptop.backendState = "Stopped";

    const { body } = await bb.json(["shares"]);

    expect(body.machines[1].problem).toBe("Tailscale isn't running on this machine (Stopped). Start it, then try again.");
  });

  it("says what to fix on a machine where Tailscale isn't ready, with --json", async () => {
    const bb = await load();
    bb.laptop.https = false;

    const { body } = await bb.json(["shares"]);

    expect(body.machines[1]).toEqual({
      hostId: LAPTOP,
      machine: "laptop",
      status: "problem",
      problem:
        "HTTPS certificates are off in your tailnet. Turn on HTTPS certificates at https://login.tailscale.com/admin/dns, then try again.",
      shares: [],
    });
    expect(body.machines[0].shares).toEqual([
      {
        url: `https://${DNS_NAME}:38886`,
        port: 38886,
        target: "http://127.0.0.1:38886",
        owner: "bb",
        thread: null,
        remove: null,
      },
    ]);
  });
});

describe("share lifecycle", () => {
  async function archive(bb: Awaited<ReturnType<typeof load>>, id: string) {
    const thread = { ...bb.threads.get(id)!, archivedAt: Date.now() };
    bb.threads.set(id, thread);
    await bb.harness.behavior.emitThreadEvent("thread.archived", { thread });
  }

  it("stops a thread's shares when it is archived, and only its shares", async () => {
    const bb = await load();
    bb.thread("thr_1");
    bb.thread("thr_2");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    await bb.cli(["expose", "4000"], { threadId: "thr_2" });
    await bb.cli(["expose", "5000"]);

    await archive(bb, "thr_1");

    expect([...bb.laptop.web.keys()]).toEqual([4000]);
    expect(bb.server.web.has(5000)).toBe(true);
  });

  it("stops a thread's shares when it is deleted", async () => {
    const bb = await load();
    const thread = bb.thread("thr_1");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    bb.threads.delete("thr_1");

    await bb.harness.behavior.emitThreadEvent("thread.deleted", { thread });

    expect(bb.laptop.web.has(3000)).toBe(false);
  });

  it("keeps a share with the thread that created it", async () => {
    const bb = await load();
    bb.thread("thr_1");
    bb.thread("thr_2");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    await bb.cli(["expose", "3000"], { threadId: "thr_2" });

    await archive(bb, "thr_2");
    const afterOther = bb.laptop.web.has(3000);
    await archive(bb, "thr_1");

    expect(afterOther).toBe(true);
    expect(bb.laptop.web.has(3000)).toBe(false);
  });

  it("catches up on start with what changed while it wasn't running", async () => {
    const bb = await load();
    bb.thread("thr_1", { environmentId: "env_server" });
    bb.thread("thr_2", { environmentId: "env_server" });
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    await bb.cli(["expose", "4000"], { threadId: "thr_2" });
    await bb.cli(["expose", "5000"], { threadId: "thr_2" });
    await bb.cli(["expose", "6000"]);
    bb.threads.set("thr_1", { ...bb.threads.get("thr_1")!, archivedAt: Date.now() });
    bb.server.web.delete(4000);
    bb.server.web.set(5000, "http://127.0.0.1:9999");

    const service = bb.harness.behavior.runService("reconcile");
    service.controller.abort();
    await service.done;
    const { body } = await bb.json(["unexpose", "--all"]); // runs after the catch-up

    expect(body.stopped).toEqual([{ machine: "devbox", port: 6000 }]);
    expect([...bb.server.web]).toEqual([
      [38886, "http://127.0.0.1:38886"],
      [5000, "http://127.0.0.1:9999"],
    ]);
  });

  it("stops an archived thread's share even while Tailscale is disconnected", async () => {
    const bb = await load();
    bb.thread("thr_1");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    bb.laptop.backendState = "Stopped";

    await archive(bb, "thr_1");

    expect(bb.laptop.web.has(3000)).toBe(false);
  });

  it("leaves another Tailscale account's shares alone until that account is back", async () => {
    const bb = await load();
    await bb.cli(["expose", "3000"]);
    const before = new Map(bb.server.web);
    bb.server.dnsName = "devbox.other-tailnet.ts.net"; // its Serve config is the other account's
    bb.server.web.clear();

    const service = bb.harness.behavior.runService("reconcile");
    service.controller.abort();
    await service.done;
    const expose = await bb.cli(["expose", "3000"]);
    const unexpose = await bb.cli(["unexpose", "3000"]);
    bb.server.dnsName = DNS_NAME;
    before.forEach((proxy, port) => bb.server.web.set(port, proxy));
    const back = await bb.cli(["unexpose", "3000"]);

    for (const result of [expose, unexpose]) {
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `Tailnet shared port 3000 on devbox under another Tailscale account (${DNS_NAME})`,
      );
    }
    expect(back.stdout).toBe("Stopped sharing port 3000 on devbox.\n");
    expect(bb.server.web.has(3000)).toBe(false);
  });

  it("keeps records while Tailscale is signed out, even if Serve then lists nothing", async () => {
    const bb = await load();
    await bb.cli(["expose", "3000"]);
    const before = new Map(bb.server.web);
    bb.server.backendState = "NeedsLogin";
    bb.server.web.clear();

    const service = bb.harness.behavior.runService("reconcile");
    service.controller.abort();
    await service.done;
    bb.server.backendState = "Running";
    before.forEach((proxy, port) => bb.server.web.set(port, proxy));
    const result = await bb.cli(["unexpose", "3000"]);

    expect(result.stdout).toBe("Stopped sharing port 3000 on devbox.\n");
    expect(bb.server.web.has(3000)).toBe(false);
  });

  it("drops a removed machine's shares", async () => {
    const bb = await load();
    bb.thread("thr_1");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    const laptop = bb.hosts.get(LAPTOP)!;
    bb.hosts.delete(LAPTOP);

    await bb.harness.behavior.emitThreadEvent("experimental_host.deleted", { host: laptop });

    expect(await bb.cli(["unexpose", "--all"])).toMatchObject({
      exitCode: 0,
      stdout: "Tailnet isn't sharing anything.\n",
    });
  });

  it("catches up on an offline machine when it comes back", async () => {
    const bb = await load();
    bb.thread("thr_1");
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });
    const service = bb.harness.behavior.runService("reconcile");
    bb.status(LAPTOP, "disconnected");
    await archive(bb, "thr_1");
    const whileOffline = bb.laptop.web.has(3000);

    bb.status(LAPTOP, "connected");
    bb.hostChanged({ entity: "host", type: "changed", id: LAPTOP, changes: ["host-connected"] });

    await vi.waitFor(() => expect(bb.laptop.web.has(3000)).toBe(false));
    expect(whileOffline).toBe(true);
    service.controller.abort();
    await service.done;
  });
});

describe("Settings RPC", () => {
  it("lists the same rows as `bb tailnet shares`", async () => {
    const bb = await load();
    bb.thread("thr_1", { environmentId: "env_server", title: "Fix login" });
    await bb.cli(["expose", "3000"], { threadId: "thr_1" });

    const listed = await bb.harness.behavior.callRpc("shares", null);

    expect(listed).toEqual((await bb.json(["shares"])).body);
  });

  it("stops a share with the same rules as unexpose", async () => {
    const bb = await load();
    await bb.cli(["expose", "3000"]);

    const stopped = await bb.harness.behavior.callRpc("stop", { hostId: SERVER, port: 3000 });
    const refused = bb.harness.behavior.callRpc("stop", { hostId: SERVER, port: 38886 });

    expect(stopped).toEqual({ machine: "devbox", port: 3000 });
    expect(bb.server.web.has(3000)).toBe(false);
    await expect(refused).rejects.toThrow("Tailnet isn't sharing port 38886 on devbox.");
    expect(bb.server.web.has(38886)).toBe(true);
  });

  it("refreshes open Settings pages when a machine goes offline or comes back", async () => {
    const bb = await load();
    const service = bb.harness.behavior.runService("reconcile");

    bb.hostChanged({ entity: "host", type: "changed", id: LAPTOP, changes: ["host-disconnected"] });
    bb.hostChanged({ entity: "host", type: "changed", id: LAPTOP, changes: ["host-connected"] });
    bb.hostChanged({ entity: "host", type: "changed", id: LAPTOP, changes: ["provider-commands-changed"] });

    expect(bb.harness.inspection.experimental_rpcInvalidations).toEqual([["shares"], ["shares"]]);
    service.controller.abort();
    await service.done;
  });

  it("refreshes open Settings pages when shares change, and only then", async () => {
    const bb = await load();
    const { inspection } = bb.harness;

    await bb.cli(["expose", "3000"]);
    await bb.cli(["expose", "3000"]); // already shared: nothing changes
    const afterNoChange = [...inspection.experimental_rpcInvalidations];
    await bb.cli(["unexpose", "3000"]);

    expect(afterNoChange).toEqual([["shares"]]);
    expect(inspection.experimental_rpcInvalidations).toEqual([["shares"], ["shares"]]);
  });
});
