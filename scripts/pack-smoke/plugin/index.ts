import { definePlugin, type FoundryPlugin, type SinkEvent } from "@atypica/foundry";

const events: SinkEvent[] = [];

export const plugin: FoundryPlugin = definePlugin({
  id: "atypica.pack-smoke",
  apiVersion: 1,
  sinks: [
    {
      id: "sink",
      onEvent(event) {
        events.push(event);
      },
    },
  ],
});
