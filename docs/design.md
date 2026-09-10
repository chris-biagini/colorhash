# Colorhash: the contract + lab v7 — design

**Date:** 2026-08-20 · **Status:** approved by Chris (this session) · **Sub-project 1 of 3**

Colorhash is a deterministic string→color identity system: hash a tmux session/workspace name to a palette cell so the same name renders the same color in the tmux status bar, on the desktop, and on the MacroPad's RGB LEDs. It replaces the current cksum%7/Okabe-Ito system (oracle `scripts/workspace-identity-lib`, keymaker `hyprland.py`, firmware `INDEX_BINS`) with a quiz-tuned, CVD-honest palette and one reference implementation.

The program is three sub-projects, each with its own spec → plan → implementation cycle:

1. **The contract + lab v7** (this spec) — fix the palette lab, define the config format, Chris re-runs his quiz, his palette becomes the shipped default.
2. **Colorhash core + migration** — single Python implementation + CLI in the dotfiles shared lane; tmux-hook integration; atomic three-repo swap away from cksum%7.
3. **Blocks app** — the packed per-window LED layout from the 2026-08-19 notebook sketch (display-only; key actions deliberately unassigned).

## Decisions already made (Chris, 2026-08-20)

- **Assignment model A: pure hash.** `cell = hash(name) mod N`, stateless, no pins, no ledger. Collisions are accepted as the documented cost of statelessness (at N=12, 50% odds by 5 concurrent sessions; `dotfiles` and `woz` collide today). Color is a recognition aid, not a unique identifier — consistent with the current system's own "collisions are fine" stance. The CLI keeps `bucket = f(name)` as its primitive so pins (config-only) or a per-host ledger could bolt on later without breaking the contract. Explainer artifact: "Hash, Pins, Ledger" (link in memory `project_colorhash`).
- **Home: dotfiles repo** (`chris-biagini/dotfiles`), not a standalone public repo yet. "Usable by anyone" means theoretically portable; kinks first.
- **Sequencing: lab-first.** The config format is born from the fixed generator; nothing on the box changes until sub-project 2.
- **Jitter: dropped from the contract.** The reviews demolished it (uniqueness claim false after 8-bit quantization; 44–61% of jittered LED colors leave sRGB gamut; silently spends 17% of the safety margin). May survive as a lab-only toggle, default off, never in exported config.

## Research provenance

Twelve review agents (2026-08-20, reports in `docs/superpowers/research/2026-08-20-colorhash/`). The findings this design answers:

- **The optimizer's guarantee only covered identity colors.** Claimed min pairwise ΔEok 0.095–0.099 verified for identity cells — but the *rendered* variants forfeit it: light-fg min 0.037, dark-fg 0.045 (0.019 under tritan projection), LED 0.045 under protan at the pair (3,6) two near-whites. Root cause located: `variantsFor` (v6 lines 1321–1340) compresses the identity L range [0.42, 0.88] into [0.44, 0.58] / [0.66, 0.87] after the maximin ran on identity labs only (lines 909–918).
- **Severity 1.0 alone is not a sufficient CVD test** — min-distance is non-monotonic in Machado severity (the LED variant bottoms at severity 0.8 for protan/deutan, 0.2 for tritan); anomalous trichromacy (intermediate severity) is the modal condition, including Chris's.
- **Machado's tritan mode is disclaimed by its own authors**; Brettel/Viénot/Mollon 1997 is the correct tritan model. Small-field tritanopia means the tritan projection approximates *every* observer at glyph size.
- **The core method is otherwise state of the art**: the maximin identity set beats Okabe-Ito, Tol muted, and Petroff-10 on worst-case CVD distance in a same-pipeline head-to-head; Machado matrices numerically exact, applied in linear RGB; generation fully deterministic within one runtime.
- **Cross-runtime regeneration is unsafe** (argmax epsilon ties on transcendentals): frozen hex output is the contract; the optimizer never re-runs downstream.
- **Hash canonicalization**: the v2 JS (charCodeAt/UTF-16), the sh reference (codepoints-in-bash, bytes-in-dash), and byte-hashing give *three different buckets* for `café`. FNV-1a itself is empirically ideal at N≤24; the definition just has to be pinned.
- **Quiz machinery is sound** (converges ~10–15 answers, bounded grids, deterministic refit) but has session-hygiene bugs: judgment state never resets between runs; no undo (one mis-click doubles T for ~15 answers); CH2 codes omit N/rotation/vibrancy so a code alone can't reproduce a validated palette; protan/deutan severities are statistically aliased.
- **WCAG**: cell 1 (`#d14a72` + white) fails AA at 4.26:1; black passes at 4.93:1. Cells 4 and 8 pass with almost no margin.

## The contract

Everything a future consumer (sub-projects 2–3, sibling machines, anyone) agrees to. This section is the API; the lab is just its generator.

### Hash

```
index = FNV1a32( UTF8( NFC(name) ) ) mod N
```

FNV-1a 32-bit: offset basis `0x811c9dc5`, prime `0x01000193`, XOR-then-multiply per byte, arithmetic mod 2^32. Input is the UTF-8 encoding of the NFC-normalized string. **No trim, no case-folding** — tmux session names are case-sensitive, so `Oracle` ≠ `oracle` by policy, not accident. Modulo bias at N=12 is 2.79e-9 — ignored.

Input convention: callers pass the **sanitized session name** (the existing `session_name` rules — `.:/` and whitespace → `-`, collapse, strip — are unchanged and remain upstream in this sub-project; whether they fold into the CLI is a sub-project 2 decision).

Golden vectors (every implementation embeds these as tests; `café` is the sentinel that catches all three encoding bugs found in the reviews, `""` catches empty-loop bugs):

| input | FNV-1a-32 | mod 12 |
|---|---|---|
| `""` | 811c9dc5 | 1 |
| `a` | e40c292c | 4 |
| `mirepoix` | 2f81feba | 10 |
| `oracle` | f4e20ef7 | 11 |
| `keymaker` | a43019fc | 0 |
| `dotfiles` | 953c3a9f | 3 |
| `ws-3` | a90090df | 11 |
| `dev2` | 6a09948a | 2 |
| `café` (NFC) | a82b5049 | 1 |
| `recipe box` | 9a56501a | 10 |

### palette.json

Target path `~/.config/colorhash/palette.json`, chezmoi **shared lane** (`dot_config/colorhash/palette.json`). Schema (format version 1):

```json
{
  "colorhash": 1,
  "generator": {
    "lab": "v7",
    "mode": "palette",
    "n": 12,
    "rotation": 0,
    "vibrancy": 45,
    "cal": "CH3;p0.00;d0.55;t0.00;T0.0600;n12;r0;v45"
  },
  "hash": { "algo": "fnv1a32", "input": "utf8-nfc", "n": 12 },
  "scores": { "identity": 9.9, "lightFg": 0.0, "darkFg": 0.0, "led": 0.0 },
  "cells": [
    { "bg": "#ff77a7", "bgText": "#000000",
      "lightFg": "#b7356a", "darkFg": "#ff9fbd", "led": "#ff84ad" }
  ]
}
```

Rules:

- **Hex is canonical and frozen.** Cells are optimizer *output*, data not code. No consumer ever re-runs the optimizer; no consumer ever reconstructs colors from oklch values (the rounding trap: the printed `oklch(0.79 0.138 228)` reconstructs 0.006 outside sRGB while its hex is in-gamut).
- `hash.n` must equal `cells.length`; consumers derive N from the array, never hardcode it.
- `scores` carries **per-surface** worst-case min-ΔEok×100 (the honest numbers, sweep-worst across all projections) so any future palette swap shows its real safety at a glance. Values above are placeholders; v7 fills them.
- `cal` (CH3 code) plus `generator` make the file self-describing: pasting the CH3 code into lab v7 with these parameters regenerates this exact palette.
- No jitter fields exist in the format.
- Cell order is part of the API (assignments reshuffle if it changes); any regenerated palette replaces the whole file atomically and is a breaking event by definition — consumers just re-read.

## Lab v7

Base: `colorhash-lab-v6-artifact.html` (preserved in the research dir). Ships as `colorhash/lab.html` in the dotfiles repo, `.chezmoiignore`d (repo-resident tool, not an applied dotfile). Fully offline single file: extract the app from the claude.ai srcdoc wrapper (v6 lines 435–1682), delete the bridge script (37–434).

### Honest optimization (the load-bearing change)

- Each candidate carries labs for **four surfaces**: identity (=bg), light-fg, dark-fg, led — derived at candidate-build time from the same formulas `variantsFor` uses, so the objective sees what users see.
- `pairDist` = min over {surfaces} × {vision projections} of OKLab distance. Projections: normal; Machado protan and deutan **swept over severities** (grid may be coarsened for interactive repacks, e.g. {0.3, 0.55, 0.8, 1.0}, but final reported scores use the 0.1–1.0 sweep); tritan via **Brettel 1997** (replacing Machado's disclaimed tritan mode).
- Variant band widening as the compensating lever: dark-fg L band moves from [0.66, 0.87] toward ~[0.60, 0.90]; light-fg band widened analogously. Exact endpoints are tuned during implementation against real theme backgrounds — the objective keeps whatever bands are chosen honest.
- `bgText` is **derived** per cell by computed WCAG contrast (pick black/white by higher ratio; warn under 4.5:1). This auto-fixes cell 1 and guards the thin-margin cells (4, 8) in any regenerated palette.
- Displayed capacity/scores are per-surface; the handoff and palette.json print the worst surface, not the identity number.

Expected consequence, stated so nobody is surprised: honest capacity at Chris's threshold may come out below 12 — or above. Whatever the quiz says is the number.

### Quiz hygiene

- **State reset**: `JUD`, `VSTREAK`, and taste state cleared on `applyPrior`, on `restoreFit` (code paste), and via an explicit "restart quiz" control. (The v6 bug: judgments accumulate forever; a second user's fit is contaminated by the first's answers.)
- **Undo last answer** (pop judgment, refit) — one mis-click currently inflates T ~2× for the next ~10–15 adaptively-served questions.
- **Merged red-green readout**: display one red-green severity (the protan/deutan split is statistically unidentifiable and must not read as a diagnosis; the fit may keep separate internal axes).
- **Capacity bar re-check**: the `findMaxN` 1.15×T margin is re-evaluated whenever rotation/vibrancy/N change after adoption, with a visible warning when headroom drops below the bar.
- `parseCalCode` caps accepted T at the grid max (0.18).

### Serialization

- **CH3 code**: `CH3;p..;d..;t..;T..;n..;r..;v..` — observer fit plus palette knobs, so a code alone reproduces a validated palette. CH2/CH1 parsing kept for back-compat.
- **Download palette.json** button (per the schema above) plus the regenerated handoff markdown; clipboard copy retained with a visible failure state (v6's silent `catch` dies on `file://`).
- All version stamps unified to v7 (v6 shipped as file-v6/page-v3/export-v2).

### Corrections and cleanup

- Generated sh example fixed: quoted hex words, name captured before `set --`, shift-based lookup (the v6 generator emits an example that outputs empty string in every POSIX shell) — or replaced with a pointer to the sub-project 2 implementation once it exists.
- Dead code dropped (`CONF_DIR`, `paletteMin`); circular hue distance in the pack seed.
- Jitter: removed from exports and playground rendering; at most a lab-only toggle, default off.

### Lab self-test panel

A visible self-test that runs on load: golden hash vectors; palette.json emit→parse round-trip; CH3 round-trip regenerates the current palette bit-exact; WCAG floor on all bgText pairs. Green/red with text labels (no hue-only signal — Chris is the audience).

## Hardware bridge (spike-grade, in scope)

A debug path to eyeball palette candidates on the physical pad before the real integration exists, because WS2812 primaries aren't sRGB and the jnd-size review was emphatic that on-device viewing beats simulation. Scope-limited on purpose:

- keymakerd accepts a new message-triggering CLI/file input (mechanism chosen in the plan) and sends `{"t":"ledtest","colors":[12 hex],"hold":<seconds>}` to the pad; framework-level handler paints all 12 keys, suppressing the active app's rendering until `hold` expires or the app changes.
- The led hexes are linearized before writing (pwm = round(255·(v/255)^2.2)) per the verified handoff note 5 — the led column assumes it and current firmware has no gamma anywhere.
- A five-line sender script (`colorhash/led-test <hex>...×12`) completes the loop. Labeled debug-only; removed or promoted in sub-project 2/3.

This is the one keymaker-repo touch in sub-project 1. Keymaker pushes are pre-authorized; the change is additive and inert unless invoked.

## Out of scope

No change to the live cksum%7 system, `workspace-identity-lib`, `wsid-tmux-colors`, statusbar.conf, firmware apps, or `INDEX_BINS`. No CLI, no tmux hooks (sub-project 2). No blocks layout (sub-project 3). Nothing user-visible changes on the box except the optional LED test when explicitly invoked.

## Testing

- `colorhash/vectors.json` in the dotfiles repo: the golden hash vectors plus (once generated) the frozen expected palette.json for Chris's CH3 code. The lab self-test consumes it; sub-project 2's Python/CLI tests consume the same file — one vector set, every implementation.
- Independent verification: the research verifiers (`verify_palette.py` pattern) are adapted into a small in-repo checker that recomputes per-surface scores and WCAG ratios from a palette.json — run against the v7 output before it's accepted as the default config.
- Quiz-hygiene behaviors (reset, undo, CH3 round-trip) exercised via the self-test panel where feasible; the rest by hand against the checklist in the implementation plan.

## Acceptance

1. Lab v7 opens from `file://`, fully offline, self-test panel green.
2. Chris re-runs the quiz (state-reset verified by doing it twice), gets an honest capacity, taste-tunes, downloads palette.json.
3. The independent checker confirms the file's printed per-surface scores and WCAG floors.
4. Chris eyeballs the led column on the physical pad via the bridge and signs off — his deutan/protan vision is the actual acceptance test.
5. The accepted palette.json + vectors.json land in the dotfiles repo as the shipped default; sub-project 2's spec can begin from a frozen contract.

## Open questions (deliberately small)

- Exact fg lightness band endpoints: tuned during implementation against real Omarchy theme backgrounds (the current 7-bin system carries explicit 3:1 floors vs nord/latte; v7 should check candidate fg colors against the same grounds).
- Severity-sweep granularity for interactive repacking: implementation freedom, provided final scores use the full sweep.
