// Tailnet's Settings section: what Tailscale Serve shares on every machine,
// with a Stop button on the shares Tailnet made. The rows are the ones
// `bb tailnet shares` prints; Stop runs the same code as `bb tailnet unexpose`.
import {
  UrlLink,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button.js";
import { SettingsList, SettingsListItem, SettingsListMessage } from "./components/ui/settings-section.js";
import { READY, ownerLabel, rpcContract, type SharedPort } from "./contract.js";

const LINK = "underline decoration-border underline-offset-2 hover:decoration-current";

export function SharesSection() {
  const { data, error } = experimental_useRpcQuery({ contract: rpcContract, method: "shares", input: null });
  if (data === undefined) {
    return (
      <SettingsList>
        <SettingsListMessage tone={error ? "error" : "muted"}>
          {error ? `Couldn't list shares: ${error.message}` : "Loading shares…"}
        </SettingsListMessage>
      </SettingsList>
    );
  }
  return (
    <SettingsList label="Shared ports" dividers={false}>
      {data.machines.map(({ hostId, machine, problem, shares }) => (
        <SettingsListItem key={hostId} title={machine} description={problem ?? READY}>
          {shares.length > 0
            ? shares.map((share) => <ShareRow key={share.port} hostId={hostId} machine={machine} share={share} />)
            : undefined}
        </SettingsListItem>
      ))}
    </SettingsList>
  );
}

function ShareRow({ hostId, machine, share }: { hostId: string; machine: string; share: SharedPort }) {
  const navigate = useBbNavigate();
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stop" });
  const ours = share.owner === "tailnet";
  const label = ownerLabel(share);
  return (
    <SettingsListItem
      title={
        <UrlLink href={share.url} target="_blank" className={LINK}>
          {share.url}
        </UrlLink>
      }
      meta={[`port ${share.port}`]}
      badge={ours ? undefined : (label ?? undefined)}
      description={
        !ours ? undefined : share.threadId === null ? (
          label
        ) : (
          <UrlLink href={navigate.experimental_threadHref(share.threadId)} className={LINK}>
            {share.threadTitle}
          </UrlLink>
        )
      }
      control={
        ours ? (
          <Button
            variant="outline"
            size="sm"
            disabled={stop.isPending}
            aria-label={`Stop sharing port ${share.port} on ${machine}`}
            // The error shows on the row; nothing else to do with the rejection.
            onClick={() => void stop.mutate({ hostId, port: share.port }).catch(() => {})}
          >
            Stop
          </Button>
        ) : undefined
      }
      error={stop.error?.message}
    />
  );
}
