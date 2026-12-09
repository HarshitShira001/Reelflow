"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import styles from "./HomeExperience.module.css";

const examples = [
  { number: "01", title: "How solar panels turn light into power", tag: "PHYSICS · MOTION PREVIEW", color: "solar" },
  { number: "02", title: "Why the moon has phases", tag: "ASTRONOMY · MOTION PREVIEW", color: "moon" },
  { number: "03", title: "The surprising logic of binary search", tag: "COMPUTER SCIENCE · MOTION PREVIEW", color: "search" },
];

export default function HomeExperience() {
  const [playing, setPlaying] = useState(false);
  const [activeExample, setActiveExample] = useState(0);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const playTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stepsRef = useRef<HTMLDivElement>(null);
  const example = examples[activeExample];

  // Auto-stop playback after 7 seconds
  useEffect(() => {
    if (playing) {
      playTimerRef.current = setTimeout(() => setPlaying(false), 7100);
    }
    return () => {
      if (playTimerRef.current) clearTimeout(playTimerRef.current);
    };
  }, [playing]);

  // IntersectionObserver for scroll-triggered step animations
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add(styles.stepVisible);
            observer.unobserve(e.target);
          }
        });
      },
      { threshold: 0.18 }
    );
    const els = document.querySelectorAll("[data-scroll-step]");
    els.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);

  // Lock body scroll when mobile nav is open
  useEffect(() => {
    document.body.style.overflow = mobileNavOpen ? "hidden" : "";
    return () => { document.body.style.overflow = ""; };
  }, [mobileNavOpen]);

  const handlePlay = () => {
    if (playTimerRef.current) clearTimeout(playTimerRef.current);
    setPlaying((p) => !p);
  };

  const selectExample = (index: number) => {
    setActiveExample(index);
    setPlaying(false);
    if (playTimerRef.current) clearTimeout(playTimerRef.current);
  };

  return (
    <>
      {/* Skip link */}
      <a href="#main-content" className={styles.skipLink}>Skip to main content</a>

      <main className={styles.page} id="main-content">

        {/* ── HEADER ── */}
        <header className={styles.header} role="banner">
          <Link href="/" className={styles.brand} aria-label="ReelFlow home">
            <span className={styles.brandMark} aria-hidden="true">r.</span>
            <span>reel<span className={styles.brandLight}>flow</span></span>
          </Link>

          <nav className={styles.nav} aria-label="Main navigation">
            <a href="#how-it-works">How it works</a>
            <a href="#examples">Examples</a>
            <a href="#for-curious">For curious minds</a>
          </nav>

          <div className={styles.headerActions}>
            <Link className={styles.signIn} href="/sign-in">Sign in</Link>
            <Link className={styles.smallCta} href="/sign-up">
              Start creating <span aria-hidden="true">↗</span>
            </Link>
            <button
              className={styles.hamburger}
              type="button"
              onClick={() => setMobileNavOpen(true)}
              aria-label="Open navigation menu"
              aria-expanded={mobileNavOpen}
            >
              <span aria-hidden="true" /><span aria-hidden="true" /><span aria-hidden="true" />
            </button>
          </div>
        </header>

        {/* ── MOBILE NAV DRAWER ── */}
        <div
          className={`${styles.mobileNav} ${mobileNavOpen ? styles.mobileNavOpen : ""}`}
          role="dialog"
          aria-modal="true"
          aria-label="Navigation menu"
        >
          <div className={styles.mobileNavTop}>
            <Link href="/" className={styles.brand} onClick={() => setMobileNavOpen(false)}>
              <span className={styles.brandMark} aria-hidden="true">r.</span>
              <span>reel<span className={styles.brandLight}>flow</span></span>
            </Link>
            <button
              className={styles.mobileNavClose}
              type="button"
              onClick={() => setMobileNavOpen(false)}
              aria-label="Close navigation menu"
            >✕</button>
          </div>
          <nav className={styles.mobileNavLinks} aria-label="Mobile navigation">
            <a href="#how-it-works" onClick={() => setMobileNavOpen(false)}>How it works</a>
            <a href="#examples" onClick={() => setMobileNavOpen(false)}>Examples</a>
            <a href="#for-curious" onClick={() => setMobileNavOpen(false)}>For curious minds</a>
          </nav>
          <div className={styles.mobileNavFooter}>
            <Link className={styles.signIn} href="/sign-in" onClick={() => setMobileNavOpen(false)}>Sign in</Link>
            <Link className={styles.primaryCta} href="/sign-up" onClick={() => setMobileNavOpen(false)}>
              Start creating <span aria-hidden="true">↗</span>
            </Link>
          </div>
        </div>
        {mobileNavOpen && (
          <div
            className={styles.mobileNavOverlay}
            onClick={() => setMobileNavOpen(false)}
            aria-hidden="true"
          />
        )}

        {/* ── HERO ── */}
        <section className={styles.hero} aria-labelledby="hero-title">
          {/* Left: Copy */}
          <div className={styles.heroCopy}>
            <div className={styles.eyebrow}>
              <span className={styles.eyebrowDot} aria-hidden="true" />
              IDEAS, MADE UNDERSTANDABLE
            </div>
            <h1 id="hero-title">
              Big ideas.<br />
              <em>Beautifully</em><br />
              explained.
            </h1>
            <p className={styles.heroText}>
              Turn the things you wonder about into short, cinematic videos that make the complicated click.
            </p>
            <div className={styles.heroActions}>
              <Link className={styles.primaryCta} href="/sign-up">
                Make your first video <span aria-hidden="true">↗</span>
              </Link>
              <a className={styles.watchLink} href="#examples">
                <span className={styles.playTiny} aria-hidden="true">▶</span>
                See what&apos;s possible
              </a>
            </div>
            <div className={styles.heroFootnote}>
              <span aria-hidden="true">✦</span> From a question to a story worth watching.
            </div>
          </div>

          {/* Right: Phone Bezel Preview */}
          <div className={styles.previewWrapper}>
            {/* Floating scene chips */}
            <div className={styles.sceneChips} aria-hidden="true">
              <span className={styles.sceneChip}>01 · Hook</span>
              <span className={styles.sceneChip}>02 · Build</span>
              <span className={styles.sceneChip}>03 · Reveal</span>
            </div>

            {/* Phone bezel */}
            <div className={`${styles.phoneBezel} ${playing ? styles.isPlaying : ""}`} data-scene={example.color}>
              <div className={styles.phoneNotch} aria-hidden="true" />

              {/* Video chrome header */}
              <div className={styles.previewTop}>
                <span><i className={styles.liveDot} aria-hidden="true" /> A LITTLE BIG IDEA</span>
                <span>{example.tag}</span>
              </div>

              {/* Animated SVG art */}
              <div className={styles.art} aria-hidden="true">
                <div className={styles.artGlow} />
                {example.color === "solar" ? <SolarArt /> : example.color === "moon" ? <MoonArt /> : <SearchArt />}
                <div className={styles.artCaption}>{example.title}</div>
              </div>

              {/* Video player chrome */}
              <div className={styles.player}>
                <button
                  className={styles.playButton}
                  type="button"
                  onClick={handlePlay}
                  aria-label={playing ? "Pause animated example" : "Play animated example"}
                  aria-pressed={playing}
                >
                  <span aria-hidden="true">{playing ? "Ⅱ" : "▶"}</span>
                </button>
                <div className={styles.track} aria-label={playing ? "Example preview playing" : "Example preview paused"}>
                  <div className={styles.trackLine}><span /></div>
                  <div className={styles.trackLabels}>
                    <span>{playing ? "An idea, in motion…" : "An idea, ready to explore"}</span>
                    <span>PREVIEW</span>
                  </div>
                </div>
                <span className={styles.soundIcon} aria-hidden="true">MOTION</span>
              </div>

              {/* Video chrome footer */}
              <div className={styles.previewBottom}>
                <span><b>{examples[activeExample].number}</b> / {examples.length.toString().padStart(2, "0")}</span>
                <span>MADE TO MAKE SENSE</span>
              </div>

              <div className={styles.phoneHomeBar} aria-hidden="true" />
            </div>

            {/* Decorative ambient orb */}
            <div className={styles.heroOrb} aria-hidden="true" />
          </div>
        </section>

        {/* ── TRUST STRIP ── */}
        <section className={styles.trust} aria-label="Content topics">
          <p>FOR THE QUESTIONS THAT STICK WITH YOU</p>
          <div>
            <span>Science</span><i aria-hidden="true" />
            <span>Technology</span><i aria-hidden="true" />
            <span>Ideas</span><i aria-hidden="true" />
            <span>Everyday wonder</span>
          </div>
        </section>

        {/* ── HOW IT WORKS ── */}
        <section id="how-it-works" className={styles.process} aria-labelledby="process-title">
          <div className={styles.sectionIntro}>
            <span className={styles.kicker}>A CLEARER WAY TO CREATE</span>
            <h2 id="process-title">From &ldquo;I wonder&rdquo;<br />to <em>&ldquo;oh, I get it.&rdquo;</em></h2>
          </div>
          <div className={styles.steps} ref={stepsRef}>
            <article data-scroll-step>
              <span className={styles.stepNo}>01</span>
              <div className={styles.stepIcon} aria-hidden="true">✳</div>
              <h3>Start with a question</h3>
              <p>Bring a curiosity, a concept, or that thing you&apos;ve been trying to explain.</p>
            </article>
            <article data-scroll-step>
              <span className={styles.stepNo}>02</span>
              <div className={styles.stepIcon} aria-hidden="true">⌁</div>
              <h3>Shape the story</h3>
              <p>Build a thoughtful storyboard. Refine the words and visuals until they feel right.</p>
            </article>
            <article data-scroll-step>
              <span className={styles.stepNo}>03</span>
              <div className={styles.stepIcon} aria-hidden="true">▷</div>
              <h3>See it come alive</h3>
              <p>Turn your approved story into a narrated video made for the way people watch.</p>
            </article>
          </div>
        </section>

        {/* ── EXAMPLES ── */}
        <section id="examples" className={styles.examples} aria-labelledby="examples-title">
          <div className={styles.examplesHeading}>
            <div>
              <span className={styles.kicker}>TAKE A CLOSER LOOK</span>
              <h2 id="examples-title">Wonder, <em>in motion.</em></h2>
            </div>
            <p>One question can open up a whole new way of seeing things.</p>
          </div>
          <div className={styles.exampleList} role="group" aria-label="Choose an animated example">
            {examples.map((item, index) => (
              <button
                type="button"
                key={item.number}
                className={`${styles.exampleItem} ${activeExample === index ? styles.exampleActive : ""}`}
                onClick={() => selectExample(index)}
                aria-pressed={activeExample === index}
              >
                <span className={styles.exampleNumber}>{item.number}</span>
                <span className={styles.exampleTitle}>{item.title}</span>
                <span className={styles.exampleTag}>{item.tag}</span>
                <span className={styles.exampleArrow} aria-hidden="true">↗</span>
              </button>
            ))}
          </div>
          <p className={styles.exampleNote}>
            Explore the animated preview above. Your own videos start with a story you review and approve.
          </p>
        </section>

        {/* ── CLOSING CTA ── */}
        <section id="for-curious" className={styles.closing} aria-labelledby="closing-title">
          <div className={styles.closingMark} aria-hidden="true">✳</div>
          <span className={styles.kicker}>YOUR NEXT &ldquo;OH!&rdquo; MOMENT</span>
          <h2 id="closing-title">What have you<br /><em>wondered about?</em></h2>
          <p>Bring the question. We&apos;ll help you find the story inside it.</p>
          <Link className={styles.primaryCta} href="/sign-up">
            Let&apos;s make it clear <span aria-hidden="true">↗</span>
          </Link>
        </section>

        {/* ── FOOTER ── */}
        <footer className={styles.footer} role="contentinfo">
          <Link href="/" className={styles.brand}>
            <span className={styles.brandMark} aria-hidden="true">r.</span>
            <span>reel<span className={styles.brandLight}>flow</span></span>
          </Link>
          <span>Made for minds that never stop asking why.</span>
          <Link href="/sign-in">Your workspace <span aria-hidden="true">↗</span></Link>
        </footer>
      </main>
    </>
  );
}

/* ── SVG Art Components ── */

function SolarArt() {
  return (
    <svg className={styles.illustration} viewBox="0 0 620 400" role="img" aria-label="Animated illustration of sunlight becoming electricity through a solar panel">
      <defs>
        <linearGradient id="panel-g" x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="#93d3bd" stopOpacity=".8" />
          <stop offset="1" stopColor="#296957" stopOpacity=".25" />
        </linearGradient>
        <radialGradient id="sun-g">
          <stop stopColor="#f8d58d" />
          <stop offset="1" stopColor="#edac55" stopOpacity=".1" />
        </radialGradient>
      </defs>
      <circle cx="450" cy="102" r="64" fill="url(#sun-g)" />
      <circle cx="450" cy="102" r="29" fill="#f1c66f" />
      <path className={styles.sunBeam} d="M426 130 274 286M453 132 362 300M477 126 452 282" stroke="#f3cb7e" strokeWidth="2" strokeDasharray="7 11" />
      <g transform="translate(110 175) skewY(-12)">
        <rect width="310" height="130" rx="8" fill="#17231f" stroke="#93d3bd" strokeOpacity=".8" strokeWidth="2" />
        <path d="M103 0v130M206 0v130M0 43h310M0 87h310" stroke="#76b5a0" strokeOpacity=".48" />
        <path d="M14 15h282v13H14z" fill="url(#panel-g)" opacity=".6" />
      </g>
      <path className={styles.energyLine} d="M255 319c55 31 112 29 166 7s86-16 121 3" fill="none" stroke="#93d3bd" strokeWidth="3" strokeDasharray="3 11" strokeLinecap="round" />
      <circle className={styles.energyDot} cx="255" cy="319" r="5" fill="#ffe4a5" />
      <circle className={styles.energyDot2} cx="536" cy="329" r="5" fill="#93d3bd" />
      <g transform="translate(493 282)">
        <rect x="0" y="0" width="56" height="69" rx="7" fill="#1d201e" stroke="#76b5a0" />
        <path d="M17 27h22m-11-11v22" stroke="#93d3bd" strokeWidth="2" />
        <path d="M17 49h22" stroke="#76b5a0" strokeWidth="2" opacity=".6" />
      </g>
      <circle cx="115" cy="112" r="3" fill="#93d3bd" />
      <circle cx="533" cy="184" r="2" fill="#ffe3a2" />
      <circle cx="350" cy="82" r="2" fill="#93d3bd" />
    </svg>
  );
}

function MoonArt() {
  return (
    <svg className={styles.illustration} viewBox="0 0 620 400" role="img" aria-label="Animated illustration of moon phases orbiting Earth">
      <defs>
        <radialGradient id="earth-g">
          <stop stopColor="#93d3bd" />
          <stop offset="1" stopColor="#1d3d35" />
        </radialGradient>
        <radialGradient id="moon-g">
          <stop stopColor="#fff0c8" />
          <stop offset="1" stopColor="#b6a981" />
        </radialGradient>
      </defs>
      <ellipse cx="310" cy="205" rx="210" ry="108" fill="none" stroke="#76b5a0" strokeOpacity=".32" strokeDasharray="3 9" />
      <circle cx="310" cy="205" r="66" fill="url(#earth-g)" />
      <path d="M280 161q28 12 10 33l-17 13 29 18 9 35M333 145l-5 25 24 10-12 25 22 19" stroke="#93d3bd" strokeOpacity=".62" strokeWidth="9" fill="none" />
      <g fill="url(#moon-g)">
        <circle cx="105" cy="205" r="20" /><circle cx="162" cy="129" r="19" />
        <circle cx="310" cy="97" r="18" /><circle cx="458" cy="129" r="19" />
        <circle cx="515" cy="205" r="20" /><circle cx="458" cy="281" r="19" />
        <circle cx="310" cy="313" r="18" /><circle cx="162" cy="281" r="19" />
      </g>
      <path d="M108 180a25 25 0 0 1 0 50 22 22 0 0 0 0-50M163 109a23 23 0 0 1 0 40 19 19 0 0 0 0-40M458 105a23 23 0 0 0 0 48 21 21 0 0 1 0-48M515 180a25 25 0 0 0 0 50 22 22 0 0 1 0-50" fill="#d7c89e" opacity=".9" />
      <circle cx="128" cy="82" r="2" fill="#fff0c8" /><circle cx="528" cy="95" r="3" fill="#93d3bd" />
      <circle cx="387" cy="78" r="2" fill="#fff0c8" /><circle cx="220" cy="326" r="2" fill="#93d3bd" />
    </svg>
  );
}

function SearchArt() {
  return (
    <svg className={styles.illustration} viewBox="0 0 620 400" role="img" aria-label="Animated illustration of binary search narrowing down a sequence">
      <g transform="translate(55 138)">
        {Array.from({ length: 9 }, (_, index) => (
          <g key={index} transform={`translate(${index * 58} 0)`}>
            <rect className={styles.searchCell} x="0" y="0" width="48" height="66" rx="7" />
            <text x="24" y="40" textAnchor="middle" fill="#e1e3df" fontSize="18" fontFamily="monospace">
              {[4, 9, 13, 21, 28, 36, 43, 51, 68][index]}
            </text>
          </g>
        ))}
      </g>
      <path d="M76 239h458" stroke="#76b5a0" strokeOpacity=".5" strokeDasharray="4 8" />
      <path className={styles.searchScan} d="M310 92v168" stroke="#e5a93c" strokeWidth="2" />
      <circle cx="310" cy="270" r="9" fill="#e5a93c" />
      <text x="310" y="306" textAnchor="middle" fill="#93d3bd" fontSize="12" letterSpacing="3">MIDDLE. CHECK. NARROW.</text>
      <circle cx="115" cy="90" r="3" fill="#93d3bd" />
      <circle cx="500" cy="296" r="3" fill="#e5a93c" />
      <circle cx="429" cy="88" r="2" fill="#93d3bd" />
    </svg>
  );
}
