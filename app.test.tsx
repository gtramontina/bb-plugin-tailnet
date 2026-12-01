// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import { toast } from "sonner";
import { loadPluginApp, renderSlot, type PluginRpcTestHandlers } from "@get-bb/plugin-sdk/testing/app";
import { OFFLINE, READY, rpcContract, type MachineShares } from "./contract.js";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const DNS = "devbox.tail1234.ts.net";
const HTTPS_OFF =
  "HTTPS certificates are off in your tailnet. Turn on HTTPS certificates at https://login.tailscale.com/admin/dns, then try again.";

const machines: MachineShares[] = [
  {
    hostId: "host-server",
    machine: "devbox",
    status: "ready",
    problem: null,
    shares: [
      { url: `https://${DNS}:3070`, port: 3070, target: "http://127.0.0.1:3071", owner: "outside", thread: null, remove: "tailscale serve --https=3070 off" },
      { url: `https://${DNS}:4000`, port: 4000, target: "http://localhost:4000", owner: "tailnet", thread: null, remove: "tailscale serve --https=4000 off" },
      { url: `https://${DNS}:5340`, port: 5340, target: "http://localhost:5340", owner: "tailnet", thread: { id: "thr_1", title: "Fix login" }, remove: "tailscale serve --https=5340 off" },
      { url: `https://${DNS}:38886`, port: 38886, target: "http://127.0.0.1:38886", owner: "bb", thread: null, remove: null },
    ],
  },
  { hostId: "host-mini", machine: "mini", status: "ready", problem: null, shares: [] },
  { hostId: "host-laptop", machine: "laptop", status: "offline", problem: OFFLINE, shares: [] },
  { hostId: "host-pi", machine: "pi", status: "problem", problem: HTTPS_OFF, shares: [] },
];

const app = await loadPluginApp(() => import("./app.js"));

afterEach(() => {
  cleanup();
  vi.mocked(toast.success).mockClear();
});

type Handlers = PluginRpcTestHandlers<typeof rpcContract>;

function render({
  shares = () => ({ machines }),
  stop = (input) => ({ machine: "devbox", port: input.port }),
}: { shares?: Handlers["shares"]; stop?: Handlers["stop"] } = {}) {
  return renderSlot<object, typeof rpcContract>(app.settingsSections[0]!, {}, {
    experimental_rpcContract: rpcContract,
    rpc: { shares, stop },
  });
}

describe("Settings section", () => {
  it("heads each machine and says how Tailscale is there", async () => {
    const slot = render();

    const headings = await slot.findAllByRole("heading", { level: 4 });

    expect(headings.map((heading) => heading.textContent)).toEqual(["devbox", "mini", "laptop", "pi"]);
    expect(slot.getAllByText(READY)).toHaveLength(2);
    expect(slot.getByText("Nothing shared on mini yet")).toBeTruthy();
    expect(slot.getByText("Offline. Its shares come back when it reconnects.")).toBeTruthy();
    expect(slot.getByRole("link", { name: "https://login.tailscale.com/admin/dns" })).toBeTruthy();
    expect(slot.getByRole("button", { name: "Refresh devbox" })).toBeTruthy();
  });

  it("lists Tailnet's shares by port, each with its URL, a copy button and its owner", async () => {
    const slot = render();

    const rows = within(await slot.findByRole("list", { name: "Shares on devbox" })).getAllByRole("listitem");
    const [first, second] = rows.map((row) => within(row));

    expect(rows).toHaveLength(2);
    expect(first!.getByText(":4000")).toBeTruthy();
    expect(first!.getByRole("link", { name: `https://${DNS}:4000` })).toBeTruthy();
    expect(first!.getByText("Shared outside a thread")).toBeTruthy();
    expect(second!.getByText(":5340")).toBeTruthy();
    expect(second!.getByRole("link", { name: "Thread: Fix login" }).getAttribute("href")).toContain("thr_1");
    expect(second!.getByRole("button", { name: "Stop sharing :5340 on devbox" })).toBeTruthy();

    fireEvent.click(second!.getByRole("button", { name: `Copy https://${DNS}:5340` }));

    await waitFor(() => expect(slot.inspection.experimental_clipboardWrites).toEqual([{ text: `https://${DNS}:5340` }]));
  });

  it("folds the mappings Tailnet doesn't manage into one line, with how to remove each", async () => {
    const slot = render();

    const more = await slot.findByText("2 more mappings Tailnet doesn't manage");
    const details = within(more.closest("details")!);

    expect(details.getByText(":38886")).toBeTruthy();
    expect(details.getByText("bb's own address")).toBeTruthy();
    expect(details.getByText("http://127.0.0.1:38886")).toBeTruthy();
    expect(details.getByRole("link", { name: "bb's Tailscale plugin" }).getAttribute("href")).toBe(
      "/settings/plugins/bb--tailscale",
    );
    expect(details.queryByText(/teardown/)).toBeNull();
    expect(details.getByText("Set up outside bb")).toBeTruthy();
    expect(details.getByText("http://127.0.0.1:3071")).toBeTruthy();
    expect(details.getByText("tailscale serve --https=3070 off")).toBeTruthy();
    expect(details.queryByRole("button")).toBeNull();
  });

  it("stops a share, says so, and moves focus on", async () => {
    let finish = () => {};
    const slot = render({
      stop: (input) =>
        new Promise((resolve) => {
          finish = () => resolve({ machine: "devbox", port: input.port });
        }),
    });
    const stop4000 = await slot.findByRole("button", { name: "Stop sharing :4000 on devbox" });

    fireEvent.click(stop4000);
    await waitFor(() => expect(stop4000.textContent).toBe("Stopping…"));
    finish();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Stopped sharing :4000 on devbox"));
    const stop5340 = slot.getByRole("button", { name: "Stop sharing :5340 on devbox" });
    expect(document.activeElement).toBe(stop5340);
    expect(slot.queryByText(":4000")).toBeNull(); // gone at once, not back to "Stop" until the refresh

    fireEvent.click(stop5340);
    await waitFor(() => expect(stop5340.textContent).toBe("Stopping…"));
    finish();

    await waitFor(() => expect(document.activeElement).toBe(slot.getByRole("heading", { name: "devbox" })));
  });

  it("says why a share couldn't be stopped", async () => {
    const slot = render({
      stop: () => {
        throw new Error("Tailscale isn't running on devbox (Stopped). Start it, then try again.");
      },
    });

    const stop = await slot.findByRole("button", { name: "Stop sharing :5340 on devbox" });
    stop.focus();
    fireEvent.click(stop);

    expect((await slot.findByRole("alert")).textContent).toBe(
      "Tailscale isn't running on devbox (Stopped). Start it, then try again.",
    );
    expect(document.activeElement).toBe(stop);
  });

  it("says why the list couldn't load, and tries again", async () => {
    let fail = true;
    const slot = render({
      shares: () => {
        if (fail) throw new Error("bb doesn't know the server's machine yet");
        return { machines };
      },
    });

    expect((await slot.findByRole("alert")).textContent).toContain("Couldn't list shares:");
    fail = false;
    fireEvent.click(slot.getByRole("button", { name: "Try again" }));

    expect(await slot.findByRole("heading", { name: "devbox" })).toBeTruthy();
  });

  it("keeps the list and says so when a refresh fails", async () => {
    let fail = false;
    const slot = render({
      shares: () => {
        if (fail) throw new Error("bb isn't answering");
        return { machines };
      },
    });

    const refresh = await slot.findByRole("button", { name: "Refresh devbox" });
    fail = true;
    fireEvent.click(refresh);

    expect((await slot.findByRole("alert")).textContent).toContain("Couldn't refresh:");
    expect(slot.getByText(":5340")).toBeTruthy();
  });

  it("draws nothing when there are no machines", async () => {
    const slot = render({ shares: () => ({ machines: [] }) });

    await waitFor(() => expect(slot.queryByText("Loading shares…")).toBeNull());
    expect(slot.queryByRole("list")).toBeNull();
  });
});
