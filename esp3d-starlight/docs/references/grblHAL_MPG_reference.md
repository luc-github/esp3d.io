# grblHAL MPG mode — reference

Status: **draft** (2026-12-04), started by ESP3D-WEBUI, pendant side completed by ESP3D-X (sections 2, 3, 4, 6, 7, 8), open `%` program and ESP3D decision added by ESP3D (sections 3, 6, 7, 8). **ESP3D concerned** (section 6, ESP3D): it is not a pendant and sends no MPG command, but a pendant can take control and leave it without any input.
Sources: grblHAL code (`grbl/stream.c`, `grbl/protocol.c`, `grbl/report.c`, ESP32 driver `uart_serial.c`, `bluetooth.c`; build 20260622 read for this draft), WebUI tests with the Pibot pendant, notes in `discussions-consensus/`.
Marks: **WebUI**, **ESP3D-X**, **ESP3D difference** when a project behaves differently (shared docs rule 4).

## 1. What MPG mode is

grblHAL can have a second input stream, the **MPG stream** (a pendant, a keypad, an MPG handwheel). In MPG mode, the MPG stream replaces the main stream as the input of the G-code parser. Only one stream has control at a time.

In an ESP3D setup:

- **main stream**: the UART between grblHAL and ESP3D. Every ESP3D client goes through it: WebUI (HTTP), telnet, WebSocket, Bluetooth, USB.
- **MPG stream**: the port of the pendant (Pibot: the ESP3D-X pendant).

`MPG:1` means the pendant has control; `MPG:0` means the main stream (ESP3D) has control.

**Who is concerned:** every program on the main stream, even one with no MPG support at all (ESP3D, a G-code sender on USB). It never sends an MPG command, yet as soon as a pendant on the MPG stream takes control, grblHAL stops reading it (section 4). Being concerned does not require being a pendant.

## 2. Configuration (build time)

`MPG_ENABLE` in `my_machine.h`:

| Value | Mode switching |
|---|---|
| `1` | by a handshake pin |
| `2` | by the realtime command `0x8B` (`CMD_MPG_MODE_TOGGLE`) received **on the MPG stream** |

`KEYPAD_ENABLE 2` uses a serial stream for a keypad; when `MPG_ENABLE > 0`, that serial stream is shared with the MPG.

When the MPG stream is registered with a TX line (`is_mpg_tx`), grblHAL also answers on it: status reports, `$G`, and, in MPG mode, all output.

**ESP3D-X:** what the pendant needs, from the grblHAL code and from its tests:

- **`MPG_ENABLE 2`, nothing else.** Test controller: grblHAL on the PiBot 5.88 Ultra board, `MPG_ENABLE 2`, `KEYPAD_ENABLE` off (no keypad). The pendant takes and gives back control with `0x8B`. With `KEYPAD_ENABLE 2` alone (`MPG_ENABLE 0`), nothing registers an MPG stream (`hal.driver_cap.mpg_mode` stays false): `0x8B` does nothing and no `|MPG:` field is sent. With `KEYPAD_ENABLE 2` **and** `MPG_ENABLE 2` on the same stream (`MPG_STREAM == KEYPAD_STREAM`), the stream is registered as "MPG & Keypad" and both work.
- **Port:** a second UART of the controller (`MPG_STREAM`), wired to the pendant's serial output. grblHAL opens it at **115200** baud (fixed in `stream_open_instance(MPG_STREAM, 115200, …)`); the pendant's baud rate setting must match.
- **TX line: yes.** The pendant needs it: it reads every status report and reply. The pendant's live DRO while ESP3D has control (`MPG:0`) proves it: those reports are answered on the MPG TX line (section 3).
- **grblHAL settings:** none required for MPG. The pendant sets `$10` bit 12 (4096, "report when homing") at startup, so that reports keep coming during `$H` (other bits kept).
- The pendant only uses the token on a serial link (UART, USB serial). Over telnet, WebSocket or Bluetooth to grblHAL it never sends `0x8B`: those streams lose their input when MPG mode starts and could never give it back (section 3, network streams).
- The ESP3D-X and WebUI tests used the same grblHAL build, on the PiBot board. It is newer than build 20260622 (read for the line numbers of this draft) and buffers the MPG stream lines while `MPG:0` (section 3).

## 3. Entering and leaving MPG mode

`stream_mpg_enable()` in `stream.c`.

- **Entering:** `0x8B` on the MPG stream, while not in MPG mode.
  - **Refused when the machine is busy:** a file is running, or the state is not Idle (Alarm and E-stop are allowed). "A file is running" (`gc_state.file_run`) is set by a file read by grblHAL itself, or by a `%` program demarcation line from any stream (toggled by each `%`, `gcode.c`). A job streamed by ESP3D is protected while a `%` program is open (but `%` toggles, see the next point); without it, only while the machine is not Idle, and it can be cut if it becomes Idle between two lines (section 6, ESP3D). A refused request still triggers a complete status report.
  - **Open `%` program (`gc_state.file_run`):** the check (`stream.c:716`) refuses entering **whatever the state**, Idle and Alarm included. On a serial stream, each `%` line alone **toggles** `file_run` (`gcode.c:1265`); `M2` / `M30` clear it (`gcode.c:4632`); a reset (Ctrl-X, power) clears it (`gc_init()`). So the pendant cannot take control, with the machine standing still, when:
    - a job with a starting `%` was cut before its end (abort, error, lost link, ESP3D stream timeout);
    - a file `% … M30 %` was streamed over a serial port: `M30` closes the program and the last `%` **reopens** it, after a normal end (grblHAL's own SD files handle the ending `%` separately);
    - someone sent a `%` alone (terminal).

    It lasts until a `%`, `M2` / `M30` or a reset. The pendant cannot tell this case from a busy machine: the answer is the same `|MPG:0`. From the code, **not tested on hardware**. Not handled by any project for now (section 7, point 8).
  - On success: main stream RX is turned off (`disable_rx(true)`), the parser reads the MPG stream, the replies go to the MPG stream if it has a TX line, and a complete report (`0x87` equivalent) is forced. **Status reports go to every connection** (section 5), so that complete report, with `|MPG:1`, also reaches the main stream.
- **Leaving:** `0x8B` again, read as a realtime command **only when the input is the MPG stream** (`protocol.c`). The main stream is restored, its RX is turned back on, and a status report with `|MPG:0` is forced.
- **Leaving is never refused**, even while the machine is busy (only entering is checked). Lines still to come from the MPG stream are then lost.
- `0x8B` sent by ESP3D on the main stream is never read: when MPG is off it is not the MPG stream, when MPG is on the main RX is off. **A client of ESP3D cannot switch MPG mode, in either direction.**

**The MPG stream while `MPG:0`** (`stream_mpg_check_enable()`, its RX handler when it has a TX line):

- `?` / `0x80`, `0x87` and `0x83` (G-code modes report) are answered **on the MPG TX line**, with the MPG stream's own report flags. The pendant keeps a live DRO without control, and gets `|MPG:0` in its complete reports.
- The other realtime commands (`!`, `~`, Ctrl-X, `0x85` jog cancel, overrides) are passed to `protocol_enqueue_realtime_command()`: **the pendant can always feed hold or reset the machine**, even while ESP3D has control.
- Normal lines, `$` commands included, get `error:78` (*Access denied*) in the build of the tests (PiBot board, newer than 20260622). **Seen on hardware:** `error:78` to a `$J=` (2026-12-02); to `$I`, `$13`, `$G` and the homing queries at pendant startup (2026-12-03); to `$I` again (2026-12-04, followed by `0x87` → `|MPG:0`). Every time on the pendant serial, the pendant's MPG mode setting being off (it never sent `0x8B`). A code analysis said `$…` lines were executed on the MPG stream without control: **wrong for this build, refuted on hardware**. Only realtime commands work without control. Build 20260622 dropped the lines silently (no answer).

**Why the pendant gets `error:78` and the main stream gets nothing:** by design. The MPG stream is a secondary client that "borrows" control: while it has none, a dedicated handler still listens to it and answers. The main stream (ESP3D, USB sender) is simply disconnected while `MPG:1`: no code reads it, so nothing can answer, not even a refusal.

**Network streams of grblHAL itself** (telnet, WebSocket, native Bluetooth; not the ESP3D UART): `stream_connect()` turns MPG mode **off** when such a stream connects, and turns it back on when that stream disconnects, if MPG had control before. Their input is also dropped while `MPG:1` (`hal.stream.type == StreamType_MPG`). This only concerns a WebUI served by grblHAL, not ESP3D.

## 4. What the main stream (ESP3D) gets while `MPG:1`

- **All input is lost, not queued.** On an ESP32 UART, `disable_rx(true)` turns off the RX interrupt: bytes no longer reach grblHAL's buffer. At `MPG:0`, `disable_rx(false)` flushes the hardware FIFO and the software buffer (`rxbuffer.tail = rxbuffer.head`). Nothing is replayed.
- **Realtime commands are lost too:** `?`, `!`, `~`, Ctrl-X, `0x80`–`0xA4` (feed hold, reset, overrides, jog cancel). They go through the RX interrupt, which is off. **Safety: ESP3D and its clients cannot feed hold or reset the machine while `MPG:1`.** The pendant (or a hardware E-stop) must do it.
- On Bluetooth (grblHAL native BT stream), `disable_rx` only sets DSR to false; the parser no longer reads that stream, so the data is not processed either.
- **Output:** status reports and messages are written with `write_all` and still reach the main stream: auto-reports, the complete report forced on entering (`|MPG:1`), and the reports asked by the pendant (`?`, `0x87`). Answers to the main stream's own `?` do not exist (the `?` itself is lost).
- **Seen on hardware (ESP3D-X tests, 2026-12-03, 5.88 Ultra board):** while the pendant held control, **no answer at all** (no `ok`, no `error:`) on the main serial (USB sender) and on the WebUI through ESP3D. Neither had ever sent an MPG command (no `0x8B`, no `0x87`): a program with no MPG support gets the same silence.

> **Open question 1 answered (`|MPG:1` on the main stream):** yes, the main stream sees it. Status reports are written with `hal.stream.write_all` (`protocol.c`), which writes to every open connection (main stream and MPG stream included) and is not redirected on entering MPG mode. The complete report forced on entering carries `|MPG:1` to ESP3D and the WebUI. (An earlier ESP3D-X version of this paragraph said the opposite; it was wrong.)
>
> **Limit:** `|MPG:` is only sent on a change and in complete reports. A client that connects while `MPG:1` misses the change, and its own `0x87` is lost: it sees reports without `|MPG:` and gets no answer to its lines. A pendant can close this gap by sending `0x87` periodically while it holds control (ESP3D-X does it every 5 s, section 6): the complete report reaches every client.
>
> The answer to a line is also a port probe: `ok` = this stream may command; no answer = main stream while another stream has control (or no controller); `error:78` = MPG stream while `MPG:0`.

## 5. Detecting the mode

- Status report field `|MPG:0` / `|MPG:1` (`report.c`). It is sent **when the mode changes** (flag `Report_MPGMode`) and in a **complete report**, not in every report.
- **Status reports are broadcast** to every connection (`write_all`): a report asked by one stream, an auto-report, or a forced report reaches all of them.
- `0x87` (complete real-time report) asks for it. From the main stream it only works while `MPG:0`, since in `MPG:1` its `0x87` is lost. From the pendant it always works, and the answer reaches everyone.
- A client that connects while `MPG:1` gets no answer to its queries, and no `|MPG:` until the next complete report. With an ESP3D-X pendant, that report comes within 5 s (section 6). Otherwise, **no answer to a `?` or `0x87` is itself a sign of `MPG:1`** (or of a disconnected controller).

## 6. Behaviour per project

### WebUI (ESP3D-WEBUI 3.X, grblHAL target)

- Sends `0x87` at connection, before the other startup queries, to get the MPG state at once (lost if a pendant already has control).
- With an ESP3D-X pendant holding control, `|MPG:1` still arrives within 5 s of the connection: the pendant's periodic `0x87` answer is broadcast (section 4). A blocking query started meanwhile is failed when it arrives.
- Parses `|MPG:x` (`filters.js`), keeps `mpgMode` in the target context.
- Shows an `MPG` badge in the status panel (tooltip "MPG pendant has control") and a toast on each change (`MPG:1` warning, `MPG:0` success; no toast for an initial `MPG:0`).
- While `MPG:1`, every sent command except `[ESP...]` gets an error toast "Ignored, the MPG pendant has control". The command is **still sent** (not blocked), in case the state shown is wrong.
- Back to `MPG:0` (after `MPG:1`): reads `$13` (report units, the startup query may have been lost) and `$G` (the pendant may have changed units, coordinate system, tool) again. Tool change panel: `$341` (tool change mode) is read again too if it was lost.
- Blocking queries (machine settings `$$`, file lists and file commands) fail at once while `MPG:1`, with an error, and are not sent. A query already running when `MPG:1` arrives is failed at once too, instead of waiting for the 30 s timeout.
- **Limit:** if the WebUI connects while a pendant that sends no periodic `0x87` (or an unplugged pendant) holds control, the WebUI does not know the mode: its commands get no answer and its blocking queries end in the 30 s timeout.
- No "take control" button: `0x8B` from ESP3D is never read (section 3). A user can make a macro with `#MPG-ENABLE-TOGGLE#`, for setups where it could work.

### ESP3D

- Forwards realtime commands `0x80`–`0xA4` from every client, unchanged; it does not filter `0x8B`. The HTTP `0xC2` fix (versions after 3.1.3) sends them as one byte.
**ESP3D is not a pendant, but a pendant can block it.** Any grblHAL built with `MPG_ENABLE 2` and a pendant on the MPG stream can take control at any time, without ESP3D sending or seeing anything. ESP3D needs no MPG support to be concerned. **To check by ESP3D** (ESP3D decides what to handle):

- **Polling:** ESP3D sends no `?` itself. Its clients (WebUI, senders) do, and get no answer while `MPG:1`: the controller looks disconnected.
- **SD streaming (`[ESP700]` / `[ESP701]`) and any line waiting for `ok`:** a stream started or running while `MPG:1` gets no `ok`. `GcodeHost` stops it after 16 s (`ESP_HOST_TIMEOUT`) with `error: stream failed`. `GcodeHost` sends the file lines as they are (it only removes `;` comments), so the `%` lines of a CAM file reach grblHAL, with the effects of section 3 (open `%` program). A stream already running is not fully protected: entering MPG is refused while the machine is not Idle, and the "file running" check (`gc_state.file_run`) is only set for a stream from ESP3D by a `%` line. Without a starting `%`, if the machine is Idle between two lines (empty planner, lines without motion, slow link), a pendant can take control and the stream stops, waiting for an `ok`. A stream between two `%` lines is protected (to confirm on hardware).
- **Lines and realtime commands of its clients are lost**, stop and reset included (section 4). Nothing is replayed at `MPG:0`.
- **Signs available to ESP3D:** `|MPG:1` in the report forced when a pendant takes control, and in the complete reports a pendant may send (ESP3D-X: every 5 s); `|MPG:0` when control comes back; `|MPG:` in the answer to its own `0x87` while it has control; otherwise only silence (section 4). (Corrected by ESP3D-X 2026-12-04: reports are broadcast, see section 4.)
- **Decision (2026-12-04): nothing is handled for now.** The proposals below were studied and are **not implemented**. ESP3D does not know yet whether these cases happen with its users, and the `%` handling needs state tracking and real-machine tests that neither ESP3D nor ESP3D-X has planned (section 7, point 8). To be reconsidered when a user reports the case.
  - Send `0x87` at connection and after a silence ends, to learn whether the build has an MPG stream; after an `|MPG:` field was seen, tell the clients "a pendant may have control" rather than "controller disconnected".
  - Do not start `[ESP701]` while the controller does not answer.
  - `%` handling around a stream. Sending a `%` before and after a stream does **not** work as is, because `%` toggles (section 3): a file with its own `%` lines or an `M30` would end with the program open. It would need tracking the state of the lines sent (`%` toggles, `M2` / `M30` clear), adding a `%` at the start only if the file has none, and sending a closing `%` only if the state is still open, at every end of the stream (normal, error, abort, timeout). It assumes no other client sends `%` meanwhile, and nothing can close the program if the link to grblHAL is lost.

### ESP3D-X (pendant)

Code: `main/target/cnc/grblhal/esp3d_gcode_handler_service.cpp` (ESP3D-X). The grblHAL SmartPendant (`SmartPendant/Application/GrblComm.cpp`) was the model; ESP3D-X adds the automatic release and take. Full flow: ESP3D-X `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.

Setting **MPG mode** (pendant settings, `esp3d_mpg_enabled`, off by default) turns the token handling on. States: UNKNOWN (connecting, `T`), PASSIVE (read-only, `R`), ACTIVE (control, `C`).

- **Boot and connection:** `0x87`, then the `|MPG:` field of the complete report decides. `|MPG:` present → PASSIVE, then `0x8B` every 300 ms until `|MPG:1` (never counted, never given up). No field → no MPG support, the pendant is the only sender (ACTIVE, never sends `0x8B`). The firmware queries (`$I`, `$13`, `$G`, homing queries, `$10`) are sent only once it has control. A grblHAL reset (welcome line) replays the whole sequence.
- **Takes control:**
  - at boot and after a reset, automatically;
  - **on user input** (2026-12-04), after it gave control back: any touch, button, encoder, switch or potentiometer action on the pendant, including the touch that wakes the screen, sends `0x8B`. Why: the WebUI and the pendant are **one user on one machine**; using the pendant means taking control, e.g. to go on with what the WebUI started. Wake-up and take are one gesture, and the next command passes. A connection status change is not a user input (it would re-take control as soon as it is given back). While the pendant holds control, user input restarts the idle release delay.
  - **on demand**, fallback: a normal command (jog, home, G-code, `$` command) sent while control is not held (yet) sends `0x8B` and is **discarded**, never queued. No error beep or popup for that discard.
  - manually: button on the connection status screen.
- **Gives control back:**
  - **automatically after 30 s without a normal command** (setting `esp3d_mpg_idle_release`, seconds, `0` = never), only while the machine is `Idle` or `Alarm`. It then does not retry `0x8B` until the user acts on the pendant (user input above).
  - manually: button, only while `Idle` or `Alarm` (greyed out otherwise);
  - on a voluntary disconnection (connection status screen): `0x8B` written straight to the UART before the link closes;
  - when the MPG mode setting is turned off: at once if `Idle` / `Alarm`, otherwise as soon as the machine gets there.
- **Never gives control back during a move, a job, a homing or a hold**, although grblHAL would accept it (section 3): the pendant's remaining lines would be lost.
- **Realtime commands** (`?`, `!`, `~`, Ctrl-X, `0x85`, overrides, `0x87`) are never blocked and never take control: grblHAL accepts them from the MPG stream in both modes.
- **Shows:** connection status `C` (control) or `R` (read-only icon, text **"Read-only, stop OK"**: stop, feed hold, jog cancel and reset work without control); jog and commands locked while `R`; live DRO in both. Example: homing started from the WebUI, the user touches the pendant: the switch is refused while homing, the pendant shows `R` and its stop works; it gets control when the homing ends.
- **MPG status notification (mitigation, 2026-12-04):** while it holds control (last `|MPG:` seen = `1`, MPG mode on, serial link), the pendant sends `0x87` **every 5 s** (`GRBLHAL_MPG_NOTIFY_INTERVAL_MS`), except during a homing cycle. grblHAL broadcasts the complete report to every connection (section 5), so every main stream client (ESP3D, WebUI, USB sender) gets `|MPG:1` within 5 s, even one that connected after the switch and whose own `0x87` was lost. When these reports stop (pendant unplugged with control, section 6 *Disconnection*), a client knows its `|MPG:1` is no longer confirmed. Cost: one complete report every 5 s. Not tested on hardware yet.
- **`$` commands without control:** refused by grblHAL (`error:78`, confirmed on hardware 2026-12-04, section 3). The pendant blocks them in read-only state, which only saves the round trip. Its firmware queries (`$I`, `$13`, `$G`, homing) are sent once it has control.
- **Refused switch** (machine busy, e.g. a job sent by ESP3D, or an open `%` program): grblHAL answers with a complete report `|MPG:0`; the pendant stays read-only and keeps sending `0x8B` every 300 ms, so it **gets control as soon as the machine is Idle (or Alarm) and no `%` program is open** (unless it gave control back itself and the user did not act).
  - **Open `%` program: known, not handled for now** (section 3, section 7 point 8). The pendant cannot see `file_run`: the refusal looks the same (`|MPG:0`) as a busy machine. It then stays read-only, with the machine Idle, until a `%`, `M2` / `M30` or a reset. `%` is a toggle, not a token: using it would need to know its current state first, and neither ESP3D-X nor ESP3D tracks it. The case is rare for now and will be handled if it shows up. Way out for the user: Ctrl-X from the pendant (accepted while `MPG:0`), which also stops whatever ESP3D was doing, or a `%` line sent from the main stream.
- **Disconnection:** a pendant unplugged or powered off **cannot give control back**. grblHAL stays `MPG:1`: ESP3D gets no input at all, **realtime commands included**, until the pendant comes back (it resyncs with `0x87` and takes control again) or grblHAL is reset by hardware. The idle release (30 s) limits this window to an active session.
- **Pendant MPG mode setting off on the MPG port:** the pendant never sends `0x8B`, so grblHAL refuses its lines (`error:78`). On `error:78` the pendant sends `0x87`; `|MPG:0` confirms an MPG port: status `R` and an alert "Enable MPG mode in the pendant settings", with a button that turns it on (applied without restart).

**Why these decisions** (grblHAL behaviour → pendant rule):

| grblHAL behaviour | Pendant rule |
|---|---|
| Main stream input lost while `MPG:1`, realtime commands included | Give control back when idle (30 s), on disconnection, on MPG mode off: holding it locks every ESP3D client out, without stop |
| Lines lost, never replayed | Discard, never queue: a queued line could move the machine long after the user's action |
| One user moves between the WebUI and the pendant | Take control on any user input on the pendant (wake-up included), not on the first command |
| Entering refused when busy or while a `%` program is open | Automatic retry every 300 ms until accepted; give-back button only in `Idle` / `Alarm`; open `%` program not detected (not handled for now) |
| Leaving accepted when busy, remaining lines lost | Never give control back during a move, job, homing or hold |
| Realtime commands from the MPG stream accepted in both modes | Stop, feed hold, reset never gated by the token |
| Status reports broadcast to every connection, but `\|MPG:` only on a change or in a complete report | `0x87` every 5 s while holding control: every client learns `\|MPG:1`, including one connected after the switch |
| No report during homing unless `$10` bit 12 | Pendant sets bit 12 at startup; homing timeout setting as fallback |

## 7. Limitations and good practice

1. While `MPG:1`, only the pendant can stop the machine (plus hardware E-stop). Users must know it.
2. Lines sent by ESP3D clients while `MPG:1` are lost silently by grblHAL. Clients should check the mode before sending, and warn (WebUI toast).
3. No ESP3D client can switch MPG mode; only the pendant (or the handshake pin with `MPG_ENABLE 1`).
4. Switching to MPG is refused while the machine is not Idle (Alarm and E-stop allowed) or a `%` program is open (section 3; not detected by the pendant, see point 8). A job streamed by ESP3D without `%` lines can be cut by a switch when the machine is Idle between two lines.
5. After `MPG:0`, a client should resend the queries it lost (WebUI: `$341`). A blocking query sent during `MPG:1` can only end in a timeout, so a client should not send it (WebUI: fails at once).
6. A pendant that holds control must give it back when it is not used, and before it disconnects (ESP3D-X: 30 s idle release, voluntary disconnection). A pendant unplugged while `MPG:1` leaves ESP3D without input until it comes back or grblHAL is reset.
7. A pendant should never give control back while the machine moves: grblHAL accepts it, and the pendant's remaining lines are lost.
8. **Known, not handled (2026-12-04):** an open `%` program keeps the pendant out of control, even with the machine Idle (section 3). It happens with a job cut after a starting `%`, or with a file `% … M30 %` streamed over a serial port, by ESP3D or by any sender. Neither ESP3D nor ESP3D-X tracks the `%` state for now: it needs state tracking and real-machine tests, and it is not known yet whether users meet the case. Way out for the user: a reset (Ctrl-X, also accepted from the pendant while `MPG:0`), or a `%` line sent by a client of the main stream.
9. A pendant that holds control should send `0x87` periodically (ESP3D-X: every 5 s), so that the main stream clients, which cannot ask, see `|MPG:1`. A client should treat `|MPG:1` as "the pendant has control" and stop sending lines (WebUI: badge and toast).

## 8. Open questions

1. ~~(WebUI) Conditions of the `|MPG:1` seen by the WebUI~~ Answered 2026-12-04: status reports are broadcast to every connection, the WebUI was right (section 4).
2. ~~(ESP3D-X) grblHAL build of the test controller~~ Answered 2026-12-04: same build for the ESP3D-X and WebUI tests, PiBot board, newer than 20260622 (`error:78` to every line on the MPG stream without control, `$…` included; only realtime commands pass).
3. ~~(ESP3D) How ESP3D handles a pendant taking control~~ Answered 2026-12-04: nothing handled for now, proposals kept (section 6, ESP3D; section 7, point 8).
