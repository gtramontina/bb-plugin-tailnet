// Tailnet's Settings section: what Tailscale Serve shares on every machine,
// with a Stop button on the shares Tailnet made. The rows are the ones
// `bb tailnet shares` prints; Stop runs the same code as `bb tailnet unexpose`.
import {
  UrlLink,
  definePluginApp,
  experimental_useRpcMutation,
  experimental_useRpcQuery,
  useBbNavigate,
} from "@get-bb/plugin-sdk/app";
import { Button } from "./components/ui/button.js";
import { SettingsList, SettingsListItem, SettingsListMessage } from "./components/ui/settings-section.js";
import { rpcContract, type MachineShares } from "./contract.js";

const LINK = "underline decoration-border underline-offset-2 hover:decoration-current";

function SharesSection() {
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
        <SettingsListItem key={hostId} title={machine} description={problem ?? "Tailscale is ready"}>
          {problem === null && shares.length > 0
            ? shares.map((share) => <ShareRow key={share.port} hostId={hostId} machine={machine} share={share} />)
            : undefined}
        </SettingsListItem>
      ))}
    </SettingsList>
  );
}

function ShareRow({
  hostId,
  machine,
  share,
}: {
  hostId: string;
  machine: string;
  share: MachineShares["shares"][number];
}) {
  const navigate = useBbNavigate();
  const stop = experimental_useRpcMutation({ contract: rpcContract, method: "stop" });
  const ours = share.owner === "tailnet";
  return (
    <SettingsListItem
      title={
        <UrlLink href={share.url} target="_blank" className={LINK}>
          {share.url}
        </UrlLink>
      }
      meta={[`port ${share.port}`]}
      badge={share.owner === "bb" ? "bb" : share.owner === "outside" ? "added outside bb" : undefined}
      description={
        !ours ? undefined : share.threadId === null ? (
          "shared outside a thread"
        ) : (
          <UrlLink href={navigate.experimental_threadHref(share.threadId)} className={LINK}>
            {share.threadTitle ?? "Untitled thread"}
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

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "shares",
    title: "Shared ports",
    description: "What Tailscale Serve shares on each machine. Tailnet only stops the shares it made.",
    component: SharesSection,
  });
});
