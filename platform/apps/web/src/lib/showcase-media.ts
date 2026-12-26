/**
 * Server-only showcase video registry.
 * IMPORTANT: Import this module ONLY inside server API route handlers.
 * Never import it from any Client Component or pass raw URLs in RSC props,
 * so upstream CDN URLs never appear in the browser DOM, JS bundle, or DevTools.
 */
const SHOWCASE_SOURCES: Readonly<Record<string, string>> = Object.freeze({
  "clip-01": "https://cdn.sceneai.art/landing-pages/e8ad0e05-ea34-4f4b-a2c9-a513233b8182.mp4",
  "clip-02": "https://cdn.sceneai.art/landing-pages/0b2ae4c3-1f7f-4e17-8a11-405674c96101.mp4",
  "clip-03": "https://cdn.sceneai.art/landing-pages/609378df-8a51-4e2b-b3a8-c8c366872ead.mp4",
  "clip-04": "https://cdn.sceneai.art/landing-pages/66e27bf1-982e-4c31-a283-7cafb952b19d.mov",
  "clip-05": "https://cdn.sceneai.art/landing-pages/f3f4ce4a-8688-4dfc-a147-1ea906ec5a59.mp4",
  "clip-06": "https://cdn.sceneai.art/landing-pages/41aef018-2814-4a38-b857-ef8a60ca7a61.mp4",
  "clip-07": "https://cdn.sceneai.art/landing-pages/87b9e8b5-ebf5-4520-bb4f-a22eb1cb733b.mp4",
  "clip-08": "https://cdn.sceneai.art/landing-pages/77dbf7d3-1bc0-426a-a729-d2c7cefb92c7.mov",
  "clip-09": "https://cdn.sceneai.art/landing-pages/c1ca4088-7316-4508-b48c-0d3583274895.mp4",
  "clip-10": "https://cdn.sceneai.art/landing-pages/63953413-70f3-49b3-8ea1-0f6a0effda29.mp4",
  "clip-11": "https://cdn.sceneai.art/landing-pages/cfb83bea-6aaf-4c0b-97d8-0929199f525a.mp4",
  "clip-12": "https://cdn.sceneai.art/landing-pages/528de2d2-c4f1-44cf-8627-a47ec74aa12e.mp4",
  "clip-13": "https://cdn.sceneai.art/landing-pages/a3518a31-facf-4b85-b0c7-016de433ecc3.mp4",
  "clip-14": "https://cdn.sceneai.art/landing-pages/38c87714-3c0e-41b0-a1e6-08bb344216e8.mp4",
  "clip-15": "https://cdn.sceneai.art/landing-pages/0ab45d59-dd70-4aba-bae0-70daf8b9f05f.mp4",
  "clip-16": "https://cdn.sceneai.art/landing-pages/c9797869-46bb-4257-9951-465ab879e086.mov",
  "clip-17": "https://cdn.sceneai.art/landing-pages/5a9ff06e-cc15-45ad-9e41-534a633d5339.mp4",
  "clip-18": "https://cdn.sceneai.art/landing-pages/127a06b4-98bb-4854-8103-c5c4243872fc.mp4",
  "clip-19": "https://cdn.sceneai.art/landing-pages/4c9e8b04-dfe0-4760-bd3a-2237d17a4a6b.mp4",
  "clip-20": "https://cdn.sceneai.art/landing-pages/fadf9866-cd7e-4d96-bb5e-62394a47c1e5.mp4",
  "clip-21": "https://cdn.sceneai.art/landing-pages/6cbba9b2-dbb3-4a3d-8a25-59a0ce2fcdd5.mp4",
  "clip-22": "https://cdn.sceneai.art/landing-pages/0ade1f64-9cfd-4225-bbb0-19035fd754a1.mp4",
  "clip-23": "https://cdn.sceneai.art/landing-pages/9fffaa43-bc70-467c-b53f-f0bd27a5b342.mp4",
  "clip-24": "https://cdn.sceneai.art/landing-pages/d519d066-b270-452d-b8fa-b95fa0acde5c.mp4",
  "clip-25": "https://cdn.sceneai.art/landing-pages/5a87dc04-afcf-4ffb-bece-5d0553dee0b0.mp4",
});

const CLIP_ID_RE = /^clip-(0[1-9]|1\d|2[0-5])$/;

export function getShowcaseSourceUrl(id: string): string | null {
  if (!CLIP_ID_RE.test(id)) return null;
  return SHOWCASE_SOURCES[id] ?? null;
}

