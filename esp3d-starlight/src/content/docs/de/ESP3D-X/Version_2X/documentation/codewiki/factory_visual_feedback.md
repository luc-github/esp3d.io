---
title: "Modul Factory Visual Feedback"
---

# Modul Factory Visual Feedback

Das Modul **factory_visual_feedback** ist die Rendering-Schicht für die Anzeige der
Factory-Wiederherstellungsanwendung. Es verantwortet jedes Pixel, das dem Bediener den
Betriebszustand mitteilt: den Warnbildschirm "Flashing…", die Fortschrittsanzeige in
Echtzeit, das Ergebnisbanner bei Erfolg/Fehler, die SD-Karten-Dateianzeigen im Menükopf
und die Kreis-/Häkchen-Primitive, die von der Tasten-Hinweisleiste verwendet werden.

Es ist bewusst schlank — es enthält keinen eigenen Zustand. Alle Entscheidungen über *wann*
gezeichnet wird, treffen die Geschwistermodule ([factory_menu_system](factory_menu_system.md),
[factory_update_actions](factory_update_actions.md)); dieses Modul entscheidet nur, *wie*
gezeichnet wird.

---

## Inhaltsverzeichnis

1. [Position des Moduls in der Factory-App](#1-position-des-moduls-in-der-factory-app)
2. [Komponentenarchitektur](#2-komponentenarchitektur)
3. [Layout der Bildschirmzonen](#3-layout-der-bildschirmzonen)
4. [Funktionsreferenz](#4-funktionsreferenz)
5. [Board-spezifische Skalierung](#5-board-spezifische-skalierung)
6. [Datenfluss des Flashvorgangs](#6-datenablauf-beim-flashen)
7. [Abhängigkeit von der Graphics-Schicht](#7-abhängigkeit-der-grafikebene)
8. [Snapshot-Integration](#8-snapshot-integration)
9. [Portierungs-Checkliste](#9-portierungs-checkliste)

---

## 1. Position des Moduls in der Factory-App

Die Factory-Wiederherstellungsanwendung (`boards/<board>/Factory/main/main.c`) wird als
eigenständige ESP-IDF-Anwendung kompiliert, die die OTA-Partition `factory` belegt. Sie
wird betreten, wenn die Hauptfirmware `[ESP444]FACTORY` ausführt oder (am PiBot Pendant),
wenn die BOOT-Taste beim Einschalten über den benutzerdefinierten Bootloader gedrückt
gehalten wird.

`factory_visual_feedback` ist eines von sechs logischen Modulen, die in `main.c` liegen:

```mermaid
graph TD
    subgraph factory_core["Factory-Anwendung (main.c)"]
        FAE["factory_app_entry\n(app_main)"]
        FMS["factory_menu_system\n(draw_menu, menu_move …)"]
        FUA["factory_update_actions\n(action_sd_update …)"]
        FVF["factory_visual_feedback\n← dieses Modul →"]
        FSN["factory_snapshot\n(snapshot_take …)"]
        FID["factory_input_dispatch\n(dispatch_button …)"]
    end

    FAE --> FMS
    FAE --> FID
    FID --> FMS
    FID --> FUA
    FUA --> FVF
    FMS --> FVF

    subgraph deps["Unterstützungsmodule"]
        GFX["factory_graphics\n(gfx.c)"]
        LCD["LCD-Treiber des Boards\n(st7796 / st7262 / ili9341 …)"]
        SD["factory_sdcard\n(sdcard.c)"]
    end

    FVF --> GFX
    GFX --> LCD
    FUA --> SD
    FSN --> GFX
```

`factory_visual_feedback` liegt zwischen der Geschäftslogik (Update-Aktionen, Menüsystem)
und der Ebene, die die Pixel direkt schreibt (factory_graphics / `gfx.c`). Es gibt
keine Abhängigkeiten nach oben zu FreeRTOS-Tasks oder OTA-APIs.

---

## 2. Komponentenarchitektur

```mermaid
classDiagram
    class factory_visual_feedback {
        +draw_flashing_screen()
        +draw_progress(int percent)
        +draw_result(bool success, const char* msg)
        +draw_sd_indicators()
        +draw_circle(int cx, int cy, int r, uint16_t color)
        +draw_check_mark(int cx, int cy, uint16_t color)
    }

    class factory_menu_system {
        +draw_menu()
        +draw_header()
        +draw_menu_item(int index)
        +draw_footer_zone()
        +draw_button_hints()
        +draw_button_hint_at(int cx, int cy, btn, color)
        +draw_button_hint_pressed(button_id_t btn)
        +draw_up_arrow(int cx, int cy, uint16_t color)
        +draw_down_arrow(int cx, int cy, uint16_t color)
    }

    class factory_graphics {
        +gfx_hline(x, y, w, color)
        +gfx_vline(x, y, h, color)
        +gfx_fill_rect(x, y, w, h, color)
        +gfx_rect(x, y, w, h, color)
        +gfx_draw_string(x, y, str, fg, bg)
        +gfx_clear(color)
        +gfx_flush(x0, y0, x1, y1, buf, n)
        +gfx_snapshot_begin(filepath)
        +gfx_snapshot_end()
    }

    class factory_update_actions {
        +action_sd_update(target_label)
        +action_sd_update_res()
        +action_boot_partition(label)
    }

    factory_visual_feedback --> factory_graphics : ruft gfx_*-Primitiven auf
    factory_menu_system --> factory_visual_feedback : ruft draw_circle\ndraw_check_mark\ndraw_sd_indicators auf
    factory_update_actions --> factory_visual_feedback : ruft draw_flashing_screen\ndraw_progress\ndraw_result auf
    factory_menu_system --> factory_graphics : ruft gfx_*-Primitiven direkt auf
```

> **Zentrales Designprinzip:** `draw_circle` und `draw_check_mark` liegen in
> `factory_visual_feedback`, obwohl sie von `draw_button_hint_at` in `factory_menu_system`
> verwendet werden. Das spiegelt die Ownership wider — das Icon für die Bestätigung ist
> konzeptionell ein "Ergebnis"-Symbol. Die Navigationspfeile (`draw_up_arrow`,
> `draw_down_arrow`) gehören zur Menünavigation und liegen daher in `factory_menu_system`.

---

## 3. Layout der Bildschirmzonen

Die Wiederherstellungs-Weboberfläche verwendet über alle Boards hinweg eine konsistente
Zonenaufteilung. Absolute Pixelkoordinaten variieren pro Board (siehe [Board-spezifische
Skalierung](#5-board-spezifische-skalierung)), aber die Zonenhierarchie ist immer:

```
┌──────────────────────────────────────────────┐
│  ┌────────────────────────────────────────┐  │  ← double-border  (gfx_rect × 2)
│  │  Recovery VERSION            (CYAN)    │  │  y = 13
│  │  ─────────────────────────────────────  │  │  y = 40  (separator)
│  │  Active OTA partition label (YELLOW)   │  │  y = 53
│  │  SD: FW RES  ← draw_sd_indicators()   │  │  y = 81
│  │  ─────────────────────────────────────  │  │  y = 104 (separator)
│  │                                         │  │
│  │  ▶ Menu item 0              (WHITE)     │  │  MENU_START_Y
│  │    Menu item 1              (GRAY)      │  │  + MENU_ITEM_H
│  │    Menu item 2              (GRAY)      │  │  + MENU_ITEM_H × 2
│  │                                         │  │
│  │  ─────────────────────────────────────  │  │  STATUS_Y − 7
│  │  Status text                (YELLOW)   │  │  STATUS_Y
│  │  ─────────────────────────────────────  │  │  BTN_HINT_BASE_Y
│  │  ↑     ↓     ✓                          │  │  BTN_HINT_CY
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### Überlagerung des Bereichs des Flash-Bildschirms

Wenn `draw_flashing_screen()` aufgerufen wird, bleibt der Kopfbereich erhalten, alles
darunter wird jedoch ersetzt:

```
┌──────────────────────────────────────────────┐
│  Recovery VERSION              (CYAN)         │  ← draw_header() preserved
│  ───────────────────────────────────────────  │
│                                               │
│      Flashing firmware...     (YELLOW)        │  ← SCREEN_HEIGHT/2 − 13
│      Do NOT power off!        (RED)           │  ← SCREEN_HEIGHT/2 + 7
│                                               │
│  ┌─────────────────────────────────────────┐  │  ← draw_progress()
│  │  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░  │  │    y = SCREEN_HEIGHT/2 + 27
│  └─────────────────────────────────────────┘  │    height = 27 px
│                   42%                         │
│                                               │
│      Success! Rebooting...    (GREEN)         │  ← draw_result()
│      — OR —                                   │    y = SCREEN_HEIGHT/2 + 93
│      FAILED! Power cycle.     (RED)           │
└──────────────────────────────────────────────┘
```

### Konvention für die Farbcodierung

| Farbe | Semantische Verwendung |
|---------|-------------|
| Cyan | Titel / Versionsbeschriftung |
| Gelb | Beschriftung der aktiven Partition, Titel des Vorgangs |
| Grün | `"FW"` SD-Anzeige, Füllung des Fortschrittsbalkens, Erfolgsmeldung |
| Cyan | `"RES"` SD-Anzeige |
| Weiß | Menüpunkte (nicht ausgewählt), Umrandung des Fortschrittsbalkens |
| Grau | Menüpunkte (abgewählt) |
| Blau | Hinweise für Navigationstasten (↑ ↓) |
| Grün | Hinweis für die Bestätigungstaste (✓) |
| Violett | Visuelles Feedback für gedrückte Taste |
| Rot | `"Do NOT power off!"`-Warnung, Fehlermeldung |

---

## 4. Funktionsreferenz

### `draw_circle`

```c
static void draw_circle(int cx, int cy, int r, uint16_t color);
```

Zeichnet einen 1 Pixel breiten Kreisumriss mit dem Zentrum `(cx, cy)` und dem Radius `r` mithilfe des
**Bresenham-Midpoint-Algorithmus**. Jede Iteration erzeugt acht symmetrische `gfx_hline()`-Aufrufe
der Breite 1 und ergibt damit einen oktantengespiegelten Kreis ohne Gleitkommaarithmetik und ohne
zusätzlichen LCD-Flush-Aufwand pro Pixel über das hinaus, was das Line-Buffer-Batching von
`gfx_hline` bereits bietet.

Wird von `draw_button_hint_at()` (in `factory_menu_system`) verwendet, um einen Umriss aus
**doppeltem Kreis** (`BTN_CIRCLE_R` und `BTN_CIRCLE_R − 1`) zu zeichnen, was einen 2 Pixel dicken
Ring um jedes virtuelle Schaltflächensymbol ergibt.

| Parameter | Beschreibung |
|-----------|-------------|
| `cx`, `cy` | Zentrum des Kreises in logischen Bildschirmkoordinaten |
| `r` | Radius in Pixel |
| `color` | RGB565-Vordergrundfarbe |

---

### `draw_check_mark`

```c
static void draw_check_mark(int cx, int cy, uint16_t color);
```

Zeichnet ein ✓ Häkchen mit dem Mittelpunkt `(cx, cy)` mithilfe einer Reihe von `gfx_hline()`-Aufrufen. Das
Zeichen hat eine Strichbreite von 4 Pixeln und wird in zwei Armen dargestellt:

- **Linker Arm** — kurz, fällt von oben links zum Scheitelpunkt herab
- **Rechter Arm** — lang, steigt vom Scheitelpunkt nach oben rechts an
- **Verbindungszeile** — schließt den Scheitelpunkt zwischen den beiden Armen sauber ab

Wird ausschließlich von `draw_button_hint_at()` für das Symbol BTN_3 (OK / bestätigen) verwendet. Die
Pixelkoordinaten werden über die Board-Varianten hinweg proportional zu `BTN_CIRCLE_R` skaliert.

---

### `draw_flashing_screen`

```c
static void draw_flashing_screen(void);
```

Zeichnet das **Warnungslayout im Vollbild**, das angezeigt wird, sobald die Factory-App in den
Flash-Speicher schreibt:

1. Ruft `draw_header()` auf (gehört zu `factory_menu_system`) — löscht die Zeichenfläche, zeichnet
   Titelzeile und Trennlinien.
2. Zeichnet den Titelstring des Vorgangs (`s_flash_title`, vom Aufrufer gesetzt) in **GELB** bei
   `SCREEN_HEIGHT/2 − 13`.
3. Zeichnet `"Do NOT power off!"` in **ROT** bei `SCREEN_HEIGHT/2 + 7`.

Der Aufrufer setzt den Titel vor dem Aufruf:

```c
s_flash_title = "Flashing firmware...";
draw_flashing_screen();
```

> ⚠️ Löscht den gesamten Bildschirm. Darf nur am Anfang eines destruktiven Flash-Vorgangs
> aufgerufen werden.

---

### `draw_progress`

```c
static void draw_progress(int percent);
```

Zeichnet oder aktualisiert eine grüne Fortschrittsleiste mit weißer Umrandung und einer
Prozentbeschriftung. Die Umrandung der Leiste wird **immer vollständig neu gezeichnet** —
dadurch stellen Snapshot-Aufnahmen einen vollständigen, konsistenten Frame sicher,
unabhängig davon, wann sie ausgelöst werden.

| Element | Position |
|---------|----------|
| Umrandung der Leiste (WHITE) | `y = SCREEN_HEIGHT/2 + 27`, `h = 27 px`, `w = SCREEN_WIDTH − 53` |
| Grüne Füllung | 3 px Einrückung innerhalb der Umrandung; Breite proportional zu `percent` |
| Prozentbeschriftung (WHITE) | `y = bar_y + bar_h + 11`, zentriert; Textbereich wird vor dem Neuzeichnen gelöscht |

Wird in der SD-Lese-/Schreibschleife bei jeder Prozentänderung aufgerufen:

```c
int percent = (int)((written * 100) / total_size);
if (percent != last_percent) {
    draw_progress(percent);
    last_percent = percent;
}
```

> **Hinweis zur Performance:** Höchstens 100 Aufrufe pro Flash-Vorgang. Jeder Aufruf führt
> 2–3 gefüllte Rechtecke über das Zeilenpuffer-Batching von `gfx.c` aus — akzeptabel für
> die Factory-App, die ohne LVGL und ohne parallelen UI-Task läuft.

---

### `draw_result`

```c
static void draw_result(bool success, const char *success_msg);
```

Zeichnet das Endergebnis eines Flash-Vorgangs bei `y = SCREEN_HEIGHT/2 + 93` und löscht
zuvor diesen Bereich.

| `success` | Dargestellter Text | Farbe |
|-----------|---------------|--------|
| `true` | `success_msg` (z. B. `"Success! Rebooting..."`) | GREEN |
| `false` | `"FAILED! Power cycle."` (fest codiert) | RED |

Wird einmal pro Flash-Versuch aufgerufen, nachdem die OTA-Schreibschleife oder die
Partitions-Schreibschleife abgeschlossen ist.

---

### `draw_sd_indicators`

```c
static void draw_sd_indicators(void);
```

Zeichnet im Kopfbereich die Anzeige für die Verfügbarkeit von Dateien auf der SD-Karte. Die
Zustandsvariablen `sd_has_fw` und `sd_has_res` werden von `probe_sd_files()` in
[factory_update_actions](factory_update_actions.md) gesetzt; diese Funktion liest sie nur.

Layout (rechtsbündig im Kopfbereich):

```
SD:                      FW     RES
(DARK GRAY label)    (GREEN)  (CYAN)
```

- `"FW"` wird in GREEN angezeigt, wenn `/sdcard/esp3dfw.bin` existiert.
- `"RES"` wird in CYAN angezeigt, wenn `/sdcard/ui_resources.bin` existiert.
- Einzelne Tags werden weggelassen, wenn die entsprechende Datei fehlt.

Wird aus `draw_menu()` (in `factory_menu_system`) aufgerufen, jedes Mal, wenn das Menü neu gezeichnet wird.

---

## 5. Board-spezifische Skalierung

Alle sechs Board-Implementierungen verwenden dieselbe Zeichenlogik, passen die Pixelkoordinaten
aber über Konstanten zur Compile-Zeit an. Es gibt drei Skalierungsfamilien relativ zu einer
240×320-Hochformat-Referenz:

```mermaid
graph LR
    subgraph REF["Referenz - 240 × 320 Hochformat"]
        R["pibot_pendant_v1_0\nesp32_2432s028r\nFont 8×16 | BTN_CIRCLE_R = 20"]
    end
    subgraph MED["Mittel - 320 × 480 Hochformat"]
        M["esp32_3248s035c\nesp32_3248s035r\nFont 11×21 | BTN_CIRCLE_R = 27\n(× 4/3 Skalierung)"]
    end
    subgraph SML["Kompakt - 272 × 480 logisch Hochformat"]
        S["esp32s3_4827s043c\n(480×272 Glas, gedreht)\nFont 8×16 | BTN_CIRCLE_R = 22\n(× 0.85 Skalierung)"]
    end
    subgraph LRG["Groß - 800 × 480 / 480 × 272 logisch"]
        L["esp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c\nFont 12×24 | BTN_CIRCLE_R = 30\n(× 1.5 Skalierung)"]
    end
    REF -->|"× 4/3"| MED
    REF -->|"× 0.85"| SML
    REF -->|"× 1.5"| LRG
```

| Konstante | 240×320 Ref | 320×480 (3248s035) | 272×480 (4827s043) | 800×480 (8048-Familie) |
|----------|:-----------:|:------------------:|:------------------:|:---------------------:|
| `FONT_WIDTH` | 8 | 11 | 8 | 12 |
| `FONT_HEIGHT` | 16 | 21 | 16 | 24 |
| `BTN_CIRCLE_R` | 20 | 27 | 22 | 30 |
| `MENU_START_Y` | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 30 | 40 | 34 | 34 |

### Strategie für den Touch-Treffer-Test

Die Funktion `touch_hint_hit_test()` ordnet eine Tap-Koordinate einer von drei Button-Zonen zu.
Boards mit nativem Hochformat und gedrehtem Querformat verwenden unterschiedliche Strategien:

```mermaid
flowchart TD
    T["touch_hint_hit_test(x, y)"]
    T --> C1{"y < BTN_HINT_BASE_Y?"}
    C1 -->|"ja"| NONE["return BTN_NONE"]
    C1 -->|"nein"| C2{"Familie der Bildschirmausrichtung"}
    C2 -->|"Hochformat-nativ\n(3248s035c/r, 4827s043c)"| P["Logische Breite durch 3 teilen\nSpalte 0 → BTN_1  (↑)\nSpalte 1 → BTN_2  (↓)\nSpalte 2 → BTN_3  (✓)"]
    C2 -->|"Querformat gedreht\n(8048s043c, 050c, lcd7)"| L["Mittelpunkte zwischen den Symbolzentren verwenden\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2\nVermeidet eine falsche Spaltenzuordnung\nauf breiten logischen Zeichenflächen"]
```

> **Warum der Unterschied?** Auf Boards der 8048-Familie kann die logische Leinwand 800 px
> breit sein, die drei Schaltflächensymbole sind aber innerhalb von ±100 px um die
> Bildschirmmitte gruppiert. Die gesamte Breite in Drittel einzuteilen, würde BTN_1 und BTN_3
> in die falsche Spalte legen. Die Verwendung des Mittelpunkts zwischen den tatsächlichen
> Symbolzentren liefert korrekte Trefferzonen, unabhängig von der Breite der Leinwand.

---

## 6. Datenablauf beim Flashen

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant VF as factory_visual_feedback
    participant GFX as factory_graphics (gfx.c)
    participant LCD as LCD-Treiber

    UA->>UA: Zeichenkette s_flash_title festlegen
    UA->>VF: draw_flashing_screen()
    VF->>GFX: gfx_clear(BLACK) über draw_header()
    VF->>GFX: gfx_draw_string("Schreibe…", YELLOW)
    VF->>GFX: gfx_draw_string("Nicht ausschalten!", RED)
    GFX->>LCD: SPI / I80 / RGB-Flush

    loop 1 024-Byte-Chunks von der SD-Karte lesen
        UA->>UA: esp_ota_write() oder esp_partition_write()
        alt Prozent geändert
            UA->>VF: draw_progress(percent)
            VF->>GFX: gfx_rect(Umriss des Balkens, WHITE)
            VF->>GFX: gfx_fill_rect(Füllung, GREEN)
            VF->>GFX: gfx_draw_string("42%", WHITE)
            GFX->>LCD: flushen
        end
    end

    UA->>VF: draw_result(ok, "Erfolg! Neustart...")
    VF->>GFX: gfx_fill_rect(Bereich leeren, BLACK)
    VF->>GFX: gfx_draw_string(msg, GREEN oder RED)
    GFX->>LCD: flushen

    UA->>UA: esp_restart()  oder  draw_menu()
```

### Ablauf der Aktualisierung der SD-Anzeigen

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant MS as factory_menu_system
    participant VF as factory_visual_feedback

    UA->>UA: probe_sd_files()
    Note over UA: setzt sd_has_fw und sd_has_res

    UA->>MS: draw_menu()
    MS->>MS: draw_header()
    MS->>VF: draw_sd_indicators()
    Note over VF: liest sd_has_fw / sd_has_res\nzeigt FW / RES-Tags im Header an
    MS->>MS: draw_menu_items()
    MS->>MS: draw_button_hints()
    Note over MS: ruft draw_circle() + draw_check_mark()\naus diesem Modul auf
```

---

## 7. Abhängigkeit der Grafikebene

Alle Zeichenarbeiten in diesem Modul rufen letztlich über `gfx.c` auf. Die Grafikebene
stellt fünf hier verwendete Primitive bereit:

| Primitiv | Verwendet von |
|-----------|---------|
| `gfx_hline(x, y, w, color)` | `draw_circle`, `draw_check_mark`, innere Darstellung der rect/string-Helferfunktionen |
| `gfx_fill_rect(x, y, w, h, color)` | `draw_progress` (Füllen des Balkens + Löschen des Texts), `draw_result` (Löschen des Bereichs) |
| `gfx_rect(x, y, w, h, color)` | `draw_progress` (Umrandung des Balkens) |
| `gfx_draw_string(x, y, str, fg, bg)` | `draw_flashing_screen`, `draw_progress`, `draw_result`, `draw_sd_indicators` |
| `gfx_clear(color)` | über `draw_header()` in `factory_menu_system` |

```mermaid
graph LR
    VF["factory_visual_feedback"]
    GFX["gfx.c\n(factory_graphics)"]
    SPI["ST7796 / ILI9341\n(SPI-Treiber)"]
    I80["RM68120 / ST7796-I80\n(I80 parallel)"]
    RGB["ST7262 / EK9716\n(RGB parallel)"]

    VF -->|"gfx_hline\ngfx_fill_rect\ngfx_rect\ngfx_draw_string"| GFX
    GFX -->|"SPI-Boards"| SPI
    GFX -->|"I80-Boards"| I80
    GFX -->|"RGB-Boards"| RGB
```

> Die Factory-App verwendet **kein** LVGL. Alle Rendern erfolgt direkt über Pixelfunktionen
> durch `gfx.c`. Dadurch werden der LVGL-Heap und Task-Abhängigkeiten vermieden, sodass die
> Recovery-App schlank (< 100 KB Code) und deterministisch bleibt. Treiberbezogene Details finden Sie in
> [`display_drivers_spi.md`](display_drivers_spi.md),
> [`display_drivers_i80.md`](display_drivers_i80.md) und
> [`display_drivers_rgb.md`](display_drivers_rgb.md).

### RGB565-Farbformat

`gfx.c` akzeptiert alle Farben als 16-Bit-RGB565 (`uint16_t`). `gfx_hline()` führt intern ein
Byte-Swapping durch, bevor in den SPI/I80-Zeilenpuffer geschrieben wird, daher übergeben Aufrufer
immer native RGB565-Werte. Verwenden Sie das Makro `GFX_RGB565(r, g, b)`, das in `gfx.h` definiert ist:

```c
#define GFX_RGB565(r, g, b) \
    (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
```

---

## 8. Snapshot-Integration

Wenn `ENABLE_SNAPSHOT` definiert ist, kann das Modul factory_snapshot (ausgelöst durch die
BOOT-Taste) jederzeit einen `.raw`-Pixeldump auf der SD-Karte erfassen. Da
`gfx_snapshot_begin()` in denselben `gfx_flush()`-Pfad eingehängt ist, den alle Zeichen-
aufrufe in `gfx.c` verwenden, erfasst ein Snapshot, der mitten im Flashen aufgenommen wird,
eine genaue Kopie des aktuellen Anzeigezustands – ohne zusätzlichen Rendering-Code.

```mermaid
sequenceDiagram
    participant BTN as BOOT-Taste ISR
    participant FSN as factory_snapshot
    participant GFX as factory_graphics (gfx.c)
    participant SD as SD-Karte
    participant VF as factory_visual_feedback

    BTN->>FSN: snapshot_take()
    FSN->>GFX: gfx_snapshot_begin("/sdcard/snap.raw")
    Note over GFX: schreibt Breite + Höhe als Header\nfüllt die Datei mit schwarzen Pixeln vor\naktiviert den Dual-Ausgabemodus

    FSN->>VF: draw_flashing_screen() + draw_progress(last_percent)
    Note over VF: zeichnet den kompletten aktuellen Frame neu
    VF->>GFX: gfx_hline / gfx_fill_rect / …
    GFX->>SD: spiegelt jeden flush-Aufruf in die .raw-Datei
    GFX-->>LCD: (wird auch wie üblich an das Display gesendet)

    FSN->>GFX: gfx_snapshot_end()
    Note over GFX: schließt die .raw-Datei\ndeaktiviert den Dual-Ausgabemodus
```

### Anforderung an snapshot-sicheres Rendering

`draw_progress` ist so ausgelegt, dass es die **Umrandung des Balkens immer vollständig
neu zeichnet** (nicht nur die Füllung), damit ein durch `snapshot_take()` ausgelöstes
vollständiges Neuzeichnen den kompletten Fortschrittsbalken ohne verwaiste
Füllungsrechtecke erzeugt:

```c
/* Always draw outline — required for consistent snapshot full-redraw */
gfx_rect(bar_x, bar_y, bar_w, bar_h, COLOR_WHITE);
/* Then draw proportional fill */
gfx_fill_rect(bar_x + 3, bar_y + 3, fill_w, bar_h - 6, COLOR_GREEN);
```

---

## 9. Portierungs-Checkliste

Wenn der Factory-Anwendung ein neues Board hinzugefügt wird:

```mermaid
flowchart TD
    A["Logische Bildschirmabmessungen ermitteln\n(nativ hochkant oder gedreht quer?)"] --> B
    B["SCREEN_WIDTH / SCREEN_HEIGHT in main.c festlegen\n(logische Ausrichtung nach der Drehung)"] --> C
    C["Skalierungsfamilie wählen\n(siehe Tabelle in §5)"] --> D
    D["FONT_WIDTH / FONT_HEIGHT festlegen\nBTN_CIRCLE_R\nMENU_START_Y / MENU_ITEM_H\nFormel für STATUS_Y"] --> E
    E{"Logische Breite > ~500 px?"}
    E -->|"ja - breite Leinwand"| F["Trefferprüfung auf Basis der Mittelpunkte verwenden\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2"]
    E -->|"nein - schmale Leinwand"| G["Trefferprüfung mit SCREEN_WIDTH / 3 verwenden"]
    F --> H["draw_check_mark prüfen\npasst innerhalb von BTN_CIRCLE_R\n(größte Pixelausdehnung ≤ 2 × r)"]
    G --> H
    H --> I["Factory-App erstellen\nAlle Zonen flashen und visuell prüfen"]
```

**Kritische Offsets pro Board überprüfen:**

| Prüfung | Worauf zu achten ist |
|-------|-----------------|
| `draw_progress`-Balken | Vollständig sichtbar; nicht von `STATUS_Y` oder der Schaltflächenleiste abgeschnitten |
| `draw_result`-Text | Sichtbar bei `SCREEN_HEIGHT/2 + 93`; überschneidet nicht die Schaltflächenleiste |
| Rechte Kante von `draw_sd_indicators` | Rechtsbündige Tags ragen nicht über die Bildschirmbreite hinaus |
| Scheitel von `draw_check_mark` | Die Verbindungsreihe ist auf die visuelle Mitte von BTN_CIRCLE_R ausgerichtet |
| Doppelter Ring von `draw_circle` | Ringe bei `BTN_CIRCLE_R` und `BTN_CIRCLE_R − 1` liegen beide vollständig im Bildschirm |
