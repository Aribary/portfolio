# Aaryan Siddiqi: portfolio

A one-page, 3D portfolio showing the pitches I've made to student hedge funds.

| Section | What it is | 3D scene |
| --- | --- | --- |
| Hero | Intro | An animated "market surface" made of stacked curves that ripple under the cursor |
| 01 · MBP Capital | Long OAT / short Bund 10y relative-value trade | The real OAT–Bund spread, 203 monthly ECB observations (Jan 2010–Nov 2026), as 3D bars, with stop, entry, take-profit and fair-value levels as glowing planes |
| 02 · BIG Capital | RENK Group (R3NK GY) equity long | A working planetary gear set. Teeth mesh exactly; it assembles as you scroll and speeds up as the utilisation meter goes from 1 shift to 3 |
| 03 · More | Veles Capital credit pitch, Vertiv model, vol-regime strategy | CSS 3D tilt cards |

## Run it locally

It is a static site with no build step. ES modules need a local server, so double-clicking the HTML file won't work:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Deploy on GitHub Pages

Settings → Pages → Source: *Deploy from a branch* → `main` / root. The site is then served at `https://<user>.github.io/portfolio/`.

## Structure

```
index.html              content and layout
css/style.css           styles (dark terminal palette, glass cards, CSS charts)
js/main.js              WebGL scenes, scroll choreography, bloom
js/ui.js                loader, reveals, counters, magnetic buttons, tilt cards
js/spread-data.js       OAT–Bund 10y monthly spread from the ECB (FR minus DE, bp)
vendor/three.bundle.js  three.js r187 + EffectComposer / UnrealBloomPass / RoomEnvironment,
                        bundled as one ES module (MIT, see vendor/THREE-LICENSE)
```

## Updating the spread data

`js/spread-data.js` comes from the ECB Data Portal series `IRS.M.FR.L.L40.CI.0000.EUR.N.Z` and
`IRS.M.DE.L.L40.CI.0000.EUR.N.Z` (monthly long-term interest rates). The spread is `(FR − DE) × 100`.

## Accessibility and performance

- `prefers-reduced-motion` slows the 3D scenes, removes camera parallax and turns off reveal animations.
- If WebGL isn't available, the page falls back to a static gradient and all the content still reads.
- Bloom is skipped on narrow screens, and particle counts drop on mobile.
- Add `?nobloom` to the URL to turn off post-processing.

Pitch figures are as presented in December 2026. Not investment advice.
