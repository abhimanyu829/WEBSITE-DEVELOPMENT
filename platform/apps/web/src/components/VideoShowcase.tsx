"use client";

import { useEffect, useRef } from "react";

const CLIP_IDS = Array.from({ length: 25 }, (_, i) => `clip-${String(i + 1).padStart(2, "0")}`);

const ROW_ONE = CLIP_IDS.slice(0, 9);
const ROW_TWO = CLIP_IDS.slice(9, 17);
const ROW_THREE = CLIP_IDS.slice(17, 25);

function mediaPath(id: string): string {
  return `/api/showcase/media/${id}`;
}

function ShowcaseClipCard({ id, label }: { id: string; label: string }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = cardRef.current;
    const video = videoRef.current;
    if (!node || !video) return;

    // Assign same-origin proxy path only on the client so SSR HTML never lists media attributes
    // and browser extensions injecting data-video before hydration cannot trigger mismatches.
    if (!video.getAttribute("src")) {
      video.setAttribute("src", mediaPath(id));
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            void video.play().catch(() => undefined);
          } else {
            video.pause();
          }
        }
      },
      { rootMargin: "120px" },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
      video.pause();
    };
  }, [id]);

  return (
    <div
      ref={cardRef}
      className="showcase-card"
      onContextMenu={(e) => e.preventDefault()}
      onDragStart={(e) => e.preventDefault()}
      aria-label={label}
    >
      <video
        ref={videoRef}
        className="showcase-video"
        muted
        loop
        playsInline
        preload="metadata"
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
