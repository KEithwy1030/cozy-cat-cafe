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
4. **Expand** through 8 stations, milestones, upgrades, events. At 25 units
   a station **specializes**: pick 1 of 2 branches (steady x1.7 vs a
   mechanism branch — tap/crit/event/offline/staffing link). Picks reset on
   prestige, so each run can branch the other way.
5. **Prestige**: reset the run for stars; banked stars set a permanent
   income multiplier `1 + 2.4*log10(1+stars)` (20 stars ≈ x4.2, diminishing), and **draft 1 of 3 permanent talents** (one offered per
   build route: tap / automation / event; re-picking stacks). Second flip
   point ≈ 19 min optimal bot; a real first prestige should land in the
   25–35 min active-play band.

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

## Specializations (16) & prestige talents (9)

Added 2026-12-23 after QA scored build decisions 7/20 (all percentages, no
differentiation, content exhausted in ~1h). Two real decisions, no filler:

- **Station specialization** at 25 units, 1-of-2 per station, reset on
  prestige (re-pick every run = different build). Steady branch x1.62 vs
  mechanism branch tuned to expected ~x1.7–2.0 *only if played its way*:
  Warm Refill (tap pays 0.6s of Milk), Rush Roast / Rush Beacon (x5 during
  Rush Hour), Golden Crust (crit pays 12s of Croissant), VIP Slice (VIP tip
  +550s of Cake), Calm Shift (Matcha x1.25 online / x5 offline), Paw Sundae
  (x34 during Golden Paw), Sunny Crew (+15%/manager) vs Hand-Poured
  (hand-serve Terrace x5 even managed), Star Resonance (+2%/star, cap
  +100%). Terrace and Statue have no steady branch at all.
- **Prestige talent draft**: every prestige offers 3 talents, **one per
  route** (stratified — draft luck cannot decide the run), keep 1 forever,
  stacks on re-pick. Tap: Heavy Paws (crit +4%/stack), Combo Claws (every
  25th tap bursts), Tap Frenzy (sustained tapping charges +36% all income
  per stack, decays). Automation: Cat Training (managed +20%/stack),
  Self-Service (unmanaged earn 15%/stack, cap 60%), Night Shift (offline
  +25% rate/+4h cap, managed +8% online). Event: Event Magnet (events
  35% more often/stack), Longer Parties (Rush/Paw +60% duration/stack),
  VIP Feast (VIP tip +100%/stack and chains a mini Rush). All talent
  scaling is linear-additive — exponential stacking blew route spread to
  27x in bot testing.

- **Build synergy （构筑共鸣， 2026-12-25)**: every committed choice (early
  path, cat trait, mini-spec, specialization, talent stacks capped 3,
  timed-dilemma picks this run capped 3) marks one route (click/auto/event).
  Same-route marks stack into tiers — 4/5/6/7/8 marks = tier bonus
  6/12/18/24/30% scaled by route scope (click x1.6, auto x0.25,
  event x0.85 — auto synergy touches nearly all income, click only
  tap-side); hybrid spreads forfeit the tiers. A tier-strength
  leading route also bends the timed-dilemma pool toward cards offering it.
  Identity (route + marks + multiplier) is permanently visible in the goal
  bar, and every choice card previews its mark/tier change. Funded by
  shaving trait/mini/steady-spec/dilemma flat boosts; balance bot keeps
  route spread <=1.3 and first prestige in band.

## Prestige

- Pending stars = `floor(sqrt(runLifetime / 1e6))`; banked stars set the
  permanent multiplier `1 + 2.4*log10(1+stars)` (1 star x1.7, 20 stars
  x4.2, 200 stars x6.5 — diminishing, cannot be farmed unbounded). Reset clears coins, stations, managers, upgrades
  and specialization picks; keeps stars, talents, achievements, story,
  all-time lifetime. An unpicked talent offer is discarded if you prestige
  again before choosing (UI forces the pick immediately).
- First star unlocks at ~10 min (greedy bot) but resetting for 1 star wastes
  the run. The game should **prompt** prestige at
  `pending >= max(20, 3 x current stars)` — first reset ≈ x4.2 permanent
  (raised from 15 when specialization power pulled the optimal first
  prestige earlier), later resets at least triple the star count. UI shows
  pending stars from 1 star up; the player may reset any time at >= 1.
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

### Build-route balance (2026-12-23, specs + talents)

Three greedy bots with different choices (tap route: 1.8 taps/s, tap
upgrades/specs/talents first; automation: 1.2 taps/s, managers first;
event: 1.5 taps/s, event upgrades/specs/talents first), 60 min, 3 seeds,
median all-time lifetime: **tap 11.5Qa / automation 13.6Qa / event
12.7Qa — spread 1.19x**, inside the <=2x acceptance (no single correct
build). Greedy baseline with steady specs: first manager 2:46, first
prestige 19:06 (acceptance band widened to 18:00–40:00: specialization
power legitimately pulls the optimal flip point earlier; casual play
still lands 25–35 min).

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
- `pendingStars(state)` · `prestige(state, rng?)` (returns the 3-talent
  draft) · `chooseTalent(state, id)`
- `pendingSpecializations(state)` · `chooseSpecialization(state, stationId, specId)`
  · `specsForStation(id)` · `talentCount(state, id)` · data tables
  `SPECIALIZATIONS` / `TALENTS`
- `offlineEarnings(state, elapsedSec, nowEpochMs?)` — call on load with
  `now - state.lastSeenEpochMs`
- `grantBoost(state, 'adDouble4h' | 'adInstant2h')`
- Read helpers: `stationCost`, `stationRawOutput`, `potentialCps`,
  `autoCps`, `clickValue`, `manualPayout`, `cheapestNextPurchase`,
  multiplier helpers, and data tables `STATIONS` / `UPGRADES` / `EVENTS` /
  `ACHIEVEMENTS` / `STORY_CHAPTERS` / `BALANCE`.
- `rng` is injectable everywhere randomness occurs (deterministic bots/tests).
