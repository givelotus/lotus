<script setup lang="ts">
import { computed } from "vue";
import type { LotusLocale } from "../../src/types";

/**
 * Persistent Testnet Mode warning banner migrated from `@givelotus/ui`
 * and standardized on `@lotus/ui` semantic tokens and all 14 Lotus locales.
 */
const TESTNET_BANNER_BY_LOCALE: Record<LotusLocale, string> = {
  en: "Testnet Mode — Using free test XPI. No real funds.",
  es: "Modo Testnet — Usando XPI de prueba gratuitos. Sin fondos reales.",
  vi: "Chế độ Testnet — Sử dụng XPI thử nghiệm miễn phí. Không dùng tiền thật.",
  th: "โหมดเทสต์เน็ต — ใช้ XPI ทดสอบฟรี ไม่มีเงินจริง",
  tl: "Mode ng Testnet — Gumagamit ng libreng test XPI. Walang totoong pondo.",
  zh: "测试网模式 — 使用免费测试 XPI，不涉及真实资金。",
  ja: "テストネットモード — 無料のテスト用 XPI を使用中。実際の資金ではありません。",
  ko: "테스트넷 모드 — 무료 테스트 XPI 사용 중. 실제 자금이 아닙니다.",
  id: "Mode Testnet — Menggunakan XPI uji coba gratis. Bukan dana sungguhan.",
  pt: "Modo Testnet — Usando XPI de teste gratuitos. Sem fundos reais.",
  ru: "Тестовая сеть — используются бесплатные тестовые XPI. Без реальных средств.",
  fr: "Mode Testnet — Utilisation de XPI de test gratuits. Aucun fonds réel.",
  de: "Testnet-Modus — Kostenlose Test-XPI werden verwendet. Kein echtes Geld.",
  hi: "टेस्टनेट मोड — मुफ़्त टेस्ट XPI का उपयोग हो रहा है। कोई वास्तविक धन नहीं।",
};

const props = withDefaults(
  defineProps<{
    message?: string;
    locale?: LotusLocale;
  }>(),
  {
    message: undefined,
    locale: "en",
  },
);

const bannerText = computed(
  () =>
    props.message ??
    TESTNET_BANNER_BY_LOCALE[props.locale] ??
    TESTNET_BANNER_BY_LOCALE.en,
);
</script>

<template>
  <div class="lotus-testnet-banner" role="status" aria-live="polite">
    <span class="lotus-testnet-banner__dot" aria-hidden="true" />
    <span class="lotus-testnet-banner__text">{{ bannerText }}</span>
  </div>
</template>

<style scoped>
.lotus-testnet-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: var(--lotus-space-2, 0.5rem);
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  padding: 0.5rem 1rem;
  background-color: var(--lotus-warning-bg, #fef3c7);
  color: var(--lotus-warning-text, #92400e);
  border-bottom: 1px solid var(--lotus-warning-border, #f59e0b);
  font-family: var(--lotus-font-sans, sans-serif);
  font-size: var(--lotus-text-sm, 0.875rem);
  font-weight: var(--lotus-weight-semibold, 600);
  line-height: 1.4;
  text-align: center;
}

.lotus-testnet-banner__dot {
  width: 0.5rem;
  height: 0.5rem;
  border-radius: var(--lotus-radius-pill, 9999px);
  background-color: var(--lotus-warning, #b45309);
  flex-shrink: 0;
}
</style>
