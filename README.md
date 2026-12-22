# Aaryan Siddiqi: portfolio

A one-page, 3D portfolio showing the pitches I've made to student hedge funds.

| Section | What it is | 3D scene |
| --- | --- | --- |
| Hero | Intro | An animated "market surface" made of stacked curves that ripple under the cursor |
| 01 · MBP Capital | Long OAT / short Bund 10y relative-value trade | The real OAT–Bund spread, 203 monthly ECB observations (Jan 2010–Nov 2026), as 3D bars, with stop, entry, take-profit and fair-value levels as glowing planes |
| 02 · BIG Capital | RENK Group (R3NK GY) equity long | A working planetary gear set. Teeth mesh exactly; it assembles as you scroll and speeds up as the utilisation meter goes from 1 shift to 3 |
| 03 · Mock book | Each pitch run as a hypothetical paper trade, with P&L, status and a cumulative chart | Market surface (top view) |
| 04 · More | Veles Capital credit pitch, Vertiv model, vol-regime strategy | CSS 3D tilt cards |

## Run it locally

It is a static site with no build step. ES modules need a local server, so double-clicking the HTML file won't work:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000.

## Deploy on GitHub Pages

Settings → Pages → Source: *Deploy from a branch* → `main` / root. The site is then served at `https://<user>.github.io/portfolio/`.

## Mock book

A hypothetical €100,000 paper portfolio that follows each pitch from the day it was pitched. No real money; educational purposes only.

- **`data/positions.json`**: the positions. Each has an entry date and level, a size (`dv01` in € per bp for spread trades, `notional` in € for equities), the levels drawn on its card, and optional `takeProfits`, `stop` and `timeStop` rules. Edit this file to change entries or sizes, or to add a pitch.
- **`data/marks.json`**: daily closes, written by `scripts/update-marks.mjs`. Don't edit it by hand.
- **Manual marks**: for anything without a free data feed (the Rheinmetall bond), add `["YYYY-MM-DD", level]` pairs to that position's `marks` array in `positions.json`.
- **`js/book.js`**: the P&L engine. Take-profit orders fill at their levels; the stop and time stop close what's left at that day's close. P&L is price and spread only: no carry, coupons, dividends, funding, hedges or costs. Tests: `node tests/book.test.mjs`.

### Daily updates

`.github/workflows/update-marks.yml` runs on weekdays at 18:47 UTC: it runs the tests, fetches new closes and commits `data/marks.json` if anything changed. GitHub only runs scheduled workflows on the default branch, so this starts once the site is merged into `main`. You can also run it from the Actions tab (*Run workflow*), or locally:

```bash
node scripts/update-marks.mjs
```

| Position | Source |
| --- | --- |
| OAT–Bund 10y spread | Stooq daily 10y benchmark yields (`10fry.b` minus `10dey.b`) |
| RENK | Yahoo Finance, Xetra daily close (`R3NK.DE`) |
| Rheinmetall 3.375% 2031 | Manual marks |

If a source fails, the previous marks for that position are kept.

## Structure

```
index.html              content and layout
css/style.css           styles (dark terminal palette, glass cards, CSS charts)
js/main.js              WebGL scenes, scroll choreography, bloom
js/ui.js                loader, reveals, counters, magnetic buttons, tilt cards
js/book.js              mock-book P&L engine (shared by the page and the tests)
js/portfolio.js         mock-book rendering: summary, chart, position cards
data/positions.json     mock-book positions and rules (edit this)
data/marks.json         daily marks (written by scripts/update-marks.mjs)
scripts/update-marks.mjs  fetches marks; run by .github/workflows/update-marks.yml
tests/book.test.mjs     checks for the take-profit, stop and time-stop rules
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

## Disclaimer

For educational purposes only. Not investment advice. The pitches are student research presented to university investment societies, and the mock book is hypothetical: no real money, simulated from public end-of-day data, excluding costs and carry. Pitch figures are as presented in December 2026.
