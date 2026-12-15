import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  UiDrawer,
  UiPasswordStrength,
  estimatePasswordEntropyBits,
  evaluatePasswordStrength,
} from "../src/index";
import {
  LotusAmountInput,
  formatAmountDisplay,
  sanitizeAmountInput,
  xpiStringToAtoms,
} from "../src/lotus";

describe("UiPasswordStrength", () => {
  it("scores tiers, shows ~N bits, and renders 4 segments", async () => {
    const wrapper = mount(UiPasswordStrength, { props: { password: "" } });
    expect(wrapper.findAll("[data-ui-password-strength-bar]")).toHaveLength(4);
    expect(wrapper.attributes("data-tier")).toBe("empty");
    expect(wrapper.find("[data-ui-password-strength-bits]").exists()).toBe(false);

    await wrapper.setProps({ password: "abc" });
    expect(wrapper.attributes("data-tier")).toBe("short");
    expect(wrapper.text()).toContain("3/12");

    await wrapper.setProps({ password: "aaaaaaaaaaaaaaaa" });
    expect(wrapper.attributes("data-tier")).toBe("weak");

    await wrapper.setProps({ password: "T7#kq9!Lm2$vXe8@Rz4" });
    expect(wrapper.attributes("data-tier")).toBe("strong");
    expect(wrapper.findAll(".ui-password-strength__bar--filled")).toHaveLength(4);
    expect(wrapper.find("[data-ui-password-strength-bits]").text()).toMatch(/^(~\d+|128\+) bits$/);
  });

  it("rates common passwords weak regardless of length and honors a custom estimator", async () => {
    expect(estimatePasswordEntropyBits("password")).toBeLessThanOrEqual(10);
    expect(evaluatePasswordStrength("password123456", 12).tier).toBe("weak");
    const wrapper = mount(UiPasswordStrength, {
      props: { password: "whatever-long-enough", estimator: () => 100 },
    });
    expect(wrapper.attributes("data-tier")).toBe("strong");
    expect(wrapper.attributes("data-bits")).toBe("100");
  });

  it("renders the confirm-password match badge only when confirmPassword is non-empty", async () => {
    const wrapper = mount(UiPasswordStrength, { props: { password: "correct horse battery" } });
    expect(wrapper.find("[data-ui-password-match]").exists()).toBe(false);
    await wrapper.setProps({ confirmPassword: "" });
    expect(wrapper.find("[data-ui-password-match]").exists()).toBe(false);
    await wrapper.setProps({ confirmPassword: "correct" });
    expect(wrapper.find("[data-ui-password-match]").attributes("data-match")).toBe("false");
    await wrapper.setProps({ confirmPassword: "correct horse battery" });
    expect(wrapper.find("[data-ui-password-match]").attributes("data-match")).toBe("true");
  });

  it("uses only --ui-* tokens (no hardcoded hex) in its component and CSS", () => {
    const vue = readFileSync(resolve(__dirname, "../app/components/ui/UiPasswordStrength.vue"), "utf8");
    expect(vue).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    const css = readFileSync(resolve(__dirname, "../primitives.css"), "utf8");
    const start = css.indexOf(".ui-password-strength {");
    const section = css.slice(start, css.indexOf(".ui-page-container {"));
    expect(section).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(section).not.toMatch(/--lotus-/);
  });
});

describe("UiDrawer additive flush / teleport / header behavior", () => {
  it("keeps the legacy markup (no role, no header) when no additive props are passed", () => {
    const wrapper = mount(UiDrawer, {
      props: { modelValue: true, side: "left" },
      slots: { default: () => "Nav" },
    });
    const aside = wrapper.find("aside");
    expect(aside.classes()).not.toContain("ui-drawer--flush");
    expect(aside.attributes("role")).toBeUndefined();
    expect(wrapper.find("[data-ui-drawer-header]").exists()).toBe(false);
    expect(wrapper.find("[data-ui-drawer-body]").exists()).toBe(false);
    expect(wrapper.text()).toBe("Nav");
  });

  it("renders a flush-right modal sheet teleported to body with Escape, backdrop, and close button", async () => {
    const open = ref(true);
    let closed = 0;
    const Host = defineComponent({
      setup() {
        return () =>
          h(
            UiDrawer,
            {
              open: open.value,
              side: "right",
              flush: true,
              teleport: true,
              width: 420,
              title: "Settings",
              subtitle: "Wallet",
              titleId: "drawer-title",
              closeLabel: "Close settings",
              onClose: () => {
                closed += 1;
                open.value = false;
              },
            },
            { default: () => "Body", "header-actions": () => h("button", { id: "extra" }, "x") },
          );
      },
    });
    const wrapper = mount(Host, { attachTo: document.body });
    await nextTick();

    const aside = document.body.querySelector("aside.ui-drawer") as HTMLElement;
    expect(aside).toBeTruthy();
    expect(wrapper.element.contains(aside)).toBe(false); // teleported out of the host
    expect(aside.classList.contains("ui-drawer--flush")).toBe(true);
    expect(aside.classList.contains("ui-drawer--right")).toBe(true);
    expect(aside.classList.contains("ui-drawer--overlay")).toBe(true);
    expect(aside.getAttribute("role")).toBe("dialog");
    expect(aside.getAttribute("aria-modal")).toBe("true");
    expect(aside.getAttribute("aria-labelledby")).toBe("drawer-title");
    expect(aside.style.width).toBe("420px");
    expect(document.body.querySelector("#extra")).toBeTruthy();
    expect(document.body.querySelector("[data-ui-drawer-close]")!.getAttribute("aria-label")).toBe(
      "Close settings",
    );

    // Escape closes
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(closed).toBe(1);
    expect(open.value).toBe(false);

    // Backdrop click closes
    open.value = true;
    await nextTick();
    (document.body.querySelector("[data-ui-drawer-backdrop]") as HTMLElement).click();
    await nextTick();
    expect(closed).toBe(2);

    // Close button closes
    open.value = true;
    await nextTick();
    (document.body.querySelector("[data-ui-drawer-close]") as HTMLElement).click();
    await nextTick();
    expect(closed).toBe(3);

    wrapper.unmount();
  });

  it("declares overscroll containment and safe-area padding for the flush sheet", () => {
    const css = readFileSync(resolve(__dirname, "../primitives.css"), "utf8");
    const start = css.indexOf(".ui-drawer--flush {");
    const block = css.slice(start, css.indexOf("}", start));
    expect(block).toContain("overscroll-behavior: contain");
    expect(block).toContain("env(safe-area-inset-bottom");
  });
});

describe("LotusAmountInput", () => {
  it("formats locale grouping and emits canonical values", async () => {
    const wrapper = mount(LotusAmountInput, {
      props: { modelValue: "1234567.5", locale: "en-US" },
    });
    const input = wrapper.find("input");
    expect((input.element as HTMLInputElement).value).toBe("1,234,567.5");

    await input.setValue("12,345.678");
    expect(wrapper.emitted("update:modelValue")!.at(-1)).toEqual(["12345.678"]);
    expect((input.element as HTMLInputElement).value).toBe("12,345.678");
    expect(wrapper.emitted("update:atoms")!.at(-1)).toEqual([12_345_678_000n]);

    await input.setValue("12abc");
    expect(wrapper.emitted("update:modelValue")!.at(-1)).toEqual(["12"]);
    expect((input.element as HTMLInputElement).value).toBe("12");
  });

  it("honours other locales (de-DE) and caps decimals", () => {
    expect(formatAmountDisplay("1234567.5", "de-DE")).toBe("1.234.567,5");
    expect(sanitizeAmountInput("1.234.567,5", { locale: "de-DE" })).toBe("1234567.5");
    expect(sanitizeAmountInput("0.1234567891", { locale: "en-US" })).toBe("0.123456");
    expect(sanitizeAmountInput(".5", { locale: "en-US" })).toBe("0.5");
    expect(sanitizeAmountInput("007", { locale: "en-US" })).toBe("7");
    expect(formatAmountDisplay("12.", "en-US")).toBe("12.");
    expect(xpiStringToAtoms("1.5")).toBe(1_500_000n);
    expect(xpiStringToAtoms("")).toBeNull();
  });

  it("flips the red over-balance state exactly past the balance (huge overflow safe)", async () => {
    const wrapper = mount(LotusAmountInput, {
      props: { modelValue: "10", balanceAtoms: 10_000_000n, unit: "XPI", overBalanceLabel: "Insufficient" },
    });
    expect(wrapper.classes()).not.toContain("lotus-amount-input--over-balance");
    expect(wrapper.find(".lotus-amount-input__unit").text()).toBe("XPI");

    await wrapper.setProps({ modelValue: "10.000001" });
    expect(wrapper.classes()).toContain("lotus-amount-input--over-balance");
    expect(wrapper.find("input").attributes("aria-invalid")).toBe("true");
    expect(wrapper.find("[role=alert]").text()).toBe("Insufficient");
    expect(wrapper.emitted("update:overBalance")!.at(-1)).toEqual([true]);

    await wrapper.setProps({ modelValue: "999999999999999999999" });
    expect(wrapper.classes()).toContain("lotus-amount-input--over-balance");
  });
});
