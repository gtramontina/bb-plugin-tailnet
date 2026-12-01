// Tailnet's Settings section: per machine, how Tailscale is there and the
// shares Tailnet made, each with a Stop button; the mappings it doesn't
// manage fold into one line. The rows are the ones `bb tailnet shares` prints;
// Stop runs the same code as `bb tailnet unexpose`.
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
import { OFFLINE, READY, ownerLabel, rpcContract, type MachineShares, type SharedPort } from "./contract.js";
import { cn } from "./lib/utils.js";

const LINK = "underline decoration-border underline-offset-2 hover:decoration-current";
/** Grows a small control's hit area to at least 44px without changing how it looks. */
const HIT_44 = "relative after:absolute after:content-['']";

export function SharesSection() {
  const { data, error, refetch, isFetching } = experimental_useRpcQuery({
    contract: rpcContract,
    method: "shares",
    input: null,
  });
  if (data === undefined) {
    return (
      <SettingsList>
        <SettingsListMessage tone={error ? "error" : "muted"}>
          {error ? `Couldn't list shares: ${error.message}` : "Loading shares…"}
        </SettingsListMessage>
      </SettingsList>
    );
  }
  if (data.machines.length === 0) return null;
  return (
    <div className="space-y-2">
      {error ? <SettingsListMessage tone="error">Couldn't refresh: {error.message}</SettingsListMessage> : null}
      <SettingsList label="Shared ports">
        {data.machines.map((machine) => (
          <Machine key={machine.hostId} {...machine} refresh={() => void refetch()} refreshing={isFetching} />
        ))}
      </SettingsList>
    </div>
  );
}

function Machine({
  hostId,
  machine,
  problem,
  shares,
  refresh,
  refreshing,
}: MachineShares & { refresh: () => void; refreshing: boolean }) {
  const quiet = problem === null || problem === OFFLINE;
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
              problem === null ? "bg-success" : problem === OFFLINE ? "bg-muted-foreground/50" : "bg-warning",
            )}
          />
          <h4 tabIndex={-1} className="min-w-0 truncate rounded-sm text-sm font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {machine}
          </h4>
          <Button
            variant="ghost"
            size="icon"
            aria-label={`Refresh ${machine}`}
            disabled={refreshing}
            onClick={refresh}
            className={cn("ml-auto size-7 shrink-0 text-muted-foreground after:-inset-2", HIT_44)}
          >
            <Icon name="RotateCcw" className="size-3.5" />
          </Button>
        </div>
        <p className={quiet ? "text-xs text-muted-foreground" : "text-sm text-foreground"}>
          {problem === null ? READY : withLinks(problem)}
        </p>
      </div>
      {problem === null && ours.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing shared on {machine} yet</p>
      ) : null}
      {ours.length > 0 ? (
        <div role="list" aria-label={`Shares on ${machine}`}>
          {ours.map((share) => (
            <ShareRow key={share.port} hostId={hostId} machine={machine} share={share} />
          ))}
        </div>
      ) : null}
      {others.length > 0 ? <OtherMappings others={others} more={ours.length > 0} /> : null}
    </div>
  );
}

function ShareRow({ hostId, machine, share }: { hostId: string; machine: string; share: SharedPort }) {
  const navigate = useBbNavigate();
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stop" });
  const { copied, markCopied } = useCopiedFeedback();
  const threadTitle = experimental_useThreadTitleDisplayText(share.thread?.title ?? "");
  async function onStop(button: HTMLButtonElement) {
    try {
      await stop.mutate({ hostId, port: share.port });
    } catch {
      return; // the error shows on the row
    }
    toast.success(`Stopped sharing :${share.port} on ${machine}`);
    // The row is about to go: focus the next one's Stop, or the machine.
    const group = button.closest("[data-machine]");
    const stops = Array.from(group?.querySelectorAll<HTMLElement>("[data-stop]") ?? []);
    (stops[stops.indexOf(button) + 1] ?? group?.querySelector<HTMLElement>("h4"))?.focus();
  }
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
            onCopy={() => void experimental_copyToClipboard({ text: share.url }).then((ok) => ok && markCopied())}
            className={cn("shrink-0 rounded-md hover:bg-state-hover after:-inset-3", HIT_44)}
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
        disabled={stop.isPending}
        aria-label={`Stop sharing :${share.port} on ${machine}`}
        onClick={(event) => void onStop(event.currentTarget)}
        className={cn("after:-inset-1.5", HIT_44)}
      >
        {stop.isPending ? "Stopping…" : "Stop"}
      </Button>
    </div>
  );
}

function OtherMappings({ others, more }: { others: SharedPort[]; more: boolean }) {
  return (
    <details className="group text-xs">
      <summary className="flex w-fit cursor-pointer list-none items-center gap-1 rounded-sm text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [&::-webkit-details-marker]:hidden">
        <Icon name="ChevronRight" className="size-3 transition-transform group-open:rotate-90" />
        <span>
          {others.length} {more ? "more " : ""}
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
              {share.remove === null ? (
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
