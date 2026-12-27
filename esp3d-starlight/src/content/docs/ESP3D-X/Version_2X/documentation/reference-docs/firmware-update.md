---
title: "Firmware / Config Update (OTA) — ESP3D-X Reference"
---

> **Scope:** `main/modules/update/esp3d_update_service.{h,cpp}` (SD-card-driven update service) and the parallel HTTP upload path in `main/modules/http/handlers/update/`.
> **Not covered here:** the `ui_resources` partition (images/fonts/theme/language) format itself — see [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). This doc only describes how updates of any kind are *detected and executed*, and treats `ui_resources` as one of several update payload types alongside firmware and config.

Guard: `ESP3D_UPDATE_FEATURE`.

---

## Two independent update paths

| Path | Trigger | Where |
|---|---|---|
| **SD-card update** | Marker files present at SD root at **boot** (or re-detected on demand) | `ESP3DUpdateService` (`esp3d_update_service.cpp`) |
| **HTTP upload update** | `POST /updatefw[?partition=<name>]` while the pendant is running | `ESP3DHttpService::upload_to_updatefw_handler` / `updatefw_handler` (`main/modules/http/handlers/update/`) |

They share the same **OTA partition mechanism** (`esp_ota_*` APIs) for firmware, and the same **raw partition erase+write** mechanism for `ui_resources`, but are otherwise separate code paths with separate entry points. The SD path also handles two payload types the HTTP path does not: `config` (INI settings import) and theme/language-pack updates.

---

## SD-card update — `ESP3DUpdateService`

### Marker files (SD root, `esp3d_update_service.h:37-48`)

| Type | File | Renamed on success | Renamed on failure |
|---|---|---|---|
| Firmware | `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| Config | `/esp3dcnf.ini` | `/esp3dcnf.ok` | `/esp3dcnf.bad` |
| UI resources partition | `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| Theme palettes | `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| Language packs | `/ui_*.lng` (any file matching `ui_*.lng` at root) | renamed by the translation service itself, per file | idem |
| Resource patches | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | handled by `esp3d_resources_patch_sd()` | idem |

If a `.ok`/`.bad` file already exists from a previous run, `renameToOk()`/`renameToBad()` (`esp3d_update_service.cpp:170-222`) append a numeric suffix (`esp3dfw.ok1`, `esp3dfw.ok2`, ...) rather than overwrite it.

### `ESP3DUpdateType` priority (`detect()`, `esp3d_update_service.cpp:228-362`)

`detect()` checks in this fixed order and stops at the first match — **only one update type is applied per boot**:

1. `firmware` (`/esp3dfw.bin`, size validated against `maxUpdateSize()` = next OTA partition size)
2. `config` (`/esp3dcnf.ini` exists)
3. `resources` (`/ui_resources.bin`, size validated against the `ui_resources` partition size)
4. `theme_colors` (`/esp3dtheme.ini` exists)
5. `language_packs` (any `/ui_*.lng` at root)
6. `resource_patches` (any `.bin`/`.fnt` under `/esp3dres/`)

Guarded by the `esp3d_check_update_on_sd` setting (`ESP3DState::off` skips detection entirely) and requires `canUpdate()` (a valid next OTA partition must exist).

### Boot integration (`main/core/esp3d_x.cpp:180-284`)

```
begin()
 ├─ flashFs.begin() / sd.begin()
 ├─ if ESP3D_UPDATE_FEATURE and SD mounted:
 │    pendingUpdate = esp3dUpdateService.detect()   // detect only, no execution yet
 ├─ esp3dXValues.initialize()
 ├─ if ESP3D_DISPLAY_FEATURE: esp3dXui.begin()      // spawns UI task; update_screen
 │                                                   // reads getPendingUpdate() and
 │                                                   // shows progress once running
 └─ if pendingUpdate != none:
      (display build)  wait for first UI frame, then
                        esp3dUpdateService.begin(updateScreen::updateCallbackOnScreen,
                                                  detect_type=false, auto_reboot_on_fail=false,
                                                  delay=2000, waitForUpdateUiReady)
      (headless build)  esp3dUpdateService.begin(updateCallbackfn, false, false)
      return false  // boot does not continue past an update
```

On a display build, `begin()` is deliberately delayed until `esp3dXui.waitFirstFrameRendered(3000)` confirms the update screen is actually visible, so a very fast update (e.g. a small `ui_resources` patch) doesn't reboot before the user ever sees progress. `waitForUpdateUiReady` similarly caps the post-completion "hold" delay to whatever time is left after the final state was rendered.

### `begin()` behavior (`esp3d_update_service.cpp:368-423`)

```cpp
bool begin(callback = nullptr, bool detectType = true,
           bool auto_reboot_on_fail = true, uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
```

- If `detectType` is true, re-runs `detect()`; otherwise reuses the type already found.
- Dispatches to `executeFirmwareUpdate()` / `executeConfigUpdate()` / `executeResourcesUpdate()` / `executeResourcePatches()` / `executeThemeColorsUpdate()` / `executeLangPacksUpdate()` based on type.
- **All success paths reboot** (`esp_restart()`), because every payload type requires a fresh boot to take effect (new app image, new NVS values, or a re-mapped `ui_resources` partition via `esp3d_resources_init()`).
- If the update fails and `auto_reboot_on_fail` is true, it reboots anyway (used by the headless/log-only boot path); if false (used by the display path), the failure is returned to the caller and the update screen shows the error with a manual OK button (`update_screen.cpp`).

### Firmware update (`updateFW()`, `esp3d_update_service.cpp:430-591`)

Standard ESP-IDF OTA sequence: `esp_ota_get_next_update_partition()` → `esp_ota_begin(OTA_WITH_SEQUENTIAL_WRITES)` → chunked `fread`/`esp_ota_write()` loop (1024 B heap-allocated chunk buffer, not stack — `CHUNK_BUFFER_SIZE`) → `esp_ota_end()` → `esp_ota_set_boot_partition()`. File size is validated against the partition size *before* `esp_ota_begin()` (rejects 0-byte and oversized files). On any failure the OTA handle is aborted (`esp_ota_abort()`) and the source file renamed to `.bad`.

### UI resources partition update (`updateResources()`, `esp3d_update_service.cpp:688-847`)

Same chunked-copy shape as firmware, but targets the raw `ui_resources` data partition (type `ESP_PARTITION_TYPE_DATA`, subtype `0x42`, label `"ui_resources"`) via `esp_partition_erase_range()` + `esp_partition_write()` instead of the OTA API (no app-image semantics apply to a data partition). Before erasing, it validates a 16-byte file header — magic `"ESP3"` (4 bytes) + `RESOURCES_VARIANT` (12 bytes, board/variant string) — so a corrupt or wrong-board file is rejected **without wiping the existing partition** (`esp3d_update_service.cpp:742-768`).

### Config update (`updateConfig()`, `esp3d_update_service.cpp:614-664`)

Delegates to `ESP3DConfigFile` (`main/modules/config_file/`), an INI-file parser that calls back into `ESP3DUpdateService::processingFileFunction()` (`esp3d_update_service.cpp:1127-1230`) per `[section] key = value` line. That function:
- Skips values equal to `HIDDEN_SETTING_VALUE` (scrambled/protected fields exported by a previous `.ok` dump).
- First tries `processSpecialValue()` (`esp3d_update_service.cpp:964-1121`) for enum-like settings that need string→enum translation (`radio_mode`, `sta_fallback`, `STA_IP_mode`, `TargetFW`, `output`, `NOTIF_TYPE`).
- Otherwise looks up the setting via the X-macro-generated table (`findSettingByIni()`) and writes it typed (`string_t`/`byte_t`/`integer_t`/`ip_t`), coercing common boolean spellings (`yes/on/true/1` vs `no/off/false/0`) for byte settings.
- Unknown `[section] key` pairs are logged and skipped — **not** an error (forward/backward compatible with older or newer INI files).

`ESP3DProtectedKeys[]` (`esp3d_update_service.cpp:70-83`) lists INI keys that `ESP3DConfigFile::revokeFile()` scrambles when producing the `.ok` file — currently `NOTIF_TOKEN1`, `NOTIF_TOKEN2`, `AP_Password`, `STA_Password`, `ADMIN_PASSWORD`, `USER_PASSWORD`, `BT_Pin`, `BLE_Passkey`. This is a nullptr-terminated array (the terminator is excluded from `ESP3DProtectedKeysSize`).

### Theme colors / language packs (`esp3d_update_service.cpp:876-958`)

Both delegate to functions implemented elsewhere (forward-declared to avoid pulling LVGL headers into this file):
- `esp3d_theme_colors_update_from_sd()` — implemented in `main/display/esp3d_ui.cpp`, parses `/esp3dtheme.ini` and writes palettes into the `ui_resources` partition.
- `esp3d_lang_packs_update_from_sd()` — implemented in `main/modules/translations/esp3d_translation_service.cpp`, converts `/ui_*.lng` files into LNG1 blobs written into the `ui_resources` language slots; renames each processed file to `.ok`/`.bad` itself (unlike the other paths, this is per-file, so `renameToOk`/`renameToBad` are not called by `ESP3DUpdateService` for this type).

Both require `ESP3D_SD_CARD_FEATURE && ESP3D_DISPLAY_FEATURE` (no headless variant — they only make sense with a `ui_resources` partition, which only exists on display builds). Full partition/format details: [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## HTTP upload update — `/updatefw`

Separate from the SD path: this is a live upload while the HTTP server is running, registered as a multipart POST handler (`main/modules/http/esp3d_http_service.cpp:559-570`, `_post_updatefw_upload_ctx`, `esp3d_http_service.cpp:130-136`).

### Route and target selection

`POST /updatefw[?partition=<name>]` — the `partition` query parameter is parsed in `esp3d_post_multipart_parser.cpp:108-120` **before** any upload data is processed, and stored via `ESP3DHttpService::setUpdateTargetPartition()` (`esp3d_upload_updatefw.cpp:83-86`). Empty or `"app"` selects the default firmware-OTA path; any other value is looked up as a raw data partition — but the implementation currently **whitelists only `"ui_resources"`** (`esp3d_upload_updatefw.cpp:110-120`); any other name is rejected before the partition lookup even runs.

### Upload state machine (`upload_to_updatefw_handler()`, `esp3d_upload_updatefw.cpp:88-281`)

Driven by `ESP3DUploadState`: `upload_start` → repeated `file_write` → `upload_end` (or `upload_aborted` on error).

- **Firmware path** (`use_raw_partition == false`): `esp_ota_begin()` at start, `esp_ota_write()` per chunk, `esp_ota_end()` + `esp_ota_set_boot_partition()` at end; `esp_ota_abort()` on abort.
- **`ui_resources` path** (`use_raw_partition == true`): `esp_partition_erase_range()` at start (after a whitelist check and a free-space check against `Content-Length`), `esp_partition_write()` per chunk at the running offset, size-match check at end. No `esp_ota_*` API applies to a non-app data partition.
- Both paths validate the declared `Content-Length` against partition size at start and against bytes actually received at end (`ESP3DUploadError::not_enough_space` / `wrong_size`).

### LVGL safety for the `ui_resources` path (display builds only)

Because `ui_resources` is memory-mapped and read live (XIP) by the LVGL task for fonts/images, `upload_to_updatefw_handler()` acquires the LVGL lock (`get_lvgl_lock()`) for the **entire duration** of the raw erase+write, starting at `upload_start` (`lvgl_pause_for_partition_write()`, `esp3d_upload_updatefw.cpp:51-56`) and holding it until the device restarts — on success the `/updatefw` POST response handler restarts immediately (`updatefw_handler()`, `esp3d_updatefw.cpp:27-36`); on failure `upload_aborted` schedules a 1-second-delayed reboot via `esp_timer` so the HTTP error response has time to reach the client (`schedule_restart_after_failed_partition_write()`, `esp3d_upload_updatefw.cpp:62-77`). The lock is intentionally never released mid-flight: LVGL must never render against a partially-written partition, and the only safe recovery is a reboot (where `esp3d_resources_init()` validates the partition and falls back safely if it's still bad).

### Authentication

The handler comments state authentication is "already handled in multipart_parser" (`esp3d_updatefw.cpp:28`, `esp3d_upload_updatefw.cpp:91`) — i.e. gated upstream in `esp3d_post_multipart_parser.cpp`, not re-checked in these two files.

---

## Status/progress reporting

`ESP3DUpdateStatus` (`idle`/`detecting`/`in_progress`/`success`/`failed`) and a `uint8_t percent` + status-message string are pushed through an `ESP3DUpdateProgressCallback` (`std::function<void(uint8_t, const char*)>`) passed into every `execute*()` call:

- Display builds: `updateScreen::updateCallbackOnScreen` (`main/display/screens/update_screen.cpp`) writes progress into `ESP3DValues` observables, which the update screen subscribes to (progress bar + status label; OK button appears on failure for manual reboot).
- Headless builds: `updateCallbackfn` — logs only.

`esp3dUpdateService.getStatus()`, `getErrorMessage()`, `getPendingUpdate()` are polled by `update_screen.cpp` and reported by `[ESP420]`/`[ESP800]` (`esp3dUpdateService.maxUpdateSize()`, `canUpdate()`, `canUpdateResources()`, `maxResourcesUpdateSize()`).

---

## Appendix: Key files

| File | Role |
|---|---|
| `main/modules/update/esp3d_update_service.h/.cpp` | SD-card update detection + execution, all payload types, INI config processing |
| `main/core/esp3d_x.cpp:180-284` | Boot-time detect/execute orchestration, UI-ready synchronization |
| `main/display/screens/update_screen.cpp` | Progress UI, error display, reboot-on-OK |
| `main/modules/http/handlers/update/esp3d_updatefw.cpp` | `/updatefw` POST completion handler (sends response, reboots) |
| `main/modules/http/handlers/update/esp3d_upload_updatefw.cpp` | `/updatefw` multipart upload state machine (OTA or raw partition write), LVGL-lock safety for `ui_resources` |
| `main/modules/http/esp3d_post_multipart_parser.cpp:108-120` | Parses `?partition=` query param before upload begins |
| `main/modules/config_file/` | `ESP3DConfigFile` — generic INI parser used by the config-update path |
| `main/core/commands/esp420.cpp`, `esp800.cpp` | Report update capability/limits (`[ESP420]`, `[ESP800]`) |

## Appendix: Not covered here

- `ui_resources` binary format, byte layout, `esp3d_resources_init()` remap-at-boot logic — [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).
- SD-card update mechanisms for `resource_patches`/`theme_colors`/`language_packs` specifically (parsing formats) — also documented in [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md); this doc only covers how `ESP3DUpdateService` detects and dispatches them.
