import { nextTick } from "vue";
import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import {
  LotusAccordion,
  LotusAddress,
  LotusAmount,
  LotusBadge,
  LotusButton,
  LotusCard,
  LotusCopyField,
  LotusDialog,
  LotusEmptyState,
  LotusFooter,
  LotusHeader,
  LotusSelect,
  LotusSwitch,
  LotusTable,
  LotusTabs,
  LotusTestnetBanner,
  LotusToast,
  LotusTooltip,
} from "../src/lotus";

describe("@lotus/ui components", () => {
  it("renders LotusHeader with 3 zones and grouped navigation", () => {
    const wrapper = mount(LotusHeader, {
      props: {
        brand: "Harold",
        navGroups: [
          {
            label: "Halls",
            items: [
              { label: "Fame", href: "/fame" },
              { label: "Shame", href: "/shame" },
              { label: "Generous", href: "/givers" },
            ],
          },
          { label: "About", href: "/about" },
        ],
      },
      slots: {
        actions: '<a href="/login">Sign In</a>',
      },
    });

    expect(wrapper.find(".lotus-header__brand").text()).toContain("Harold");
    expect(wrapper.text()).toContain("Halls");
    expect(wrapper.text()).toContain("About");
    expect(wrapper.text()).toContain("Sign In");
    expect(wrapper.find(".lotus-header__menu-btn").exists()).toBe(true);

    const noNavHeader = mount(LotusHeader, {
      props: { brand: "Lotus Topup" },
      slots: { actions: "<span>Lotus XPI</span>" },
    });
    expect(noNavHeader.classes()).toContain("lotus-header--no-nav");
    expect(noNavHeader.find(".lotus-header__menu-btn").exists()).toBe(false);
    expect(noNavHeader.text()).toContain("Lotus XPI");
  });

  it("closes LotusHeader mobile drawer and clears body scroll lock when resizing to desktop (>= 1181px)", async () => {
    const originalMatchMedia = window.matchMedia;
    let changeHandler: ((ev: MediaQueryListEvent) => void) | null = null;

    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, cb: (ev: MediaQueryListEvent) => void) => {
        changeHandler = cb;
      },
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const wrapper = mount(LotusHeader, {
        attachTo: document.body,
        props: {
          brand: "Lotus",
          navGroups: [{ label: "Learn", href: "/learn" }],
        },
      });

      await wrapper.find(".lotus-header__menu-btn").trigger("click");
      await nextTick();
      const openedDrawer = document.body.querySelector(".lotus-mobile-drawer__content");
      expect(openedDrawer).not.toBeNull();
      expect(openedDrawer?.getAttribute("data-state")).toBe("open");
      document.body.style.overflow = "hidden";

      expect(changeHandler).not.toBeNull();
      changeHandler!({ matches: true, media: "(min-width: 1181px)" } as MediaQueryListEvent);
      await nextTick();
      await nextTick();

      const closedDrawer = document.body.querySelector(".lotus-mobile-drawer__content");
      expect(closedDrawer === null || closedDrawer.getAttribute("data-state") === "closed").toBe(
        true,
      );
      expect(wrapper.find(".lotus-header__menu-btn").attributes("data-state")).toBe("closed");
      expect(document.body.style.overflow).toBe("");
      wrapper.unmount();
    } finally {
      window.matchMedia = originalMatchMedia;
      document.body.style.overflow = "";
    }
  });

  it("renders LotusFooter with columns and copyright", () => {
    const wrapper = mount(LotusFooter, {
      props: {
        brand: "Lotus",
        tagline: "Peer-to-peer Proof-of-Work money.",
        columns: [
          {
            title: "Protocol",
            links: [{ label: "Specs", href: "/developers/specs" }],
          },
        ],
        copyright: "© Lotus",
      },
    });

    expect(wrapper.text()).toContain("Lotus");
    expect(wrapper.text()).toContain("Specs");
    expect(wrapper.text()).toContain("© Lotus");
  });

  it("renders LotusButton as button or link with loading state", () => {
    const btn = mount(LotusButton, {
      props: { variant: "primary", loading: true },
      slots: { default: "Submit" },
    });
    expect(btn.element.tagName).toBe("BUTTON");
    expect(btn.attributes("aria-busy")).toBe("true");
    expect(btn.attributes("disabled")).toBeDefined();

    const link = mount(LotusButton, {
      props: { href: "/wallet", variant: "outline" },
      slots: { default: "Open Wallet" },
    });
    expect(link.element.tagName).toBe("A");
    expect(link.attributes("href")).toBe("/wallet");
  });

  it("renders LotusBadge, LotusCard, LotusEmptyState, and LotusTable", () => {
    const badge = mount(LotusBadge, {
      props: { variant: "success", dot: true },
      slots: { default: "Finalized" },
    });
    expect(badge.text()).toBe("Finalized");
    expect(badge.find(".lotus-badge__dot").exists()).toBe(true);

    const card = mount(LotusCard, {
      slots: { header: "Header", default: "Body", footer: "Footer" },
    });
    expect(card.text()).toContain("Header");
    expect(card.text()).toContain("Body");
    expect(card.text()).toContain("Footer");

    const empty = mount(LotusEmptyState, {
      props: { title: "No transactions", description: "Receive XPI to begin." },
    });
    expect(empty.text()).toContain("No transactions");

    const table = mount(LotusTable, {
      props: {
        columns: [
          { key: "name", label: "Name" },
          { key: "amount", label: "Amount", numeric: true },
        ],
        rows: [{ name: "Block Reward", amount: "260 XPI" }],
      },
    });
    expect(table.text()).toContain("Block Reward");
    expect(table.find(".lotus-tabular").exists()).toBe(true);
  });

  it("switches tabs in LotusTabs (Reka Tabs)", async () => {
    const wrapper = mount(LotusTabs, {
      props: {
        items: [
          { value: "overview", label: "Overview" },
          { value: "settings", label: "Settings" },
        ],
        defaultValue: "overview",
      },
      slots: {
        "tab-overview": "<p>Overview content</p>",
        "tab-settings": "<p>Settings content</p>",
      },
    });

    expect(wrapper.text()).toContain("Overview content");
    const triggers = wrapper.findAll('[role="tab"]');
    expect(triggers).toHaveLength(2);
    expect(triggers[0].attributes("data-state")).toBe("active");
  });

  it("keeps the hidden tabs of LotusTabs in the page with keepMounted", () => {
    const wrapper = mount(LotusTabs, {
      props: {
        items: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
        keepMounted: true,
      },
      slots: { "tab-a": "<p>Content A</p>", "tab-b": "<p>Content B</p>" },
    });
    const panels = wrapper.findAll('[role="tabpanel"]');
    expect(panels[1]!.text()).toBe("Content B");
    expect(panels.map((panel) => panel.attributes("hidden") !== undefined)).toEqual([false, true]);
  });

  it("toggles LotusAccordion (Reka Accordion) with chevron", async () => {
    const wrapper = mount(LotusAccordion, {
      props: {
        items: [
          { value: "q1", title: "What is Lotus?", content: "Peer-to-peer PoW money." },
        ],
      },
    });

    const trigger = wrapper.find(".lotus-accordion__trigger");
    expect(trigger.attributes("data-state")).toBe("closed");
    expect(wrapper.find(".lotus-accordion__chevron").exists()).toBe(true);

    await trigger.trigger("click");
    expect(trigger.attributes("data-state")).toBe("open");
    expect(wrapper.text()).toContain("Peer-to-peer PoW money.");
  });

  it("toggles LotusSwitch (Reka Switch)", async () => {
    const wrapper = mount(LotusSwitch, {
      props: {
        modelValue: false,
        label: "Enable notifications",
      },
    });

    const sw = wrapper.find('[role="switch"]');
    expect(sw.attributes("data-state")).toBe("unchecked");
    await sw.trigger("click");
    expect(wrapper.emitted("update:modelValue")?.[0]).toEqual([true]);
  });

  it("renders LotusSelect, LotusDialog, LotusTooltip, and LotusToast (Reka primitives)", async () => {
    const sel = mount(LotusSelect, {
      props: {
        options: [
          { value: "mainnet", label: "Mainnet" },
          { value: "testnet", label: "Testnet" },
        ],
        placeholder: "Choose network",
      },
    });
    expect(sel.find(".lotus-select__trigger").text()).toContain("Choose network");

    const dialog = mount(LotusDialog, {
      props: { title: "Confirm Send", description: "Review XPI amount." },
      slots: { trigger: "<button>Open</button>", default: "Body" },
    });
    expect(dialog.text()).toContain("Open");

    const tooltip = mount(LotusTooltip, {
      props: { content: "1 XPI = 1,000,000 atoms" },
      slots: { default: "<button>Info</button>" },
    });
    expect(tooltip.text()).toContain("Info");

    const toast = mount(LotusToast, {
      props: { open: true, title: "Saved", description: "Settings updated.", variant: "success" },
      attachTo: document.body,
    });
    await nextTick();
    expect(document.body.textContent).toContain("Saved");
    toast.unmount();
  });

  it("copies value in LotusCopyField", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const wrapper = mount(LotusCopyField, {
      props: { value: "xpi1exampleaddress1234567890", label: "Deposit Address" },
    });

    await wrapper.find(".lotus-copy-field__btn").trigger("click");
    expect(writeText).toHaveBeenCalledWith("xpi1exampleaddress1234567890");
    expect(wrapper.emitted("copied")?.[0]).toEqual(["xpi1exampleaddress1234567890"]);
  });

  it("renders LotusAmount, LotusAddress, and LotusTestnetBanner", () => {
    const amount = mount(LotusAmount, {
      props: { atoms: 2_500_000n },
    });
    expect(amount.text()).toContain("2.5");
    expect(amount.text()).toContain("XPI");
    expect(amount.text()).not.toContain("2500000");

    const addrStr = "xpi1q8z7x6c5v4b3n2m1k9j8h7g6f5d4s3a2p0o9i8u";
    const address = mount(LotusAddress, {
      props: { address: addrStr, amountXpi: 10 },
    });
    const link = address.find("a.lotus-address__link");
    expect(link.attributes("href")).toBe(`lotus:${addrStr}?amount=10`);
    expect(link.text()).toContain("…");

    const banner = mount(LotusTestnetBanner, {
      props: { locale: "es" },
    });
    expect(banner.text()).toContain("Modo Testnet");
    expect(banner.text()).toContain("XPI");
  });
});
