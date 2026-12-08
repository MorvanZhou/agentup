import { expect, it } from "vitest";

import {
  browserScopeOf,
  isGroupPrivateBrowserScope,
  sharedBrowserScopeOf,
} from "../src/session/mcp/browser-scope.js";

it("群聊默认 groupId:agentId（成员独立）；单聊 agentId", () => {
  expect(browserScopeOf({ groupId: "room-1", agentId: "weather" })).toBe("room-1:weather");
  expect(browserScopeOf({ agentId: "weather" })).toBe("weather");
  expect(browserScopeOf({ groupId: "  ", agentId: "  weather  " })).toBe("weather");
  expect(browserScopeOf({ groupId: "room-1" })).toBe("room-1");
  expect(browserScopeOf({})).toBe("");
});

it("share 键去掉成员后缀；private 形态可识别", () => {
  expect(sharedBrowserScopeOf("room-1:weather")).toBe("room-1");
  expect(sharedBrowserScopeOf("room-1")).toBe("room-1");
  expect(sharedBrowserScopeOf("weather")).toBe("weather");
  expect(isGroupPrivateBrowserScope("room-1:weather")).toBe(true);
  expect(isGroupPrivateBrowserScope("room-1")).toBe(false);
  expect(isGroupPrivateBrowserScope("weather")).toBe(false);
});
