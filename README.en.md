<p align="center">
  <a href="assets/readme-hero.en.svg">
    <img src="assets/readme-hero.en.png" alt="Plan & Maintain Trips — from scattered ideas to an executable trip" width="100%">
  </a>
</p>

<h1 align="center">Plan & Maintain Trips</h1>

<p align="center">远行策划</p>

<p align="center">
  <a href="./README.md">简体中文</a> · <strong>English</strong>
</p>

<p align="center">
  <strong>Turn a trip from scattered ideas into one project you can book, execute, revise, and audit.</strong>
</p>

<p align="center">
  <img alt="Agent Skill" src="https://img.shields.io/badge/Agent-Skill-163A63?style=flat-square">
  <img alt="Any destination" src="https://img.shields.io/badge/Destination-Anywhere-16856B?style=flat-square">
  <img alt="Visual field cards" src="https://img.shields.io/badge/Output-Visual%20field%20cards-D88700?style=flat-square">
  <img alt="Multi-document publishing" src="https://img.shields.io/badge/Publish-Multi--document-7354A5?style=flat-square">
  <a href="LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/License-MIT-4C657A?style=flat-square"></a>
</p>

> This is not another attraction list. Every schedule, reservation, restaurant, route map, and day-of field card is derived from one canonical trip state. Change one decision, and every affected deliverable stays in sync.

## See the real workbench first

[Compare Kyoto Day 1](https://judefluen-coder.github.io/plan-and-maintain-trips/workbench/?example=kyoto&cut=1) · [Download the v1.0 studio](https://github.com/judefluen-coder/plan-and-maintain-trips/releases/download/v1.0.0/plan-and-maintain-trips.zip) · [Start your own trip](#start-in-30-seconds)

**“Skip Yasaka Shrine, keep the morning.”** The second timeline keeps Kiyomizu-dera, Sannenzaka and lunch. The afternoon opens up. Apply just that day and review the changes before saving.

[![Kyoto: compare two timelines with the same map and photos](assets/studio-v1-kyoto.png)](https://judefluen-coder.github.io/plan-and-maintain-trips/workbench/?example=kyoto&cut=1)

The public demo simulates a fixed change without a model. Refreshing resets it. [Photo and map credits](web/examples/kyoto/credits.md)

In the local studio, select **试改京都五日游** on a blank project or enter your own destination. Drag stops between days, replace or remove a visit, and recover a saved version. Manual edits do not use a model. Requests like “start 45 minutes later and keep my reservations” use your authorized Codex CLI.

<details>
<summary>Paris: from a five-day overview to a single day</summary>

[Try the Paris demo](https://judefluen-coder.github.io/plan-and-maintain-trips/workbench/) · [Start your own trip](#start-in-30-seconds) · [Read the France itinerary](examples/france-2026/README.md)

**Keep the 1 pm Orsay slot. Make the morning easier.** Try the Day 2 simulation: see which stop disappears, follow the new route, then keep or discard the preview. No model or account is needed for the demo.

<p align="center">
  <a href="assets/workbench-overview-v3.png"><img src="assets/workbench-overview-v3.png" alt="Actual Plan &amp; Maintain Trips workbench: five-day Paris overview map and day selection" width="100%"></a>
</p>

**Day 4: landmark map, timeline, and complete field-guide board**

<p align="center"><a href="assets/workbench-day-map-v3.png"><img src="assets/workbench-day-map-v3.png" alt="Actual Day 4 landmark map linked to its timeline" width="100%"></a></p>
<p align="center"><a href="assets/workbench-day-board-v3.png"><img src="assets/workbench-day-board-v3.png" alt="Actual Day 4 route, tickets, transport, food, and contingency board" width="100%"></a></p>
</details>

<p align="center"><sub>These are screenshots of the working interface, currently in Chinese—not concept art. The Paris trip is an archived 2026 case; map markers are not entrance-level navigation, and ticket labels are not current availability.</sub></p>

**One trip, two entry points.** Stay in Codex chat, or open the visual workbench directly. On a Mac, double-click [打开远行策划.command](scripts/打开远行策划.command) in the installed skill; you can also ask Codex to open it. The workbench uses the same route, timeline and field-guide board as the public Pages example. Enter a region, trip length and party size, then select a start date or leave it open. The planner panel follows the day you select. Opening the local workbench does not require a Codex chat; its AI requests use your authorized local Codex CLI.

<details>
<summary>Local studio: start without dates, then review exactly what changed</summary>

![Start a trip](assets/studio-v1-start.png)

![Check a lunch note before accepting the draft](assets/studio-v1-review.png)

</details>

<details>
<summary>Compatibility, installation options and tested workflows</summary>

Once a trip has dates, the **local studio** adds three tools above the map:

- **Compare plans**: request a slower or fuller alternative for one day or the whole trip. Each request uses one local Codex turn. Switch previews, take just one day if you like, and review before saving.
- **Check connections**: catch overlaps and early arrival conflicts locally. Only with explicit consent, send walking coordinates for that day to [FOSSGIS](https://routing.openstreetmap.de/about.html), which logs requests. Public transit and queue times are not included.
- **Review tickets**: see recorded sources, check times and next actions. This is not a live availability feed or a booking service.

> **Cross-agent status:** this skill follows the [Agent Skills format](https://github.com/agentskills/agentskills/blob/main/docs/specification.mdx). Agents that can install a Skill and read/write local files can create a `trip.json` for the same visual workbench. The local bridge supports Codex CLI and now has a Claude Code CLI adapter; protocol and safety tests pass, but a live Claude proposal could not complete because the current account returned insufficient balance. A model provider such as DeepSeek is not itself a skill-capable agent.

### Choose your path

| Your tool | Install | Workbench path |
| --- | --- | --- |
| Codex CLI / App | Use `npx skills` below or the existing manual method | Stay in chat or launch the local planning studio; Pages is a viewer/handoff path |
| Claude Code | Select Claude Code in `npx skills` | JSON handoff; optional CLI bridge requires working model authorization or balance |
| OpenCode | Select OpenCode in `npx skills` | Verified: create and revise a local `trip.json`, import it online, and auto-refresh after a save |
| Kimi Code CLI, Gemini CLI, Cursor, Qwen Code, GitHub Copilot CLI | Select the agent in `npx skills`; invoke the skill using that agent's syntax | Shared-file or JSON handoff is the intended path; these agents have not each been run end-to-end |
| WorkBuddy / CodeBuddy | Use the product's local Skill import for your specific version | Shared-file workbench if it can edit the same local file; otherwise JSON handoff. Direct model invocation is unverified |
| DeepSeek, Kimi or another model API/web chat | Choose a skill-capable agent that uses the model; the model itself cannot install a local Skill | File/script access is needed for the full workflow |

Verification scope: on 2026-11-18, OpenCode v2.3.2 loaded the Skill and created and revised an entirely fictional two-day trip in an isolated directory. The file passed strict validation, imported into the live workbench, and refreshed there after the agent saved another edit. No real traveler data was used; this does not guarantee future availability of the tested free model or other agents. Claude Code Skill installation was verified, but live model generation stopped at insufficient account balance. WorkBuddy/CodeBuddy ZIP import and the other agents' full runs remain unverified.

The [Vercel `skills` CLI](https://github.com/vercel-labs/skills/blob/main/README.md) requires Node.js 22.20+. In your own trip project, run:

```bash
npx skills add judefluen-coder/plan-and-maintain-trips --skill plan-and-maintain-trips
```

Extract the [v1.0 ZIP](https://github.com/judefluen-coder/plan-and-maintain-trips/releases/download/v1.0.0/plan-and-maintain-trips.zip) into a dedicated folder containing `SKILL.md` at its root. With Python 3.10+, double-click `scripts/打开远行策划.command` on Mac or run `python3 scripts/open_studio.py --project ~/TravelPlans/my-trip` from that folder. Keep trips outside the installation. AI planning also requires an authorized Codex CLI.

**Other agents on the same computer: use the shared-file workbench.** run `python3 bridge/server.py --provider manual --trip /absolute/path/to/trip.json` from the installed Skill or repository root. Open the private link it prints. Select a day, write a change request, copy it to your skill-enabled agent, and have the agent edit that same `trip.json`. The workbench refreshes its map and schedule after a valid save. This mode does not call a model from the browser or require a programmable agent CLI.

**Across devices, use JSON handoff:** import the trip into the [workbench](https://judefluen-coder.github.io/plan-and-maintain-trips/workbench/). Use the “① 下载交接 JSON” (download handoff JSON) and “② 复制要求给 AI 代理” (copy request for AI agent) buttons, then re-import the agent's updated file. This path does not auto-sync or back up the old file.

Your chosen agent supplies its own model, authorization, and usage allowance. GitHub Pages supplies neither compute nor trip storage. Keep a copy and review hard bookings; shared-file sync does not approve the agent's edits for you. Only Codex CLI and Claude Code CLI have browser-triggered model adapters; other agents do not yet have verified one-click model invocation.

</details>

## What else it ships

### 1. One map for the whole trip

Each day gets its own color and numbered stops. Walking, transit, pace, fixed reservations, and the first item to cut are visible without digging through a long document.

See the [high-resolution Paris route map](examples/france-2026/paris-route-4k.png) or the [editable SVG layout concept](assets/readme-route-sample.en.svg). The former is a historical guide artifact; the latter is a visual concept, not the same dataset.

### 2. A field card for every day

The full guide is for planning. On the road, you need one card that answers what happens next. Each card keeps only the essentials: protected reservations, arrival time, sequence, tickets, route, lunch, pace, and what to drop when you are late or the weather changes.

[Open the Day 02 PNG actually generated from the example `trip.json`](examples/lisbon-coast/day-02.png), its [lossless SVG](examples/lisbon-coast/day-02.svg), and its [searchable text equivalent](examples/lisbon-coast/field-cards.md) to see what the data really supports. The data is a fictional English-language trip; a separate [layout concept](assets/readme-day-card.en.svg) remains available.

Each field card can:

- ship as a separate high-resolution PNG that is easy to save to a phone;
- retain a lossless SVG source for editing, printing, or embedding in a guide;
- keep a searchable text version for addresses and accessibility;
- expose missing hotel, flight, or ticket details instead of inventing them.

### 3. One plan, multiple publishing targets

Feishu is an optional publisher, not a prerequisite. The Skill completes a platform-independent local delivery package first, then publishes through whichever connected tools the user actually has.

[View the multi-document publishing diagram](assets/readme-publishing.en.svg).

Supported outputs:

- **Always available:** Markdown, `trip.json`, route maps in SVG/PNG, and daily field cards;
- **Feishu / Lark:** publish to Docx or Wiki, insert images, and read back for verification when the capability is installed and authorized;
- **Notion / Google Docs:** publish when the corresponding connector is available and authorized;
- **DOCX / PDF:** create an editable or print-ready archive when document tools are available;
- **No platform connected:** still deliver the complete core guide without blocking on a CLI, account, or connector.

## From the demo to your own trip

Explore the [Paris example on Pages](https://judefluen-coder.github.io/plan-and-maintain-trips/workbench/), or ask Codex to open a blank travel studio. If you already discussed a trip in chat, ask it to bring that trip into the studio instead. Stay there for follow-ups, review, saving and export. If you prefer chat, there is no need to launch the studio at all.

The launcher needs Python and a working, authorized Codex CLI. For development, run `python3 scripts/open_studio.py --project ~/TravelPlans/france` from the installed skill. Other agents can still use [file handoff or the legacy single-day bridge](web/README.md); those are distinct from Codex's local studio.

For a complete human-readable guide, see the [Paris + French Riviera case](examples/france-2026/README.md), with maps, ticket checklist, transport, food, and hotel-selection logic. For reproducible offline exports, use the fictional [Lisbon → Cascais dataset](examples/lisbon-coast/README.md) and its [live offline-route preview](https://judefluen-coder.github.io/plan-and-maintain-trips/). These examples serve different purposes.

See the [changelog](CHANGELOG.md) for version history.

Found a bug or have a concrete workflow improvement? Read [Contributing](CONTRIBUTING.md) and use the repository's issue forms with redacted reproduction details.

For a first trial, follow the [five-minute new-user test](docs/try-it.md). A [maintainer launch kit](docs/launch-kit.md) is prepared but has not been posted on anyone's behalf.

## Capabilities and deliverables

The real workbench screenshots above show the map and field-guide board. This table shows what the whole project does throughout planning.

| Stage | What it does | What you receive |
|---|---|---|
| Intake | Consolidates dates, lodging, transport, budget, preferences, exclusions, and immovable plans | Trip overview + canonical `trip.json` state |
| Official research | Verifies hours, closure days, reservation rules, release windows, and official entry points | Booking checklist with status, evidence, next action, and fallback |
| Route scheduling | Balances geography, visit duration, security queues, transfers, recovery, and physical load | Executable day-by-day schedule with concrete times |
| Restaurant fit | Selects food around the actual route, booking gaps, opening hours, and queue risk | Primary and backup restaurants with route-specific reasoning |
| Maps and field execution | Encodes days with colors and numbered stops, then extracts the decisions that matter on site | High-resolution route atlas + daily field cards |
| Offline and reminders | Exports a phone route page, map points, and calendar events from geocoded timed items | Single-file offline HTML + KML + ICS |
| Live replan and food | Proposes changes for delays, closures, or rain; ranks researched restaurants along the route | Non-destructive proposal + nearby food shortlist |
| Controlled revisions | Traces each date, hotel, or attraction change into bookings, routes, restaurants, and maps | Change log + synchronized deliverables |
| Final delivery | Audits dates, nights, hard anchors, links, budget, and cross-format consistency before publishing | Markdown / Feishu / Notion / Google Docs / DOCX / PDF |

## Why choose Plan & Maintain Trips

The hard part of trip planning is not listing places. It is keeping the guide usable after reservations, route changes, and disruptions. This Skill focuses on that work:

🧭 **One source of truth** — dates, lodging, transport, reservations, and exclusions live in one canonical state.

🎫 **Precise booking states** — clearly distinguishes not released, date not in the system, sold out, walk-in, and booked.

📍 **Routing beyond distance** — accounts for opening times, security, queues, slopes, luggage, meals, recovery, and the next fixed reservation.

🔁 **Impact analysis for every revision** — checks affected dates, tickets, hotels, transport, restaurants, maps, budgets, and field cards.

🌧️ **Day-of decisions built in** — states what must be protected, what to cut first, and what to do during rain or closures.

📦 **Portable delivery** — produces local files you can keep and use offline first, then publishes to Feishu or other document platforms when authorized tools are available.

## How it works

```mermaid
flowchart LR
    A[Requirements and bookings] --> B[Dates, cities, and hard anchors]
    B --> C[Official sources and booking states]
    C --> D[Executable itinerary]
    D --> E[Route atlas]
    D --> F[Daily field cards]
    D --> G[Full guide]
    E --> H[Consistency audit]
    F --> H
    G --> H
    H --> I[Feishu / Markdown / Notion / Docs / DOCX / PDF]
```

## Start in 30 seconds

The public repository needs no GitHub sign-in. Install with Git and Python 3.11+, then run the fully offline demo:

```bash
git clone https://github.com/judefluen-coder/plan-and-maintain-trips.git "$HOME/.codex/skills/plan-and-maintain-trips"
cd "$HOME/.codex/skills/plan-and-maintain-trips"
python3 scripts/demo.py
```

The command validates [one fictional trip state](assets/trip.example.json), generates a route SVG, daily field-card SVGs and searchable text, an offline route page, KML, ICS, a delay-and-rain replan proposal, and a nearby food shortlist in a temporary directory, then prints the file paths. It does not use the network, buy or reserve anything, or generate live research, a full written guide, or a Feishu document. Those require running the Skill in Codex and checking destination-specific sources.

Start a new Codex task or reload skills, then try:

```text
Use $plan-and-maintain-trips to plan a trip to Japan from October 1 to October 10.
We arrive in Tokyo, depart from Osaka, travel as two people, and prefer a moderate pace.
Give us a booking checklist, detailed routes, route-linked restaurants, daily field cards,
and a final guide.
```

It also maintains an existing plan through changes:

```text
Use $plan-and-maintain-trips to update the current itinerary. Keep the Kyoto hotel unchanged,
and do not move the booked Shinkansen. Move Nara one day later, then synchronize the restaurants,
booking checklist, route atlas, and daily field cards.
```

<details>
<summary><strong>Booking status dictionary</strong></summary>

- `bookable`: the target date is available to book now.
- `not_released`: the official operator has confirmed that sales have not opened yet.
- `date_not_in_system`: the target date is not visible and there is not enough evidence to infer the release rule.
- `sold_out`: the official source explicitly shows the target date or performance as sold out.
- `walk_in`: normal entry without advance booking.
- `same_day`: booking is only available or most appropriate on the day.
- `booked`: the user has a confirmation number, ticket, or QR code.
- `needs_recheck`: the conclusion is temporary and has a defined recheck time.

`unknown` may exist briefly during research, but must be resolved before final delivery.

</details>

<details>
<summary><strong>Built-in validation and mapping tools</strong></summary>

The scripts use only the Python standard library:

```bash
# Check dates, hotel nights, hard anchors, booking evidence, and unresolved placeholders
python3 scripts/validate_trip.py trip.json --strict

# Render a lossless 2480×3508 SVG route map from the same trip.json
python3 scripts/render_route_map.py trip.json route-map.svg --from-trip

# Check booking and reservation links in a guide
python3 scripts/check_links.py guide.md

# Derive an offline route page, map points, and calendar from trip.json
python3 scripts/export_field_pack.py trip.json output/

# Derive one SVG field card per day plus searchable Markdown
python3 scripts/render_field_cards.py trip.json output/

# Propose a same-day change without modifying the canonical state
python3 scripts/replan_day.py trip.json --date 2030-05-02 --delay-minutes 45 --rain

# Rank researched lunch candidates near the day's route
python3 scripts/suggest_food.py trip.json --date 2030-05-01 --meal lunch

# Optionally load a reusable city food catalog
python3 scripts/suggest_food.py trip.json --date 2030-05-01 --meal lunch --catalog city-restaurants.json
```

Example of a successful state validation:

```text
PASS: 5 days, 2 segments, 2 anchors, 2 bookings; 0 errors, 0 warnings
```

</details>

<details>
<summary><strong>Repository structure</strong></summary>

```text
plan-and-maintain-trips/
├── README.md / README.en.md
├── LICENSE
├── CHANGELOG.md
├── SKILL.md
├── .github/workflows/        # CI and example preview deployment
├── agents/openai.yaml
├── examples/lisbon-coast/    # browser-openable complete output example
├── examples/france-2026/     # redacted historical case; not a runnable dataset
├── assets/
│   ├── trip.example.json
│   ├── route.example.json
│   ├── restaurants.example.json
│   ├── guide-template.md
│   ├── readme-*.{png,svg}       # Chinese visuals
│   ├── readme-*.en.{png,svg}    # English visuals
│   └── workbench-*.jpg         # screenshots of the live workbench
├── web/                         # GitHub Pages interactive workbench
├── bridge/                      # optional local Codex / Claude bridge
├── references/
│   ├── state-model.md
│   ├── research-and-evidence.md
│   ├── scheduling-and-change-control.md
│   ├── deliverables-and-publishing.md
│   └── quality-gates.md
├── scripts/
    ├── validate_trip.py
    ├── render_route_map.py
    ├── render_field_cards.py
    ├── export_field_pack.py
    ├── replan_day.py
    ├── suggest_food.py
    ├── demo.py
    └── check_links.py
└── tests/                    # behavioral tests
```

</details>

## Guardrails

- Never purchase, book, send messages, install software, or publish documents without authorization.
- Never label an unavailable future date as sold out without evidence, or silently move a user-defined hard anchor.
- Never compare an aggregator teaser price with a tax-inclusive price under different room or cancellation terms.
- Treat route maps as planning tools; check live navigation, weather, and operator notices on the day.
- The offline HTML shows trip details and schematic lines; navigation links need connectivity. KML lines express visit order, and restaurant distance is straight-line distance.
- Never store passports, payment details, account credentials, tokens, or authorization codes in the project or Skill.

---

<p align="center">
  <strong>Plan beautifully. Book deliberately. Travel calmly.</strong><br>
  <sub>漂亮地规划，克制地预约，从容地出发。</sub>
</p>
