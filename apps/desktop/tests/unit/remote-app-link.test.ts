import { expect, it } from "vitest";

import { buildRemoteAppUrl } from "../../src/pages/settings/model/remote-app-link";

it("按 locale 拼 /app 深链并带 device + claim", () => {
  expect(
    buildRemoteAppUrl("https://agentup.me", "en", {
      deviceId: "dev1",
      claim: "tok",
    }),
  ).toBe("https://agentup.me/app?device=dev1&claim=tok");
  expect(
    buildRemoteAppUrl("https://agentup.me/", "zh", {
      deviceId: "dev1",
      claim: "tok",
    }),
  ).toBe("https://agentup.me/zh/app?device=dev1&claim=tok");
});
