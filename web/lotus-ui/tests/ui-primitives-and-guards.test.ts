import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { defineComponent, h, nextTick, ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVE_UI_OVERLAY_SELECTOR,
  UI_ICON_REGISTRY,
  UiAccordion,
  UiAvatar,
  UiBadge,
  UiBanner,
  UiButton,
  UiCard,
  UiCardActions,
  UiCardSection,
  UiCheckbox,
  UiChip,
  UiCombobox,
  UiContextMenu,
  UiDialog,
  UiDrawer,
  UiFooter,
  UiForm,
  UiHeader,
  UiIcon,
  UiInnerLoading,
  UiInput,
  UiLayout,
  UiList,
  UiListItem,
  UiMenu,
  UiPage,
  UiPageContainer,
  UiPageSticky,
  UiProgress,
  UiScrollArea,
  UiSelect,
  UiSeparator,
  UiSkeleton,
  UiSlider,
  UiSpinner,
  UiSwitch,
  UiTabs,
  UiToast,
  UiToolbar,
  UiTooltip,
  clearToasts,
  coordinateOverlayEscape,
  isRawSvgPathSpec,
  provideUiLinkComponent,
  provideUiTranslate,
  resolveSvgIcon,
  showToast,
  useClosePopup,
  useToast,
} from "../src/index";

const rootDir = resolve(__dirname, "..");

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = resolve(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => full.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

const mountedWrappers: Array<ReturnType<typeof mount>> = [];

function mountAttached(
  component: Parameters<typeof mount>[0],
  options: Parameters<typeof mount>[1] = {},
) {
  const wrapper = mount(component, { ...options, attachTo: document.body });
  mountedWrappers.push(wrapper);
  return wrapper;
}

afterEach(() => {
  clearToasts();
  while (mountedWrappers.length > 0) {
    mountedWrappers.pop()?.unmount();
  }
});

describe("@givelotus/ui decoupling & zero-leak static guards (C15)", () => {
  it("contains zero vue-router, useTranslate/$t, platform, --q-*, --frank-*, .q-*, or hardcoded #6B0080 leaks across app/, src/, and primitives.css", () => {
    const sourceFiles = [
      ...walkFiles(resolve(rootDir, "app"), [".vue", ".ts"]),
      ...walkFiles(resolve(rootDir, "src"), [".ts"]),
      resolve(rootDir, "primitives.css"),
    ];
    expect(sourceFiles.length).toBeGreaterThanOrEqual(65);

    for (const file of sourceFiles) {
      const content = readFileSync(file, "utf8");
      const rel = file.slice(rootDir.length + 1);
      expect(content, `${rel} must not import vue-router`).not.toMatch(/from\s+['"]vue-router['"]/);
      expect(content, `${rel} must not import useTranslate`).not.toMatch(/useTranslate/);
      expect(content, `${rel} must not reach into $t`).not.toMatch(/\$t\b/);
      expect(content, `${rel} must not import src/utils/platform`).not.toMatch(/utils\/platform/);
      expect(content, `${rel} must not import mobile-viewport-scale`).not.toMatch(/mobile-viewport-scale/);
      expect(content, `${rel} must not leak --q-* CSS variables`).not.toMatch(/--q-/);
      expect(content, `${rel} must not leak --frank-* CSS variables`).not.toMatch(/--frank-/);
      expect(content, `${rel} must not leak .q-* classes`).not.toMatch(/(?:class=["'][^"']*|\.)\bq-[a-z]/);
      expect(content, `${rel} must not hardcode #6B0080`).not.toMatch(/#6b0080/i);
    }
  });

  it("exports all 39 Reka/layout UI primitives and the 195-icon SVG registry", () => {
    const iconNames = Object.keys(UI_ICON_REGISTRY);
    expect(iconNames.length).toBeGreaterThanOrEqual(195);

    for (const name of iconNames) {
      const parsed = resolveSvgIcon(name);
      expect(parsed, `icon "${name}" must parse cleanly`).not.toBeNull();
      expect(parsed!.paths.length).toBeGreaterThan(0);
    }

    expect(isRawSvgPathSpec("M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z")).toBe(true);
    expect(isRawSvgPathSpec("check")).toBe(false);
    expect(ACTIVE_UI_OVERLAY_SELECTOR).toContain("[data-ui-overlay]");
  });
});

describe("@givelotus/ui Seam 1 — injectable router link component", () => {
  const CustomLink = defineComponent({
    name: "CustomLink",
    props: { to: { type: [String, Object], required: true } },
    setup(props, { slots, attrs }) {
      return () =>
        h(
          "a",
          {
            ...attrs,
            "data-custom-link":
              typeof props.to === "string" ? props.to : JSON.stringify(props.to),
          },
          slots.default?.(),
        );
    },
  });

  it("falls back to native <a> when no router is installed, and uses linkComponent prop or provideUiLinkComponent when supplied", () => {
    const fallbackBtn = mount(UiButton, {
      props: { to: "/wallet", label: "Open Wallet" },
    });
    expect(fallbackBtn.element.tagName).toBe("A");
    expect(fallbackBtn.attributes("href")).toBe("/wallet");

    const propBtn = mount(UiButton, {
      props: { to: { name: "settings" }, linkComponent: CustomLink, label: "Settings" },
    });
    expect(propBtn.attributes("data-custom-link")).toBe('{"name":"settings"}');

    const ProviderHost = defineComponent({
      setup() {
        provideUiLinkComponent(CustomLink);
        return () =>
          h("div", [
            h(UiButton, { to: "/send", label: "Send" }),
            h(UiListItem, { to: "/contacts" }, { default: () => "Contacts" }),
          ]);
      },
    });

    const provided = mount(ProviderHost);
    const links = provided.findAll("[data-custom-link]");
    expect(links).toHaveLength(2);
    expect(links[0].attributes("data-custom-link")).toBe("/send");
    expect(links[1].attributes("data-custom-link")).toBe("/contacts");
  });
});

describe("@givelotus/ui Seam 2 — explicit label props & optional provideUiTranslate", () => {
  it("resolves default English labels, injected translator labels, and explicit prop overrides", async () => {
    const defaultChip = mount(UiChip, {
      props: { label: "Tag", removable: true },
    });
    expect(defaultChip.find(".ui-chip__remove").attributes("aria-label")).toBe("Remove");

    const explicitInput = mount(UiInput, {
      props: { modelValue: "hello", clearable: true, clearLabel: "Effacer le champ" },
    });
    expect(explicitInput.find(".ui-input__clear").attributes("aria-label")).toBe(
      "Effacer le champ",
    );

    const TranslatedHost = defineComponent({
      setup() {
        provideUiTranslate((key) => {
          const fr: Record<string, string> = {
            close: "Fermer",
            clear: "Effacer",
            remove: "Supprimer",
          };
          return fr[key] ?? key;
        });
        return () =>
          h("div", [
            h(UiChip, { label: "Jeton", removable: true }),
            h(UiInput, { modelValue: "abc", clearable: true }),
            h(
              UiDialog,
              { open: true, title: "Dialogue", description: "Description" },
              { default: () => "Corps" },
            ),
          ]);
      },
    });

    mountAttached(TranslatedHost);
    await flushPromises();

    expect(document.body.querySelector(".ui-chip__remove")?.getAttribute("aria-label")).toBe(
      "Supprimer",
    );
    expect(document.body.querySelector(".ui-input__clear")?.getAttribute("aria-label")).toBe(
      "Effacer",
    );
    expect(document.body.querySelector(".ui-dialog__close")?.getAttribute("aria-label")).toBe(
      "Fermer",
    );
  });
});

describe("@givelotus/ui Seam 3 — UiDrawer matchMedia / viewportWidth & UiLayoutShell", () => {
  it("switches cleanly between docked and overlay modes via viewportWidth / matchMedia and syncs layout shell vars", async () => {
    const open = ref(true);
    const vpWidth = ref(1280);

    const ShellHost = defineComponent({
      setup() {
        return () =>
          h(UiLayout, null, {
            default: () => [
              h(UiHeader, { bordered: true }, { default: () => h(UiToolbar, null, () => "Top") }),
              h(
                UiDrawer,
                {
                  modelValue: open.value,
                  "onUpdate:modelValue": (v: boolean) => {
                    open.value = v;
                  },
                  width: 260,
                  breakpoint: 1023,
                  viewportWidth: vpWidth.value,
                  bordered: true,
                },
                { default: () => "Nav" },
              ),
              h(
                UiPageContainer,
                null,
                () => h(UiPage, { padding: true }, () => "Main Content"),
              ),
              h(UiFooter, { bordered: true }, () => "Bottom"),
            ],
          });
      },
    });

    const wrapper = mountAttached(ShellHost);
    await nextTick();

    const layoutEl = wrapper.find("[data-ui-layout]").element as HTMLElement;
    expect(layoutEl.style.getPropertyValue("--ui-drawer-left-width")).toBe("260px");
    expect(wrapper.find("[data-ui-drawer]").attributes("data-ui-overlay")).toBeUndefined();

    // Switch below breakpoint -> becomes overlay with [data-ui-overlay="true"] and 0px docked offset
    vpWidth.value = 768;
    await nextTick();
    expect(layoutEl.style.getPropertyValue("--ui-drawer-left-width")).toBe("0px");
    expect(wrapper.find("[data-ui-drawer]").attributes("data-ui-overlay")).toBe("true");
    expect(wrapper.find("[data-ui-drawer-backdrop]").exists()).toBe(true);

    // Escape closes overlay drawer
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await nextTick();
    expect(open.value).toBe(false);
  });
});

describe("@givelotus/ui Seam 4 — overlays, dismissible Dialog, .ui-sr-only, useToast, and form primitives", () => {
  it("renders UiDialog with .ui-sr-only hidden titles, popup-close injection, and dismissible=false guard", async () => {
    const open = ref(true);
    const CloseChild = defineComponent({
      setup() {
        const close = useClosePopup();
        return () =>
          h("button", { type: "button", "data-test": "child-close", onClick: close }, "Done");
      },
    });

    const Host = defineComponent({
      setup() {
        return () =>
          h(
            UiDialog,
            {
              open: open.value,
              title: "Hidden Header Title",
              description: "Hidden Header Description",
              hideHeader: true,
              dismissible: false,
              "onUpdate:open": (val: boolean) => {
                open.value = val;
              },
            },
            { default: () => h(CloseChild) },
          );
      },
    });

    mountAttached(Host);
    await flushPromises();

    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement | null;
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("data-ui-overlay")).toBe("dialog");
    expect(dialog?.getAttribute("data-persistent")).toBe("true");
    expect(dialog?.querySelectorAll(".ui-sr-only").length).toBe(2);

    // Non-dismissible blocks Escape and useClosePopup
    const esc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    expect(coordinateOverlayEscape(esc, dialog, { persistent: true })).toBe(false);
    (dialog?.querySelector('[data-test="child-close"]') as HTMLButtonElement)?.click();
    await nextTick();
    expect(open.value).toBe(true);
  });

  it("renders plain-text toasts via useToast() without executing HTML and supports UiForm validation", async () => {
    mountAttached(UiToast);
    const toast = useToast();
    const onDismiss = vi.fn();
    const handle = showToast({
      title: "Security Notice",
      message: "<img src=x onerror=alert(1)>",
      tone: "warning",
      timeout: 0,
      onDismiss,
    });
    await flushPromises();

    const toastEl = document.body.querySelector(".ui-toast");
    expect(toastEl).not.toBeNull();
    expect(toastEl?.querySelector("img")).toBeNull();
    expect(toastEl?.textContent).toContain("<img src=x onerror=alert(1)>");

    handle.dismiss();
    await nextTick();
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // UiForm + UiInput + UiCombobox validation registration
    const inputVal = ref("");
    const comboVal = ref("");
    const formRef = ref<InstanceType<typeof UiForm> | null>(null);

    const FormHost = defineComponent({
      setup() {
        return () =>
          h(
            UiForm,
            { ref: formRef, greedy: true },
            {
              default: () => [
                h(UiInput, {
                  modelValue: inputVal.value,
                  "onUpdate:modelValue": (v: unknown) => {
                    inputVal.value = String(v ?? "");
                  },
                  label: "Handle",
                  rules: [(v) => (String(v ?? "").length >= 3 ? true : "Too short")],
                }),
                h(UiCombobox, {
                  options: ["XPI", "BTC"],
                  modelValue: comboVal.value,
                  "onUpdate:modelValue": (v: string) => {
                    comboVal.value = v;
                  },
                  label: "Asset",
                  rules: [(v) => (v ? true : "Asset required")],
                }),
              ],
            },
          );
      },
    });

    const formWrapper = mount(FormHost);
    await nextTick();
    expect(await formRef.value!.validate()).toBe(false);
    await nextTick();
    expect(formWrapper.text()).toContain("Too short");
    expect(formWrapper.text()).toContain("Asset required");

    inputVal.value = "alice";
    comboVal.value = "XPI";
    await nextTick();
    expect(await formRef.value!.validate()).toBe(true);
  });

  it("mounts remaining static, display, and Reka primitives cleanly", async () => {
    const wrapper = mount(
      defineComponent({
        setup() {
          return () =>
            h("div", [
              h(UiIcon, { name: "check", ariaLabel: "Verified" }),
              h(UiAvatar, { icon: "person", color: "primary" }),
              h(UiBadge, { color: "positive", label: "Ready" }),
              h(UiBanner, { tone: "info" }, { default: () => "Heads up" }),
              h(
                UiCard,
                { bordered: true },
                {
                  default: () => [
                    h(UiCardSection, null, () => "Card body"),
                    h(UiSeparator),
                    h(UiCardActions, { align: "right" }, () =>
                      h(UiButton, { label: "OK", color: "primary" }),
                    ),
                  ],
                },
              ),
              h(UiList, { bordered: true }, () =>
                h(UiListItem, { clickable: true }, () => "Row 1"),
              ),
              h(UiCheckbox, { modelValue: true, label: "Agree" }),
              h(UiSwitch, { modelValue: true, label: "Notifications" }),
              h(UiSlider, { modelValue: 50, min: 0, max: 100, ariaLabel: "Volume" }),
              h(UiTabs, {
                items: [
                  { value: "a", label: "Tab A" },
                  { value: "b", label: "Tab B", badge: 3 },
                ],
                defaultValue: "a",
              }),
              h(UiAccordion, {
                items: [{ value: "1", label: "FAQ 1", content: "Answer 1" }],
              }),
              h(UiSelect, {
                options: [{ value: "lotus", label: "Lotus" }],
                placeholder: "Pick chain",
              }),
              h(UiMenu, { items: [{ label: "Copy" }] }, { trigger: () => h("button", "Menu") }),
              h(
                UiContextMenu,
                { items: [{ label: "Inspect" }] },
                { trigger: () => h("div", "Right click") },
              ),
              h(UiTooltip, { content: "Tip" }, { default: () => h("span", "Target") }),
              h(UiProgress, { value: 0.5, rounded: true }),
              h(UiSpinner, { size: "20px" }),
              h(UiSkeleton, { type: "QAvatar" }),
              h(UiInnerLoading, { showing: true, label: "Loading..." }),
              h(UiScrollArea, { style: { height: "80px" } }, () => "Scrollable"),
              h(UiPageSticky, { position: "bottom-right" }, () => "FAB"),
            ]);
        },
      }),
    );

    await nextTick();
    expect(wrapper.find(".ui-icon").attributes("role")).toBe("img");
    expect(wrapper.find(".ui-badge").text()).toBe("Ready");
    expect(wrapper.find(".ui-card").text()).toContain("Card body");
    expect(wrapper.find(".ui-skeleton--avatar").exists()).toBe(true);
    expect(wrapper.find(".ui-inner-loading").text()).toContain("Loading...");
  });

  it("ships CommonJS pure-TS helpers in dist/cjs/ with {\"type\":\"commonjs\"} marker for Jest consumers", () => {
    const cjsRequire = createRequire(import.meta.url);
    const marker = JSON.parse(
      readFileSync(resolve(rootDir, "dist/cjs/package.json"), "utf8"),
    ) as { type: string };
    expect(marker).toEqual({ type: "commonjs" });

    const cjsHelpers = cjsRequire("../dist/cjs/src/helpers/index.js") as Record<
      string,
      unknown
    >;
    const cjsIcons = cjsRequire("../dist/cjs/src/helpers/icon-registry.js") as {
      UI_ICON_REGISTRY: Record<string, string>;
    };
    const cjsPopup = cjsRequire("../dist/cjs/src/helpers/popup-close.js") as {
      ACTIVE_UI_OVERLAY_SELECTOR: string;
    };
    const cjsThemes = cjsRequire("../dist/cjs/src/helpers/themes.js") as {
      SIGNET_THEME_IDS: readonly string[];
    };

    expect(typeof cjsHelpers.useToast).toBe("function");
    expect(typeof cjsHelpers.formatXpi).toBe("function");
    expect(Object.keys(cjsIcons.UI_ICON_REGISTRY).length).toBeGreaterThanOrEqual(195);
    expect(cjsPopup.ACTIVE_UI_OVERLAY_SELECTOR).toContain("[data-ui-overlay]");
    expect(cjsThemes.SIGNET_THEME_IDS).toHaveLength(7);
  });
});
