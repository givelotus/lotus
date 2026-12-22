<script setup lang="ts">
import { computed, ref } from "vue"

const props = defineProps<{
  videoId: string
  title: string
  channel: string
  thumbnail: string
  playLabel: string
  watchExternalLabel: string
  privacyNote: string
}>()

const isLoaded = ref(false)

const embedUrl = computed(
  () => `https://www.youtube-nocookie.com/embed/${encodeURIComponent(props.videoId)}?autoplay=1&rel=0`,
)

const watchUrl = computed(
  () => `https://www.youtube.com/watch?v=${encodeURIComponent(props.videoId)}`,
)

function loadVideo() {
  isLoaded.value = true
}
</script>

<template>
  <figure class="yt-embed">
    <div class="yt-frame">
      <iframe
        v-if="isLoaded"
        class="yt-iframe"
        :src="embedUrl"
        :title="title"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
        allowfullscreen
        referrerpolicy="strict-origin-when-cross-origin"
      />
      <button
        v-else
        type="button"
        class="yt-poster-btn"
        :aria-label="playLabel"
        @click="loadVideo"
      >
        <img
          class="yt-thumb"
          :src="thumbnail"
          alt=""
          width="480"
          height="360"
          loading="lazy"
          decoding="async"
        >
        <span class="yt-scrim" aria-hidden="true" />
        <span class="yt-play-badge" aria-hidden="true">
          <svg
            class="yt-play-icon"
            viewBox="0 0 24 24"
            width="28"
            height="28"
            fill="currentColor"
            focusable="false"
          >
            <path d="M8 5.14v14l11-7-11-7z" />
          </svg>
        </span>
      </button>
    </div>

    <figcaption class="yt-meta">
      <div class="yt-meta-head">
        <div class="yt-titles">
          <p class="yt-title">{{ title }}</p>
          <p class="yt-channel">{{ channel }}</p>
        </div>
        <a
          class="yt-external-link"
          :href="watchUrl"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ watchExternalLabel }}
        </a>
      </div>
      <p class="yt-privacy-note">{{ privacyNote }}</p>
    </figcaption>
  </figure>
</template>

<style scoped>
.yt-embed {
  margin: 0;
  width: 100%;
  max-width: 100%;
  border-radius: 1rem;
  border: 1px solid #dccfe3;
  background: #fbf8fc;
  overflow: hidden;
  box-shadow: 0 8px 24px -18px rgba(34, 20, 46, 0.28);
}

.yt-frame {
  position: relative;
  width: 100%;
  aspect-ratio: 16 / 9;
  background: #1a1120;
  overflow: hidden;
}

.yt-iframe {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}

.yt-poster-btn {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  padding: 0;
  border: 0;
  background: #1a1120;
  cursor: pointer;
  overflow: hidden;
}

.yt-poster-btn:focus-visible {
  outline: 3px solid #1768a1;
  outline-offset: -3px;
}

.yt-thumb {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center;
  display: block;
  transition: transform 0.24s ease;
}

.yt-poster-btn:hover .yt-thumb,
.yt-poster-btn:focus-visible .yt-thumb {
  transform: scale(1.02);
}

.yt-scrim {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    to top,
    rgba(26, 17, 32, 0.52) 0%,
    rgba(26, 17, 32, 0.16) 55%,
    rgba(26, 17, 32, 0.12) 100%
  );
  transition: background 0.2s ease;
}

.yt-poster-btn:hover .yt-scrim {
  background: linear-gradient(
    to top,
    rgba(26, 17, 32, 0.44) 0%,
    rgba(26, 17, 32, 0.1) 55%,
    rgba(26, 17, 32, 0.08) 100%
  );
}

.yt-play-badge {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  width: 4.5rem;
  height: 4.5rem;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  background: var(--purple, #6b0080);
  color: #fff;
  border: 3px solid rgba(255, 255, 255, 0.94);
  box-shadow: 0 12px 28px rgba(17, 8, 24, 0.45);
  transition: transform 0.16s ease, background-color 0.16s ease;
}

.yt-poster-btn:hover .yt-play-badge,
.yt-poster-btn:focus-visible .yt-play-badge {
  transform: translate(-50%, -50%) scale(1.07);
  background: #84149c;
}

.yt-play-icon {
  margin-left: 3px;
}

.yt-meta {
  padding: 0.95rem 1.15rem 1.05rem;
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  background: #fbf8fc;
  border-top: 1px solid #e6dbed;
}

.yt-meta-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.45rem 1rem;
}

.yt-titles {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 0.15rem;
}

.yt-title {
  margin: 0;
  font-size: 1rem;
  font-weight: 800;
  line-height: 1.3;
  color: #221c25;
}

.yt-channel {
  margin: 0;
  font-size: 0.86rem;
  font-weight: 600;
  color: #5b4660;
}

.yt-external-link {
  flex-shrink: 0;
  font-size: 0.86rem;
  font-weight: 700;
  color: var(--purple, #6b0080);
  text-decoration: underline;
  text-underline-offset: 0.2em;
  white-space: nowrap;
}

.yt-privacy-note {
  margin: 0;
  font-size: 0.82rem;
  line-height: 1.45;
  color: #5f5368;
}

@media (max-width: 40rem) {
  .yt-play-badge {
    width: 3.75rem;
    height: 3.75rem;
  }

  .yt-meta {
    padding: 0.85rem 0.95rem 0.95rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .yt-thumb,
  .yt-scrim,
  .yt-play-badge {
    transition: none;
  }

  .yt-poster-btn:hover .yt-thumb,
  .yt-poster-btn:focus-visible .yt-thumb {
    transform: none;
  }

  .yt-poster-btn:hover .yt-play-badge,
  .yt-poster-btn:focus-visible .yt-play-badge {
    transform: translate(-50%, -50%);
  }
}
</style>
