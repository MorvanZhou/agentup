/** @vitest-environment happy-dom */
import { createApp, h, nextTick, ref, type App, type Ref } from "vue";
import { afterEach, expect, it, vi } from "vitest";

import AppTimeSelect from "../../src/shared/components/AppTimeSelect.vue";
import {
  formatTimeValue,
  parseTimeValue,
  scrollSelectedTimeOption,
} from "../../src/shared/model/ui/time-value";

type Harness = {
  host: HTMLElement;
  model: Ref<string>;
  app: App;
};

let harness: Harness | null = null;

function mountTimeSelect(opts?: { modelValue?: string; disabled?: boolean }): Harness {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const model = ref(opts?.modelValue ?? "09:30");
  const app = createApp({
    setup() {
      return () =>
        h(AppTimeSelect, {
          modelValue: model.value,
          label: "触发时间",
          hourLabel: "时",
          minuteLabel: "分",
          hideLabel: true,
          disabled: opts?.disabled,
          "onUpdate:modelValue": (value: string) => {
            model.value = value;
          },
        });
    },
  });
  app.mount(host);
  harness = { host, model, app };
  return harness;
}

afterEach(() => {
  harness?.app.unmount();
  harness?.host.remove();
  harness = null;
  document.body.replaceChildren();
});

it("parses and formats HH:mm with clamps", () => {
  expect(parseTimeValue("8:5")).toEqual({ hour: 8, minute: 5 });
  expect(parseTimeValue("25:99")).toEqual({ hour: 23, minute: 59 });
  expect(parseTimeValue("bad")).toEqual({ hour: 9, minute: 0 });
  expect(formatTimeValue(7, 3)).toBe("07:03");
});

it("scrolls only the list scrollTop without scrollIntoView", () => {
  const list = {
    scrollTop: 10,
    getBoundingClientRect: () => ({ top: 100, height: 200 }),
    querySelector: () => ({
      getBoundingClientRect: () => ({ top: 250, height: 32 }),
    }),
  };
  // 选中项中心 266，列表中心 200 → delta 66 → scrollTop 76
  expect(scrollSelectedTimeOption(list)).toBe(76);
  expect(list.scrollTop).toBe(76);
});

it("opens dual hour/minute columns and updates modelValue without scrollIntoView", async () => {
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(() => {});
  const { host, model } = mountTimeSelect({ modelValue: "09:30" });
  const trigger = host.querySelector<HTMLButtonElement>("[data-testid='app-time-select-trigger']");
  expect(trigger).not.toBeNull();
  expect(trigger!.textContent).toContain("09:30");

  trigger!.click();
  await nextTick();
  // 菜单 Teleport 到 body，避开 overflow 父级裁切
  const menu = document.querySelector("[data-testid='app-time-select-menu']");
  expect(menu).not.toBeNull();
  expect(host.contains(menu)).toBe(false);
  expect(menu!.parentElement).toBe(document.body);
  expect(scrollIntoView).not.toHaveBeenCalled();

  const hourBtn = Array.from(menu!.querySelectorAll('button[role="option"]')).find(
    (btn) => btn.textContent?.trim() === "14" && btn.closest("ul")?.getAttribute("aria-label") === "时",
  );
  expect(hourBtn).toBeTruthy();
  hourBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await nextTick();
  expect(model.value).toBe("14:30");

  const minuteBtn = Array.from(menu!.querySelectorAll('button[role="option"]')).find(
    (btn) => btn.textContent?.trim() === "05" && btn.closest("ul")?.getAttribute("aria-label") === "分",
  );
  expect(minuteBtn).toBeTruthy();
  minuteBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await nextTick();
  expect(model.value).toBe("14:05");
  expect(scrollIntoView).not.toHaveBeenCalled();
  scrollIntoView.mockRestore();
});

it("teleports open menu outside an overflow clipping ancestor", async () => {
  const clip = document.createElement("div");
  clip.style.overflow = "hidden";
  clip.style.height = "24px";
  document.body.appendChild(clip);

  const model = ref("09:00");
  const app = createApp({
    setup() {
      return () =>
        h(AppTimeSelect, {
          modelValue: model.value,
          label: "触发时间",
          hourLabel: "时",
          minuteLabel: "分",
          hideLabel: true,
          "onUpdate:modelValue": (value: string) => {
            model.value = value;
          },
        });
    },
  });
  const host = document.createElement("div");
  clip.appendChild(host);
  app.mount(host);
  harness = { host, model, app };

  host.querySelector<HTMLButtonElement>("[data-testid='app-time-select-trigger']")!.click();
  await nextTick();
  const menu = document.querySelector("[data-testid='app-time-select-menu']");
  expect(menu).not.toBeNull();
  expect(clip.contains(menu)).toBe(false);
  expect(document.body.contains(menu)).toBe(true);
});

it("disabled trigger exposes not-allowed cursor and muted surface classes", () => {
  const { host } = mountTimeSelect({ disabled: true });
  const trigger = host.querySelector<HTMLButtonElement>("[data-testid='app-time-select-trigger']")!;
  expect(trigger.disabled).toBe(true);
  expect(trigger.className).toContain("disabled:cursor-not-allowed");
  expect(trigger.className).toContain("disabled:bg-muted");
});
