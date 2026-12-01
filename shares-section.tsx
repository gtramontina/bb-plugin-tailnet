// Tailnet's Settings section: per machine, how Tailscale is there and the
// shares Tailnet made, each with a Stop button; the mappings it doesn't
// manage fold into one line. The rows are the ones `bb tailnet shares` prints;
// Stop runs the same code as `bb tailnet unexpose`.
import { useState } from "react";
import { toast } from "sonner";
import {
  UrlLink,
  experimental_copyToClipboard,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  experimental_useThreadTitleDisplayText,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button.js";
import { CopyIconButton, useCopiedFeedback } from "./components/ui/copy-button.js";
import { Icon } from "./components/ui/icon.js";
import { SettingsList, SettingsListMessage } from "./components/ui/settings-section.js";
import { READY, ownerLabel, rpcContract, type MachineShares, type SharedPort } from "./contract.js";
import { cn } from "./lib/utils.js";

const LINK = "underline decoration-muted-foreground underline-offset-2 hover:decoration-current";

export function SharesSection() {
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({
    contract: rpcContract,
    method: "shares",
    input: null,
  });
  const refresh = () => void (isFetching || refetch());
  if (data === undefined) {
    return (
      <div className="space-y-2">
        <SettingsList>
          <SettingsListMessage tone={error ? "error" : "muted"}>
            {error ? `Couldn't list shares: ${error.message}` : "Loading shares…"}
          </SettingsListMessage>
        </SettingsList>
        {error ? (
          <Button variant="outline" size="sm" onClick={refresh}>
            Try again
          </Button>
        ) : null}
      </div>
    );
  }
  if (data.machines.length === 0) return null;
  return (
    <div className="space-y-2">
      {error ? <SettingsListMessage tone="error">Couldn't refresh: {error.message}</SettingsListMessage> : null}
      <SettingsList label="Shared ports">
        {data.machines.map((machine) => (
          <Machine key={machine.hostId} {...machine} refresh={refresh} refreshing={isFetching} />
        ))}
      </SettingsList>
    </div>
  );
}

function Machine({
  hostId,
  machine,
  status,
  problem,
  shares,
  refresh,
  refreshing,
}: MachineShares & { refresh: () => void; refreshing: boolean }) {
  const ours = shares.filter((share) => share.owner === "tailnet");
  const others = shares.filter((share) => share.owner !== "tailnet");
  return (
    <div role="listitem" data-machine="" className="space-y-3 py-3 first:pt-0 last:pb-0">
      <div className="space-y-0.5">
        <div className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              "size-2 shrink-0 rounded-full",
              status === "ready" ? "bg-success" : status === "offline" ? "bg-muted-foreground/50" : "bg-warning",
            )}
          />
          <h4 tabIndex={-1} className="min-w-0 truncate rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {machine}
          </h4>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Refresh ${machine}`}
            aria-disabled={refreshing}
            onClick={refresh}
            className="ml-auto size-7 shrink-0 text-muted-foreground"
          >
            <Icon name="RotateCcw" className={cn("size-3.5", refreshing && "animate-spin [animation-direction:reverse]")} />
          </Button>
        </div>
        <p className={status === "problem" ? "text-sm text-foreground" : "text-xs text-muted-foreground"}>
          {problem === null ? READY : withLinks(problem)}
        </p>
      </div>
      {status === "ready" && ours.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing shared on {machine} yet</p>
      ) : null}
      {ours.length > 0 ? (
        <div role="list" aria-label={`Shares on ${machine}`}>
          {ours.map((share) => (
            <ShareRow key={share.port} hostId={hostId} machine={machine} share={share} />
          ))}
        </div>
      ) : null}
      {others.length > 0 ? <OtherMappings others={others} afterShares={ours.length > 0} /> : null}
    </div>
  );
}

function ShareRow({ hostId, machine, share }: { hostId: string; machine: string; share: SharedPort }) {
  const navigate = useBbNavigate();
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stop" });
  const [stopped, setStopped] = useState(false);
  const { copied, markCopied } = useCopiedFeedback();
  const threadTitle = experimental_useThreadTitleDisplayText(share.thread?.title ?? "");
  async function onStop(button: HTMLButtonElement) {
    if (stop.isPending) return;
    // Where focus goes once the row is gone: the next row's Stop, the previous one's, or the machine.
    const group = button.closest("[data-machine]");
    const stops = Array.from(group?.querySelectorAll<HTMLElement>("[data-stop]") ?? []);
    const at = stops.indexOf(button);
    const next = stops[at + 1] ?? stops[at - 1] ?? group?.querySelector<HTMLElement>("h4");
    try {
      await stop.mutate({ hostId, port: share.port });
    } catch {
      return; // the error shows on the row, and focus stays on Stop
    }
    toast.success(`Stopped sharing :${share.port} on ${machine}`);
    setStopped(true); // gone now, not when the list refreshes
    next?.focus();
  }
  if (stopped) return null;
  return (
    <div role="listitem" className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 py-2 first:pt-0 last:pb-0">
      <div className="min-w-0 space-y-0.5">
        <p className="text-sm font-medium tabular-nums text-foreground">:{share.port}</p>
        <div className="flex min-w-0 items-center gap-1.5">
          <UrlLink href={share.url} className={cn("truncate text-xs text-foreground", LINK)}>
            {share.url}
          </UrlLink>
          <CopyIconButton
            label={`Copy ${share.url}`}
            copied={copied}
            onCopy={() =>
              void experimental_copyToClipboard({ text: share.url }).then((ok) =>
                ok ? markCopied() : toast.error("Couldn't copy the URL"),
              )
            }
            className="shrink-0 rounded-md hover:bg-state-hover"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          {share.thread === null ? (
            ownerLabel(share)
          ) : (
            <>
              Shared by thread ·{" "}
              <UrlLink
                href={navigate.experimental_threadHref(share.thread.id)}
                aria-label={`Thread: ${threadTitle}`}
                className={cn("text-foreground", LINK)}
              >
                {threadTitle}
              </UrlLink>
            </>
          )}
        </p>
        {stop.error ? (
          <p role="alert" className="text-xs text-destructive-text">
            {stop.error.message}
          </p>
        ) : null}
      </div>
      <Button
        variant="outline"
        size="sm"
        data-stop=""
        aria-disabled={stop.isPending}
        onClick={(event) => void onStop(event.currentTarget)}
        // A 44px hit area on phones without changing how the button looks.
        className="relative after:absolute after:-inset-1.5 after:content-['']"
      >
        {stop.isPending ? (
          "Stopping…"
        ) : (
          <>
            Stop <span className="sr-only">sharing :{share.port} on {machine}</span>
          </>
        )}
      </Button>
    </div>
  );
}

function OtherMappings({ others, afterShares }: { others: SharedPort[]; afterShares: boolean }) {
  return (
    <details className="group text-xs">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <Icon name="ChevronRight" className="size-3 transition-transform group-open:rotate-90" />
        <span>
          {others.length} {afterShares ? "more " : ""}
          {others.length === 1 ? "mapping" : "mappings"} Tailnet doesn't manage
        </span>
      </summary>
      <ul className="mt-2 space-y-2 border-l border-border pl-3.5">
        {others.map((share) => (
          <li key={share.port} className="space-y-0.5 text-muted-foreground">
            <p>
              <span className="font-medium tabular-nums text-foreground">:{share.port}</span> ·{" "}
              <span>{ownerLabel(share)}</span>
            </p>
            <p>
              Forwards to <code>{share.target}</code>
            </p>
            <p>
              {share.owner === "bb" ? (
                <>
                  Managed by{" "}
                  {/* The SDK links only to bb's own settings sections and this plugin's page. */}
                  <UrlLink href="/settings/plugins/bb--tailscale" className={LINK}>
                    bb's Tailscale plugin
                  </UrlLink>
                </>
              ) : share.remove === null ? (
                "To remove it, stop that tailscale serve session."
              ) : (
                <>
                  To remove it: <code>{share.remove}</code>
                </>
              )}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** Text with its https:// URLs as links. */
function withLinks(text: string) {
  return text.split(/(https:\/\/[^\s,]+)/).map((part, index) =>
    part.startsWith("https://") ? (
      <UrlLink key={index} href={part} className={LINK}>
        {part}
      </UrlLink>
    ) : (
      part
    ),
  );
}
