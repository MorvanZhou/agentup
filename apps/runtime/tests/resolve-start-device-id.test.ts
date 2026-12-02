import { expect, it } from "vitest";

import { resolveStartDeviceId } from "../src/local/user/resolve-start-device-id.js";

it("prefers request body device_id over persisted", () => {
  expect(
    resolveStartDeviceId({ requested: "dev-new", persisted: "dev-old" }),
  ).toBe("dev-new");
});

it("falls back to persisted remote.json device_id when body omits it", () => {
  expect(resolveStartDeviceId({ requested: "", persisted: "dev-keep" })).toBe("dev-keep");
  expect(resolveStartDeviceId({ requested: null, persisted: "dev-keep" })).toBe("dev-keep");
  expect(resolveStartDeviceId({ persisted: "dev-keep" })).toBe("dev-keep");
});

it("returns undefined only when neither side has an id", () => {
  expect(resolveStartDeviceId({})).toBeUndefined();
  expect(resolveStartDeviceId({ requested: "  ", persisted: "" })).toBeUndefined();
});
