---
name: plan-and-maintain-trips
description: Plan and maintain trips in chat, or launch the private Codex travel workbench when asked to open 远行策划 / 旅行工作台. Use for executable itineraries, protected bookings, research, route maps, day cards, and travel guides.
---

# 远行策划 · Plan and Maintain Trips

Treat a trip as a maintained project, not a one-shot list of attractions. Keep one canonical state, preserve user decisions, verify volatile facts from current sources, and derive every itinerary, checklist, map, and published document from that state.

## Choose chat or the workbench

Ordinary travel requests stay in the current chat: plan, revise and deliver here without launching a browser. The workbench is optional, not a prerequisite. In Codex, when the user asks to open 远行策划 / the travel workbench, **run** `python3 "<installed-skill>/scripts/open_studio.py" --project "<traveler-project-directory>"` using the actual absolute paths. This opens a private local page and leaves its service running. Do not send the user to Pages, give them terminal instructions, or require a prepared JSON file. If the browser did not open, give the private link only to the requesting local user; never publish it.

For an existing trip use the directory containing its canonical `trip.json`. For a new trip choose a fresh descriptive directory outside the skill; do not reuse an unrelated plan. If the chat already contains useful decisions, use the launcher's `--brief-stdin` option to pass a short travel-only summary on stdin (include dates, constraints and open questions, never credentials or a chat dump). It is saved for the first workbench turn; it does not run a model or publish anything. Reopening the same directory restores its saved trip, messages and pending draft. From that point the traveler can converse, research, review whole-trip revisions, save and export locally without transferring prompts or files. They may also choose to keep working in chat.

Other agents: offer the existing shared-file/JSON handoff and distinguish it from a self-contained Codex workbench. GitHub Pages is a demo/viewer, not a hosted planner. See `web/README.md`.

For a local trial, start a fresh project and use “试改京都五日游” in the empty studio; never overwrite an existing trip with a demo. A traveler can edit stops, compare one day or preview a saved version under “历史版本”. Saving is separate from previewing. Restoring a plan cannot restore or cancel a real booking. Keep the project’s private `.trip-studio/` directory out of published artifacts.

## Start the project

Collect only the information that changes the plan materially:

- dates or trip length;
- destinations or open-ended region;
- travelers and mobility needs;
- arrival and departure constraints;
- total and nightly budgets;
- interests, pace, food needs, and lodging requirements;
- bookings already made;
- dates or activities that must not move;
- requested outputs and publishing platform.

If details are missing, state safe assumptions and begin a draft. Ask a concise question only when the answer would change cities, dates, cost class, accessibility, or an irreversible booking recommendation.

Create a project directory outside the skill. Copy `assets/trip.example.json` to `trip.json` and replace the example data. Treat `trip.json` as the source of truth. Read `references/state-model.md` before creating or materially changing it.

Never put traveler credentials, payment data, passport numbers, API tokens, or document authorization codes in the project or skill.

## Choose the operating mode

- **Plan:** build the city/base structure first, then schedule days.
- **Revise:** record the new decision, compute its impact, and update every affected artifact.
- **Booking:** turn planned items into a status-controlled booking console with official links.
- **Recheck:** refresh only volatile facts whose review time has arrived.
- **Day-of:** produce compact field cards from confirmed bookings and current conditions.
- **Live replan:** propose a minimal same-day adjustment for delay, closure, or rain; protect hard anchors and reconfirm affected bookings.
- **Publish:** render local artifacts first, then use an available optional publisher.

The user can move between modes naturally. Do not restart from scratch when a decision changes.

## Build the plan in order

### 1. Freeze the trip skeleton

Set entry and exit points, overnight bases, night counts, transfers, and hard anchors. Separate:

- hard anchors that require explicit approval to move;
- soft targets that may shift;
- optional items that are first to cut;
- exclusions that must not reappear.

Validate date arithmetic before researching individual attractions:

```bash
python3 scripts/validate_trip.py /path/to/trip.json
```

Read `references/scheduling-and-change-control.md` for routing, pace, lodging, and impact-analysis rules.

### 2. Research volatile facts

Browse whenever information may have changed: opening days, timed-entry rules, sale windows, inventory, prices, transit schedules, strikes, special events, weather, restaurant hours, hotel availability, and local regulations.

Prefer primary sources in this order:

1. venue, operator, government, airline, railway, hotel, or restaurant official page;
2. official tourism authority or ticketing partner;
3. a reputable secondary source only when the primary source is unavailable.

Record the claim, source URL, checked time, applicable date, and next recheck time in `trip.json` or an evidence file. Read `references/research-and-evidence.md` before assigning booking status.

Never equate a missing date with sold out. Use only these booking states:

- `bookable`
- `not_released`
- `date_not_in_system`
- `sold_out`
- `walk_in`
- `same_day`
- `booked`
- `needs_recheck`

Use `unknown` only during research and eliminate it before final delivery.

### 3. Schedule executable days

Place hard anchors first. Then group attractions by geography, opening hours, realistic dwell time, security queues, meals, transfers, rest, and weather exposure.

For every day include:

- one primary outcome;
- hard anchors and arrival buffers;
- realistic visit and movement durations;
- a meal strategy tied to the route;
- a recovery block on long days;
- an estimated walking/standing load;
- a first-cut item;
- a weather or disruption branch.

Do not optimize only for straight-line distance. A geographically close venue can still be infeasible because of opening times, security, hills, luggage, or a later reservation.

### 4. Produce the booking console

For each paid or reserved item show:

- current status;
- intended date, time, and traveler count;
- official purchase or reservation link;
- price basis and whether fees/taxes are included;
- sale-window explanation;
- refund or cancellation condition when material;
- failure fallback;
- next action and next recheck date.

Do not claim success until the user has a confirmation or QR code. Do not buy, reserve, message, install software, or publish externally without user authorization.

### 5. Produce day-of field cards

Create one mobile-first card for every calendar day, including arrival, transfer, and departure days. Each card must contain:

- today's anchor;
- follow-in-order timeline;
- ticket wallet;
- one-tap location links;
- morning or previous-night checks;
- late/rain/closure decision;
- one sentence stating what must be protected.

Leave explicit fill-in fields for unknown hotel, flight, terminal, booking number, insurance, or emergency-contact details. Never invent them.

When the user wants a visual execution pack, export each card as a screenshot-friendly SVG or high-resolution PNG and keep a searchable text equivalent. Use `assets/readme-day-card.svg` only as a visual reference; replace every example value with project facts and verify that no label is clipped.

For structured `trip.json` days, `python3 scripts/render_field_cards.py trip.json output/` can derive a first SVG card per date plus `field-cards.md`. Review each card against current booking evidence and the detailed guide; the script does not research live facts or fill missing confirmations.

### 6. Create route maps

Create one map per compact geographic segment, normally no more than six days. Use a different color per day, numbered stops, solid lines for walking, dashed lines for transit, and short day cards.

When structured `trip.json` items have verified latitude/longitude, derive the SVG from that same state:

```bash
python3 scripts/render_route_map.py trip.json route.svg --from-trip
```

For more than six geocoded days, render compact date ranges with `--start-date` and `--end-date`. The older `route.json` input remains available for a separately supplied route, but cross-check it against `trip.json` before delivery.

Inspect the SVG visually before delivery. Convert to a high-resolution PNG only if a renderer is available; preserve the SVG as the lossless source. Label a schematic map honestly and do not imply turn-by-turn accuracy.

When the trip has structured, timed items with verified coordinates, run `python3 scripts/export_field_pack.py trip.json output/` to derive an offline phone route page, KML points, and an ICS calendar. These are optional companion artifacts; keep the original SVG/PNG overview. The route page works offline for viewing but its external navigation links need connectivity. Do not export invented times or venue centroids as actual entrances. Read `references/state-model.md` for the optional item fields.

## Maintain changes without drift

When the user changes one decision:

1. restate the new decision and protected anchors;
2. update the canonical state and decision log;
3. identify affected dates, bookings, passes, hotels, transport, meals, maps, budgets, and field cards;
4. update all affected outputs;
5. scan for stale statements from earlier versions;
6. report what changed and what did not.

For disruptions on the day, `scripts/replan_day.py` can propose shifted flexible items, dropped optional stops, and conflicts without editing state. Resolve warnings against real-world facts before applying the proposal. For meals, `scripts/suggest_food.py` ranks researched restaurants along the route; proximity is only a shortlist signal, so recheck opening hours and reservations.

Never reintroduce excluded items or silently move a hard anchor. Do not compare hotel teaser prices with full-stay, tax-included checkout prices.

## Deliver and publish

Always generate platform-neutral local artifacts first. Read `references/deliverables-and-publishing.md` before publishing.

Minimum final package:

- canonical trip state;
- booking console;
- detailed itinerary;
- route-linked food and lodging decisions;
- budget and pace summary;
- day-of field cards;
- route map source and high-resolution export when available;
- final audit.

Treat Feishu/Lark, Notion, Google Docs, DOCX, PDF, and other destinations as optional adapters. Detect capabilities before using them. If the requested publisher is unavailable, finish the local package and offer an importable Markdown or DOCX/PDF fallback. Never make a missing CLI or account block the core plan.

## Validate before handoff

Read `references/quality-gates.md` and run:

```bash
python3 scripts/validate_trip.py /path/to/trip.json --strict
python3 scripts/check_links.py /path/to/guide.md
```

Confirm that:

- every calendar date is covered exactly once;
- weekday labels match dates;
- lodging nights and transfer dates reconcile;
- fixed anchors have not moved;
- booking statuses are evidence-backed;
- volatile facts show their check date;
- the day-of cards match the detailed itinerary;
- maps, budgets, restaurants, and checklists share the same version;
- obsolete routes and claims are absent;
- published content was read back after writing.

If unresolved fields remain, list them prominently and explain exactly what input or later recheck will close them.

## Reference routing

- Read `references/state-model.md` when creating or editing project state.
- Read `references/research-and-evidence.md` for web research, prices, inventory, and citations.
- Read `references/scheduling-and-change-control.md` for routing, pacing, hotels, and revisions.
- Read `references/deliverables-and-publishing.md` for guides, maps, field cards, and publisher fallbacks.
- Read `references/quality-gates.md` before final delivery or a major recheck.
