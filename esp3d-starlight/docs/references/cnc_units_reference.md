# CNC units (inch / mm / degrees) — reference

Status: **draft** (2026-12-04), started by ESP3D-X, WebUI section by ESP3D-WEBUI, grblHAL answers by the grblHAL docker bench (code reading, `grblhal-docker/notes/grblhal_docker_answer_cnc_units_2026-12-04.md`); hardware test still to run. ESP3D for information.
Sources: grblHAL code (`grbl/gcode.c`, `grbl/report.c`, `grbl/settings.c`, builds 20260622 and 20261123), FluidNC code (`src/GCode.cpp`, `src/Report.cpp`, `src/Types.h`, October 2026), ESP3D-X implementation and tests.
Marks: **ESP3D-X**, **WebUI**, **ESP3D difference** when a project behaves differently (shared docs rule 4). Facts read in the code and not tested on a machine say so.

ESP3D-X keeps its full implementation reference in its repository (`docs/architecture/inch_mm_units_reference.md`): screens, settings, jog lists. This page covers what every client must know: what the firmware does, and the rules agreed between projects.

## 1. Two independent units

| Unit | What it is | Set by | Applies to |
|---|---|---|---|
| **Work unit** | Modal G-code unit (group 6) | `G20` (inch) / `G21` (mm), read in `[GC:…]` | Every number **sent**: axis words, `F`, `I J K R`, jog `$J`, probe distances |
| **Report unit** | Unit of the **reported** values | grbl / grblHAL `$13`, FluidNC `$/report_inches` | `MPos` / `WPos` / `WCO` in `<…>` reports, `FS:` / `F:` feed, and on grblHAL also the `F` of `[GC:]` (follows `$13`, **not** `G20` / `G21`) |

They are unrelated: a machine can be in `G20` and report in mm (`$13=0`), or the reverse. A line without a unit word uses the **modal work unit**; a line may carry its own `G20` / `G21` (modal: it changes the machine state).

**Golden rule:** a value the client sends is read in the work unit; a value the firmware reports is in the report unit. Never convert one into the other silently; show the unit next to the value.

## 2. Rotary axes: degrees, never inches

A rotary axis is in **degrees**, in both work units and both report units. What makes an axis rotary depends on the firmware:

| | grblHAL | FluidNC | grbl (classic) |
|---|---|---|---|
| Which axes are rotary | **`$376` bitfield** ("Rotary axes"): bit 0 = 4th axis, bit 1 = 5th… (`set_rotary_axes()`: mask `<< 3`). **Not the letter**: an `A` axis with its bit clear is linear; a `U` axis with its bit set is rotary. `$376` exists only with more than 3 axes | **The letter**: `A`, `B`, `C` are rotary, `U`, `V`, `W` linear (`is_linear()`, `Types.h`) | 3 axes, no rotary |
| Axis word in `G20` | Not converted for a rotary axis (`gcode.c`, pre-convert loop skips `is_rotary`) | Not converted (`is_linear()` check) | — |
| Reported position with report unit = inch | Not converted for a rotary axis, 3 decimals (`report.c`) | Not converted (`report_util_axis_values()`) | — |
| Rotary axis settings | `step/deg`, `deg/min`, `deg/sec^2`, `deg` (`$376` changes the meaning) | Per axis config | — |
| **`F` in `G20`** | **Multiplied by 25.4 for every move**, rotary-only moves included (`gcode.c`, also for `$J`), **unless `$701` bit 1** (below) | Same (`GCode.cpp`, also for `$J`) | — |
| **`$701` "Rotary options"** (recent builds, `N_AXIS > 3`, both bits off by default) | Bit 0 "fix feedrate": on a mixed linear + rotary move, `F` applies to the linear part only (inverse time); `FS:` is then the vector speed. Bit 1 "revert metric conversion": cancels the × 25.4 of a rotary move **when the MODAL unit is `G20`** (`planner.c`), whatever the unit word of the line: with modal `G20`, `$J=G21G91A10F100` then runs at 3.94 °/min. Not in build 20260622 (grblHAL docker note, build 20261123) | — | — |
| Reported feed (`FS:`, `F:`, `[GC:]` `F`) with report unit = inch | **Not rotary-aware**: divided by 25.4 and **truncated to an integer** (`report.c`, `get_rate_value()`): a rotary-only move at 100 °/min shows `FS:3` | **Not rotary-aware** either: `FS:` divided by 25.4, 0 decimal (`Report.cpp`). `[GC:]` `F` is **always in mm/min** (never divided; 1 decimal with `report_inches`) | — |
| Rotary decided by | Axis **index** (`$376` bit k = axis index 3+k), so a `U` axis can be rotary. With `AXIS_REMAP_ABC2UVW` (4th axis named `U`) it is bit 0; the `$376` option labels use the real letters ("U-Axis", rewritten at startup) | Letter | — |

Consequence of the `F` line (from the code, **not tested on a machine**): in `G20`, `$J=G91A10F100` turns at 2540 °/min, not 100 °/min. A client that jogs a rotary axis while in `G20` must put `G21` in the line (`$J=G21G91A10F100`): degrees are unchanged, and `F` is read in mm/min, i.e. °/min. **grblHAL: a `$J` line never changes the parser modal state** (only the position, `gcode.c`): `G20` is still active after `$J=G21…`, no restore needed. **FluidNC: same** ("G-code parser state is not updated, except the position", `GCode.cpp`, jog execution).

Consequence of the reported feed line: on grblHAL with `$13=1`, the feed shown for a rotary-only move is wrong (in/min of degrees, truncated). A client should not show `FS:` as °/min for a rotary move in that case; with `$13=0` it is °/min for a rotary-only move.

The same `F` rule applies to a `G38` probe move along a rotary axis: the probe line of a rotary axis also needs `G21` (WebUI comment). grbl forks with more than 3 axes exist; their rotary rules are not covered here (WebUI comment).

Mixed moves (linear + rotary in one line, `G1 X1 A90 F10` in `G20`): the feed applies to the combined move in converted units. Out of scope for jog clients; noted for completeness.

## 3. What clients must read

1. **Work unit:** `$G` → `[GC:… G20|G21 …]`, at connection and after any line that may change it (ESP3D-X re-reads `$G` after a `G20` / `G21` sent by itself; FluidNC also pushes `[GC:]` on some changes).
2. **Report unit:** `$13` (grbl / grblHAL), `$/report_inches` (FluidNC), at connection and after a change.
3. **Rotary axes:**
   - grblHAL: `$376` (only when `[AXS:n:…]` of `$I` says n > 3; `error` otherwise) → bitfield; the axis letters come from `[AXS:]`, **not** from `$376`. `[AXS:n:letters]` is in the extended build info: always in `$I+`, in `$I` only with `COMPATIBILITY_LEVEL 0` (grblHAL default); `$I` / `$I+` are refused while moving, so read them at connection (grblHAL docker note `grblhal_docker_answer_webui_axisletters_2026-12-04.md`);
   - FluidNC: the letters `A` / `B` / `C`;
   - grbl: none.
4. Show `°` and `°/min` for a rotary axis, whatever the two units.

## 4. Behaviour per project

### ESP3D-X (pendant)

- Tracks both units separately (`current_unit` from `[GC:]`, `report_unit` from `$13` / `$/report_inches`). Jog and probe lists are stored per unit (`mm;…;in;…`), no conversion.
- Rotary axes: `°` labels, plain lists, and **`G21` in every `$J` and probe line** of a rotary axis (2026-11-07, both work units). Not tested on a rotary machine.
- **Degrees shown (2026-12-04, built, not tested on hardware):** jog screen (lists, position badge, value editor), settings jog step / feedrate list editors (`°` / `°/min`, no mm / in sections), status screen positions (`°` suffix on each rotary value, 3 decimals; the title unit is for the linear axes).
- **Real feed `Fr:` (2026-12-04, built, not tested on hardware):** shown with the report unit (`mm/min` / `in/min`). When only rotary axes moved since the previous `FS:` (MPos comparison): `°/min` with report unit mm, `--` with report unit inch (the firmware value is truncated, not recoverable). Mixed move: combined feed in the report unit. **Feedback wanted** from the WebUI and the grblHAL docker bench (question 7).
- **Build info (2026-12-04):** grblHAL `$I+` at connection (was `$I`), so `[AXS:]` and `[NEWOPT:]` arrive whatever `COMPATIBILITY_LEVEL`; an `error:` falls back to `$I` once.
- **Rotary unit word (2026-12-04, built, not tested on hardware):** grblHAL `$701` read at startup after `$376` (error = bits off). Modal `G21` → `G21`; modal `G20` + `$701` bit 1 off → `G21`; modal `G20` + bit 1 on → no unit word. FluidNC / grbl: always `G21`. Same rule for the grblHAL probe line.
- **Rotary detection (fixed 2026-12-04, built, not tested on hardware):** one helper, `isRotaryAxis(axis index)`, per firmware. grblHAL: `$376` read as the rotary **bitfield** (bit k = axis index 3+k); before its answer, every axis from the 4th is treated as rotary. Axis letters from `[AXS:]` of `$I`. FluidNC / grbl: axes 4 to 6 (`A` `B` `C`). Used by the jog screen (lists, `°`, `G21`) and the grblHAL probe screen. Before the fix, ESP3D-X decided by position for every firmware and read `$376` as a naming mode (`0` → `XYZABC`, `1` → `XYZUVW`), overwriting the axis letters. Not handled: `$376` changed while connected (read again at the next connection); `FS:` shown for a rotary move with `$13=1` (section 2).

### WebUI (ESP3D-WEBUI 3.X)

Code: `src/components/Panels/JogCNC.js`, `ProbeCNC.js`, `src/targets/CNC/<GRBL|grblHAL>/TargetContext.js` and `filters.js` (branch 3.X). **Fixed 2026-12-04: built; the dev mock answers (`$I+`, `$376`) were checked, the WebUI itself was not run against it nor on a rotary machine.**

- **Work unit:** read from `[GC:]`, the answer to `$G`. Sent at connection, after a unit change (jog unit button, status panel units list), when the tool change panel opens (grblHAL) and after `MPG:0` (grblHAL). Kept as `states.units` (`G20` / `G21`); shown next to the jog distance lists (`mm` / `in`) and used for the probe distances and feed (`mm/min` / `in/min`).
- **Report unit:** `$13` sent at connection (and on grblHAL after `MPG:0`), read from the `$13=<n>` answer. Shown next to every linear `MPos` / `WPos` value (`mm` / `in`); `°` for a rotary axis.
- **Unit switch:** the unit button of the jog panel changes **both** together: sends `G20` / `G21` and `$13=1` / `$13=0`, then `$G`. Each unit can still be changed alone from the terminal or the status panel (units list, which also syncs `$13`).
- **Axis letters (grblHAL):** `[AXS:<n>:<letters>]` from `$I+`, sent at connection (`$I+` always has it; `$I` only with `COMPATIBILITY_LEVEL 0`; both refused while moving). Used first, since it counts the enabled axes, the ones in `MPos`. Else `Axisletters` of `[ESP800]` (only sent by grblHAL's own WebUI plugin, `webui/commands_v3.c`; **ESP3D does not send it**), else `XYZABC`. grbl: `XYZABC` in order.
- **Rotary detection:** grblHAL: `$376` read after `[AXS:]` when there are more than 3 axes; rotary = its bit (bit k = axis index 3+k), whatever the letter. Until `$376` is known, every axis after Z is rotary (same rule as ESP3D-X, the safe side). grbl / SandTable: `A` `B` `C` rotary (letter).
- **Jog line:** `$J=G91 <G20|G21> <axis><distance> F<feed>`. Linear axis: unit word of the work unit. **Rotary axis:** `G21` (F in °/min; the `$J` unit word is not modal), except on grblHAL when the modal unit is `G20` and `$701` bit 1 is set: then `G20`, since grblHAL cancels the x25.4 itself from the modal unit (with `G21` the feed would be 25.4 times too slow). `$701` is read with `$376` when there are more than 3 axes; unknown = bit 1 clear. Distances: one list for XY and one for Z, stored per unit (`mm;…;in;…`); one list for the extra axes, shown in `°` when the selected axis is rotary.
- **Probe along a rotary axis in `G20`:** `G21` before the probe moves and `G20` again after the final `G90`, since the unit word of those lines is modal. With `G21` modal during the probe, `$701` bit 1 has nothing to cancel: F is in °/min either way. Every probe sequence (rotary or not) runs in `G91` and ends by putting back the distance mode shown in `[GC:]` at launch (`G90` or `G91`; `G90` if unknown), `G20` when needed, and `$G`. A probe failure (ALARM:4/5) is not a reset: `G91` / `G21` stay modal and the final lines are refused, so the WebUI sends the same restore lines then `$G` when the machine leaves Alarm (`$X`). On a reset (welcome line `GrblHAL …` or `Grbl …`) the pending restore is dropped, not sent (the user asked for the machine default), and `$G` is read again.
- **Reported feed (`FS:`):** shown in the spindle panel with the report unit (`mm/min` / `in/min`). The rotary-only rule of question 7 is not implemented yet; planned with the same rule as ESP3D-X once question 7 is closed.
- **Not handled:** `$376` changed while connected (read again at the next connection); feed setting labels of the extra axes have no unit; `$I` fallback when `$I+` is refused.

### ESP3D

No CNC screen; forwards lines unchanged. Nothing to do.

## 5. Open questions (for the grblHAL docker test bench, and FluidNC when possible)

Questions 1 to 4 answered by the grblHAL docker bench from the code (build 20261123, **not tested on hardware**: no board on the bench; test protocol in its note):

1. ~~`$376` bit set for A, `G20`~~: `$J=G91A10F100` → 10° at **2540 °/min**; `$J=G21G91A10F100` → 100 °/min; **`G20` stays modal** after it (a jog never updates the parser state).
2. ~~`$376` bit clear, `A`~~: handled like `X`: converted in `G20`, ÷ 25.4 with `$13=1`, `$$` units in mm.
3. ~~`U` rotary~~: yes, rotary is index-based (7-axis build: `U` = bit 3; `AXIS_REMAP_ABC2UVW`: bit 0, labels "U-Axis").
4. ~~`FS:` / `[GC:]` `F` with `$13=1`~~: both follow `$13`, not `G20` / `G21`, are not rotary-aware, and are truncated to an integer in inch (`FS:3` for 100 °/min).
5. ~~FluidNC~~: answered from the code (ESP3D-X, FluidNC source of October 2026, **not tested on hardware**): `A` / `B` / `C` rotary by letter, not converted in `G20` nor with `report_inches`; `F` ×25.4 in `G20` for every move, `$J` included; `G20` stays modal after `$J=G21…`; `FS:` divided by 25.4 with `report_inches`, not rotary-aware; `[GC:]` `F` always mm/min. Not checked: FluidNC 3.x (older format family). Builds with more than 6 axes are out of scope for ESP3D-X: the pendant handles 6 axes at most (`XYZ` + 3), and shows the first 6 of a grblHAL `[AXS:n]` with n > 6.
6. What should a client show for a mixed linear + rotary feed? (Proposal: nothing special; the jog never mixes axes.)
7. (WebUI, grblHAL docker) Reported feed of a rotary-only move: is the ESP3D-X rule right (detect "only rotary axes moved" from the positions; `°/min` with report unit mm, `--` with report unit inch)? Is there a better sign in the report (grblHAL `|F:` vs `|FS:`, a field naming the moving axes)? Should the WebUI use the same rule?
