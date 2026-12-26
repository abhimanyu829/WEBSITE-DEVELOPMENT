"use client";

import { useEffect, useRef, useState } from "react";

const CLIP_IDS = Array.from({ length: 25 }, (_, i) => `clip-${String(i + 1).padStart(2, "0")}`);

const ROW_ONE = CLIP_IDS.slice(0, 9);
const ROW_TWO = CLIP_IDS.slice(9, 17);
const ROW_THREE = CLIP_IDS.slice(17, 25);

function mediaPath(id: string): string {
  return `/api/showcase/media/${id}`;
}

function ShowcaseClipCard({ id, label, eager = false }: { id: string; label: string; eager?: boolean }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const node = cardRef.current;
    const video = videoRef.current;
    if (!node || !video) return;

    let retried = false;
    let mounted = true;
    const src = mediaPath(id);

    const ensureSrc = () => {
      if (!video.getAttribute("src")) {
        video.setAttribute("src", src);
      }
    };

    const onReady = () => {
      if (mounted) setReady(true);
    };

    const onError = () => {
      if (!mounted || retried) return;
      retried = true;
      window.setTimeout(() => {
        if (!mounted) return;
        video.setAttribute("src", src);
        video.load();
        void video.play().catch(() => undefined);
      }, 450);
    };

    video.addEventListener("loadeddata", onReady);
    video.addEventListener("canplay", onReady);
    video.addEventListener("playing", onReady);
    video.addEventListener("error", onError);

    // Eagerly start visible marquee clips so initial paint never shows blank slots.
    if (eager) {
      ensureSrc();
      video.preload = "auto";
      void video.play().catch(() => undefined);
    }

    // Preload ahead horizontally + vertically so scrolling marquee cards arrive decoded.
    const preloadObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            ensureSrc();
            video.preload = "auto";
            preloadObserver.disconnect();
            break;
          }
        }
      },
      { rootMargin: "520px 640px" },
    );

    const playObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            ensureSrc();
            if (video.readyState >= 2) setReady(true);
            void video.play().catch(() => undefined);
          } else if (!eager) {
            video.pause();
          }
        }
      },
      { rootMargin: "180px 260px" },
    );

    preloadObserver.observe(node);
    playObserver.observe(node);

    if (video.readyState >= 2) setReady(true);

    return () => {
      mounted = false;
      preloadObserver.disconnect();
      playObserver.disconnect();
      video.removeEventListener("loadeddata", onReady);
      video.removeEventListener("canplay", onReady);
      video.removeEventListener("playing", onReady);
      video.removeEventListener("error", onError);
      video.pause();
    };
  }, [id, eager]);

  return (
    <div
      ref={cardRef}
      className={`showcase-card${ready ? " is-ready" : ""}`}
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      aria-label={label}
    >
      <div className="showcase-skeleton" aria-hidden="true" />
      <video
        ref={videoRef}
        className="showcase-video"
        muted
        loop
        playsInline
        autoPlay={eager}
        preload={eager ? "auto" : "metadata"}
        disablePictureInPicture
        disableRemotePlayback
        controlsList="nodownload noplaybackrate noremoteplayback"
        suppressHydrationWarning
        onContextMenu={(e) => e.preventDefault()}
        onDragStart={(e) => e.preventDefault()}
      />
      <div className="showcase-card-chrome">
        <span className="showcase-pill">{label}</span>
      </div>
    </div>
  );
}

function ShowcaseRow({
  ids,
  reverse = false,
  duration = "62s",
}: {
  ids: string[];
  reverse?: boolean;
  duration?: string;
}) {
  const duplicated = [...ids, ...ids];
  return (
    <div className="showcase-row-viewport">
      <div
        className={`showcase-row-track${reverse ? " reverse" : ""}`}
        style={{ ["--showcase-duration" as string]: duration }}
      >
        {duplicated.map((id, idx) => (
          <ShowcaseClipCard
            key={`${id}-${idx}`}
            id={id}
            eager={idx < 5}
            label={`Showcase ${id.replace("clip-", "")}`}
          />
        ))}
      </div>
    </div>
  );
}

export function VideoShowcase() {
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      const isF12 = e.key === "F12";
      const isInspect =
        (ctrlOrMeta && e.shiftKey && (key === "i" || key === "j" || key === "c")) ||
        (e.metaKey && e.altKey && (key === "i" || key === "j" || key === "c"));
      const isViewSourceOrSave = ctrlOrMeta && (key === "u" || key === "s");
      if (isF12 || isInspect || isViewSourceOrSave) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest(".showcase-section")) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("contextmenu", onContextMenu, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, []);

  return (
    <section
      className="section showcase-section"
      aria-labelledby="showcase-heading"
      onContextMenu={(e) => e.preventDefault()}
    >
      <div className="shell">
        <div className="section-head">
          <div style={{ display: "grid", gap: 16 }}>
            <span className="eyebrow-pill">Live motion showcase · 25 reels</span>
            <h2 id="showcase-heading">Built in cinematic motion</h2>
          </div>
          <span className="badge" style={{ alignSelf: "flex-end" }}>
            Hover to pause
          </span>
        </div>
      </div>

      <div className="showcase-rows">
        <ShowcaseRow ids={ROW_ONE} duration="68s" />
        <ShowcaseRow ids={ROW_TWO} reverse duration="64s" />
        <ShowcaseRow ids={ROW_THREE} duration="72s" />
      </div>
    </section>
  );
}
