# Ideas (not for v1)

- Tower mode / 3D view (`render/tower3d/`), using the lat/lon + phase state the core already exposes.
- More runway configurations and airports.
- **Daily challenge:** a seeded scenario per date with a local best score.

## Parked from the codebase review (2026-12-01)

Reviewed and deliberately left for later, with the reason each one waits:

- **Low visibility procedures (LVP) in the tower:** wider spacing on the final, CAT II/III holding points, "report runway vacated" when the cab can't see the exit. Not built because the exact Schiphol LVP rules weren't checked, and §12 says not to invent procedures. Do it once the eAIP (EHAM AD 2.22) or Dutch VACC material has been read; the fog scenarios keep lighter traffic until then.
- **More Schiphol runway configurations** (easterly 06/09, a peak dual-departure set, single-runway mixed ops on 24 or 18R): big. Each needs STARs and ILS data, a stand-in Tower and Approach that know the new pair, departure queue and exit data from OSM, and taxi routes for the scenery traffic, which today assumes no route crosses 18R or 24. Worth its own milestone; mixed ops on one runway would be the most interesting first step.
- **Intersection departures and runway crossings:** crossings are close to the ground-control non-goal (§1), and the taxi scenery is built on routes that never cross an active runway. Intersection departures (e.g. from S6) are smaller and could come with the runway-configuration work.
- **Approach → Tower "full shift"** (one player works an arrival from the IAF to the runway, or an Approach radar inset in the tower): large, and it changes the one-role game loop (a session is Approach or Tower). Revisit after more runway configurations, which it would also need.
- **Caching the 2D scope's static layers on an offscreen canvas:** measured scope draw time is about 0.5 ms with 40 aircraft in both displays (PROGRESS.md), so there is nothing to win yet. Do it if a profile on a slow machine says otherwise.
- **One shared AudioContext for sounds and pilot voices:** the voice input needs its own 16 kHz context anyway, and two output contexts cause no problem today. Worth doing together with ducking (lowering cab engine and rain sounds while someone transmits), which is the real gain.
- **Whisper encoder sized to the clip:** the stock encoder always runs a 30 s window, about 1.3 s per command on the CPU; an encoder exported for a shorter window would roughly halve that. Needs a custom ONNX export and hosting the model ourselves, and only helps machines without WebGPU. Transferring audio buffers to the worker instead of copying them was also looked at: the copies are a few hundred KB at most, no measurable gain.
- **Tab completion in the command box** (callsigns on frequency, fixes, exits): command history (Up/Down) came first; completion needs a small UI for the candidates to stay accessible.
- **Mic level in the push-to-talk bar during a transmission:** the Settings microphone test covers checking a microphone before a session; a live level while talking needs the voice input to report levels from its audio worklet.
- **Cycling a data block's leader direction by hand:** automatic corner choice now keeps blocks apart; a manual override can come if players still ask for it.
- **PAPI horizontal beam:** units are equally bright from every side (see DECISIONS.md).

