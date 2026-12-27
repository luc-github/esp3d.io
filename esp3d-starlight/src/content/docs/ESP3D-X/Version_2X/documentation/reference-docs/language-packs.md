---
title: "Language Packs"
---

This guide explains how to switch the pendant's display language, install or replace a language via SD card, and write your own translation.

---

## Available languages

The pendant screens are shown in **English by default** — this is built into the firmware and is always available, even if every other language is removed or corrupted.

Up to **3 additional languages** can be installed at the same time. **French, Spanish, and Italian** ship by default with the firmware.

---

## Switching language on the device

1. Go to **Settings → Language**.
2. The list shows English plus every language currently installed.
3. Select a language and press the **Set/Select** button.

The change applies immediately — no restart needed. If you change your mind, just open the same screen again and pick another language (English is always in the list).

A **Refresh** button on this screen re-reads the installed languages — useful right after installing a new pack from the SD card, without navigating away and back.

---

## Installing or replacing a language via SD card

> ⚠️ This method requires a pendant with an SD card slot.

1. Get a `ui_<code>.lng` file for the language you want — for example `ui_de.lng` for German. This is a plain text file listing the translated menu texts (see [Authoring your own translation](#authoring-your-own-translation) below if you're writing one yourself).
2. Copy it to the **root** of the SD card (not in a subfolder).
3. Insert the card and power on the pendant. The screen shows an update in progress, then the device reboots automatically.
4. After the reboot, the file is renamed:
   - `ui_de.ok` if everything went well,
   - `ui_de.bad` if something was wrong with the file (see [Troubleshooting](#troubleshooting) below).
5. Open **Settings → Language** to select the newly installed language.

**Which slot does it use?** Every `.lng` file targets one of 3 language slots (declared inside the file itself, see `target_slot` below). Installing a new pack into a slot **replaces** whatever language currently lives there — for example, installing a German pack with the same slot as the default French pack replaces French with German. English is never affected; it is not stored in a slot.

**Installing several languages at once:** you can drop up to 3 `.lng` files on the SD card at the same time (one per slot) — they are all applied during the same reboot.

---

## Authoring your own translation

Starting point: the template file `tools/language_packs/template.lng` in the firmware repository. It lists every translatable text (about 170 entries) with its English default, ready to be translated. A fully commented format reference is also available at `docs/ui_resources/ui_lang.lng.example`.

### File structure

```ini
[info]
code=de
name=Deutsch
target_slot=1

[translations]
l_0=Deutsch
l_1=Einstellungen
```

- **`[info]`**
  - `code` — a short language code (e.g. `de`, `pt`, `nl`). This is what you type into the filename (`ui_<code>.lng`) and what gets saved as the active language.
  - `name` — the display name shown in the **Settings → Language** list (e.g. `Deutsch`).
  - `target_slot` — which of the 3 available slots this pack occupies: **1, 2, or 3**. Pick a slot that isn't already used by a language you want to keep (the shipped defaults are French = 1, Spanish = 2, Italian = 3).
- **`[translations]`** — one line per text, `l_<id>=<translated text>`. You don't have to translate every single line: any line you leave out (or delete) simply falls back to the English text on the device — you'll never see a broken or blank label.

### Rules and restrictions

- **Keep `%d`, `%s`, `%c` placeholders exactly as they appear** in the English text, in the same order — the firmware fills them in at runtime with a number, text, or letter (for example a tool number or an error count). If a translated line does not have exactly the same placeholders as the English text, the firmware ignores it and shows the English text instead (so a mistake can never crash the pendant, but that line stays in English).
- **Character set is limited** to what the pendant's on-screen font supports: standard letters, digits and punctuation (ASCII), the degree sign, upside-down `¡` and `¿`, and accented Latin letters used in French/Spanish/German/Italian/Portuguese (à, é, ü, ñ, ç, ...). Characters outside this set — such as `œ`/`æ` ligatures, angle quotes «», curly "smart" quotes, or non-Latin scripts (Cyrillic, Chinese, Arabic, ...) — have no matching symbol on screen and will not display correctly. Stick to plain straight quotes/apostrophes.
- **Escape sequences** `\n` (new line), `\t` (tab), `\r`, and `\\` are supported in translated text, same as in the English source.
- **Keep translations reasonably short.** Buttons and labels have limited space on the pendant's small screen; a much longer translation than the English original may get cut off with `...`.
- **IDs (`l_<id>`) are fixed** — never renumber or reuse them yourself. If you're updating an existing pack after a firmware update, re-download the current `template.lng` to see any newly added ids rather than guessing numbers.

### Checking your work

The three shipped packs — `resources/lang/ui_fr.lng`, `ui_es.lng`, `ui_it.lng` in the firmware repository — are complete, working examples you can open for reference (formatting, escape sequences, line length in practice).

---

## Troubleshooting

| Symptom | Likely cause | Solution |
|---|---|---|
| File becomes `ui_<code>.bad` after reboot | `target_slot` missing, out of range (must be 1-3), or already used incorrectly; `code`/`name` missing; the file has no valid translation lines; or the file is larger than the fixed pack size (8 KB) | Check the `[info]` section is complete and `target_slot` is 1, 2, or 3; remove unnecessary comments/entries if the file is too large |
| New language doesn't appear in **Settings → Language** | The file wasn't renamed to `.ok` (check for `.bad` instead), or the file isn't at the SD card root | Check the rename result; make sure the file sits directly at the card's root, not in a subfolder |
| Some labels are still in English after switching language | The installed pack doesn't include a translation for that particular text (a missing `l_<id>` line) | Expected behavior — a partial pack always falls back to English for anything it doesn't translate; add the missing line(s) if you want it translated |
| Text looks wrong/missing on screen (blank boxes, wrong characters) | The translation uses a character not supported by the pendant's font (see [character set restriction](#rules-and-restrictions)) | Replace the unsupported character with a plain ASCII equivalent |
| A button/label text is truncated with `...` | The translation is noticeably longer than the English original and doesn't fit the available space | Shorten the translation |

---

## See also

- [`ui_resources_customization.md`](ui-resources-customization.md) — customizing icons, fonts, and theme colors (same SD-card update mechanism, same `ui_resources` partition).
- `docs/ui_resources/ui_lang.lng.example` — fully commented `.lng` format reference.
- `docs/ui_resources/development.md`, section "Language packs (LNG1 blobs)" — technical/internal reference (partition layout, id mapping mechanism) for firmware developers.
