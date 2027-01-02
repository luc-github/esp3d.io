---
title: "Factory-Menü-System"
---

# Factory-Menü-System

Das Modul `factory_menu_system` implementiert das interaktive Wiederherstellungsmenü, das von der Factory-Anwendung angezeigt wird, wenn ein Board in den Wiederherstellungsmodus wechselt. Es handelt sich um eine **schlanke, LVGL-freie Benutzeroberfläche**, die direkt auf der primitiven `gfx`-Zeichenebene aufbaut — bewusst minimal gehalten, damit sie in der begrenzten Speicherumgebung der Factory-Partition läuft, die über kein LVGL verfügt, keinen FreeRTOS-Scheduler-Overhead der Hauptfirmware hat und auch bei beschädigter Hauptfirmware zuverlässig booten muss.

Das Modul ist dafür zuständig, eine scrollbare Liste der Wiederherstellungsaktionen darzustellen, Navigationseingaben von physischen Tasten, einem Drehgeber oder einem Touchscreen zu entgegenzunehmen und die bestätigte Auswahl an die Ebene für Update-Aktionen weiterzuleiten.

> **Kontext**: Dieses Modul befindet sich im Teilbaum `factory_core` / `factory_app_core` der [Factory-Anwendung & Bootloader](factory_app_entry.md). Eingabeereignisse werden in [factory_input_dispatch](factory_input_dispatch.md) vereinheitlicht, die visuelle Fortschrittsanzeige während des Flashens wird von [factory_visual_feedback](factory_visual_feedback.md) verarbeitet und die durch Menüauswahlen ausgelösten Aktionen sind in [factory_update_actions](factory_update_actions.md) implementiert.

---

## Architekturübersicht

```mermaid
graph TD
    APP["app_main()\nfactory_app_entry"] -->|initialisiert die Hardware und ruft danach| MENU_INIT["menu_items[] erstellen\nprobe_sd_files()"]
    MENU_INIT --> DRAW["draw_menu()"]
    DRAW --> HEADER["draw_header()"]
    DRAW --> ITEMS["draw_menu_item() × N"]
    DRAW --> FOOTER["draw_footer_zone()"]
    DRAW --> HINTS["draw_button_hints()"]

    LOOP["Ereignishauptschleife"] -->|Encoder-Delta| MOVE["menu_move(±1)"]
    LOOP -->|Tastendruck| DISPATCH["dispatch_button()\n[factory_input_dispatch]"]
    LOOP -->|Touch-Tipp| HIT["touch_hint_hit_test()"] --> DISPATCH

    DISPATCH -->|BTN_1| MOVE
    DISPATCH -->|BTN_2| MOVE2["menu_move(+1)"]
    DISPATCH -->|BTN_3| EXEC["execute_selected_action()\n[factory_update_actions]"]

    MOVE --> SELECT["menu_select(index)"]
    SELECT -->|altes + neues Element neu zeichnen| ITEMS

    style APP fill:#2d4a6b,color:#fff
    style LOOP fill:#2d4a6b,color:#fff
    style EXEC fill:#5a3a6b,color:#fff
```

---

## Komponentenreferenz

### Datenstruktur — `menu_item_t`

```c
typedef struct {
    const char    *label;   /* Display text (e.g. "Boot app0", "SD -> app0") */
    menu_action_t  action;  /* Enum: which operation to perform on confirm    */
    uint16_t       color;   /* RGB565 foreground color when NOT selected      */
} menu_item_t;
```

Die fünf möglichen `menu_action_t`-Werte und die Elemente, die sie zur Laufzeit erzeugen:

| `menu_action_t`              | Bezeichnung (Beispiel) | Standardfarbe | Bedingung         |
|------------------------------|-----------------------|---------------|--------------------|
| `MENU_ACTION_BOOT_APP0`      | `"Boot app0"`         | WHITE         | immer             |
| `MENU_ACTION_BOOT_APP1`      | `"Boot app1"`         | WHITE         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_APP0` | `"SD -> app0"`        | GREEN         | immer             |
| `MENU_ACTION_SD_UPDATE_APP1` | `"SD -> app1"`        | GREEN         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_RES`  | `"SD -> resources"`   | CYAN          | immer             |

Maximal 8 Elemente (`MENU_MAX_ITEMS`). Die Elemente werden einmalig beim Start in `app_main` anhand der Partitionserkennung erstellt und bleiben für die gesamte Sitzung statisch.

---

### Menüzustand

```c
static menu_item_t menu_items[MENU_MAX_ITEMS]; /* item array           */
static int menu_count    = 0;                  /* populated item count  */
static int menu_selected = 0;                  /* 0-based cursor index  */
```

Alle drei sind statische Variablen auf Modulebene — keine Allokierung auf dem Heap. Das ist beabsichtigt: Die Factory-App ist auf den ungünstigsten Fall eines fragmentierten Heaps ausgelegt (siehe [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).

---

### Navigationsfunktionen

#### `menu_move(int direction)`

Bewegt den Cursor um `direction` Schritte (typischerweise ±1) mit **Umbruch**:

```
new_index = (menu_selected + direction + menu_count) % menu_count
```

Delegiert danach an `menu_select()`.

**Wird aufgerufen von**: Encoder-Delta-Ereignissen (`enc > 0` → `menu_move(-1)` für CW=oben, `enc < 0` → `menu_move(+1)` für CCW=unten) und `dispatch_button(BTN_1 / BTN_2)`.

#### `menu_select(int index)`

Setzt `menu_selected = index`, danach:

1. Ruft `clear_status()` auf, wenn gerade eine Statusmeldung angezeigt wird (vermeidet veraltete Meldungen, die den Benutzer nach der Navigation verwirren könnten).
2. Zeichnet das **alte** Element neu (entfernt die Hervorhebung).
3. Zeichnet das **neue** Element neu (mit Hervorhebung).

Diese Strategie des teilweisen Neuzeichnens vermeidet ein vollständiges Neuzeichnen des Bildschirms bei jedem Tastendruck, was wichtig ist, da `gfx_flush()` eine synchrone SPI / I80 / RGB-Übertragung ist.

---

### Rendering-Funktionen

```mermaid
graph LR
    DM["draw_menu()"] --> DH["draw_header()\n- Titel, Version, Rahmen"]
    DM --> DI["Beschriftung der aktiven Partition\ndraw_sd_indicators()"]
    DM --> DItemLoop["draw_menu_item(i)\nfor i in 0..menu_count"]
    DM --> DFZ["draw_footer_zone()\n- Status- oder Standardtext"]
    DM --> DBH["draw_button_hints()\n- Trennlinie + 3 Symbole"]

    DBH --> DBA1["draw_button_hint_at(CX1, BTN_1)\n↑ Pfeil, blau"]
    DBH --> DBA2["draw_button_hint_at(CX2, BTN_2)\n↓ Pfeil, blau"]
    DBH --> DBA3["draw_button_hint_at(CX3, BTN_3)\n✓ Häkchen, grün"]

    DBA1 --> DC["draw_circle(cx, cy, r)\n- Midpoint-Algorithmus"]
    DBA1 --> DAU["draw_up_arrow(cx, cy)"]
    DBA2 --> DC
    DBA2 --> DAD["draw_down_arrow(cx, cy)"]
    DBA3 --> DC
    DBA3 --> DCK["draw_check_mark(cx, cy)"]
```

#### `draw_header()`

Löscht den Bildschirm schwarz, zeichnet einen zwei Pixel breiten weißen Rahmen um die gesamte Leinwand und zentriert anschließend den Titel `"Recovery <VERSION>"` in Cyan, gefolgt von einer grauen horizontalen Trennlinie.

#### `draw_menu_item(int index)`

Zeichnet eine einzelne Listenzeile bei `y = MENU_START_Y + index * MENU_ITEM_H`. Für das ausgewählte Element wird zuerst eine **Highlight-Box mit doppeltem Rahmen** (`MENU_HIGHLIGHT` = dunkelblau) gezeichnet, danach wird die Beschriftung in `MENU_HIGHLIGHT_TXT` (hellblau) gerendert. Nicht ausgewählte Elemente verwenden `menu_items[index].color`.

#### `draw_footer_zone()`

Zeichnet den Status-/Fußbereich über der Leiste mit den Schaltflächentipps. Zeigt `last_status_msg`, falls gesetzt (in `last_status_color`), oder den hellgrauen Ersatztext `"Power off to cancel"`.

#### `show_status(const char *msg, uint16_t color)` / `clear_status()`

Aktualisieren `last_status_msg` und `last_status_color` und rufen anschließend direkt `draw_footer_zone()` auf. `clear_status()` setzt den Nachrichtenpuffer zurück und zeichnet den Fußbereich mit dem Standardtext neu.

---

### Leiste mit den Schaltflächentipps

Der untere Streifen des Displays zeigt drei berührbare, kreisförmige Symbole, die als virtuelle Schaltflächen für Boards ohne physische Bedienelemente dienen.

```
┌──────────────────────────────────────────────────┐
│  ── gray separator line ──────────────────────── │
│                                                  │
│      ○         ○         ○                       │
│      ↑         ↓         ✓                       │
│   (blue)    (blue)    (green)                    │
│   BTN_1    BTN_2     BTN_3                       │
└──────────────────────────────────────────────────┘
```

**Geometrie-Konstanten** (boardspezifisch, siehe [Anpassung des Layouts pro Board](#layout-anpassung-pro-board)):

| Konstante          | Rolle                                              |
|--------------------|--------------------------------------------------|
| `BTN_CIRCLE_R`     | Kreisradius in px                                |
| `BTN_HINT_H`       | Gesamthöhe der Hinweisleiste (2·R + 9 px Randabstand) |
| `BTN_HINT_BASE_Y`  | Y-Koordinate, an der die Hinweisleiste beginnt   |
| `BTN_HINT_CY`      | Y-Mittelpunkt aller drei Kreise                  |
| `BTN_HINT_CX1/2/3` | X-Mittelpunkte der drei Kreise                   |

#### `draw_button_hint_at(cx, cy, btn, color)`

Zeichnet zwei konzentrische Kreisumrandungen (Radius `R` und `R-1`, für einen 2 px breiten Ring) mit dem Midpoint-Algorithmus von Bresenham und blendet anschließend das entsprechende Symbol ein — `draw_up_arrow()`, `draw_down_arrow()` oder `draw_check_mark()` — über horizontale Scanline-Aufrufe in die `gfx`-Ebene.

#### `draw_button_hint_pressed(btn)`

Zeichnet ein einzelnes Buttonsymbol in `BTN_PRESSED_COLOR` (Violett) neu, um sofortiges visuelles Feedback beim Drücken zu geben. Der Aufrufer stellt die normalen Farben kurz darauf durch den Aufruf von `draw_button_hints()` wieder her.

---

### Touch-Trefferprüfung — `touch_hint_hit_test(x, y)`

Gibt `BTN_NONE` zurück, wenn `y < BTN_HINT_BASE_Y` ist (der Tipp liegt im Menübereich, nicht in der Buttonleiste).

Bei Tipps in der Buttonleiste ermittelt die Funktion, welcher der drei virtuellen Buttons getroffen wurde. **Es werden zwei Strategien verwendet**, je nach Format des Displays:

**Hochformat-Displays** (schmale Leinwände, z. B. 240×320, 320×480):

Die drei Symbole sind gleichmäßig über die gesamte Breite verteilt, daher wird der Bildschirm in drei gleiche Teile geteilt:

```
x < SCREEN_WIDTH / 3             → BTN_1
SCREEN_WIDTH/3 ≤ x < 2W/3       → BTN_2
x ≥ 2W/3                          → BTN_3
```

**Breite / im Querformat rotierte Displays** (z. B. 800×480 Glas, rotiert auf eine logische Leinwand von 480×800):

Die Icons sind um die horizontale Mitte gruppiert (`BTN_HINT_CX1/2/3` liegen alle nahe `SCREEN_WIDTH/2`), daher würde eine Teilung in Drittel die äußeren Buttons der mittleren Spalte zuordnen. Stattdessen verwenden die Spaltengrenzen Mittelpunkte zwischen benachbarten Icon-Mitten:

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2

x < boundary_1_2                  → BTN_1
boundary_1_2 ≤ x < boundary_2_3  → BTN_2
x ≥ boundary_2_3                  → BTN_3
```

Dies ergibt großzügige, sich nicht überlappende Trefferziele, ohne dass Icons auf breiten Leinwänden falsch zugeordnet werden.

---

## Daten- und Kontrollfluss

```mermaid
sequenceDiagram
    participant EL as Hauptschleife
    participant Enc as Encoder
    participant Btn as Tasten
    participant Tch as Touch
    participant Menu as Menüsystem
    participant GFX as GFX-Ebene

    EL->>Enc: encoder_read()
    Enc-->>EL: delta
    alt delta != 0
        EL->>Menu: menu_move(dir)
        Menu->>Menu: menu_select(new_idx)
        Menu->>GFX: draw_menu_item(old)
        Menu->>GFX: draw_menu_item(new)
    end

    EL->>Btn: button_wait_press(100 ms)
    Btn-->>EL: button_id_t
    EL->>Menu: dispatch_button(btn)
    alt BTN_1 oder BTN_2
        Menu->>Menu: menu_move(dir)
    else BTN_3
        Menu->>Menu: execute_selected_action()
    end

    EL->>Tch: touch_read()
    Tch-->>EL: touch_point_t
    alt touch.pressed and not was_pressed
        EL->>Menu: touch_hint_hit_test(x, y)
        Menu-->>EL: virtual button_id_t
        EL->>GFX: draw_button_hint_pressed(vbtn)
        EL->>EL: buzzer_beep_short(), danach 80 ms Verzögerung
        EL->>GFX: draw_button_hints()
        EL->>Menu: dispatch_button(vbtn)
    end
```

---

## Layout-Anpassung pro Board

Alle Layout-Konstanten sind `#define`-Literale, die lokal in der `Factory/main/main.c` jedes Boards liegen. Sie sind so dimensioniert, dass sie zur logischen Leinwand des jeweiligen Displays passen. Die folgende Tabelle zeigt die referenzierte Skalierung für jede Board-Gruppe:

| Board(s)                                                                                                         | Logische Leinwand | `FONT_W×H` | `MENU_ITEM_H` | `BTN_CIRCLE_R` | Trefferprüfungsstrategie |
|------------------------------------------------------------------------------------------------------------------|----------------|------------|---------------|----------------|-------------------|
| `esp32_2432s028r`                                                                                                | 240×320        | 8×16       | 30            | 20             | Drittel             |
| `esp32_3248s035c`, `esp32_3248s035r`, `bzm_tft35_gt911`                                                         | 320×480        | 11×21      | 40            | 27             | Drittel             |
| `esp32s3_4827s043c`                                                                                              | 272×480 ¹      | 8×16       | 34            | 22             | Drittel             |
| `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7`, `hmi43v3`, `zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0` | 480×800 ²      | 12×24      | 34            | 30             | Mittelpunkt        |

> ¹ Die physische Glasfläche ist 480×272 im Querformat; das Gehäuse des CNC-Handbediengeräts montiert sie um 90° gedreht, sodass die logische Zeichenfläche 272×480 im Hochformat ist.  
> ² Die genaue Breite variiert je nach Panel (480 oder 800), die Größenbestimmung von Schrift und Kreisen gilt jedoch gemeinsam für diese Gruppe.

Die Y-Koordinaten von `MENU_START_Y` (Oberkante des ersten Elements), `STATUS_Y` (Oberkante der Fußzeile) und der Trennlinie folgen derselben Skalierungslogik, damit alle Bereiche unabhängig von der Anzeigegröße proportional identisch bleiben.

Details zu den Anzeigetreibern und zur Bedeutung von Ausrichtung/Rotation finden Sie in [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Bildschirm-Layout (Schematische Darstellung)

```
┌──────────────────────────────────────┐  ← double-pixel white border
│  Recovery v1.x.x                     │  ← draw_header() — title in CYAN
│ ────────────────────────────────── │  ← gray separator
│  Active: app0                        │  ← active OTA label in YELLOW
│  SD: FW RES                          │  ← draw_sd_indicators() in GREEN/CYAN
│ ────────────────────────────────── │  ← gray separator
│  ▌Boot app0                ▌         │  ← selected — highlight box + bright text
│   Boot app1                          │  ← unselected — COLOR_WHITE
│   SD -> app0                         │  ← COLOR_GREEN
│   SD -> app1                         │  ← COLOR_GREEN (if has_app1)
│   SD -> resources                    │  ← COLOR_CYAN
│                                      │
│ ────────────────────────────────── │  ← gray separator
│  Power off to cancel                 │  ← draw_footer_zone() — dim gray default
│ ────────────────────────────────── │  ← BTN_HINT_BASE_Y separator
│      ○         ○         ○           │
│      ↑         ↓         ✓           │
└──────────────────────────────────────┘
```

## Farbpalette

| Token                | Ungefähre RGB-Werte          | Verwendung                           |
|----------------------|-----------------------------|--------------------------------------|
| `MENU_HIGHLIGHT`     | `GFX_RGB565(0,80,160)`      | Hintergrundfeld des ausgewählten Elements |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)`    | Text des ausgewählten Elements       |
| `BTN_NAV_COLOR`      | `GFX_RGB565(100,160,255)`   | Kreise der Hoch-/Runter-Tasten (blau) |
| `BTN_OK_COLOR`       | `GFX_RGB565(100,220,100)`   | Kreis der OK-Taste (grün)            |
| `BTN_PRESSED_COLOR`  | `GFX_RGB565(180,80,220)`    | Beliebige Taste beim Drücken (violett) |
| `COLOR_CYAN`         | system                      | Titel, "SD:"-Marker für vorhandene Dateien |
| `COLOR_GREEN`        | system                      | Einträge zum Firmware-Update der SD-Karte, Erfolg |
| `COLOR_RED`          | system                      | Fehlerstatusmeldungen                |
| `COLOR_YELLOW`       | system                      | Info-Label der aktiven Partition     |
| `COLOR_DARKGRAY`     | system                      | Label mit SD-Präfix, Standard-Text der Fußzeile |

---

## Abhängigkeiten

```mermaid
graph LR
    FMS["factory_menu_system"] --> GFX["factory_graphics\n(gfx.c)"]
    FMS --> FID["factory_input_dispatch\n(dispatch_button,\ntouch_hint_hit_test)"]
    FMS --> FVF["factory_visual_feedback\n(draw_flashing_screen,\ndraw_progress, draw_result)"]
    FMS --> FUA["factory_update_actions\n(execute_selected_action)"]
    FMS --> FSD["factory_sdcard\n(probe_sd_files)"]

    FAE["factory_app_entry\n(app_main)"] --> FMS

    GFX --> LCD["factory_lcd_drivers\n(Board-LCD-Initialisierung)"]
    FID --> FBTN["factory_buttons"]
    FID --> FTCH["factory_touch"]
    FID --> FENC["factory_encoder"]
    FID --> FBUZ["factory_buzzer"]
```

| Abhängigkeit                                        | Was daraus verwendet wird                                                     |
|-----------------------------------------------------|--------------------------------------------------------------------------------|
| [factory_graphics](factory_graphics.md)             | Gesamte Pixelausgabe: `gfx_clear`, `gfx_rect`, `gfx_fill_rect`, `gfx_hline`, `gfx_draw_string` |
| [factory_input_dispatch](factory_input_dispatch.md) | `dispatch_button()`, einheitliches Routing von physischem BTN / Encoder / Touch |
| [factory_visual_feedback](factory_visual_feedback.md)| `draw_flashing_screen()`, `draw_progress()`, `draw_result()` während des OTA-Flashens |
| [factory_update_actions](factory_update_actions.md) | `execute_selected_action()`, `probe_sd_files()`, `boot_partition()`            |
| [factory_sdcard](factory_sdcard.md)                 | `sdcard_mount()` / `sdcard_unmount()`, aufgerufen von `probe_sd_files()`       |
| [factory_buttons](factory_buttons.md)               | `button_wait_press()` — Abfrage der physischen Taste                           |
| [factory_touch](factory_touch.md)                   | `touch_read()` — Abfrage der rohen Touch-Punkte                                |
| [factory_encoder](factory_encoder.md)               | `encoder_read()` — Delta des Drehgebers                                        |
| [factory_buzzer](factory_buzzer.md)                 | `buzzer_beep_short()` — haptisches Feedback beim Antippen einer virtuellen Taste |

---

## Integration in die Factory-Anwendung

Das Factory-Menüsystem wird direkt aus `app_main()` in [factory_app_entry](factory_app_entry.md) initialisiert und gesteuert:

```mermaid
flowchart TD
    START["app_main()"] --> RESTORE["restore_otadata_from_backup()"]
    RESTORE --> DISP["Display-Initialisierung + gfx_init()"]
    DISP --> PERIPH["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PERIPH --> DETECT["has_app1 erkennen\n(Partitionsscan)"]
    DETECT --> BUILD["menu_items[] erstellen\n(3-5 Einträge)"]
    BUILD --> PROBE["probe_sd_files()\nsd_has_fw / sd_has_res"]
    PROBE --> DRAW["draw_menu()  ← Menüsystem"]
    DRAW --> LOOP["Ereignisschleife\n(encoder + Buttons + Touch)"]
    LOOP -->|navigieren| MENU["menu_move() / menu_select()\n← Menüsystem"]
    LOOP -->|bestätigen| ACTION["execute_selected_action()"]
    ACTION -->|Boot-Aktion| REBOOT["esp_restart()"]
    ACTION -->|Flash-Aktion| FLASH["OTA-Flash-Sequenz\n+ visuelle Rückmeldung"]
    FLASH --> REBOOT
```

`probe_sd_files()` wird einmal beim Start aufgerufen, um `sd_has_fw` / `sd_has_res` zu befüllen, die anschließend in `draw_sd_indicators()` angezeigt werden. Nach einem fehlgeschlagenen Flashen wird es erneut aufgerufen, damit sich die SD-Anzeigen aktualisieren, bevor das Menü neu gezeichnet wird.

---

## Board-spezifische Hinweise

### `esp32_2432s028r`

Einfachste Variante. Keine physischen Tasten und kein Drehgeber (alle `GPIO_NUM_NC`). Die gesamte Navigation erfolgt nur per Touch. Der Touch-Treffercheck verwendet die Strategie der Hochformat-Drittel auf einer 240×320-Leinwand.

### `esp32_3248s035r`

Identisches Layout wie `esp32_3248s035c` (dasselbe ST7796-SPI-Panel, 320×480). Fügt `touch_calibrate()` für den widerstandsbasierten XPT2046-Touch-Controller hinzu, bevor die Event-Schleife betreten wird.

### `esp32s3_8048_touch_lcd_7`

Großes 7"-Display im Querformat, in Hochformat-Ausrichtung verbaut. Initialisiert einzigartig den **CH422G-IO-Expander** beim Start, um den `SD_CS`-Pin vor jedem Zugriff auf die SD-Karte zu aktivieren. Verwendet den midpoint-basierten Touch-Treffercheck.

---

## Hinweise zum Portieren

Wenn eine neue Board-Variante hinzugefügt wird:

1. **Kopieren** Sie `Factory/main/main.c` des nächstliegenden vorhandenen Boards als Ausgangspunkt.
2. **Berechnen Sie die Layout-Konstanten neu** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `FONT_HEIGHT`, `BTN_CIRCLE_R`, `BTN_HINT_H`, `STATUS_Y`) anhand der Zielgröße der logischen Leinwand. Hochformat-Boards teilen sich die Referenzwerte 240×320 oder 320×480; breite, im Querformat rotierte Boards teilen sich die Gruppe `r=30`.
3. **Überprüfen Sie die Treffercheck-Strategie**: Verwenden Sie den Midpoint-Algorithmus, wenn `BTN_HINT_CX1` nicht in der Nähe von `SCREEN_WIDTH/3` liegt — d. h. für breite Leinwände, auf denen die Symbole um die Mitte gruppiert sind.
4. **Berechnen Sie `OTADATA_BACKUP_OFFSET` neu**, wenn das Layout der Partitionstabelle abweicht. Dieser Wert muss exakt mit `esp444.cpp` in der Haupt-Firmware übereinstimmen (siehe die Kommentare in der `main.c` jedes Boards).
5. **Setzen Sie `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** in der `sdkconfig` des Factory-Builds. Dies ist für direkte Roh-Flash-Schreibvorgänge unterhalb der ersten Partition erforderlich.

Zur Einrichtung des Display-Treibers und zur Zuordnung der Ausrichtung siehe [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).  
Zum vollständigen Einstiegspunkt der Factory-Anwendung und zur Startsequenz siehe [factory_app_entry](factory_app_entry.md).
