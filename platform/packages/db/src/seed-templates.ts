export interface SeedTemplate {
  slug: string;
  title: string;
  description: string;
  category: string;
  framework: string;
  tier: "free" | "pro" | "enterprise";
  thumbnail_url: string;
  prompt_text: string;
  tags: string[];
  is_featured: boolean;
  html: string;
}

const KOVA = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Kova — Spring Objects 04</title>
<style>
@font-face{font-family:'Onest';src:url('/fonts/onest-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{--bg:#f3f2ee;--ink:#0a0a0a;--accent:#0b0bf7;--accent-2:#e8ff47;--radius:22px;--font-display:'Onest',system-ui,sans-serif}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-display);-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}.wrap{width:min(1240px,92vw);margin:0 auto}
.top{position:absolute;inset:22px 0 auto;z-index:5;display:flex;align-items:center;justify-content:space-between;color:#fff}
.brand{font-weight:800;letter-spacing:-.05em;font-size:26px}.top nav{display:flex;gap:28px;font-size:14px;font-weight:500}.top .cart{border:1px solid rgba(255,255,255,.4);padding:10px 18px;border-radius:999px;backdrop-filter:blur(12px);background:rgba(255,255,255,.08)}
.hero{position:relative;min-height:94vh;background:var(--accent);color:#fff;overflow:hidden;border-radius:0 0 36px 36px;display:flex;flex-direction:column;justify-content:flex-end;padding:130px 0 42px}
.hero-grid{display:grid;grid-template-columns:1.1fr .9fr;gap:40px;align-items:end}
.kicker{display:inline-flex;align-items:center;gap:8px;border:1px solid rgba(255,255,255,.38);border-radius:999px;padding:8px 16px;font-size:12px;letter-spacing:.12em;text-transform:uppercase}
h1{font-size:clamp(64px,11vw,168px);line-height:.84;letter-spacing:-.07em;margin:26px 0 22px;font-weight:800;text-transform:uppercase}
h1 em{font-style:normal;color:var(--accent-2)}.sub{font-size:clamp(17px,1.6vw,22px);line-height:1.45;color:rgba(255,255,255,.8);max-width:520px;margin:0 0 28px}
.cta{display:inline-flex;align-items:center;gap:12px;background:var(--accent-2);color:#0a0a0a;border-radius:999px;padding:16px 26px;font-weight:700;font-size:15px}
.cta span{display:grid;place-items:center;width:28px;height:28px;background:#0a0a0a;color:var(--accent-2);border-radius:50%}
.visual{position:relative;aspect-ratio:4/5;border-radius:26px;overflow:hidden;background:#111;box-shadow:0 40px 80px rgba(0,0,0,.35);transform:rotate(2deg)}
.visual img{width:100%;height:100%;object-fit:cover;display:block}.tag{position:absolute;left:18px;bottom:18px;background:rgba(10,10,10,.82);color:#fff;padding:10px 14px;border-radius:999px;font-size:12px;letter-spacing:.08em;text-transform:uppercase}
.marquee{margin-top:48px;border-top:1px solid rgba(255,255,255,.25);border-bottom:1px solid rgba(255,255,255,.25);overflow:hidden;padding:14px 0}
.marquee-track{display:flex;gap:48px;white-space:nowrap;font-size:14px;letter-spacing:.14em;text-transform:uppercase;color:var(--accent-2);animation:slide 22s linear infinite}
@keyframes slide{to{transform:translateX(-50%)}}
section{padding:96px 0}.section-head{display:flex;justify-content:space-between;align-items:end;gap:24px;margin-bottom:36px}
.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#666;margin:0 0 10px}h2{font-size:clamp(36px,5vw,68px);line-height:.95;letter-spacing:-.055em;margin:0;font-weight:700}
.link{font-weight:600;border-bottom:1px solid currentColor;padding-bottom:4px;white-space:nowrap}
.products{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.product{background:#fff;border-radius:var(--radius);padding:14px;border:1px solid rgba(10,10,10,.08);transition:transform .3s}
.product:hover{transform:translateY(-6px)}.product .art{aspect-ratio:1/1;border-radius:calc(var(--radius) - 8px);display:grid;place-items:center;overflow:hidden;position:relative}
.art.a{background:var(--accent)}.art.b{background:var(--accent-2)}.art.c{background:#111;color:#fff}.art strong{font-size:clamp(42px,5vw,72px);letter-spacing:-.08em;text-transform:uppercase}
.product h3{margin:16px 4px 4px;font-size:19px;letter-spacing:-.03em}.product p{margin:0 4px 6px;color:#666;font-size:14px}.price{display:flex;justify-content:space-between;align-items:center;padding:12px 4px 4px;font-weight:700}
.chip{background:var(--ink);color:#fff;border-radius:999px;padding:8px 14px;font-size:12px}
.quote{padding:90px 0}.quote-card{background:var(--ink);color:#fff;border-radius:32px;padding:clamp(32px,6vw,80px);display:grid;grid-template-columns:1.3fr .7fr;gap:30px;align-items:end}
.quote-card h2{font-size:clamp(32px,4.6vw,64px);color:#fff}.quote-card h2 span{color:var(--accent-2)}.small{color:#a9a9a9;line-height:1.6;font-size:15px}
footer{border-top:1px solid rgba(10,10,10,.12);padding:38px 0 56px;display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;font-size:14px;color:#555}
@media(max-width:900px){.hero-grid{grid-template-columns:1fr}.visual{display:none}.products{grid-template-columns:1fr}.quote-card{grid-template-columns:1fr}.top nav{display:none}}
</style>
</head>
<body>
<header class="top wrap"><a class="brand" href="#">KOVA<sup>®</sup></a><nav><a href="#shop">Shop</a><a href="#story">Story</a><a href="#journal">Journal</a></nav><a class="cart" href="#shop">Bag (0)</a></header>
<section class="hero">
  <div class="wrap hero-grid">
    <div>
      <span class="kicker">Spring Objects 04 — Live now</span>
      <h1 data-edit="headline">Wear the <em>next wave.</em></h1>
      <p class="sub" data-edit="subheadline">Optimized essentials cut for movement. Engineered in small runs, released in loud colours.</p>
      <a class="cta" href="#shop"><span data-edit="cta-label">Shop the drop</span> →</a>
    </div>
    <div class="visual"><img src="/templates/kova.webp" alt="Kova spring campaign"><span class="tag">Lookbook / 04</span></div>
  </div>
  <div class="marquee"><div class="marquee-track"><span>Free shipping over ₹2,999</span><span>Small-run production</span><span>New objects every Friday</span><span>Free shipping over ₹2,999</span><span>Small-run production</span><span>New objects every Friday</span></div></div>
</section>
<section id="shop" data-section="shop">
  <div class="wrap">
    <div class="section-head"><div><p class="eyebrow">01 — The drop</p><h2 data-edit="section-title">Objects for now.</h2></div><a class="link" href="#shop">View all 12 pieces →</a></div>
    <div class="products">
      <article class="product"><div class="art a"><strong>01</strong></div><h3>Pulse Shell Jacket</h3><p>Recycled ripstop / Cobalt</p><div class="price"><span>₹8,900</span><span class="chip">Add +</span></div></article>
      <article class="product"><div class="art b"><strong>02</strong></div><h3>Signal Cargo</h3><p>Brushed twill / Acid lime</p><div class="price"><span>₹6,400</span><span class="chip">Add +</span></div></article>
      <article class="product"><div class="art c"><strong>03</strong></div><h3>Static Knit</h3><p>Merino blend / Obsidian</p><div class="price"><span>₹5,200</span><span class="chip">Add +</span></div></article>
    </div>
  </div>
</section>
<section id="story" class="quote" data-section="story">
  <div class="wrap quote-card"><h2>Made for the <span>in-between.</span></h2><p class="small">Kova is an independent studio making clothing that moves between the studio, the street and the after-party. Every piece is sampled twice, produced once and never restocked in the same colour.</p></div>
</section>
<footer class="wrap"><span>© 2026 Kova Studio</span><span>Instagram · Are.na · Newsletter</span><span data-edit="footer-note">Made in small runs.</span></footer>
</body>
</html>`;

const NOCTURNE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Nocturne — Independent Creative Studio</title>
<style>
@font-face{font-family:'Onest';src:url('/fonts/onest-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{--bg:#080807;--ink:#f2efe7;--muted:#9a968c;--accent:#e6c067;--accent-2:#1c1b18;--radius:26px;--font-display:'Onest',system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-display);-webkit-font-smoothing:antialiased}a{color:inherit;text-decoration:none}
.wrap{width:min(1240px,92vw);margin:0 auto}header{display:flex;justify-content:space-between;align-items:center;padding:26px 0;font-size:14px}
.brand{font-size:21px;font-weight:600;letter-spacing:-.04em}.brand i{color:var(--accent);font-style:normal}nav{display:flex;gap:26px;color:var(--muted)}
.pill{border:1px solid rgba(242,239,231,.24);padding:10px 18px;border-radius:999px;color:var(--ink)}
.hero{padding:80px 0 44px;border-bottom:1px solid rgba(242,239,231,.12)}.kicker{display:flex;align-items:center;gap:10px;color:var(--accent);font-size:12px;letter-spacing:.16em;text-transform:uppercase}
.kicker:before{content:"";width:8px;height:8px;border-radius:50%;background:var(--accent)}
h1{font-size:clamp(58px,10vw,148px);line-height:.86;letter-spacing:-.07em;margin:26px 0 30px;font-weight:300}
h1 b{font-weight:600}.hero-row{display:flex;justify-content:space-between;gap:30px;align-items:end;flex-wrap:wrap}
.lede{max-width:520px;color:var(--muted);font-size:clamp(17px,1.7vw,22px);line-height:1.5;margin:0}.round{display:inline-flex;align-items:center;gap:12px;background:var(--accent);color:#111;border-radius:999px;padding:16px 24px;font-weight:600;font-size:15px}
.work{display:grid;grid-template-columns:1.35fr .65fr;gap:20px;padding:26px 0 80px}.project{position:relative;border-radius:var(--radius);overflow:hidden;min-height:520px;background:var(--accent-2);border:1px solid rgba(242,239,231,.1)}
.project img{width:100%;height:100%;object-fit:cover;position:absolute;inset:0;opacity:.8;transition:transform .6s}.project:hover img{transform:scale(1.04)}
.project .meta{position:absolute;inset:auto 0 0;padding:26px;background:linear-gradient(transparent,rgba(0,0,0,.78));display:flex;justify-content:space-between;align-items:end;gap:16px;z-index:2}
.project h3{margin:0;font-size:clamp(26px,3vw,44px);font-weight:500;letter-spacing:-.04em}.project p{margin:6px 0 0;color:#c9c5bb;font-size:14px}
.side{display:flex;flex-direction:column;gap:20px}.card{border:1px solid rgba(242,239,231,.12);border-radius:var(--radius);padding:28px;background:linear-gradient(150deg,#161511,#0b0b0a)}
.card h2{font-size:30px;letter-spacing:-.04em;font-weight:500;margin:0 0 10px}.card p{color:var(--muted);line-height:1.6;font-size:15px;margin:0}
.services{padding:76px 0;border-top:1px solid rgba(242,239,231,.12)}.eyebrow{color:var(--accent);font-size:12px;letter-spacing:.16em;text-transform:uppercase;margin:0 0 26px}
.service{display:grid;grid-template-columns:70px 1fr 1.2fr;gap:20px;padding:22px 0;border-bottom:1px solid rgba(242,239,231,.1);align-items:baseline}.service span{color:var(--muted);font-size:13px}.service h3{font-size:clamp(22px,2.6vw,34px);letter-spacing:-.04em;font-weight:400;margin:0}.service p{color:var(--muted);margin:0;line-height:1.5;font-size:15px}
.cta-band{background:var(--accent);color:#0b0b0a;border-radius:32px;padding:clamp(34px,6vw,78px);display:flex;justify-content:space-between;align-items:end;gap:24px;flex-wrap:wrap;margin:20px 0 70px}
.cta-band h2{font-size:clamp(36px,5.5vw,76px);letter-spacing:-.06em;line-height:.95;margin:0;font-weight:600;max-width:760px}.dark-pill{background:#0b0b0a;color:#fff;padding:16px 24px;border-radius:999px;font-weight:600;white-space:nowrap}
footer{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;color:var(--muted);font-size:13px;padding:28px 0 46px;border-top:1px solid rgba(242,239,231,.1)}
@media(max-width:860px){nav{display:none}.work{grid-template-columns:1fr}.project{min-height:420px}.service{grid-template-columns:1fr;gap:8px}}
</style>
</head>
<body>
<div class="wrap">
  <header><a class="brand" href="#">Nocturne<i>.</i></a><nav><a href="#work">Work</a><a href="#services">Services</a><a href="#about">Studio</a></nav><a class="pill" href="#contact">Start a project</a></header>
  <section class="hero" data-section="hero">
    <span class="kicker">Independent creative studio · Est. 2019</span>
    <h1 data-edit="headline">Brands with a <b>night side.</b></h1>
    <div class="hero-row"><p class="lede" data-edit="subheadline">We build identities, websites and campaign worlds for companies that would rather be remembered than approved by everyone.</p><a class="round" href="#contact"><span data-edit="cta-label">See the work</span> ↗</a></div>
  </section>
  <section id="work" class="work" data-section="work">
    <article class="project"><img src="/templates/nocturne.webp" alt="Nocturne featured work"><div class="meta"><div><h3>Ardent House</h3><p>Identity, e-commerce, art direction</p></div><span class="pill">2026</span></div></article>
    <div class="side"><div class="card"><p class="eyebrow">Now booking</p><h2>Q1 2027 engagements.</h2><p>Two full-brand partnerships open for next quarter. Typically 6–10 weeks, one project at a time.</p></div><div class="card"><p class="eyebrow">Latest note</p><h2>Why your rebrand feels flat.</h2><p>Our creative director on taste, tension and the unreasonable attachment to “clean”.</p></div></div>
  </section>
  <section id="services" class="services" data-section="services">
    <p class="eyebrow">02 — What we do</p>
    <div class="service"><span>01</span><h3>Brand strategy</h3><p>Positioning, naming, verbal identity and the rules that keep it sharp as you scale.</p></div>
    <div class="service"><span>02</span><h3>Art direction</h3><p>Campaign worlds, photography systems and motion languages built to be recognised in a feed.</p></div>
    <div class="service"><span>03</span><h3>Digital design</h3><p>Sites that feel like the brand — cinematic, fast, accessible and built on a modern stack.</p></div>
    <div class="service"><span>04</span><h3>Launch & rollout</h3><p>Guidelines, templates and a rollout plan your team can actually use on Monday morning.</p></div>
  </section>
  <section id="contact" class="cta-band"><h2 data-edit="section-title">Have a brand that deserves a second look?</h2><a class="dark-pill" href="mailto:hello@nocturne.studio">hello@nocturne.studio ↗</a></section>
  <footer><span>© 2026 Nocturne Studio</span><span>Mumbai · Lisbon · Everywhere</span><span>Instagram · Behance · LinkedIn</span></footer>
</div>
</body>
</html>`;

const JUNO = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Juno Arce — Designer & Art Director</title>
<style>
@font-face{font-family:'Onest';src:url('/fonts/onest-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{--bg:#f0ece4;--ink:#191714;--muted:#766f64;--accent:#e65232;--accent-2:#d8d0c2;--radius:18px;--font-display:'Onest',system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-display);-webkit-font-smoothing:antialiased}a{color:inherit;text-decoration:none}
.wrap{width:min(1220px,92vw);margin:0 auto}header{display:flex;justify-content:space-between;align-items:center;padding:26px 0;border-bottom:1px solid rgba(25,23,20,.14);font-size:14px}
.brand{font-weight:700;letter-spacing:-.03em;font-size:18px}.brand span{color:var(--accent)}nav{display:flex;gap:26px}.avail{display:flex;align-items:center;gap:8px;color:var(--muted)}.avail:before{content:"";width:7px;height:7px;border-radius:50%;background:#2ea55f}
.hero{display:grid;grid-template-columns:1.05fr .95fr;gap:40px;align-items:center;padding:64px 0 76px}
h1{font-size:clamp(54px,8.6vw,128px);line-height:.88;letter-spacing:-.07em;font-weight:600;margin:0 0 28px}h1 em{font-style:normal;color:var(--accent)}
.role{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--muted);margin:0 0 18px}.bio{max-width:470px;font-size:clamp(17px,1.7vw,21px);line-height:1.5;color:#403b34;margin:0 0 30px}
.actions{display:flex;gap:12px;flex-wrap:wrap}.btn{display:inline-flex;align-items:center;gap:10px;background:var(--ink);color:#fff;padding:15px 22px;border-radius:999px;font-weight:600;font-size:14px}.btn.alt{background:transparent;color:var(--ink);border:1px solid rgba(25,23,20,.25)}
.portrait{position:relative}.portrait .frame{aspect-ratio:4/5;border-radius:24px;overflow:hidden;background:var(--accent-2);transform:rotate(2deg);box-shadow:0 26px 60px rgba(25,23,20,.18)}
.portrait img{width:100%;height:100%;object-fit:cover;display:block}.sticker{position:absolute;right:-14px;bottom:34px;width:112px;height:112px;border-radius:50%;background:var(--accent);color:#fff;display:grid;place-items:center;text-align:center;font-size:11px;letter-spacing:.12em;text-transform:uppercase;line-height:1.3;transform:rotate(-10deg)}
.ticker{border-top:1px solid rgba(25,23,20,.14);border-bottom:1px solid rgba(25,23,20,.14);padding:14px 0;overflow:hidden;white-space:nowrap}
.ticker div{display:inline-flex;gap:40px;font-size:13px;letter-spacing:.12em;text-transform:uppercase;color:var(--muted);animation:slide 24s linear infinite}
@keyframes slide{to{transform:translateX(-50%)}}
section{padding:86px 0}.head{display:flex;justify-content:space-between;align-items:end;gap:20px;margin-bottom:34px}.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--accent);margin:0 0 12px}h2{font-size:clamp(34px,5vw,62px);letter-spacing:-.055em;line-height:.98;margin:0;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(2,1fr);gap:20px}.case{background:#fff;border:1px solid rgba(25,23,20,.1);border-radius:22px;padding:14px;transition:transform .3s}.case:hover{transform:translateY(-5px)}
.case .cover{aspect-ratio:16/10;border-radius:14px;overflow:hidden;background:var(--accent-2);position:relative}.case .cover img{width:100%;height:100%;object-fit:cover;display:block}.case .cover.tint{background:var(--accent)}.case .cover.tint strong{position:absolute;inset:0;display:grid;place-items:center;color:#fff;font-size:clamp(34px,5vw,76px);letter-spacing:-.07em}
.case .row{display:flex;justify-content:space-between;gap:14px;align-items:baseline;padding:18px 6px 6px}.case h3{font-size:22px;letter-spacing:-.035em;margin:0}.case p{margin:5px 0 0;color:var(--muted);font-size:14px}.case span{font-size:12px;color:var(--muted);white-space:nowrap}
.about{display:grid;grid-template-columns:1fr 1fr;gap:48px;border-top:1px solid rgba(25,23,20,.14)}.about p{font-size:18px;line-height:1.6;color:#474139;margin:0 0 16px}.skills{display:grid;grid-template-columns:1fr 1fr;gap:10px}.skills span{display:flex;justify-content:space-between;border-bottom:1px solid rgba(25,23,20,.14);padding:11px 2px;font-size:14px}
.contact{background:var(--ink);color:#fff;border-radius:30px;padding:clamp(32px,6vw,74px);margin-bottom:60px;display:flex;justify-content:space-between;gap:24px;align-items:end;flex-wrap:wrap}.contact h2{color:#fff}.contact h2 span{color:var(--accent)}.contact a{background:var(--accent);color:#fff;padding:16px 24px;border-radius:999px;font-weight:600;white-space:nowrap}
footer{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:26px 0 44px;color:var(--muted);font-size:13px}
@media(max-width:860px){nav{display:none}.hero,.about{grid-template-columns:1fr}.grid{grid-template-columns:1fr}.portrait{max-width:420px}}
</style>
</head>
<body>
<div class="wrap">
  <header><a class="brand" href="#">Juno Arce<span>.</span></a><nav><a href="#work">Work</a><a href="#about">About</a><a href="#contact">Contact</a></nav><span class="avail">Available for freelance</span></header>
  <section class="hero" data-section="hero">
    <div><p class="role">Designer & art director · Barcelona</p><h1 data-edit="headline">Ideas with a <em>pulse.</em></h1><p class="bio" data-edit="subheadline">I help culture-led brands find a visual voice that feels unmistakably theirs — from first sketch to shipped campaign.</p><div class="actions"><a class="btn" href="#work"><span data-edit="cta-label">View selected work</span> ↓</a><a class="btn alt" href="#contact">Book a intro call</a></div></div>
    <div class="portrait"><div class="frame"><img src="/templates/juno-arce.webp" alt="Juno Arce selected work"></div><span class="sticker">Open for projects · 2026</span></div>
  </section>
  <div class="ticker"><div><span>Brand identity</span><span>Campaign direction</span><span>Editorial</span><span>Packaging</span><span>Brand identity</span><span>Campaign direction</span><span>Editorial</span><span>Packaging</span></div></div>
  <section id="work" data-section="work">
    <div class="head"><div><p class="eyebrow">01 — Selected work</p><h2 data-edit="section-title">Recent projects.</h2></div><a class="btn alt" href="#contact">Full portfolio</a></div>
    <div class="grid">
      <article class="case"><div class="cover"><img src="/templates/juno-arce.webp" alt="Lumen case study"></div><div class="row"><div><h3>Lumen Skincare</h3><p>Identity, packaging, campaign</p></div><span>2026</span></div></article>
      <article class="case"><div class="cover tint"><strong>Onda</strong></div><div class="row"><div><h3>Onda Radio</h3><p>Art direction, motion, web</p></div><span>2025</span></div></article>
      <article class="case"><div class="cover tint" style="background:#1a1816;color:#fff"><strong style="color:#e65232">Casa</strong></div><div class="row"><div><h3>Casa Mirlo</h3><p>Hospitality brand system</p></div><span>2025</span></div></article>
      <article class="case"><div class="cover" style="background:#d8d0c2"><img src="/templates/boreo.webp" alt="Faro editorial"></div><div class="row"><div><h3>Faro Journal</h3><p>Editorial design, type</p></div><span>2024</span></div></article>
    </div>
  </section>
  <section id="about" class="about" data-section="about">
    <div><p class="eyebrow">02 — About</p><h2>Small studio energy. Senior hands.</h2></div>
    <div><p>I'm Juno, an independent designer working between brand and digital. After eight years inside agencies and in-house teams, I now partner directly with founders and creative leads.</p><p>Every engagement is hands-on: strategy, design and direction from the same person. No hand-offs, no telephone game.</p><div class="skills"><span>Brand identity <b>8 yrs</b></span><span>Art direction <b>7 yrs</b></span><span>Web design <b>6 yrs</b></span><span>Motion <b>5 yrs</b></span></div></div>
  </section>
  <section id="contact" class="contact" data-section="contact"><h2>Let's make something <span>worth saving.</span></h2><a href="mailto:hello@junoarce.studio">hello@junoarce.studio ↗</a></section>
  <footer><span>© 2026 Juno Arce</span><span>Instagram · Are.na · Read.cv</span></footer>
</div>
</body>
</html>`;

const RELAY = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Relay — Infrastructure for AI agents</title>
<style>
@font-face{font-family:'Onest';src:url('/fonts/onest-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{--bg:#060807;--ink:#f2f6ef;--muted:#8e9a8f;--accent:#c8ff3d;--accent-2:#111813;--radius:20px;--font-display:'Onest',system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-display);-webkit-font-smoothing:antialiased}a{color:inherit;text-decoration:none}
.wrap{width:min(1220px,92vw);margin:0 auto}header{display:flex;align-items:center;justify-content:space-between;padding:22px 0;font-size:14px}.brand{display:flex;align-items:center;gap:9px;font-weight:600;letter-spacing:-.02em;font-size:19px}.brand i{width:22px;height:22px;border-radius:7px;background:var(--accent);display:inline-block;position:relative}.brand i:after{content:"";position:absolute;inset:6px;border:2px solid #060807;border-radius:3px}
nav{display:flex;gap:28px;color:var(--muted)}.nav-cta{display:flex;gap:10px;align-items:center}.ghost{padding:10px 16px;border:1px solid rgba(242,246,239,.16);border-radius:999px}.solid{background:var(--accent);color:#081007;padding:10px 17px;border-radius:999px;font-weight:600}
.hero{position:relative;padding:96px 0 52px;overflow:hidden}.grid-bg{position:absolute;inset:0;background-image:linear-gradient(rgba(200,255,61,.07) 1px,transparent 1px),linear-gradient(90deg,rgba(200,255,61,.07) 1px,transparent 1px);background-size:56px 56px;mask-image:radial-gradient(ellipse at 50% 30%,#000 20%,transparent 72%);pointer-events:none}
.badge{display:inline-flex;align-items:center;gap:9px;border:1px solid rgba(200,255,61,.3);background:rgba(200,255,61,.07);color:var(--accent);padding:8px 14px;border-radius:999px;font-size:12px;letter-spacing:.06em}.badge:before{content:"";width:6px;height:6px;border-radius:50%;background:var(--accent);box-shadow:0 0 10px var(--accent)}
h1{font-size:clamp(52px,8vw,112px);line-height:.9;letter-spacing:-.065em;font-weight:500;margin:24px 0 24px;max-width:1020px}h1 span{color:var(--accent)}
.lede{max-width:620px;color:var(--muted);font-size:clamp(17px,1.8vw,21px);line-height:1.55;margin:0 0 30px}.hero-cta{display:flex;gap:12px;flex-wrap:wrap}.hero-cta a{display:inline-flex;align-items:center;gap:10px;padding:15px 23px;border-radius:999px;font-weight:600;font-size:15px}.primary{background:var(--accent);color:#081007}.secondary{border:1px solid rgba(242,246,239,.2)}.note{margin-top:16px;color:#6f7b71;font-size:13px}
.terminal{margin-top:52px;background:#0b100c;border:1px solid rgba(200,255,61,.15);border-radius:18px;overflow:hidden;box-shadow:0 30px 80px rgba(0,0,0,.45)}.term-top{display:flex;align-items:center;gap:8px;padding:13px 16px;border-bottom:1px solid rgba(242,246,239,.08);font-size:12px;color:#7f8d81}.dot{width:9px;height:9px;border-radius:50%;background:#29342b}.term-body{padding:22px;font-family:ui-monospace,'Cascadia Code',Consolas,monospace;font-size:13px;line-height:1.9;color:#b8c5b9}.term-body b{color:var(--accent);font-weight:500}.term-body .dim{color:#5f6d61}
.logos{display:flex;gap:34px;flex-wrap:wrap;align-items:center;padding:30px 0 50px;color:#6e7b70;font-size:13px;letter-spacing:.08em;text-transform:uppercase}.logos b{color:#a9b5aa;font-size:15px;letter-spacing:-.01em}
section{padding:80px 0}.head{max-width:720px;margin-bottom:42px}.eyebrow{color:var(--accent);font-size:12px;letter-spacing:.14em;text-transform:uppercase;margin:0 0 14px}h2{font-size:clamp(34px,5vw,62px);line-height:1;letter-spacing:-.055em;margin:0;font-weight:500}.head p{color:var(--muted);font-size:18px;line-height:1.6;margin:18px 0 0}
.features{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.feature{border:1px solid rgba(242,246,239,.1);background:linear-gradient(160deg,#0e140f,#080b09);border-radius:var(--radius);padding:26px;min-height:230px;display:flex;flex-direction:column;justify-content:space-between;transition:border-color .3s}.feature:hover{border-color:rgba(200,255,61,.35)}
.icon{width:38px;height:38px;border-radius:11px;background:rgba(200,255,61,.12);color:var(--accent);display:grid;place-items:center;font-weight:700}.feature h3{font-size:21px;letter-spacing:-.03em;margin:26px 0 8px;font-weight:500}.feature p{color:var(--muted);line-height:1.55;font-size:14px;margin:0}
.pricing{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.plan{border:1px solid rgba(242,246,239,.1);border-radius:22px;padding:28px;background:#0a0e0b}.plan.hot{border-color:var(--accent);background:linear-gradient(180deg,rgba(200,255,61,.09),#0a0e0b)}.plan h3{margin:0 0 6px;font-size:18px;font-weight:500}.plan .price{font-size:42px;letter-spacing:-.05em;margin:16px 0 4px;font-weight:500}.plan .per{color:var(--muted);font-size:13px}.plan ul{list-style:none;padding:0;margin:22px 0;display:grid;gap:10px;color:#c4cec5;font-size:14px}.plan li:before{content:"✓";color:var(--accent);margin-right:8px}.plan a{display:block;text-align:center;border:1px solid rgba(242,246,239,.2);padding:12px;border-radius:999px;font-weight:600;font-size:14px}.plan.hot a{background:var(--accent);color:#081007;border-color:var(--accent)}
.cta{background:var(--accent);color:#071007;border-radius:30px;padding:clamp(34px,6vw,72px);display:flex;justify-content:space-between;gap:24px;align-items:end;flex-wrap:wrap;margin-bottom:64px}.cta h2{font-weight:600;max-width:760px}.cta a{background:#071007;color:#fff;padding:16px 24px;border-radius:999px;font-weight:600;white-space:nowrap}
footer{border-top:1px solid rgba(242,246,239,.1);display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:28px 0 46px;color:var(--muted);font-size:13px}
@media(max-width:900px){nav{display:none}.features,.pricing{grid-template-columns:1fr}.ghost{display:none}}
</style>
</head>
<body>
<div class="wrap">
  <header><a class="brand" href="#"><i></i>Relay</a><nav><a href="#product">Product</a><a href="#pricing">Pricing</a><a href="#docs">Docs</a><a href="#customers">Customers</a></nav><div class="nav-cta"><a class="ghost" href="#">Sign in</a><a class="solid" href="#pricing">Start free</a></div></header>
  <section class="hero" data-section="hero"><div class="grid-bg"></div><span class="badge">Now in public beta · SOC 2 Type II</span><h1 data-edit="headline">Ship agents that <span>finish the job.</span></h1><p class="lede" data-edit="subheadline">Relay gives your AI agents durable execution, tool routing and human approvals — without the queue plumbing, retries and observability you'd otherwise build from scratch.</p><div class="hero-cta"><a class="primary" href="#pricing"><span data-edit="cta-label">Start building free</span> →</a><a class="secondary" href="#docs">Read the docs</a></div><p class="note">No credit card required · 10,000 runs free every month</p>
  <div class="terminal"><div class="term-top"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span style="margin-left:8px">relay — production</span></div><div class="term-body"><span class="dim">$</span> relay deploy ./agents/research.ts<br><b>✓</b> workflow registered <span class="dim">research-agent@0.4.2</span><br><b>✓</b> tools connected <span class="dim">web.search, crm.lookup, slack.post</span><br><b>✓</b> live at <span style="color:#fff">relay.run/abhibhi/research-agent</span></div></div>
  </section>
  <div class="logos"><span>Trusted by teams at</span><b>Northstar</b><b>Kanso</b><b>Plain</b><b>Orbit</b><b>Vela</b></div>
  <section id="product" data-section="features"><div class="head"><p class="eyebrow">01 — The platform</p><h2 data-edit="section-title">Everything between the prompt and production.</h2><p>Reliable runs, real tools and full traces — in one small API.</p></div><div class="features"><article class="feature"><span class="icon">↻</span><div><h3>Durable execution</h3><p>Every step is checkpointed. Crashes resume exactly where they stopped, never from the top.</p></div></article><article class="feature"><span class="icon">⌘</span><div><h3>Tool gateway</h3><p>Connect MCP servers and internal APIs once. We handle auth, retries and rate limits.</p></div></article><article class="feature"><span class="icon">◎</span><div><h3>Human approvals</h3><p>Pause any run for a review. Resume with one click from Slack or the dashboard.</p></div></article></div></section>
  <section id="pricing" data-section="pricing"><div class="head"><p class="eyebrow">02 — Pricing</p><h2>Start free. Scale when it matters.</h2></div><div class="pricing"><article class="plan"><h3>Hobby</h3><div class="price">₹0</div><span class="per">10k runs / month</span><ul><li>3 workflows</li><li>Community support</li><li>7-day trace history</li></ul><a href="#">Start free</a></article><article class="plan hot"><h3>Team</h3><div class="price">₹2,400</div><span class="per">per month · 250k runs</span><ul><li>Unlimited workflows</li><li>Human approvals in Slack</li><li>30-day traces & alerts</li></ul><a href="#">Start 14-day trial</a></article><article class="plan"><h3>Scale</h3><div class="price">Custom</div><span class="per">annual billing</span><ul><li>Dedicated capacity</li><li>SSO & audit logs</li><li>99.99% uptime SLA</li></ul><a href="#">Talk to sales</a></article></div></section>
  <section id="customers"><div class="cta"><h2>Your next agent shouldn't need a platform team.</h2><a href="#pricing">Start building free ↗</a></div></section>
  <footer><span>© 2026 Relay Labs, Inc.</span><span>Status · Security · Changelog</span><span>X · GitHub · Discord</span></footer>
</div>
</body>
</html>`;

const BOREO = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Børeo — Slow stays in Tuscan hills</title>
<style>
@font-face{font-family:'Onest';src:url('/fonts/onest-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{--bg:#e9e3d6;--ink:#1e2b21;--muted:#697165;--accent:#394a38;--accent-2:#d8a556;--radius:26px;--font-display:'Onest',system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-display);-webkit-font-smoothing:antialiased}a{color:inherit;text-decoration:none}
.wrap{width:min(1220px,92vw);margin:0 auto}header{display:flex;justify-content:space-between;align-items:center;padding:24px 0;font-size:14px}.brand{font-weight:600;letter-spacing:.02em;font-size:21px}.brand span{color:var(--accent-2)}nav{display:flex;gap:26px;color:#4e5a4f}.book{background:var(--ink);color:#fff;padding:11px 19px;border-radius:999px;font-weight:500}
.hero{display:grid;grid-template-columns:.95fr 1.05fr;gap:36px;align-items:center;padding:34px 0 72px}.kicker{font-size:12px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin:0 0 20px}
h1{font-size:clamp(52px,7.6vw,112px);line-height:.88;letter-spacing:-.065em;margin:0 0 26px;font-weight:500}h1 em{font-style:italic;font-weight:400;color:var(--accent-2)}
.lede{font-size:clamp(17px,1.7vw,21px);line-height:1.55;color:#455046;max-width:480px;margin:0 0 28px}.cta{display:inline-flex;align-items:center;gap:10px;background:var(--accent);color:#fff;padding:16px 24px;border-radius:999px;font-weight:500;font-size:15px}
.hero-visual{position:relative}.hero-visual .photo{aspect-ratio:5/4;border-radius:30px;overflow:hidden;background:var(--accent);box-shadow:0 34px 70px rgba(30,43,33,.22)}.hero-visual img{width:100%;height:100%;object-fit:cover;display:block}
.float{position:absolute;left:-22px;bottom:28px;background:#f6f1e7;border-radius:18px;padding:16px 18px;box-shadow:0 16px 40px rgba(30,43,33,.18);font-size:13px;line-height:1.4;min-width:190px}.float b{display:block;font-size:20px;letter-spacing:-.03em;margin-bottom:2px}.float span{color:var(--muted)}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;padding:26px 0 70px;border-top:1px solid rgba(30,43,33,.16)}.stat b{display:block;font-size:31px;letter-spacing:-.04em;font-weight:500}.stat span{font-size:13px;color:var(--muted)}
section{padding:70px 0}.head{display:flex;justify-content:space-between;align-items:end;gap:24px;margin-bottom:34px;flex-wrap:wrap}.eyebrow{font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:var(--accent-2);font-weight:600;margin:0 0 12px}h2{font-size:clamp(34px,5vw,62px);line-height:1;letter-spacing:-.055em;font-weight:500;margin:0}
.rooms{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}.room{background:#f4efe5;border-radius:24px;overflow:hidden;border:1px solid rgba(30,43,33,.1)}.room .top{height:200px;background:linear-gradient(135deg,var(--accent),#6e7c62);position:relative;display:grid;place-items:center;color:#f4efe5;font-size:42px;letter-spacing:-.06em}.room:nth-child(2) .top{background:linear-gradient(135deg,#ba7f3f,#e0b06c)}.room:nth-child(3) .top{background:linear-gradient(135deg,#33464a,#6c8b8e)}
.room .body{padding:22px}.room h3{font-size:23px;letter-spacing:-.03em;margin:0 0 6px;font-weight:500}.room p{margin:0 0 16px;color:var(--muted);font-size:14px;line-height:1.5}.room .price{display:flex;justify-content:space-between;align-items:center;font-size:14px;font-weight:600}.room .price a{border-bottom:1px solid currentColor;padding-bottom:2px;font-weight:500}
.experience{display:grid;grid-template-columns:1fr 1fr;gap:40px;align-items:center;background:var(--accent);color:#f1eadc;border-radius:32px;padding:clamp(28px,5vw,64px);margin:20px 0 60px}.experience h2{color:#f1eadc}.experience h2 span{color:var(--accent-2)}.experience p{color:rgba(241,234,220,.76);line-height:1.65;font-size:16px}.list{list-style:none;padding:0;margin:0;display:grid;gap:12px}.list li{display:flex;gap:12px;align-items:baseline;border-bottom:1px solid rgba(241,234,220,.16);padding-bottom:12px;font-size:15px}.list b{color:var(--accent-2);font-weight:500}
footer{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:28px 0 46px;border-top:1px solid rgba(30,43,33,.16);font-size:13px;color:var(--muted)}
@media(max-width:900px){nav{display:none}.hero,.experience{grid-template-columns:1fr}.rooms{grid-template-columns:1fr}.stats{grid-template-columns:1fr 1fr}.float{left:12px}}
</style>
</head>
<body>
<div class="wrap">
  <header><a class="brand" href="#">Børeo<span>.</span></a><nav><a href="#rooms">Stay</a><a href="#experience">Experience</a><a href="#journal">Journal</a><a href="#contact">Contact</a></nav><a class="book" href="#rooms">Check availability</a></header>
  <section class="hero" data-section="hero">
    <div><p class="kicker">Val d'Orcia · Tuscany · 9 suites</p><h1 data-edit="headline">Slow stays in the <em>Tuscan hills.</em></h1><p class="lede" data-edit="subheadline">A restored 17th-century farmhouse with long lunches, a saltwater pool and nowhere you need to be before sunset.</p><a class="cta" href="#rooms"><span data-edit="cta-label">Explore the suites</span> →</a></div>
    <div class="hero-visual"><div class="photo"><img src="/templates/boreo.webp" alt="Børeo farmhouse in Tuscany"></div><div class="float"><b>From €340 / night</b><span>Breakfast, bikes & pool included</span></div></div>
  </section>
  <div class="stats"><div class="stat"><b>9</b><span>Quiet suites</span></div><div class="stat"><b>42 ha</b><span>Olive groves & vines</span></div><div class="stat"><b>4.96</b><span>Guest rating</span></div><div class="stat"><b>18 min</b><span>To Montalcino</span></div></div>
  <section id="rooms" data-section="rooms"><div class="head"><div><p class="eyebrow">01 — Stay</p><h2 data-edit="section-title">Rooms with nothing to prove.</h2></div><a class="cta" style="background:transparent;color:var(--ink);border:1px solid rgba(30,43,33,.25)" href="#contact">View all suites</a></div><div class="rooms"><article class="room"><div class="top">01</div><div class="body"><h3>Olive Suite</h3><p>King bed, private terrace facing the west vineyard and a deep stone bath.</p><div class="price"><span>€340 / night</span><a href="#contact">Book →</a></div></div></article><article class="room"><div class="top">02</div><div class="body"><h3>Loft Suite</h3><p>Split-level loft under original timber beams. Roll-top tub and record player.</p><div class="price"><span>€390 / night</span><a href="#contact">Book →</a></div></div></article><article class="room"><div class="top">03</div><div class="body"><h3>Garden Suite</h3><p>Ground-floor suite opening onto the rose garden. perfect for slow mornings.</p><div class="price"><span>€360 / night</span><a href="#contact">Book →</a></div></div></article></div></section>
  <section id="experience" class="experience" data-section="experience"><div><p class="eyebrow">02 — The Børeo day</p><h2>Nothing on the agenda. <span>Everything on the table.</span></h2></div><div><p>Mornings start with coffee from the valley and fruit from the garden. Afternoons drift between the pool, the vines and a book in the shade. Dinners are long, seasonal and served family-style under the pergola.</p><ul class="list"><li><b>08:30</b> Garden breakfast, baked each morning</li><li><b>11:00</b> E-bike ride to a hilltop village</li><li><b>16:00</b> Wine tasting with our sommelier</li><li><b>20:00</b> Four-course dinner under the pergola</li></ul></div></section>
  <section id="contact"><div class="head"><div><p class="eyebrow">03 — Plan your stay</p><h2 data-edit="section-title">Come stay a little longer.</h2></div><a class="cta" href="mailto:stay@boreo.it">stay@boreo.it ↗</a></div></section>
  <footer><span>© 2026 Børeo Agriturismo</span><span>Località Børeo 12, Montalcino (SI)</span><span>Instagram · Journal</span></footer>
</div>
</body>
</html>`;

const HALBACH = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Halbach — Clinical intelligence for metabolic health</title>
<style>
@font-face{font-family:'Onest';src:url('/fonts/onest-latin.woff2') format('woff2');font-weight:100 900;font-display:swap}
:root{--bg:#f4f8fb;--ink:#0e2233;--muted:#5f7488;--accent:#0d6ff0;--accent-2:#d7ecff;--radius:22px;--font-display:'Onest',system-ui,sans-serif}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font-family:var(--font-display);-webkit-font-smoothing:antialiased}a{color:inherit;text-decoration:none}
.wrap{width:min(1220px,92vw);margin:0 auto}header{display:flex;align-items:center;justify-content:space-between;padding:22px 0;font-size:14px}.brand{display:flex;align-items:center;gap:9px;font-size:19px;font-weight:700;letter-spacing:-.03em}.brand i{width:23px;height:23px;border-radius:8px;background:var(--accent);display:grid;place-items:center;color:#fff;font-style:normal;font-size:14px;font-weight:700}
nav{display:flex;gap:26px;color:#42596e}.cta{display:inline-flex;align-items:center;gap:9px;background:var(--accent);color:#fff;padding:11px 18px;border-radius:999px;font-weight:600;font-size:14px}.cta.ghost{background:transparent;color:var(--ink);border:1px solid rgba(14,34,51,.18)}
.hero{display:grid;grid-template-columns:1.05fr .95fr;gap:40px;align-items:center;padding:60px 0 74px}.kicker{display:inline-flex;align-items:center;gap:8px;background:var(--accent-2);color:var(--accent);padding:7px 13px;border-radius:999px;font-size:12px;font-weight:600;letter-spacing:.04em}
h1{font-size:clamp(48px,7vw,96px);line-height:.92;letter-spacing:-.06em;margin:22px 0 22px;font-weight:600}h1 span{color:var(--accent)}
.lede{font-size:clamp(17px,1.7vw,21px);line-height:1.55;color:#486075;max-width:540px;margin:0 0 28px}.hero-cta{display:flex;gap:12px;flex-wrap:wrap}.hero-cta a{padding:14px 22px;border-radius:999px;font-weight:600;font-size:15px}.fine{margin-top:16px;font-size:12px;color:#73889b}
.dashboard{background:#fff;border:1px solid #d9e5ef;border-radius:26px;padding:18px;box-shadow:0 28px 70px rgba(13,111,240,.13)}.dash-head{display:flex;justify-content:space-between;align-items:center;padding:4px 6px 14px;font-size:13px;color:var(--muted)}.live{color:#12805c;background:#e6f7f0;padding:5px 10px;border-radius:999px;font-size:11px;font-weight:600}.dash-hero{background:linear-gradient(135deg,#0c2c4c,#0d6ff0);color:#fff;border-radius:18px;padding:22px;display:flex;justify-content:space-between;gap:18px;align-items:end}.dash-hero small{opacity:.7;font-size:12px}.dash-hero b{display:block;font-size:44px;letter-spacing:-.05em;line-height:1;margin:8px 0 2px;font-weight:600}.dash-hero span{font-size:12px;opacity:.8}.ring{width:70px;height:70px;border-radius:50%;border:8px solid rgba(255,255,255,.22);border-top-color:#9fe0ff;display:grid;place-items:center;font-size:13px;font-weight:600}
.dash-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:12px}.mini{border:1px solid #e2ebf3;border-radius:14px;padding:14px}.mini span{font-size:12px;color:var(--muted)}.mini b{display:block;font-size:24px;letter-spacing:-.04em;margin:6px 0 2px}.mini em{font-style:normal;font-size:11px;color:#12805c}
.bar{height:74px;display:flex;align-items:end;gap:7px;margin-top:12px;padding:12px;border:1px solid #e2ebf3;border-radius:14px;background:#fbfdff}.bar i{flex:1;border-radius:6px 6px 2px 2px;background:linear-gradient(#7fc0ff,#0d6ff0);opacity:.86}.bar i:nth-child(2n){opacity:.45}
section{padding:76px 0}.head{max-width:720px;margin-bottom:38px}.eyebrow{color:var(--accent);font-size:12px;letter-spacing:.12em;text-transform:uppercase;font-weight:700;margin:0 0 12px}h2{font-size:clamp(34px,5vw,60px);line-height:1;letter-spacing:-.055em;margin:0;font-weight:600}.head p{color:var(--muted);font-size:18px;line-height:1.6;margin:16px 0 0}
.pillars{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}.pillar{background:#fff;border:1px solid #dde8f1;border-radius:var(--radius);padding:26px}.pillar .num{width:36px;height:36px;border-radius:11px;background:var(--accent-2);color:var(--accent);display:grid;place-items:center;font-weight:700}.pillar h3{margin:24px 0 8px;font-size:21px;letter-spacing:-.03em}.pillar p{margin:0;color:var(--muted);line-height:1.6;font-size:15px}
.evidence{display:grid;grid-template-columns:1fr 1fr;gap:18px}.quote{background:#0e2233;color:#fff;border-radius:26px;padding:34px;display:flex;flex-direction:column;justify-content:space-between;min-height:260px}.quote p{font-size:22px;line-height:1.4;letter-spacing:-.025em;margin:0 0 26px}.quote b{font-size:14px;font-weight:600}.quote span{font-size:12px;color:#9fb4c7}.metrics{background:var(--accent-2);border-radius:26px;padding:30px;display:grid;grid-template-columns:1fr 1fr;gap:22px}.metric b{display:block;font-size:42px;letter-spacing:-.05em;color:var(--accent)}.metric span{font-size:13px;color:#40617d;line-height:1.4;display:block;margin-top:4px}
.cta-band{background:var(--ink);color:#fff;border-radius:30px;padding:clamp(34px,6vw,70px);display:flex;justify-content:space-between;align-items:end;gap:24px;flex-wrap:wrap;margin-bottom:64px}.cta-band h2{color:#fff;max-width:740px}.cta-band h2 span{color:#7fc0ff}.cta-band a{background:#fff;color:var(--ink);padding:16px 24px;border-radius:999px;font-weight:600;white-space:nowrap}
footer{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;padding:26px 0 46px;border-top:1px solid #d9e5ef;font-size:12px;color:#6b8194}
@media(max-width:900px){nav{display:none}.hero,.evidence{grid-template-columns:1fr}.pillars{grid-template-columns:1fr}}
</style>
</head>
<body>
<div class="wrap">
  <header><a class="brand" href="#"><i>H</i>Halbach</a><nav><a href="#platform">Platform</a><a href="#evidence">Evidence</a><a href="#clinicians">For clinicians</a><a href="#pricing">Pricing</a></nav><div style="display:flex;gap:10px;align-items:center"><a href="#">Sign in</a><a class="cta" href="#contact">Book a demo</a></div></header>
  <section class="hero" data-section="hero">
    <div><span class="kicker">Metabolic care · Clinically validated</span><h1 data-edit="headline">See the whole <span>metabolic picture.</span></h1><p class="lede" data-edit="subheadline">Halbach turns continuous glucose, labs and lifestyle signals into clear, reimbursable care plans for clinicians and their patients.</p><div class="hero-cta"><a class="cta" href="#contact"><span data-edit="cta-label">Book a 20-min demo</span> →</a><a class="cta ghost" href="#evidence">Read the evidence</a></div><p class="fine">HIPAA & GDPR ready · SOC 2 Type II · No patient data used to train models</p></div>
    <div class="dashboard" aria-label="Halbach clinician dashboard preview"><div class="dash-head"><span>Patient overview · Week 12</span><span class="live">● In range 86%</span></div><div class="dash-hero"><div><small>Time in target range</small><b>86%</b><span>+19 pts since baseline</span></div><div class="ring">A1c<br>5.9</div></div><div class="dash-grid"><div class="mini"><span>Fasting glucose</span><b>94 mg/dL</b><em>↓ 18% vs baseline</em></div><div class="mini"><span>Triglycerides</span><b>112 mg/dL</b><em>↓ 27% vs baseline</em></div></div><div class="bar"><i style="height:35%"></i><i style="height:48%"></i><i style="height:42%"></i><i style="height:57%"></i><i style="height:52%"></i><i style="height:66%"></i><i style="height:62%"></i><i style="height:74%"></i><i style="height:70%"></i><i style="height:82%"></i><i style="height:78%"></i><i style="height:90%"></i></div></div>
  </section>
  <section id="platform" data-section="features"><div class="head"><p class="eyebrow">01 — The platform</p><h2 data-edit="section-title">Built for the 15-minute visit.</h2><p>Everything a clinician needs to act on metabolic data — without another dashboard to babysit.</p></div><div class="pillars"><article class="pillar"><span class="num">01</span><h3>Unified signals</h3><p>CGM, labs, wearables and patient-reported outcomes normalised into one longitudinal timeline.</p></article><article class="pillar"><span class="num">02</span><h3>Protocol suggestions</h3><p>Evidence-based nutrition, movement and medication considerations — always reviewed and signed by the clinician.</p></article><article class="pillar"><span class="num">03</span><h3>Reimbursable documentation</h3><p>Progress notes and care-plan summaries generated in your billing format, ready for sign-off.</p></article></div></section>
  <section id="evidence" data-section="evidence"><div class="head"><p class="eyebrow">02 — Evidence</p><h2>Outcomes, not dashboards.</h2></div><div class="evidence"><div class="quote"><p>“Halbach cut our chart review time in half and helped 7 in 10 patients move their A1c in the first 90 days.”</p><div><b>Dr. Meera Iyer</b><br><span>Medical Director, Northline Metabolic Clinic</span></div></div><div class="metrics"><div class="metric"><b>−1.2%</b><span>Mean A1c reduction at 6 months across 412 patients</span></div><div class="metric"><b>86%</b><span>Median time in target glucose range at week 12</span></div><div class="metric"><b>2.4×</b><span>More patients reaching remission criteria</span></div><div class="metric"><b>48 hrs</b><span>Average onboarding time for a new clinic</span></div></div></div></section>
  <section id="contact"><div class="cta-band"><h2>Give every patient a <span>clearer next step.</span></h2><a href="mailto:hello@halbach.health">Book a demo ↗</a></div></section>
  <footer><span>© 2026 Halbach Health, Inc.</span><span>Privacy · Security · Clinical evidence</span><span>LinkedIn · Contact</span></footer>
</div>
</body>
</html>`;

export const SEED_TEMPLATES: SeedTemplate[] = [
  {
    slug: "kova",
    title: "Kova",
    description: "A loud, editorial fashion storefront with a cobalt hero, drop marquee and product grid built to move product.",
    category: "E-commerce",
    framework: "HTML + Next.js",
    tier: "free",
    thumbnail_url: "/templates/kova.webp",
    prompt_text: "Build a bold fashion e-commerce landing page called Kova with a cobalt hero, acid-lime accents, oversized editorial type, a drop marquee and a three-product grid.",
    tags: ["ecommerce", "fashion", "bold", "marquee"],
    is_featured: true,
    html: KOVA,
  },
  {
    slug: "nocturne",
    title: "Nocturne",
    description: "A cinematic dark studio site with warm gold accents, project showcase, service index and booking CTA.",
    category: "Agency / Studio",
    framework: "HTML + Next.js",
    tier: "free",
    thumbnail_url: "/templates/nocturne.webp",
    prompt_text: "Build a moody creative studio site called Nocturne with a near-black canvas, warm gold details, oversized light typography and a numbered services list.",
    tags: ["agency", "studio", "dark", "gold"],
    is_featured: true,
    html: NOCTURNE,
  },
  {
    slug: "juno-arce",
    title: "Juno Arce",
    description: "A warm, personality-led portfolio for designers and art directors with case studies and availability cues.",
    category: "Portfolio",
    framework: "HTML + Next.js",
    tier: "free",
    thumbnail_url: "/templates/juno-arce.webp",
    prompt_text: "Build a warm editorial portfolio for designer Juno Arce with cream paper background, vermilion accents, oversized headline, case study grid and dark contact band.",
    tags: ["portfolio", "designer", "editorial", "warm"],
    is_featured: true,
    html: JUNO,
  },
  {
    slug: "relay",
    title: "Relay",
    description: "A developer-first SaaS landing page with terminal demo, feature grid, pricing tiers and acid-lime highlights.",
    category: "SaaS",
    framework: "HTML + Next.js",
    tier: "pro",
    thumbnail_url: "/templates/relay.webp",
    prompt_text: "Build a developer SaaS landing page called Relay with dark green-black canvas, acid-lime accent, grid backdrop, terminal code card, feature grid and three pricing tiers.",
    tags: ["saas", "developer", "ai", "terminal"],
    is_featured: true,
    html: RELAY,
  },
  {
    slug: "boreo",
    title: "Børeo",
    description: "A calm hospitality site for a Tuscan farmhouse stay with suite cards, slow-day itinerary and booking prompts.",
    category: "Hospitality / Travel",
    framework: "HTML + Next.js",
    tier: "pro",
    thumbnail_url: "/templates/boreo.webp",
    prompt_text: "Build a slow-luxury hospitality site for Børeo, a Tuscan farmhouse, with warm stone canvas, olive green and amber accents, floating booking card, stats strip and suite cards.",
    tags: ["hospitality", "travel", "hotel", "calm"],
    is_featured: false,
    html: BOREO,
  },
  {
    slug: "halbach",
    title: "Halbach",
    description: "A clinical health-tech site with patient dashboard preview, evidence metrics and a clear clinician booking flow.",
    category: "Health / Science",
    framework: "HTML + Next.js",
    tier: "enterprise",
    thumbnail_url: "/templates/halbach.webp",
    prompt_text: "Build a clinical health-tech landing page called Halbach with clean ice-blue canvas, medical blue accents, live patient dashboard preview, three care pillars and outcome metrics.",
    tags: ["health", "clinical", "b2b", "dashboard"],
    is_featured: false,
    html: HALBACH,
  },
];

export function templateReadme(title: string, slug: string): string {
  return `# ${title}\n\nStarter template \`${slug}\` for the ABHIBHIDEVELOPER Studio.\n\n## Files\n- \`index.html\` — the complete, self-contained page. Styles are inline so the preview is instant and the page can be hosted anywhere.\n- \`README.md\` — this file.\n\n## Editing\nUse the Studio chat to describe visual changes in plain English. Every AI edit creates a version snapshot you can roll back to.\n`;
}
