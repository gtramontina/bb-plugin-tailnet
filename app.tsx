// Tailnet's frontend: one Settings section, loaded when it first renders so
// bb's startup doesn't pay for it.
import { definePluginApp, experimental_lazy } from "@get-bb/plugin-sdk/app";

const SharesSection = experimental_lazy(() =>
  import("./shares-section.js").then((module) => ({ default: module.SharesSection })),
);

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "shares",
    title: "Shared ports",
    description: "What Tailscale Serve shares on each machine. Tailnet only stops the shares it made.",
    component: SharesSection,
  });
});
