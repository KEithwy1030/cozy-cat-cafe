# Cozy Cat Café — Design & Economy Spec

One line: run a cat café — click to serve guests, buy stations, hire cat
managers to automate them, prestige for stars that multiply everything.

English is the default locale, Chinese second. Sim data carries i18n keys
(`station.milkSaucer.name`, `upgrade.*.desc`, …) plus English fallback names;
translation tables are owned by the i18n/UI workstream. Story chapters ship
one EN + one ZH line each in the sim data.

## Core loop

1. **Serve** (main click, base 1 coin) → buy the Milk Saucer (~10s in).
2. **Manual stations**: clicking an unmanaged station pays 1 second of its
   output, then it cools down 4s — hand-serving runs at ~25% of automated
   rate. This is the key tuning choice (see Deviations): a manager is a real
   ~4x on that station, not just convenience.
3. **Cat managers** (one per station, cost = station base cost x20) automate
   the station and enable offline earnings. First manager ≈ 3 min — the
   first flip point, together with the first random event at 90s.
4. **Expand** through 8 stations, milestones, upgrades, events.
5. **Prestige**: reset the run for stars, each +10% to all earnings,
   permanently. Second flip point ≈ 21 min optimal / ~36 min casual bot;
   a real first prestige should land in the 25–35 min active-play band.

## Stations (contract table, unchanged)

| Station | Base cost | Output/unit/s | Manager cost |
|---|---:|---:|---:|
| Milk Saucer | 15 | 1 | 300 |
| Espresso | 100 | 5 | 2,000 |
| Croissant Oven | 600 | 25 | 12,000 |
| Cake Stand | 3,600 | 120 | 72,000 |
| Matcha Bar | 20,000 | 550 | 400,000 |
| Ice Cream Cart | 120,000 | 2,600 | 2,400,000 |
| Rooftop Terrace | 700,000 | 12,000 | 14,000,000 |
| Golden Cat Statue | 4,000,000 | 55,000 | 80,000,000 |

- Unit cost grows x1.15 per owned unit. Output x2 at 10 / 25 / 50 / 100
  units (x16 total at 100).
- Multiplier stack: station raw output x prestige (1 + 0.1 x stars) x global
  upgrades x ad boost (x2) x Rush Hour (x3, timed). Golden Paw (x10) applies
  to the main serve click only.

## Upgrades (29, reset on prestige)

- **Station x2, two per station (16)**: Mastery I at 10 units owned, cost
  base x600; Mastery II at 25 units, cost base x6,000. Priced as stretch
  goals so they don't accelerate the first run (see Deviations).
- **Global (4)**: Cozy Ambience x1.5 (5M), Five-Star Reviews x1.5 (200M),
  Cat Influencer x2 (5B), Franchise Dreams x2 (100B).
- **Click line (6)**: Swift Paws / Latte Art / Double-Shot Service / Golden
  Tray / Celebrity Barista (x2 each), Legendary Host (x3); tiers 3–6 also
  add 0.5% / 1% / 1.5% / 2.5% of potential CPS to each click so serving
  stays relevant late. Costs 150 → 60M.
- **Event (3)**: Rush Hour+ (x4 for 45s, 150K), VIP Magnet (VIP tip x2 and
  events 20% more often, 2M), Golden Paw+ (x15 for 25s, 40M).

## Random events (pool of 4, one every 90–150s, first at 90s)

- **Rush Hour**: all earnings x3 for 30s.
- **VIP Cat**: instant tip = max(50, 15s of potential CPS) x multipliers.
- **Golden Paw**: main click x10 for 15s.
- **Lucky Nap**: offline rate doubles (50% → 100%) for returns within 12h —
  a return hook, deliberately worthless while you stay online.

## Prestige

- Pending stars = `floor(sqrt(runLifetime / 1e6))`; each banked star is
  +10% to all earnings. Reset clears coins, stations, managers, upgrades;
  keeps stars, achievements, story, all-time lifetime.
- First star unlocks at ~10 min (greedy bot) but resetting for +10% wastes
  the run. The game should **prompt** prestige at
  `pending >= max(15, 2 x current stars)` — first reset +150% permanent,
  later resets at least triple the star count. UI shows pending stars from
  1 star up; the player may reset any time at >= 1.
- Optimal prestige farming makes numbers explode after ~35 min (greedy bot:
  194Qa lifetime at 60 min). That is genre-normal; UI must format
  K/M/B/T/Qa/… with no hard cap. If endgame ever needs slowing, the lever
  is diminishing prestige bonus — not in v1.

## Offline & monetization hooks

- Offline: managed stations only, 50% rate (100% under Lucky Nap), capped
  at 8 hours. Rush/ad multipliers don't run while away.
- Rewarded ads (adapter is another workstream; sim only exposes
  `grantBoost`): `adDouble4h` = x2 all earnings for 4h of play;
  `adInstant2h` = instantly grant 2h of automated earnings. Natural
  placements: offline-earnings modal (double it), Rush Hour start, and a
  persistent "2x" button. No forced interstitials in the sim design.

## Achievements (20) & story (5 chapters)

Achievements cover lifetime earnings (100 → 10B), units (10/50/100), full
menu, managers (1/8), clicks (100/1,000), events seen (5/25), stars
(1/10/50) and prestiges (1/3). They persist across prestige and are checked
on every tick.

Story chapters unlock at all-time lifetime 0 / 10K / 300K / 10M / 250M —
Mochi the cat inherits the café, gets famous, raises the Golden Cat Statue.
One light line per chapter, EN + ZH, in `STORY_CHAPTERS`.

## Deviations from the numeric contract (all deliberate, bot-verified)

The contract table as-is snowballs too fast: with 50%-efficient manual
serving and cheap upgrades, an optimal bot prestiges at ~12 min and unlocks
the Golden Cat Statue before 10 min. Station costs/outputs, x1.15 growth,
milestones, manager x20, prestige formula and event parameters are
**unchanged**. What changed around them:

1. Manual serve pays 1s of output with a 4s cooldown (25% efficiency), so
   managers matter and the click budget bottlenecks mid-game.
2. Upgrades are priced as stretch goals (station Mastery base x600/x6,000,
   first global at 5M) instead of first-run accelerants.
3. VIP tip is 15s of potential CPS (not 45–60s).
4. Prestige is *prompted* at 15 pending stars, not at the first star.
5. Bot human model: 1.5 sustained clicks/sec shared between guest clicks
   and manual serves (casual player with decision pauses, not a clicker
   macro). A 2 clicks/sec macro runs ~25% faster.

## Bot simulation results (`node src/sim/balance.test.mjs`)

60 simulated minutes each. Greedy = best-payback purchases; random = random
affordable purchases; click-only = no purchases (floor baseline).

| Metric | Greedy | Random | Click-only |
|---|---|---|---|
| First station | 0:10 | 0:11 | — |
| First cat manager | **2:55** | 6:17 | — |
| First star available | 10:02 | 15:31 | — |
| First prestige (prompted) | **20:37** | 35:54 | — |
| Golden Cat Statue | 20:11 | 34:59 | — |
| Lifetime @10m / 30m / 60m | 982K / 1.14B / 194Qa | 48K / 74M / 9.2B | 1.6K / 4.3K / 8.4K |
| Prestiges in 60m | 10 | 3 | 0 |
| Achievements / story | 20/20, ch.5 | 19/20, ch.5 | 5/20, ch.1 |
| Stuck at 60m? | No — next buy ~4s away | No — next buy affordable | n/a |

Greedy unlocks: Milk Saucer 0:10 · Espresso 1:42 · Croissant Oven 3:58 ·
Cake Stand 5:55 · Matcha Bar 7:39 · Ice Cream Cart 12:39 · Rooftop Terrace
16:35 · Golden Cat Statue 20:11. Across 5 event seeds greedy first manager
is 2:55–3:07 and first prestige 20:04–24:02. Acceptance: first manager
2:00–3:30 ✓, first prestige 20:00–40:00 ✓, never stuck at 60m ✓.

Reading: a real player sits between greedy and random — first manager
~3–5 min, first prestige ~25–35 min active play, as targeted.

## CrazyGames life-or-death line

- **Basic launch gate: average session >= 3 minutes.** The design front-loads
  a goal ladder inside 3 minutes: first station ~10s, Espresso ~1:40, first
  event 1:30, first manager ~3:00. If fewer than ~40% of first sessions reach
  the first manager, or average session < 3 min, do not scale — fix the
  first 3 minutes first (cheaper first manager or stronger early events are
  the levers, in that order).
- **D1 retention >= 10% prediction line.** Hooks: offline earnings modal on
  return, Lucky Nap charge, unfinished prestige goal (stars visible from
  ~10 min), story chapters, achievements. Prediction: D1 10–15% *if* the
  3-minute gate passes; below 10% D1 with a passing session length means
  the return hooks aren't visible enough — surface offline earnings and
  pending stars on the first screen before adding content.

## Sim API (for UI/scene workstreams)

`src/sim/economy.ts` is pure logic, zero DOM/engine deps. State is one
JSON-serializable object, schema v1 (`serialize` / `deserialize` /
`migrateSave` placeholder). Functions mutate state and return result objects:

- `createState(nowEpochMs?)`
- `click(state)` serve guest · `click(state, stationId)` manual station serve
- `buyStation(state, id, count?)` · `buyManager(state, id)` ·
  `buyUpgrade(state, upgradeId)` — all return `{ok, cost, reason?}`
- `tick(state, dtSec, rng?, nowEpochMs?)` — auto income, events,
  achievements, story; returns what fired for UI feedback
- `pendingStars(state)` · `prestige(state, rng?)`
- `offlineEarnings(state, elapsedSec, nowEpochMs?)` — call on load with
  `now - state.lastSeenEpochMs`
- `grantBoost(state, 'adDouble4h' | 'adInstant2h')`
- Read helpers: `stationCost`, `stationRawOutput`, `potentialCps`,
  `autoCps`, `clickValue`, `manualPayout`, `cheapestNextPurchase`,
  multiplier helpers, and data tables `STATIONS` / `UPGRADES` / `EVENTS` /
  `ACHIEVEMENTS` / `STORY_CHAPTERS` / `BALANCE`.
- `rng` is injectable everywhere randomness occurs (deterministic bots/tests).
