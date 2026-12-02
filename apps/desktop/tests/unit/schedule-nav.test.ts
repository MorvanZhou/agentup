import { expect, it } from "vitest";

import {
  conversationReturnRoute,
  isScheduleFromConversation,
  withScheduleFromConversation,
} from "../../src/pages/schedules/model/schedule-nav.js";

it("marks and detects navigation that should return to conversation", () => {
  expect(isScheduleFromConversation({ from: "conversation" })).toBe(true);
  expect(isScheduleFromConversation({})).toBe(false);
  expect(withScheduleFromConversation({ agentId: "a1" })).toEqual({
    agentId: "a1",
    from: "conversation",
  });
  expect(conversationReturnRoute()).toEqual({ name: "conversation" });
});
