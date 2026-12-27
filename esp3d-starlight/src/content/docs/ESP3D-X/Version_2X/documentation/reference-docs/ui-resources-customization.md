---
title: "Customizing the screen icons and fonts"
---

This guide explains how to change the logo, icons, or fonts shown on the CNC pendant's screen — **without reinstalling the firmware** — using just an SD card.

> ⚠️ This SD-card method requires a pendant with an SD card slot. Models without one (e.g. **DLC32 MAX LCD**) don't support this end-user workflow — customizing icons/fonts on those requires reflashing the `ui_resources` partition from a PC, see `docs/guides/ui_resources_guide.md`.

---

## What do I need?

- The **customization kit** shipped with your firmware: a `ui_resources_kit/` folder containing a `ui_resources_manifest_*_{transport}_{fw}.json` file, Python scripts, and a `defaults/` folder. A kit only works for **one firmware variant and one firmware version** (both written in the kit's `README.md`): the pendant refuses a file built from another kit. After a firmware update, use the kit shipped with the new firmware.
- [Python 3](https://www.python.org/downloads/) installed on your computer.
- The required Python packages, listed in `requirements.txt` inside the kit:
  ```bash
  pip install -r requirements.txt
  ```
- Your custom images in PNG format (and, if needed, custom fonts — see [Customizing a font](#customizing-a-font-advanced), more advanced).
- An SD card compatible with your pendant.

You don't need any other tool, and you don't need to clone the firmware source code: the kit contains everything required.

---

## Step 1 — Prepare your custom images

Open the `ui_resources_kit/defaults/` folder: it contains every image and font used by your firmware, under their exact filename (for example `logo.png`, `ok_b.png`, ...).

To customize an image:

1. Create a new folder, for example `my_images/`.
2. Copy your custom image into it, giving it **exactly the same name** as the original image you want to replace (e.g. `logo.png`).
3. Your image must have **exactly the same dimensions** (width × height) as the original. You can check these dimensions by opening the original image in `defaults/` with any image viewer.

You can customize a single image (for example just the logo) or several — you don't need to replace everything. Anything you don't provide stays unchanged (default value).

---

## Step 2 — Generate the update file

Open a terminal in the `ui_resources_kit/` folder and run (replacing `XXXXX` with the exact manifest filename present in the folder — there is only one):

```bash
python build_ui_resources_from_manifest.py --manifest ui_resources_manifest_XXXXX.json --defaults defaults/ --overrides my_images/ --out ui_resources.bin
```

The script automatically checks that every image you provided matches what's expected (dimensions, format). If something doesn't match, it tells you clearly and **generates nothing** — no risk of producing a file that would display garbage on screen.

On success, you get a `ui_resources.bin` file in the folder.

> 💡 To check everything is correct without generating anything, add `--dry-run` to the command.
> 💡 To revert to the original images, run the command again without `--overrides`.

---

## Step 3 — Deploy to the SD card

1. Copy the `ui_resources.bin` file generated in the previous step.
2. Paste it at the **root** (not in a subfolder) of your SD card.
3. The filename must stay exactly `ui_resources.bin`.

---

## Step 4 — Apply the update

1. Turn off the pendant.
2. Insert the SD card.
3. Turn on the pendant.

At startup, the screen shows "Resources Update" with a progress bar. The update is applied automatically, then the device reboots — your new images/fonts are now active.

The file on the SD card is then automatically renamed to:
- `ui_resources.ok` if everything went well,
- `ui_resources.bad` if there was a problem (you can then try again by renaming the original file, or by generating a new `ui_resources.bin`).

This renaming prevents the update from running again on every boot.

---

## Customizing a font (advanced)

Fonts are customized the same way as images — place your custom font file (same name) in your custom files folder.

The firmware uses three font files, one per text size used in the UI:

| Size role | File to replace | Used for |
|---|---|---|
| Small | `orbitron_10.c` | Small text |
| Medium | `orbitron_14.c` | Menu text |
| Large | `orbitron_22.c` | Status text (positions). Digits, a few letters and `°` only: a custom large font must keep at least `-`, `.`, `0`-`9` and `°` (U+00B0) |

You can customize one, two, or all three — anything you don't provide stays unchanged. Your custom font does **not** need to be the same byte size as the original: each font has a generous reserved slot in the partition (~46 KB each, versus ~5–11 KB for the stock fonts), so a different typeface, size, or character range fits comfortably.

To generate a compatible font file, you need the [lv_font_conv](https://github.com/lvgl/lv_font_conv) tool (requires Node.js). This is a more technical step, intended for users comfortable with the command line — refer to the options already used (shown as a comment at the top of each `.c` file in the `defaults/` folder) to reproduce the same settings (size, color format).

**Alternative, no Node.js required:** this kit also bundles `ttf_to_fnt.py`, a pure-Python converter that goes from a `.ttf`/`.woff` font file to a `.fnt` font blob — no `lv_font_conv`/Node.js install needed. Install its dependencies once (`pip install -r requirements_font_tools.txt`), then run it with `--size`/`--bpp`/`--range` options of your choice (the ones used for the stock fonts are shown in the existing `.c` file's comment), e.g.:

```bash
python ttf_to_fnt.py --font MyFont-Bold.ttf --size 14 --bpp 4 \
    --range "32-126,176,192-253" --out orbitron_14.fnt
```

Name the output after the `.c` file it replaces (e.g. `orbitron_14.fnt` for the medium font) and drop it in your custom files folder: the rebuild step ("Step 2") picks it up exactly like a `.c` replacement. To deploy it as a **single-font patch** instead of a full rebuild, wrap it first with `generate_single_resource.py font --name medium_font --font orbitron_14.fnt --manifest ...` (the raw `ttf_to_fnt.py` output alone is not a deployable patch — it lacks the patch header), then continue at ["Updating a single icon or font" step 2](#2-deploy-to-the-sd-card) below.

Also bundled: `font_c_to_fnt.py`/`image_c_to_bin.py`, which convert an existing `.c` file (font or image) straight to `.fnt`/`.bin` — useful to double-check a conversion, or if you only have the `.c` source and not the original `.ttf`/`.png`.

---

## Language packs

The pendant's screens are shown in **English by default** — this is always available, built into the firmware, and can't be removed. Up to 3 additional languages can be installed at the same time (French, Spanish, and Italian ship by default), via the same kind of SD-card update as the icons/fonts/theme colors above.

See **[`language_packs.md`](language-packs.md)** for the full guide: switching language on the device, installing/replacing a language pack from the SD card, writing your own translation (character-set restrictions, placeholders), and troubleshooting.

## Customizing theme colors

The pendant has 4 themes ("Theme 1" to "Theme 4"), and **each of them is customizable** — the color palettes are stored alongside the images and fonts.

**Easiest way — no PC tools needed:** create a plain text file named `esp3dtheme.ini`, copy it to the **root of the SD card**, insert the card and power on. The firmware applies the colors and reboots (the file is renamed `esp3dtheme.ok`, or `.bad` on error).

The file contains one section per theme you want to change, and only the colors you want to change — everything you don't mention keeps its current value:

```ini
[theme2]
accent_active = 0x00FF88
text_primary  = 0xDDDDDD

[theme4]
bg_main = 0x101020
```

The full list of the 26 color names, with the default value of every theme, is in `defaults/themes_default.ini` in this kit — copy a section from there as a starting point. Ready-made presets of the 4 original palettes also exist (`theme-1.ini` … `theme-4.ini` in the firmware repository, `docs/ui_resources/`), e.g. to restore a theme's default colors.

**Via the kit:** drop your `esp3dtheme.ini` in your custom files folder — the rebuild step ("Step 2") bakes the colors into `ui_resources.bin` together with your custom images/fonts.

> Tip: `text_on_*` (text drawn on a colored button, e.g. `text_on_select`) is a plain color like any other — set it explicitly for good contrast against the matching `accent_*` background.

> Advanced: colors accept an optional opacity as a **last extra byte** (`0xRRGGBBAA`, e.g. `0x00FF004C` = green at 30%). A plain `0xRRGGBB` value means fully opaque. The opacity applies wherever the color is drawn (halos, veils, fills, borders, text).

---

## Customizing sounds

On pendants with a buzzer, every sound (key press, encoder clicks, error, lock, startup melody, ...) can be changed or muted individually. The global sound on/off setting on the device still applies on top.

**Easiest way — no PC tools needed:** create a plain text file named `esp3dsound.ini`, copy it to the **root of the SD card**, insert the card and power on. The firmware applies the sounds and reboots (the file is renamed `esp3dsound.ok`, or `esp3dsound.bad` on error — in that case nothing is changed).

The file contains one section per sound you want to change — every sound you don't mention keeps its current value:

```ini
# Triple beep on error
[error]
notes = 200:100, 0:50, 200:100, 0:50, 200:100

# Silent encoder in one direction
[forward]
notes = off

# New startup melody
[startup]
notes = C5:100, E5:100, G5:100, C6:300
```

How to write `notes`:

- A list of `frequency:duration` pairs separated by commas; the duration is in milliseconds.
- The frequency is in Hz (100 to 5000), or a note name from `C3` to `B8`, with `#` for sharps (`C#5`). `0` is a silence.
- `notes = off` mutes that sound.
- A line holds at most 127 characters. For a long melody, add more `notes =` lines in the same section: they are appended to the first one.
- Comments go on their own line only (`#` is also the sharp sign).

The sounds and their limits (anything longer is cut by the firmware):

| Section | When it plays | Max |
|---|---|---|
| `forward`, `backward` | Encoder step, each direction | 1 note, 40 ms |
| `selection` | Button press / validation | 2 notes, 150 ms |
| `back` | Leaving a screen | 2 notes, 150 ms |
| `active_item` | Value chosen in a list | 2 notes, 150 ms |
| `response_no` | "No" / cancel in a dialog | 2 notes, 150 ms |
| `error` | Error (command refused, alarm, failure) | 5 notes, 800 ms |
| `lock`, `unlock` | Lock engaged or action blocked / lock released | 5 notes, 800 ms |
| `wakeup` | Screen wake-up | 5 notes, 1 s |
| `success` | Update finished | 5 notes, 1 s |
| `startup` | Power-on melody | 16 notes, 3 s |

The default value of every sound is in `defaults/sounds_default.ini` in this kit — copy a section from there as a starting point, or to restore a sound. To try a frequency before writing it down, send `[ESP250]F=<Hz> D=<ms>` to the pendant (one note at a time).

**Via the kit:** drop your `esp3dsound.ini` in your custom files folder — the rebuild step bakes the sounds into `ui_resources.bin` together with your custom images/fonts/colors.

---

## Customizable images reference

The table below lists every image you can replace, its pixel size for each screen resolution, and a short note on where it's used. This is not exhaustive — when in doubt, check the relevant screen documentation in `docs/`, or just open the original image in `defaults/` to see its actual dimensions.

> Pixel sizes depend on the **screen resolution** of your pendant model: 320×240 or 480×320. Your `ui_resources_kit/` only contains the `defaults/` for your own resolution — use the matching column below.

| Image | 320×240 | 480×320 | Description |
|---|---|---|---|
| `logo.png` | 220×220 | 293×293 | Splash/logo screen |
| `read_only_s.png` | 24×24 | 32×32 | Read-only mode indicator (grblHAL) — white + transparent only: the firmware recolors it (orange) in the status bar and on the Information screen |
| `take_token_b.png` | 24×24 | 32×32 | Connection screen: take the MPG control back (grblHAL, serial + MPG mode) |
| `give_token_b.png` | 24×24 | 32×32 | Connection screen: give the MPG control to other senders (grblHAL, serial + MPG mode) |
| `M3_b.png` | 40×20 | 53×27 | Spindle CW (M3) button |
| `M4_b.png` | 40×20 | 53×27 | Spindle CCW (M4) button |
| `M5_b.png` | 40×20 | 53×27 | Spindle off (M5) button |
| `M7_b.png` | 40×20 | 53×27 | Coolant mist (M7) button |
| `M8_b.png` | 40×20 | 53×27 | Coolant flood (M8) button |
| `M9_b.png` | 40×20 | 53×27 | Coolant off (M9) button |
| `alarm_s.png` | 24×24 | 32×32 | Status screen: alarm state |
| `home_s.png` | 24×24 | 32×32 | Status screen: homing state |
| `jog_s.png` | 24×24 | 32×32 | Status screen: jogging state |
| `macros_m.png` | 24×24 | 32×32 | Main menu: Macros |
| `remove_macro_b.png` | 24×24 | 32×32 | Files/Macros screen: delete macro |
| `changetool_m.png` | 24×24 | 32×32 | Main menu: Change tool |
| `change_b.png` | 24×24 | 32×32 | Status/Change tool screen: trigger tool change |
| `check_s.png` | 24×24 | 32×32 | Status screen: check mode state |
| `door_s.png` | 24×24 | 32×32 | Status screen: door open state |
| `hold_s.png` | 24×24 | 32×32 | Status screen: feed hold state |
| `idle_s.png` | 24×24 | 32×32 | Status screen: idle state |
| `run_s.png` | 24×24 | 32×32 | Status screen: running state |
| `sleep_s.png` | 24×24 | 32×32 | Status screen: sleep state |
| `tools_s.png` | 24×24 | 32×32 | Status screen: tool change state |
| `alarm_off_b.png` | 24×24 | 32×32 | Status screen: clear alarm button |
| `stop_jog_b.png` | 24×24 | 32×32 | Status screen: stop jog button |
| `hold_feed_b.png` | 24×24 | 32×32 | Status screen: feed hold button |
| `soft_reset_b.png` | 24×24 | 32×32 | Firmware status screen: soft reset button |
| `status_query_b.png` | 24×24 | 32×32 | Firmware status screen: status query (`?`) button — read-only, does not act on the machine |
| `home_b.png` | 24×24 | 32×32 | Jog screen: home single axis |
| `home_all_b.png` | 24×24 | 32×32 | Jog screen: home all axes |
| `zero_b.png` | 24×24 | 32×32 | Jog/Probe screen: zero axis |
| `error_s.png` | 24×24 | 32×32 | Status screen: error state |
| `status_s.png` | 24×24 | 32×32 | Generic status indicator |
| `settings_m.png` | 24×24 | 32×32 | Main menu: Settings |
| `files_m.png` | 24×24 | 32×32 | Main menu: Files |
| `jog_m.png` | 24×24 | 32×32 | Main menu: Jog |
| `probe_m.png` | 24×24 | 32×32 | Main menu: Probe |
| `refresh_b.png` | 24×24 | 32×32 | Refresh / resend init commands button |
| `information_m.png` | 24×24 | 32×32 | Main menu: Information |
| `positions_m.png` | 24×24 | 32×32 | Main menu: Positions |
| `back_b.png` | 24×24 | 32×32 | Go back button (multiple screens) |
| `close_b.png` | 24×24 | 32×32 | Close dialog button |
| `lock_b.png` | 24×24 | 32×32 | Lock UI button |
| `lock_s.png` | 24×24 | 32×32 | Lock state indicator |
| `unlock_b.png` | 24×24 | 32×32 | Unlock UI button |
| `ok_b.png` | 24×24 | 32×32 | Confirm/OK button |
| `rotation_m.png` | 24×24 | 32×32 | Settings screen: screen rotation |
| `palette_m.png` | 24×24 | 32×32 | Settings screen: theme/palette |
| `baud_m.png` | 24×24 | 32×32 | Settings screen: baud rate |
| `lock_disabled_m.png` | 24×24 | 32×32 | Settings screen: lock UI setting |
| `scan_m.png` | 24×24 | 32×32 | Settings screen: Bluetooth scan |
| `edit_b.png` | 24×24 | 32×32 | Edit/modify button (multiple screens) |
| `disconnect_serial_m.png` | 24×24 | 32×32 | Connection screen: disconnect serial |
| `serial_m.png` | 24×24 | 32×32 | Connection screen: serial transport |
| `disconnect_ext_module_m.png` | 24×24 | 32×32 | Connection screen: disconnect external module |
| `ext_module_m.png` | 24×24 | 32×32 | Connection screen: external module |
| `language_m.png` | 24×24 | 32×32 | Settings screen: language |
| `go_up.png` | 18×18 | 24×24 | Jog screen: move up |
| `go_down.png` | 18×18 | 24×24 | Jog screen: move down |
| `go_right.png` | 24×24 | 32×32 | Jog screen: move right |
| `go_left.png` | 24×24 | 32×32 | Jog screen: move left |
| `go_right_cont.png` | 24×24 | 32×32 | Jog screen: continuous move right |
| `go_left_cont.png` | 24×24 | 32×32 | Jog screen: continuous move left |
| `reset_b.png` | 24×24 | 32×32 | Settings screen: reset settings |
| `factory_b.png` | 24×24 | 32×32 | Settings screen: reboot to the Factory app |
| `generic_img.png` | 24×24 | 32×32 | Placeholder image (also sets the standard icon size) |
| `play_b.png` | 24×24 | 32×32 | Status screen: resume/cycle start |
| `pause_b.png` | 24×24 | 32×32 | Status screen: feed hold/pause |
| `stop_b.png` | 24×24 | 32×32 | Status screen: stop |
| `up_down_b.png` | 24×24 | 32×32 | Toggle/switch mode button |
| `connect_telnet_b.png` | 24×24 | 32×32 | Connection screen: connect telnet/server (WiFi) |
| `disconnect_telnet_b.png` | 24×24 | 32×32 | Connection screen: disconnect telnet/server (WiFi) |
| `wifi_s.png` | 24×24 | 32×32 | Connection screen: WiFi connected |
| `no_wifi_s.png` | 24×24 | 32×32 | Connection screen: WiFi disconnected |
| `scan_wifi_b.png` | 24×24 | 32×32 | Settings screen: scan WiFi networks |
| `scan_server_b.png` | 24×24 | 32×32 | Settings screen: scan telnet/server |
| `bluetooth_m.png` | 24×24 | 32×32 | Connection screen: Bluetooth transport |
| `bluetooth_ble_m.png` | 24×24 | 32×32 | Connection screen: Bluetooth BLE transport |
| `connect_bt_b.png` | 24×24 | 32×32 | Connection screen: connect Bluetooth |
| `disconnect_bt_b.png` | 24×24 | 32×32 | Connection screen: disconnect Bluetooth |
| `sound_m.png` | 24×24 | 32×32 | Settings screen: sound/beeper |
| `no_sound_m.png` | 24×24 | 32×32 | Settings screen: sound off |
| `light_m.png` | 24×24 | 32×32 | Settings screen: backlight/LED |
| `arrow_up_b.png` | 24×24 | 32×32 | Firmware status screen: scroll up |
| `arrow_down_b.png` | 24×24 | 32×32 | Firmware status screen: scroll down |
| `snowflake_mini_b.png` | 18×18 | 24×24 | Status screen: spindle/coolant overrides view |
| `bar_progress_mini_b.png` | 18×18 | 24×24 | Status screen: job progress view |
| `code_mini_b.png` | 18×18 | 24×24 | Status screen: G-code/parser view |
| `gauge_high_mini_b.png` | 18×18 | 24×24 | Status screen: rapid override view |
| `sliders_mini_b.png` | 18×18 | 24×24 | Status screen: feed/spindle overrides view |

Some images only exist for a specific firmware/transport combination (e.g. `logo.png` differs between grblHAL and FluidNC builds, the `bluetooth_*`/`connect_bt_b`/`disconnect_bt_b`/`scan_m` images only exist on Bluetooth builds, `wifi_s`/`no_wifi_s`/`scan_wifi_b`/`connect_telnet_b` only on WiFi builds). Your `defaults/` folder only contains the images that actually apply to your firmware build.

---

## Updating a single icon or font (quick individual patch)

If you only need to change **one image** (e.g. just the logo) without rebuilding the entire `ui_resources.bin`, you can use an individual patch instead.

### 1. Generate the patch file

From the `ui_resources_kit/` folder:

```bash
# For an image (e.g. logo.png → logo.bin)
python generate_single_resource.py image \
    --name logo \
    --png my_logo.png \
    --manifest ui_resources_manifest_*.json \
    --out logo.bin

# For a font (e.g. small font → small_font.fnt)
python generate_single_resource.py font \
    --name small_font \
    --c my_font.c \
    --manifest ui_resources_manifest_*.json \
    --out small_font.fnt
```

To see the list of available resource names: `python generate_single_resource.py list --manifest ui_resources_manifest_*.json`

### 2. Deploy to the SD card

Create a folder named `esp3dres` at the **root** of the SD card and copy the file(s) inside:

```
SD card:
└── esp3dres/
    └── logo.bin
```

Multiple files can be placed at once — they are all applied in the same boot cycle.

### 3. Insert the card and power on

The pendant detects the patch files and shows the progress screen, same as for a full resources update. After applying, each file is renamed to `.ok` (success) or `.bad` (failure). The pendant reboots automatically.

> ⚠️ Individual patches have **lower priority** than a full `ui_resources.bin` update: if both are present, the full update runs first (it takes one complete reboot per update type).

---

## Troubleshooting

| Symptom | Likely cause | Solution |
|---|---|---|
| The script refuses to generate the file, "dimension mismatch" message | Your image doesn't have the same dimensions as the original | Resize your image so it matches exactly |
| The script refuses, "bpp mismatch" message | Your custom font doesn't have the right color format | Regenerate the font with the same options as the original |
| After reboot, the file became `ui_resources.bad` | An error occurred while writing (faulty SD card, corrupted file) | Copy the `ui_resources.bin` file to the card again and try again |
| Icons/fonts don't change at all | The `ui_resources.bin` file isn't at the SD card root, or is misnamed | Check the file's location and exact name |
| The file became `ui_resources.bad` and nothing changed on screen | The file was built with a kit for another firmware variant or version | Use the kit shipped with **your** currently installed firmware (variant and version are in the kit's `README.md`) |
