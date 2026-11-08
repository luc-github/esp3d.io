---
title: "FluidNC Module — Probe Screen"
---

# FluidNC Module — Probe Screen

## Introduction

The **probe screen** is a FluidNC-specific UI screen that provides an interactive CNC probing interface on the pendant. It orchestrates full G38.2 probing cycles — fast seek, retract, precise feed, and work-coordinate-zero application — driven by a deterministic state machine that reacts to live firmware status and `[PRB:...]` messages from FluidNC.

The screen is implemented in `main/display/cnc/fluidnc/screens/probe_screen.cpp` under the `probeScreen` namespace and exposes a small public API for inter-screen communication.

Parallel probe screens exist for **grbl** and **grblHAL** targets (same structure, same GCode commands). This document covers only the FluidNC variant. For the shared CNC screen infrastructure see [fluidnc_module.md](fluidnc_module.md) and [UI_Framework_Screens.md](UI_Framework_and_Screens.md).

---

## Module Architecture

```mermaid
graph TD
    subgraph "probeScreen namespace"
        CREATE["probeScreen::create()"]
        STATE["Probe State Machine\n(ProbeState enum)"]
        SEQ["Probe Sequence\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["Public API\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "LVGL UI Layer"
        GS["GenericScreen\n(screen container + rotation)"]
        VB["VirtualButtonsComponent\n(OK / Play-Stop / Back)"]
        PC["PanelComponent\n(4 probe param items)"]
        FSC["FirmwareStatusComponent\n(overlay, deferred)"]
        CSC["ConnectionStatusComponent\n(overlay, deferred)"]
        AXIS["Axis Button\nbtnAxe + axe_label"]
        POS["Position Display\n(WPos big + MPos small)"]
        PARAMS["Probe Parameter Buttons 2x2\nOffset / MaxTravel / Retract / FeedRate"]
        SBAR["Probe Status Bar\n(label + spinner + icon)"]
        PINS["Pin State Indicators\n(7 squares: X Y Z A B C P)"]
    end

    subgraph "Value Subscriptions (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "GCode Output (ESP3DGCodeHandler)"
        G1["? (realtime)"]
        G2["G91 G38.2 axis travel F feed"]
        G3["G91 G1 axis retract F feed"]
        G4["G91 G38.2 axis travel F feed_half"]
        G5["G10 L20 P0 axis offset\n+ restore work unit / distance mode"]
        G6["! Feed Hold (realtime)\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## Component Relationships

```mermaid
graph LR
    subgraph "FluidNC Module"
        PROBE["probe_screen\n(this module)"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC Shared"
        MAIN["main_screen"]
    end

    subgraph "Common UI Infrastructure"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n(numeric InputEditor)"]
    end

    subgraph "Core Platform"
        VALUES["ESP3DValues\n(observable system)"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(lock state, theme, orientation)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|uses| GS & PC & IS
    PROBE -->|subscribes to| VALUES
    PROBE -->|sends GCode via| GCODE
    PROBE -->|reads lock state from| UIMGR
    PROBE -->|translates labels via| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|navigates to| PROBE

    PROBE -.->|returns to| MAIN
    PROBE -.->|returns to| CT
```

---

## Data Structures

### `ProbeAxisValues`

Holds the four user-configurable probe parameters **per axis**. Since a14 they are **stored in NVS** (settings `esp3d_<axis>_probe_params`, edited from this screen only) as `"offset;max_travel;retract;feed_rate"`. Linear axes hold one section per work unit (`mm;…;in;…`, selected by G20/G21 without conversion, see [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)); rotary axes (degrees) a plain list. `probe_axis_values_map` (keyed by real axis index 0=X … 5=C) caches the values of the unit they were loaded for, with a per-axis loaded unit (-1 = not loaded, 0 = mm, 1 = inch); they are reloaded when the probe unit changes. An edit is written into the section of the active unit, the other section is kept. A malformed stored list falls back to the setting default.

| Field | Default X/Y (mm / in) | Default Z (mm / in) | Default A/B/C (°) | Description |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | Work-coordinate offset applied via `G10 L20` after probing |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | Maximum probe travel; negative = probe toward machine origin |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | Retract distance after first contact (always positive) |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | Seek and retract feed rate; the precise feed uses half this value |

**Probe unit (a14):** the unit of a linear axis is the work unit G20/G21, or the report unit (`$13` / `report_inches`) when `esp3d_jog_position_unit` ("Commands in position unit") is on, read at each screen creation; rotary axes are never in inches. Values are shown and sent with up to 4 decimals (trailing zeros removed): one decimal used to round them (a 15.05 mm plate became `Z15.1`, 0.59 in became `Z0.6`). The feed rate is an integer in mm/min and has 1 decimal in in/min.

### `ProbeResult` (public)

Used for inter-screen communication. Declared in `probe_screen.h`.

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState` (internal)

Internal state machine enum controlling which GCode commands are sent and which firmware replies are expected.

| State | Description |
|---|---|
| `IDLE` | Ready, awaiting user action |
| `PRE_CHECK` | Machine already Idle: start at once (the value is read directly, since ESP3DValues only notifies on change); otherwise `?` is sent and the screen waits for Idle. A stable non-Idle state that never becomes Idle on its own (Hold, Alarm, Door, error) refuses the start and reports it; transient states (Run, Jog, Home) wait |
| `SEEK` | Fast G38.2 probe in progress, waiting for `[PRB:...]` |
| `RETRACT` | Retract `G1` in progress, waiting for Idle |
| `FEED` | Slow precise G38.2 in progress, waiting for `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` in progress, waiting for Idle |
| `SUCCESS` | Sequence complete, offset applied |
| `FAILED` | Any step produced an error, alarm, or no contact |
| `CANCELLED` | User pressed STOP: feed hold sent and the next resume armed as a soft reset |

---

## Probe Sequence State Machine

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : User presses PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\nsend G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM or error\nor stable Hold / Door at start
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\nwaiting

    SEEK --> RETRACT : probe_status contact 1\nsend G91 G1 F feed_rate
    SEEK --> FAILED : probe_status contact 0\nno contact detected
    SEEK --> FAILED : firmware_status ALARM or error

    RETRACT --> FEED : firmware_status IDLE\nsend G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM or error

    FEED --> APPLY_OFFSET : probe_status contact 1\nsend G10 L20 P0
    FEED --> FAILED : probe_status contact 0
    FEED --> FAILED : firmware_status ALARM or error

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\noffset applied, modes restored
    APPLY_OFFSET --> FAILED : firmware_status ALARM or error

    SUCCESS --> IDLE : User presses PLAY again
    FAILED --> IDLE : User presses PLAY again
    CANCELLED --> IDLE : User presses PLAY again

    SEEK --> CANCELLED : User presses STOP\nsend feed-hold
    RETRACT --> CANCELLED : User presses STOP\nsend feed-hold
    FEED --> CANCELLED : User presses STOP\nsend feed-hold
    APPLY_OFFSET --> CANCELLED : User presses STOP\nsend feed-hold
```

> **Timeout safety**: A one-shot LVGL timer is started at `startProbeSequence()` and covers the **whole** sequence: SEEK = `|max_travel|` at `feed_rate`, RETRACT = `retract` at `feed_rate`, FEED = `|max_travel|` at `feed_rate / 2`. Its duration is `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds` (the limit was 120 s, too short with the half-speed pass on long travels). On expiry, feed-hold (`!`) is sent and the state transitions to `FAILED`.

> **STOP (a14):** the feed hold is followed by `esp3dGcodeHandler.requestResetBeforeResume()`: resuming would restart the cancelled probe move, so the next `~` becomes a host purge + soft reset (see [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)). The hold keeps the machine, and the CANCELLED / FAILED report, in place until the user acts. Pressing STOP again in CANCELLED sends nothing (no second `!`). Error values are matched case-insensitively (`ERROR:<code>`, `ERROR:<msg>` or a raw `Error:` line).

---

## GCode Commands

| Probe Step | GCode Sent | Notes |
|---|---|---|
| `PRE_CHECK` | `?` (realtime), only if not already Idle | Confirms machine is Idle before starting |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | Fast probe pass; `max_travel` may be negative (e.g., Z down) |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | Retract in opposite direction of `max_travel` sign, at the user feed rate (a fixed `F200` meant 200 in/min in G20) |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | Slow precise probe |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`, then the restore line | Set work-coordinate zero at probed position + offset; then restore the work unit and distance mode read from `[GC:]` at start |
| STOP / Timeout | `!` (realtime Feed Hold) | Sent on user cancel or safety timeout |

**Modal words (`prepareProbeModalState()`, a14):** every probe line is G91 and carries a unit word (`G20` / `G21`) when the probe unit is not the work unit (report unit with `esp3d_jog_position_unit`, or a rotary axis in G20). Both are modal, so the last line of a successful sequence restores the distance mode and the work unit read from `[GC:]`. Nothing is restored after a failure (alarm) or a STOP (hold, then reset on resume): the reset restores the controller's default modes, and a queued line would be refused in alarm. With an unknown parser state (no `[GC:]` yet) nothing is restored.

The axis letter is resolved from `ESP3DValuesIndex::axis_names` to correctly honor grblHAL `$376` UVW naming (e.g., `U`, `V`, `W` instead of `A`, `B`, `C`). FluidNC falls back to `XYZABC` when the field is absent.

---

## UI Layout

The screen uses a `GenericScreen` container with three zones:

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **Axis button** (`btnAxe`): shows the active axis letter or a lock icon. Tapping cycles axes in touch mode; hardware-switch mode uses physical position.
- **Position display**: two stacked labels — WPos (large font, work coordinates) and MPos (medium font, machine coordinates) for the selected axis.
- **Parameter buttons (2×2 grid)**: `O:` offset, `T:` max travel, `R:` retract, `F:` feed rate. All four are items in `PanelComponent` and are encoder-navigable.
- **Status bar**: a scrolling text label plus either a spinner (active states) or a colored icon (`ok_b` green = SUCCESS, `close_b` red = FAILED/CANCELLED).
- **Pin indicators**: 7 small square labels (X Y Z A B C P) that appear/hide based on active pin states from `[PRB:...]` and limit inputs; only pins up to `axis_count` are shown (P=probe pin is always visible).
- **Button 1 (center)**: icon swaps dynamically between `play_b` and `stop_b` to reflect the current probe state.

---

## Value Subscription Data Flow

```mermaid
flowchart LR
    FW["FluidNC Firmware\n(serial / USB / TCP)"]
    GH["ESP3DGCodeHandlerService\n(parses FluidNC output)"]
    VAL["ESP3DValues\n(observable store)"]

    FW -->|raw GCode and status| GH
    GH -->|parsed fields| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\nstate machine transitions"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\ncontact detection"]
    VAL -->|last_error_status| ESU["on_error_status_update\nFAILED if probing active"]
    VAL -->|axis_count| ACU["on_axis_count_update\nreinit params, redraw axis UI"]
    VAL -->|pin_states| PST["on_pins_state_update\nchange detect then updatePinsStates"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\nthrottled 250ms per group"]
    VAL -->|server_status| CSU["on_connection_status_update\nsystem lock or unlock"]
```

### Performance Optimizations

| Layer | Mechanism | Detail |
|---|---|---|
| **Layer 2** — Pin states | String change detection | `last_known_pin_states[]` compared via `strcmp`; all 7 LVGL hide/show calls skipped when the string is unchanged (callbacks fire at 10 Hz) |
| **Layer 3** — Position display | Per-group timestamp throttle | Separate `last_wpos_display_update_ms` / `last_mpos_display_update_ms`; minimum interval 250 ms per group so both WPos and MPos callbacks are throttled independently |
| **Layer 3** — Position flush | `position_flush_timer` | Fires every 300 ms to apply any pending throttled update, ensuring no update is permanently lost |
| **Deferred overlays** | `lv_timer_create` at startup | `FirmwareStatusComponent` and `ConnectionStatusComponent` are created after `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` to avoid blocking the initial screen paint |

---

## Multi-Axis Support

The screen supports 3 to 6 physical axes via `axis_count` (driven by `ESP3DValuesIndex::axis_count`):

```mermaid
flowchart TD
    AC["axis_count value"] --> A3["3 axes\nSlot 0=X  1=Y  2=Z\nSlot 3 = LOCK position"]
    AC --> A4["4 axes\nSlot 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 or 6 axes (extended)\nSlot 0=X  1=Y  2=Z\nSlot 3 cycles A, B, C\nvia extended_axis_index"]
```

**Touch mode** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): tapping the axis label advances through **all** real axes in a loop (X→Y→Z→A→…→X). The lock position is not part of the touch cycle — locking is managed by the main screen.

**Hardware switch mode** (`ESP3D_HARDWARE_SWITCH_FEATURE`): the physical 4-position switch drives axis selection. The axis label button is only clickable when `axis_count > 4` and the switch is in slot 3, to cycle the extended axis (A/B/C).

Probe parameter values (offset, max_travel, retract, feed_rate) are stored per real axis index. `initializeProbeAxisValues()` only inserts **missing** entries — existing user edits are never overwritten.

---

## Screen Lifecycle and Cleanup

```mermaid
sequenceDiagram
    participant Caller as Caller (e.g. main_screen)
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: new GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: subscribe to ESP3DValues (14 indices)
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: Screen is active, user interacts

    PS->>PS: User presses Back (onButton2Release)
    PS->>LVGL: cleanup_timer triggers prepareForDestruction
    PS->>PS: stop probe sequence if active (send feed-hold)
    PS->>PS: cancel probe_timeout_timer
    PS->>PS: cancel position_flush_timer
    PS->>PS: unsubscribe all 14 ESP3DValues indices
    PS->>LVGL: transition_timer calls createScreen(next_target)
    LVGL->>PS: LV_EVENT_DELETE fires onScreenDestroy
    PS->>PM: unregisterScreen(probe)
    PS->>PS: delete GenericScreen instance
```

Destruction follows the standard `ESP3D_TRANSITION_*` macro pattern shared across all screens. `prepareForDestruction()` is guarded against double execution by `cleanup_executed_` and `is_prepared_for_destruction_` flags. If the probe sequence is active when destruction is triggered, a realtime feed-hold (`!`) is sent before unsubscribing.

---

## Public API

Declared in `main/display/cnc/fluidnc/screens/probe_screen.h`.

| Function | Signature | Description |
|---|---|---|
| `create` | `void create()` | Creates and loads the probe screen. Throws `std::runtime_error` on critical allocation failure (screen, PanelComponent). |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | Overrides the default return target (main screen). Must be called **before** `create()` if a custom caller needs to receive the result. Resets to default after each transition. |
| `clearResult` | `void clearResult()` | Resets `last_result` to `ProbeResult::NONE`. Should be called before navigating to the probe screen. |
| `getResult` | `ProbeResult getResult()` | Returns the outcome of the last completed probe sequence. |

### Typical Caller Flow (e.g., `change_tool_screen`)

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: User runs probe sequence to completion

    PS->>CT: navigates back to change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult SUCCESS or FAILED or CANCELLED
```

---

## Dependencies

| Dependency | Role | Reference |
|---|---|---|
| `GenericScreen` | Host screen container, rotation, `VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | Encoder-navigable list of the 4 probe parameter items | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | Overlay showing FluidNC machine state | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | Overlay showing transport connection state | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | Numeric `InputEditor` for editing probe parameters | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | Observable system — subscriptions drive all UI updates | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | Sends G38.2 / G1 / G10 and realtime `?` / `!` commands | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | Lock state (user + system), theme tokens, orientation angle | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | All user-visible strings (step labels, error messages) | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | High-resolution monotonic clock for position throttle timestamps | ESP-IDF built-in |

---

## Key Implementation Notes

- **No `std::string` in hot-path formatting**: probe parameter display values are formatted into fixed-size `char buffer[32]` with `snprintf`, avoiding heap allocation in high-frequency paths.
- **`std::map` for probe values**: acceptable because the map is accessed only during user interaction (axis selection, parameter edits, sequence start), never inside a high-frequency subscription callback.
- **No throw from LVGL timer callbacks**: deferred overlay creation uses `new (std::nothrow)` and logs errors rather than throwing; an uncaught exception inside an LVGL timer callback would invoke `std::terminate` and reset the board.
- **Axis letter resolution at call time**: `getAxisLetter()` reads `ESP3DValuesIndex::axis_names` on each call (not cached) to correctly reflect grblHAL `$376` UVW naming throughout the session without requiring a re-render on setting changes.
- **Focus persistence through InputEditor round-trip**: `saved_focus_item_id` stores the item being edited before navigating to `input_screen`. On screen re-creation (return from InputEditor), `panel_component->setFocusedItem(saved_focus_item_id)` restores the visual highlight immediately.
- **Dual-callback state machine**: `firmware_status` drives phase transitions (detecting Idle between steps), while `probe_status` confirms or denies physical contact within SEEK and FEED phases. Both callbacks are required; neither alone is sufficient to advance the sequence correctly.
- **Positions on axis change (a14)**: ESP3DValues only notifies on change, so a machine at rest never refreshes them; the screen reads the current values of the new axis instead of keeping the previous axis or `0000.000`.
- **Position button badges (a14)**: the unit of the reported positions (`mm` / `in`, `position_unit.h`) top right, and the active WCS (the one `G10 L20 P0` overwrites) bottom right, refreshed on each opening (on grbl / grblHAL the parser state is only queried at connection; `$G` is re-sent unless not connected).
- **Opened from the tool change screen (a14)**: the probe is set to Z and the status line tells the user what to do instead of `Idle` (nothing moves until Play).
- **Lock visual feedback**: when `UIManager::getLockState()` is `true`, all interactive elements (parameter buttons, position labels, panel items) receive `LV_OPA_30` and `LV_STATE_DISABLED`. The `VirtualButtonsComponent` re-renders with lock-aware styles. Locking is triggered by either the hardware switch position 3 (≤ 3-axis mode) or a non-connected transport (`server_status != "C"`).


## Design documents (repository)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
