import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import {
  LOTUS_QUASAR_SAFE_Z_INDEX,
  LotusAddressPill,
  LotusDialog,
  LotusPaymentQr,
  LotusRpnKeypad,
  LotusSyncPinEntry,
  createLotusOverlayZIndexVars,
  detectLotusAddressKind,
  formatLotusRpnTape,
  normalizePinDigits,
} from "../src/lotus";

describe("@lotus/ui wallet helpers", () => {
  it("normalizes PIN digits and clamps to requested length", () => {
    expect(normalizePinDigits("123-456")).toBe("123456");
    expect(normalizePinDigits("ab 9 8 7 6 5 4 3 2", 6)).toBe("987654");
    expect(normalizePinDigits("12", 4)).toBe("12");
  });

  it("detects Lotus addresses vs payment codes", () => {
    expect(detectLotusAddressKind("xpi1q8z7x6c5v4b3n2m1k9j8h7g6f5d4s3a2p0o9i8u")).toBe("address");
    expect(
      detectLotusAddressKind(
        "PM8TJTLJbPRGxSbc8EJi42Wrr6QbNSaSSvj5Y3E4pbCYiTHUskHg13935Ubb7q8tx9GVbh2UuRnBc3WSyJHhUrw8KhprKnn9eDznYGieTzFcwQRya4GA",
      ),
    ).toBe("payment-code");
    expect(detectLotusAddressKind("paycode:PM8Texample")).toBe("payment-code");
  });

  it("formats RPN calculator tape consistently", () => {
    expect(formatLotusRpnTape({ tape: [], entry: "12" })).toBe("");
    expect(formatLotusRpnTape({ tape: ["10"], entry: "5" })).toBe("10 5");
    expect(formatLotusRpnTape({ tape: ["10", "5", "+"], entry: "15", liftOnDigit: true })).toBe(
      "10 5 +",
    );
  });

  it("generates host-safe overlay z-index CSS vars above 6000", () => {
    expect(LOTUS_QUASAR_SAFE_Z_INDEX).toBeGreaterThan(6000);
    const vars = createLotusOverlayZIndexVars();
    expect(Number(vars["--lotus-z-dropdown"])).toBeGreaterThan(6000);
    expect(Number(vars["--lotus-z-modal"])).toBeGreaterThan(6000);
    expect(Number(vars["--lotus-z-toast"])).toBeGreaterThan(Number(vars["--lotus-z-modal"]));
    expect(Number(vars["--lotus-z-tooltip"])).toBeGreaterThan(Number(vars["--lotus-z-toast"]));
  });
});

describe("@lotus/ui wallet primitives", () => {
  it("LotusSyncPinEntry handles typing, paste, backspace, ARIA labels, and error state", async () => {
    const wrapper = mount(LotusSyncPinEntry, {
      props: { modelValue: "", label: "Device pairing PIN" },
      attachTo: document.body,
    });

    const inputs = wrapper.findAll("input.lotus-pin__slot");
    expect(inputs).toHaveLength(6);
    expect(inputs[0].attributes("aria-label")).toBe("Device pairing PIN, digit 1 of 6");

    // Simulate paste of formatted 6-digit PIN
    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: { getData: () => "482 915" },
    });
    inputs[0].element.dispatchEvent(pasteEvent);
    await nextTick();

    expect(wrapper.emitted("update:modelValue")?.[0]).toEqual(["482915"]);
    expect(wrapper.emitted("complete")?.[0]).toEqual(["482915"]);

    await wrapper.setProps({ modelValue: "482915" });
    await inputs[5].trigger("keydown", { key: "Backspace" });
    expect(wrapper.emitted("update:modelValue")?.at(-1)).toEqual(["48291"]);

    await wrapper.setProps({ error: "Invalid PIN" });
    await nextTick();
    expect(wrapper.find('[role="alert"]').text()).toBe("Invalid PIN");
    expect(wrapper.classes()).toContain("lotus-pin--error");
    wrapper.unmount();
  });

  it("LotusAddressPill renders type badge, truncates/expands, and copies", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const addr = "xpi1q8z7x6c5v4b3n2m1k9j8h7g6f5d4s3a2p0o9i8u";
    const wrapper = mount(LotusAddressPill, {
      props: { value: addr },
    });

    expect(wrapper.find(".lotus-address-pill__badge").text()).toBe("Address");
    expect(wrapper.find(".lotus-address-pill__code").text()).toContain("…");

    const expandBtn = wrapper.find(".lotus-address-pill__expand");
    expect(expandBtn.attributes("aria-expanded")).toBe("false");
    await expandBtn.trigger("click");
    expect(expandBtn.attributes("aria-expanded")).toBe("true");
    expect(wrapper.find(".lotus-address-pill__code").text()).toBe(addr);

    const copyBtn = wrapper.find(".lotus-address-pill__copy");
    await copyBtn.trigger("click");
    expect(writeText).toHaveBeenCalledWith(addr);
    expect(wrapper.emitted("copied")?.[0]).toEqual([addr]);
    expect(copyBtn.text()).toBe("Copied ✓");

    const paycode =
      "PM8TJTLJbPRGxSbc8EJi42Wrr6QbNSaSSvj5Y3E4pbCYiTHUskHg13935Ubb7q8tx9GVbh2UuRnBc3WSyJHhUrw8KhprKnn9eDznYGieTzFcwQRya4GA";
    const paycodeWrapper = mount(LotusAddressPill, {
      props: { value: paycode },
    });
    expect(paycodeWrapper.find(".lotus-address-pill__badge").text()).toBe("Payment code");
  });

  it("LotusPaymentQr renders contrast frame, caption, image/slot, and copy action", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const wrapper = mount(LotusPaymentQr, {
      props: {
        src: "data:image/png;base64,iVBORw0KGgo=",
        title: "Receive XPI",
        amount: "25 XPI",
        caption: "Scan with Vase or any Lotus wallet.",
        copyValue: "lotus:xpi1example?amount=25",
      },
    });

    expect(wrapper.find(".lotus-payment-qr__title").text()).toBe("Receive XPI");
    expect(wrapper.find(".lotus-payment-qr__amount").text()).toBe("25 XPI");
    expect(wrapper.find(".lotus-payment-qr__caption").text()).toBe("Scan with Vase or any Lotus wallet.");
    expect(wrapper.find("img.lotus-payment-qr__img").attributes("src")).toBe(
      "data:image/png;base64,iVBORw0KGgo=",
    );

    await wrapper.find(".lotus-payment-qr__copy").trigger("click");
    expect(writeText).toHaveBeenCalledWith("lotus:xpi1example?amount=25");
    expect(wrapper.emitted("copied")?.[0]).toEqual(["lotus:xpi1example?amount=25"]);
  });

  it("LotusRpnKeypad renders expression tape and emits calculator events", async () => {
    const wrapper = mount(LotusRpnKeypad, {
      props: {
        state: { stack: [10_000_000n], entry: "5", tape: ["10"] },
        canMax: true,
      },
    });

    expect(wrapper.find(".lotus-rpn__tape-text").text()).toBe("10 5");

    await wrapper.findAll("button.lotus-rpn__key").find((b) => b.text() === "7")!.trigger("click");
    expect(wrapper.emitted("digit")?.[0]).toEqual(["7"]);

    await wrapper.find('button[aria-label="Add"]').trigger("click");
    expect(wrapper.emitted("operator")?.[0]).toEqual(["+"]);

    await wrapper.find(".lotus-rpn__enter-btn").trigger("click");
    expect(wrapper.emitted("enter")).toHaveLength(1);

    await wrapper.find('button[aria-label="Swap X and Y"]').trigger("click");
    expect(wrapper.emitted("swap")).toHaveLength(1);

    await wrapper.find('button[aria-label="Backspace"]').trigger("click");
    expect(wrapper.emitted("backspace")).toHaveLength(1);

    await wrapper.find(".lotus-rpn__max-btn").trigger("click");
    expect(wrapper.emitted("max")).toHaveLength(1);

    await wrapper.setProps({ error: "Cannot divide by zero." });
    expect(wrapper.find('[role="alert"]').text()).toBe("Cannot divide by zero.");
  });

  it("LotusDialog accepts configurable zIndex above 6000 for Quasar hosting", async () => {
    const wrapper = mount(LotusDialog, {
      props: {
        open: true,
        title: "Pair device",
        description: "Scan the QR code on your other device.",
        zIndex: LOTUS_QUASAR_SAFE_Z_INDEX,
      },
      slots: { default: "Scan QR" },
      attachTo: document.body,
    });
    await nextTick();
    const overlay = document.body.querySelector(".lotus-dialog__overlay") as HTMLElement | null;
    const content = document.body.querySelector(".lotus-dialog__content") as HTMLElement | null;
    expect(overlay?.style.zIndex).toBe(String(LOTUS_QUASAR_SAFE_Z_INDEX));
    expect(content?.style.zIndex).toBe(String(LOTUS_QUASAR_SAFE_Z_INDEX + 1));
    wrapper.unmount();
  });
});
