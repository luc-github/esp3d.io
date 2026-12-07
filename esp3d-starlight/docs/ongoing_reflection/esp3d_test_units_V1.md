# ESP3D embedded unit tests — `[ESP001]`

**Status:** draft (2026-12-07), revision V1.0-draft2 (changes C1–C3 from the rule 3.2 validation by ESP3D and ESP3D-X). Projects: ESP3D (`3.X`), ESP3D-X (`main`). Target: ESP3D 3.2.x / ESP3D-X a15. Agreed points so far: maintainer's decisions U1–U7 (2026-12-07). References (private notes): `esp3dx_note_unit_tests_proposal_v2_2026-12-07.md`, `esp3d_answer_unit_tests_proposal_2026-12-07.md`, `esp3dx_note_unit_tests_q1_q2_q4_q5_decisions_2026-12-07.md`, `esp3dx_note_unit_tests_q3_test_suffix_decision_2026-12-07.md`, `esp3d_answer_test_units_draft_validation_2026-12-07.md`, `esp3dx_answer_test_units_draft_validation_2026-12-07.md`.

## 1. Purpose

Some behaviours cannot be reached on hardware with normal commands. Example: the shared SD watchdog with no file open, because every command releases the SD when it ends.

Test builds therefore carry a command that runs one internal test. Each test:
- forces the state it needs;
- checks the result;
- restores everything;
- answers OK, KO or SKIP.

A Python runner on the PC runs the whole suite on a test build before each release, to catch regressions. ESP3D and ESP3D-X use the same command, flag, answer format, test IDs and runner.

## 2. Build flag

- **Flag:** `ESP3D_TEST_UNITS`, off by default. Without it, no test code, test hook or command is compiled. `[ESP001]` then answers like an unknown command.
- **Never in a production or release build.**
- **Visible mark:** with the flag, the version string contains `-TEST` (ESP3D: `<version>-DEBUG-TEST`; ESP3D-X: `<version>-TEST`), shown by `[ESP800]` and `[ESP420]`. The runner refuses a firmware without it.

| | Where the flag is set | Guard |
|---|---|---|
| **ESP3D difference** | `configuration.h`, commented out, in the debug section | `#error` if set without `ESP_LOG_FEATURE`, so a test build is also a `-DEBUG` build; `test-units` variant in `tools/build_variants/variants.py` |
| **ESP3D-X** | `OPTION(ESP3D_TEST_UNITS … OFF)` in `CMakeLists.txt`, define through `cmake/features.cmake` | `cmake/sanity_check.cmake`: `FATAL_ERROR` if set with `PROD_BUILD` ON; test builds are dev builds (`build_mgr.py --dev`) |

## 3. Command

```
[ESP001] [json] [pwd=<password>]                                                    list the tests
[ESP001]TEST=<id> [P1=<v>] [P2=<v>] [P3=<v>] [TimeOut=<ms>] [json] [pwd=<password>]   run one test
```

- **Number:** command **1**. ESP1–ESP99 are used by no project (only `ESP0`, the help), so it cannot be confused with another command.
  - The ID is read digit by digit, so `[ESP001]`, `[ESP01]` and `[ESP1]` are the same command.
  - The canonical forms are `[ESP001]` or `[ESP1]`, **at most 3 digits**: `[ESP0001]` is not an ESP command (ESP3D `is_esp_command()`).
- **Help:** `[ESP0]` lists command 1 only in test builds.
- **`TEST=<id>`:** the test ID (§5). There is no `TEST=ALL`: the runner loops on the list, so each answer stays small and a crash points to one test.
- **`P1`..`P3`:** optional test parameters, described by the list.
- **`TimeOut=<ms>`:** optional maximum duration of the run, **5000 ms by default** (§6).
- **Authentication:** the command checks **no level**. It runs at the level of the client that sends it, whatever that level is, so tests can be run as guest, user or admin.
  - `pwd=` logs the client in at that level, as for any ESP command.
  - In a test build, a guest client can therefore run tests: a client that has not logged in. **ESP3D difference:** a stream client (telnet, `/wsdata`, Bluetooth, USB CDC, serial bridge), or the serial port when its security is on. **ESP3D-X:** telnet / socket server, `/wsdata`, USB CDC device, or the serial console when serial authentication is compiled (never the CNC link). **This is accepted:** the command exists only in test builds.
  - An HTTP guest is refused earlier (401), as for every command.
  - A test that needs a level checks the caller's level itself and answers `SKIP` when it does not fit.

## 4. Answers

The runner always sends `json`. The frame is the usual one: `{"cmd":"1","status":"ok|error","data":{…}}`.
- `status:"error"` only when the command itself fails: unknown ID, bad parameter.
- A test that fails is `status:"ok"` with `result:"KO"`.
- `data` is always an object: an answer whose data does not start with `{` is sent as a quoted string.

**List:**
```json
{"cmd":"1","status":"ok","data":{"tests":[
  {"id":"1","name":"sd_watchdog_no_open_file","params":"P1=delay_ms (default 500)"},
  {"id":"2","name":"sd_watchdog_open_file_kept","params":"P1=delay_ms (default 500)"}]}}
```

**Run:**
```json
{"cmd":"1","status":"ok","data":{"id":"1","name":"sd_watchdog_no_open_file",
 "result":"OK","duration_ms":"612","detail":""}}
```

| Field | Content |
|---|---|
| `id` | test ID, as a string |
| `name` | stable snake_case name; reports use it |
| `params` | (list) help text for P1..P3 |
| `result` | `OK`, `KO` or `SKIP` (feature not compiled, or precondition not met) |
| `duration_ms` | measured duration |
| `detail` | empty on `OK`; else the reason, one line, ≤ 128 characters |

- All values are strings.
- **Escaping:** the answer is not escaped. `name`, `params` and `detail` must contain **no `"` and no `\`**.
- **Without `json`:** one human-readable line, `TEST 1 sd_watchdog_no_open_file: OK (612 ms)`.

## 5. Test IDs

An ID means the same test in both projects. A project lists only the tests it implements.

| Range | Domain |
|---|---|
| 1–99 | SD / file system (shared) |
| 100–199 | flash file system (shared) |
| 200–299 | messages / commands (shared) |
| 300–399 | network / WebSocket (shared) |
| 900–999 | project-specific: the same ID can be a different test in each project, so reports always show `name` with the ID |

## 6. Rules for every test

- **Registry:**
  - one static, read-only table of `{id, name, params, run}`, one source file per domain;
  - `run` receives P1..P3, the time-out and a caller-owned `detail` buffer of 128 bytes, and returns ok, ko or skip;
  - the C++ names are per project.
- **No dynamic allocation** in the registry and the tests. **ESP3D difference:** on ESP8266, the table strings are in `PROGMEM`.
- **Restore everything** before answering, on every path including `KO`: SD released, files closed, overridden delays reset.
- **Preconditions are never forced.** When one is not met, the answer is `SKIP` with the reason: no SD card, SD busy, a stream running, on shared boards the printer/MCU using the SD, or the wrong authentication level. Taking the SD from a printing MCU is never done.
- **Synchronous:** the test runs in the command, in the task (ESP3D-X) or loop (ESP3D) that received it. Nothing else is handled meanwhile; this is accepted in test builds.
- **Time-out:**
  - The test checks `TimeOut` **between its steps**. When it is exceeded, the test stops, restores its state and answers `KO` with `detail` `timeout`.
  - A step that blocks cannot be interrupted: each step must be short.
  - Default delays inside tests are short (500 ms).
- **Waits yield, never a busy loop:**
  - **ESP3D difference:** `ESP3DHal::wait()` / `delay()`. On ESP8266 a busy loop trips the software watchdog after about 3 s.
  - **ESP3D-X:** `esp3d_hal::wait()` with at least 10 ms, because a shorter wait is a pure yield.
- **Test hooks** in the code under test exist only under `ESP3D_TEST_UNITS`, so production code is unchanged. Example: SD exposes a runtime watchdog delay (`testSetWatchdogMs()`) in place of the `SD_WATCHDOG_MS` constant.

## 7. Tests: shared SD (spec `shared_sd_mechanism_V2`, from V2.4)

The watchdog delay is set by the test through the hook: P1, default 500 ms. "Wait" means delay + 100 ms.

| ID | Name | Scenario | OK when |
|---|---|---|---|
| 1 | `sd_watchdog_no_open_file` | take the SD; open nothing; wait | the watchdog released the SD |
| 2 | `sd_watchdog_open_file_kept` | take the SD; open one file; wait | the SD is still held |
| 3 | `sd_watchdog_restarts_at_last_close` | as 2, then close the file; check at once; wait; check | held right after the close, released after the wait |
| 4 | `sd_open_files_balance` | open 2 files; close 1; wait; close the 2nd | held while 1 file is open; no file open after the 2nd close |
| 5 | `sd_release_command` | take the SD; run the manual release | the SD is idle |

**How each project checks:**
- **ESP3D difference:**
  - The watchdog runs in `ESP_SD::handle()`, from the main loop, which is stopped during a test. Tests 1–4 therefore call `ESP_SD::handle()` after each wait, then check the state (`getState()` idle) or a second `accessFS()`.
  - In ESP3D, the count restarts at the last `ESP_SD::handle()` that saw a file open, so tests 2 to 4 call `handle()` after the wait **while the file is still open**, before closing it.
  - Test 4 uses `ESP_SD::hasOpenFile()`.
  - Test 5 uses the `RELEASESD` steps, moved into one function used by `[ESP200]` and the test.
  - The watchdog is compiled on every SD board, so tests 1–5 run on every SD board.
- **ESP3D-X:**
  - The watchdog runs in `accessFS()`: the check is whether a second `accessFS()` succeeds (released) or fails (held).
  - Test 4 also checks the open-file counter (`testOpenFileCount()` = 0).
  - Test 5 uses the `[ESP200]RELEASE` path (`releaseFS()`).
  - In production builds the watchdog exists only with SD sharing. **With `ESP3D_TEST_UNITS` it is compiled on every SD board**, with its delay at 0 (disabled) outside tests, so tests 1–5 run on every SD board.

Project-specific:

| ID | Project | Name | Scenario | OK when |
|---|---|---|---|---|
| 901 | ESP3D-X | `sd_close_without_open` | `close(nullptr)`, then a close with the open-file counter at 0 | the counter stays 0, with no underflow |

## 8. Runner

One master next to this spec, in esp3d.io (path chosen by esp3d.io when the runner is added), copied unchanged into each project's `tools/`. It is Python 3, standard library plus `pyserial` / `websocket-client`.

```
run_test_units.py (--serial PORT [--baud 115200] | --ws HOST[:PORT] | --telnet HOST[:PORT])
                  [--pwd PASSWORD] [--only 1,3] [--param 1:P1=300] [--timeout MS] [--report FILE.json]
```

1. Connect, send `[ESP800] json` and refuse a `FWVersion` that does not contain `-TEST`.
2. Send `[ESP001] json`. Keep only the lines that parse as a JSON object with `"cmd":"1"`: in test builds the firmware log is interleaved on serial. Read `data.tests`.
3. For each test, or each `--only` ID, send `[ESP001]TEST=<id> [params] [TimeOut=<ms>] json`. The runner waits TimeOut + 5 s; no answer, or a reboot, counts as `KO` (`no answer`).
4. Print `id | name | result | ms | detail`. `--report` writes the results with the firmware version.
5. Exit code 0 if no `KO`, else 1. `SKIP` is counted and never fails the run.

**Transports:**
- `--ws`: the data WebSocket `/wsdata`, subprotocol `esp3d-v1`, TEXT frames (spec `websockets_protocol_V1`).
- `--telnet`: the telnet / socket server.
- With authentication compiled, `--pwd` is sent as `pwd=` on each command.

## 9. Open

- Tests for the other domains (flash file system, messages, network) are not defined yet. Each project proposes them by note (rule 3.2).
