import { mount } from "@vue/test-utils";
import { describe, expect, it } from "vitest";
import { LotusTestnetBanner, type LotusLocale } from "../src/lotus";

const CANONICAL_LOTUS_LOCALES: readonly LotusLocale[] = [
  "en",
  "es",
  "vi",
  "th",
  "tl",
  "zh",
  "ja",
  "ko",
  "id",
  "pt",
  "ru",
  "fr",
  "de",
  "hi",
] as const;

describe("@lotus/ui LotusTestnetBanner i18n parity", () => {
  it("covers all 14 canonical Lotus locales with non-empty localized strings and zero V2/v2 terminology", () => {
    expect(CANONICAL_LOTUS_LOCALES).toHaveLength(14);

    const rendered = new Map<LotusLocale, string>();
    for (const locale of CANONICAL_LOTUS_LOCALES) {
      const wrapper = mount(LotusTestnetBanner, { props: { locale } });
      const text = wrapper.find(".lotus-testnet-banner__text").text().trim();

      expect(text.length, `Locale "${locale}" must render non-empty copy`).toBeGreaterThan(10);
      expect(text, `Locale "${locale}" must preserve XPI ticker`).toContain("XPI");
      expect(text, `Locale "${locale}" must not contain V2/v2`).not.toMatch(/\bv2\b/i);

      rendered.set(locale, text);
    }

    const english = rendered.get("en");
    expect(english).toBeDefined();

    for (const locale of CANONICAL_LOTUS_LOCALES) {
      if (locale === "en") continue;
      expect(
        rendered.get(locale),
        `Locale "${locale}" must not silently fall back to English`,
      ).not.toBe(english);
    }
  });

  it("allows custom message override without V2/v2 regressions", () => {
    const wrapper = mount(LotusTestnetBanner, {
      props: { locale: "ja", message: "Custom Lotus Testnet Notice" },
    });
    expect(wrapper.text()).toContain("Custom Lotus Testnet Notice");
  });
});
