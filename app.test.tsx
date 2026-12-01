// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { fireEvent, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { rpcContract, type MachineShares } from "./contract.js";

const DNS = "devbox.tail1234.ts.net";

const machines: MachineShares[] = [
  {
    hostId: "host-server",
    machine: "devbox",
    problem: null,
    shares: [
      { url: `https://${DNS}:3000`, port: 3000, target: "http://localhost:3000", owner: "tailnet", threadId: "thr_1", threadTitle: "Fix login" },
      { url: `https://${DNS}:4000`, port: 4000, target: "http://localhost:4000", owner: "tailnet", threadId: null, threadTitle: null },
      { url: `https://${DNS}:8080`, port: 8080, target: "http://127.0.0.1:8080", owner: "outside", threadId: null, threadTitle: null },
      { url: `https://${DNS}:38886`, port: 38886, target: "http://127.0.0.1:38886", owner: "bb", threadId: null, threadTitle: null },
    ],
  },
  { hostId: "host-laptop", machine: "laptop", problem: "offline", shares: [] },
  {
    hostId: "host-pi",
    machine: "pi",
    problem: "HTTPS certificates are off in your tailnet. Turn on HTTPS certificates at https://login.tailscale.com/admin/dns, then try again.",
    shares: [],
  },
];

const app = await loadPluginApp(() => import("./app.js"));

const slots: ReturnType<typeof renderSlot>[] = [];

afterEach(() => {
  for (const slot of slots.splice(0)) slot.lifecycle.unmount();
});

type Stop = (input: { hostId: string; port: number }) => { machine: string; port: number };

function render(stop: Stop = (input) => ({ machine: "devbox", port: input.port })) {
  const slot = renderSlot<object, typeof rpcContract>(app.settingsSections[0]!, {}, {
    experimental_rpcContract: rpcContract,
    rpc: { shares: () => ({ machines }), stop },
  });
  slots.push(slot);
  return slot;
}

describe("Settings section", () => {
  it("lists every machine's shares, with who made them", async () => {
    const slot = render();

    const url = await slot.findByRole("link", { name: `https://${DNS}:3000` });
    const thread = slot.getByRole("link", { name: "Fix login" });

    expect(url.getAttribute("href")).toBe(`https://${DNS}:3000`);
    expect(thread.getAttribute("href")).toContain("thr_1");
    expect(slot.getByText("Tailscale is ready")).toBeTruthy();
    expect(slot.getByText("shared outside a thread")).toBeTruthy();
    expect(slot.getByText("added outside bb")).toBeTruthy();
    expect(slot.getByText("bb")).toBeTruthy();
    expect(slot.getByText("offline")).toBeTruthy();
    expect(slot.getByText(machines[2]!.problem!)).toBeTruthy();
    expect(slot.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual([
      "Stop sharing port 3000 on devbox",
      "Stop sharing port 4000 on devbox",
    ]);
  });

  it("stops one of Tailnet's shares", async () => {
    const stopped: unknown[] = [];
    const slot = render((input) => {
      stopped.push(input);
      return { machine: "devbox", port: input.port };
    });

    fireEvent.click(await slot.findByRole("button", { name: "Stop sharing port 3000 on devbox" }));

    await waitFor(() => expect(stopped).toEqual([{ hostId: "host-server", port: 3000 }]));
  });

  it("says why a share couldn't be stopped", async () => {
    const slot = render(() => {
      throw new Error("Tailscale isn't running on devbox (Stopped). Start it, then try again.");
    });

    fireEvent.click(await slot.findByRole("button", { name: "Stop sharing port 3000 on devbox" }));

    expect(await slot.findByRole("alert")).toHaveProperty(
      "textContent",
      "Tailscale isn't running on devbox (Stopped). Start it, then try again.",
    );
  });
});
