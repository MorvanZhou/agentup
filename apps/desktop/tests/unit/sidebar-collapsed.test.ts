import { expect, it } from "vitest";

import {
  SIDEBAR_RAIL_WIDTH,
  loadSidebarCollapsed,
  rememberSidebarCollapsed,
} from "../../src/pages/conversation/model/layout/pane-width.js";

it("persists sidebar collapsed flag and keeps a compact rail width", () => {
  expect(SIDEBAR_RAIL_WIDTH).toBeGreaterThanOrEqual(56);
  expect(SIDEBAR_RAIL_WIDTH).toBeLessThanOrEqual(80);

  rememberSidebarCollapsed(true);
  expect(loadSidebarCollapsed()).toBe(true);
  rememberSidebarCollapsed(false);
  expect(loadSidebarCollapsed()).toBe(false);
});
