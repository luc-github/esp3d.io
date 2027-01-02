---
title: "Factory App Core — Factory Menu System"
---

# Factory App Core — Factory Menu System

## Einführung

Das **Factory Menu System** ist die interaktive UI-Engine im Kern der Recovery-
Partition. Es rendert ein scrollbares, per Touch navigierbares Menü auf dem
Bare-Metal-Display (kein LVGL, keine RTOS-UI-Schicht),nimmt Eingaben von physischen
Tasten, einem Drehgeber und virtuellen Touchscreen-Tasten entgegen und gibt visuelle
Rückmeldung, während eine Aktion ausgeführt wird.

Das Modul läuft in der Partition der Factory-Anwendung und wird entweder über den
benutzerdefinierten Bootloader-Hook (PiBot-Handbediengerät) oder über den
Software-Trigger `[ESP444]FACTORY` der Hauptfirmware aufgerufen (alle anderen Boards).
Es ist vollständig in sich geschlossen: keine FreeRTOS-Task-Synchronisierung, keine
Event-Schleife — nur eine abgefragte `while(1)`, die Display, Eingaben und Aktionen
aus einem einzigen Thread steuert.

---

## Position des Moduls in der Factory-Anwendung

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA["factory_app"]
    FAB --> FAC["factory_app_core ◀ dieser Cluster"]
    FAB --> FHW["factory_hardware_drivers"]
    FAB --> FGR["factory_graphics (gfx.c)"]
    FAB --> FSD["factory_sdcard"]

    FAC --> ENTRY["factory_app_core_factory_app_entry\n(app_main)"]
    FAC --> MENU["factory_app_core_factory_menu_system\n★ DIESES MODUL"]
    FAC --> UPD["factory_app_core_factory_update_actions"]
    FAC --> VFB["factory_app_core_factory_visual_feedback"]
    FAC --> SNAP["factory_app_core_factory_snapshot"]
    FAC --> INP["factory_app_core_factory_input_dispatch"]
```

> **Siehe auch:**
> - [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md) — Hardware-Initialisierungssequenz, bevor das Menü startet
> - [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md) — OTA-Flash- und Partitionswechsel-Logik, die vom Menü aufgerufen wird
> - [`factory_app_core_factory_visual_feedback.md`](factory_graphics.md) — Fortschrittsbalken und Ergebniseinblendungen, die während des Flashens angezeigt werden
> - [`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md) — einheitliche Eingabeweiterleitung von `dispatch_button()` und `touch_hint_hit_test()`
> - [`Factory_Application_&_Bootloader_factory_graphics.md`](factory_graphics.md) — Primitivebene `gfx_*`, die von allen Zeichenfunktionen verwendet wird

---

## Boards, die dieses Modul umsetzen

Die Logik des Menüsystems ist **über alle Boards hinweg identisch**; nur die Layout-Konstanten
ändern sich, um zur Auflösung und Schriftgröße des jeweiligen Panels zu passen.

| Board | Logische Leinwand | Schrift (B×H) | Kreis R | Touch-Spalten |
|---|---|---|---|---|
| `pibot_pendant_v1_0` | 240×320 Hochformat | 8×16 | 20 px | Bildschirm ÷ 3 |
| `esp32s3_bzm_tft35_gt911` | 320×480 Hochformat | 11×21 | 27 px | Bildschirm ÷ 3 |
| `esp32s3_8048s070c` | 800×480 → 272×480¹ | 12×24 | 30 px | Mittelpunkt² |
| `esp32s3_hmi43v3` | 800×480 → 272×480¹ | 12×24 | 30 px | Mittelpunkt² |
| `esp32s3_zx3d50ce02s_usrc_4832` | 480×320 Querformat | 8×16 | 22 px | Mittelpunkt² |

¹ Das physische Glas ist 480×272 im Querformat; das Gehäuse des CNC-Handbediengeräts hält es um
  90° gedreht, daher ist die logische LVGL/gfx-Leinwand 272×480 im Hochformat — dieselbe Topologie
  wie beim bzm-Board.

² Auf breiten Querformat-Leinwänden sind die drei Hinweiskreise für Buttons um die horizontale
  Mitte gruppiert. `SCREEN_WIDTH / 3` zu teilen, würde BTN_1 und BTN_3 in die falsche (mittlere)
  Spalte legen. Diese Boards verwenden stattdessen den Mittelpunkt zwischen benachbarten
  Kreiszentren als Spaltengrenze.

---

## Architekturübersicht

```mermaid
graph LR
    subgraph "Datenmodell des Menüs"
        MIT["menu_item_t\nlabel · action · color"]
        ITEMS["menu_items[MENU_MAX_ITEMS]"]
        IDX["menu_selected\nmenu_count"]
        MIT --> ITEMS
        IDX --> ITEMS
    end

    subgraph "Navigation"
        MV["menu_move(direction)\n±1, läuft um"]
        MS["menu_select(index)\nlöscht Status\nzeichnet Alt+Neu neu"]
        MV --> MS
    end

    subgraph "Vollständiges Neuzeichnen"
        DM["draw_menu()"]
        DH["draw_header()"]
        DMI["draw_menu_item(i)"]
        DSD["draw_sd_indicators()"]
        DFZ["draw_footer_zone()"]
        DBH["draw_button_hints()"]
        DM --> DH
        DM --> DMI
        DM --> DSD
        DM --> DFZ
        DM --> DBH
    end

    subgraph "Status"
        SS["show_status(msg, color)"]
        CS["clear_status()"]
        SS --> DFZ
        CS --> DFZ
    end

    subgraph "Button-Hinweise"
        DBA["draw_button_hint_at(cx,cy,btn,color)"]
        DBP["draw_button_hint_pressed(btn)"]
        DC["draw_circle()"]
        DUA["draw_up_arrow()"]
        DDA["draw_down_arrow()"]
        DCK["draw_check_mark()"]
        DBH --> DBA
        DBP --> DBA
        DBA --> DC
        DBA --> DUA
        DBA --> DDA
        DBA --> DCK
    end

    subgraph "Eingabe (aus factory_input_dispatch)"
        DB["dispatch_button(btn)"]
        DB --> MV
    end

    MS --> DMI
    ITEMS --> DM
    IDX --> MS
```

---

## Aufbau des Bildschirms

Jedes Board rendert dieselbe logische Bildschirmstruktur. Die folgenden Pixelwerte verwenden das
PiBot-Handbediengerät (240×320) als Referenz; andere Boards skalieren proportional.

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════════╗│  double-border outline
│  ║  Recovery v1.x.y (cyan)         ║│  y≈10–13  draw_header()
│  ╚══════════════════════════════════╝│
│  ─────────────────────────── (gray) │  y≈30–40  separator
│  Active: app0 (yellow)              │  y≈40–53  OTA label
│  SD: FW RES (green/cyan)            │  y≈61–81  SD indicators
│  ─────────────────────────── (gray) │  y≈78–104 separator
│                                     │
│ ┌ menu item 0 (highlight box) ──── ┐│  MENU_START_Y
│ │  Boot app0 ◀ selected (bright)  ││  MENU_ITEM_H per row
│ └────────────────────────────────── ┘│
│   SD -> app0 (green)                │  draw_menu_item()
│   SD -> app1 (green)                │
│   SD -> resources (cyan)            │
│                                     │
│  ─────────────────────────── (gray) │  STATUS_Y - 5
│  Power off to cancel (dark gray)    │  STATUS_Y  draw_footer_zone()
│  ─────────────────────────── (gray) │  BTN_HINT_BASE_Y - 1
│                                     │
│   ╭───╮      ╭───╮      ╭───╮      │  draw_button_hints()
│   │ ↑ │(blu) │ ↓ │(blu) │ ✓ │(grn) │  BTN_HINT_CY
│   ╰───╯      ╰───╯      ╰───╯      │
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

---

## Datenstrukturen

### `menu_item_t`

Identisch in der `main.c` jedes Boards definiert:

```c
typedef struct {
    const char *label;    /* Display string (e.g. "Boot app0", "SD -> app0") */
    menu_action_t action; /* Which action execute_selected_action() will run  */
    uint16_t color;       /* RGB565 text color when the item is NOT selected  */
} menu_item_t;
```

### `menu_action_t` (enum)

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,        /* esp_ota_set_boot_partition("app0") + restart  */
    MENU_ACTION_BOOT_APP1,        /* same for "app1" (only on 8 MB boards)          */
    MENU_ACTION_SD_UPDATE_APP0,   /* OTA flash esp3dfw.bin → app0                  */
    MENU_ACTION_SD_UPDATE_APP1,   /* OTA flash esp3dfw.bin → app1                  */
    MENU_ACTION_SD_UPDATE_RES,    /* Raw-write ui_resources.bin → ui_resources part */
} menu_action_t;
```

### Globaler Menüstatus (file-statisch)

| Variable | Typ | Zweck |
|---|---|---|
| `menu_items[]` | `menu_item_t[MENU_MAX_ITEMS]` | Bei Start durch `app_main` gefüllt |
| `menu_count` | `int` | Anzahl gültiger Einträge (2–5 je nach Partitionen / SD) |
| `menu_selected` | `int` | Index des aktuell hervorgehobenen Elements |
| `last_status_msg[]` | `char[40]` | Beibehaltener Status-String für `draw_footer_zone` |
| `last_status_color` | `uint16_t` | RGB565-Farbe, zugeordnet zu `last_status_msg` |

---

## Layout-Konstanten (boardspezifisch)

Die `main.c` jedes Boards definiert seinen eigenen Block mit Layout-Konstanten. Dies sind die
einzigen Unterschiede zwischen den Board-Implementierungen.

| Konstante | Zweck | pibot (240 px) | bzm (320 px) | hmi/070c (272 px) | zx3d (480 px) |
|---|---|---|---|---|---|
| `MENU_START_Y` | Y des ersten Menüelements | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | Zeilenhöhe (px) | 30 | 40 | 34 | 34 |
| `MENU_PAD_X` | Abstand links/rechts | 15 | 20 | 20 | 20 |
| `FONT_WIDTH` | px pro Zeichen | 8 | 11 | 12 | 8 |
| `FONT_HEIGHT` | px pro Zeile | 16 | 21 | 24 | 16 |
| `BTN_CIRCLE_R` | Radius des Kreisicons | 20 | 27 | 30 | 22 |
| `BTN_HINT_H` | Gesamthöhe der Hinweisleiste | 49 | 63 | 69 | 53 |
| `BTN_HINT_CX1/2/3` | X-Mitten der Icons | ±75 vom Zentrum | ±100 | ±100 | ±100 |

> `STATUS_Y = SCREEN_HEIGHT - <margin> - BTN_HINT_H`  
> `BTN_HINT_H = 2 * BTN_CIRCLE_R + 9` (Trenner + Abstand + Durchmesser + Abstand + Rahmen)

### Farbpalette (auf allen Boards identisch)

| Konstante | RGB565-Wert | Verwendung |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` dunkelblau | Hintergrundfeld des ausgewählten Elements |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` hellblau | Beschriftungstext des ausgewählten Elements |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` blau | Hinweiskreise für die Buttons Auf / Ab |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` grün | Hinweiskreis für die Taste OK / Select |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` violett | Visuelles Feedback bei Touch |

---

## Funktionsreferenz

### Navigation

#### `menu_select(int index)`

Setzt `menu_selected` auf `index`, löscht eine ausstehende Statusmeldung und führt ein
**partielles Neuzeichnen** durch — nur die zuvor ausgewählte und die neu ausgewählte Zeile werden
neu gezeichnet. Dadurch wird ein vollständiges Aktualisieren des Bildschirms bei jedem
Tastendruck vermieden.

```
menu_select(index)
  ├── clear_status()        if a status message is pending
  ├── draw_menu_item(old)   repaint the deselected row
  └── draw_menu_item(new)   repaint the newly selected row
```

#### `menu_move(int direction)`

Verschiebt die Auswahl um `+1` (nach unten) oder `-1` (nach oben), mit Umbruch an den
Listenenden.

```c
target = menu_selected + direction;
if (target < 0)             target = menu_count - 1;   /* wrap to bottom */
if (target >= menu_count)   target = 0;                /* wrap to top    */
menu_select(target);
```

---

### Darstellung

#### `draw_menu()`

Vollständiges Neuzeichnen des Bildschirms. Wird beim Start, nach einem fehlgeschlagenen
Flash-Vorgang und im Snapshot-System beim Aufnehmen eines unverarbeiteten Screenshots
aufgerufen.

```
draw_menu()
  ├── draw_header()              clear + title + top separator
  ├── gfx_draw_string(…)        "Active: <ota_label>" in yellow
  ├── draw_sd_indicators()      "SD: FW RES" availability badges
  ├── gfx_hline(…)              section separator
  ├── draw_menu_item(0..N-1)    all visible items
  ├── gfx_hline(…)              footer separator
  ├── draw_footer_zone()        status message or "Power off to cancel"
  └── draw_button_hints()       virtual button icon bar
```

#### `draw_header()`

1. `gfx_clear(COLOR_BLACK)` — vollständiges Löschen des Bildschirms
2. Zwei `gfx_rect()`-Aufrufe — dekorative weiße Umrandung mit doppelter Linie
3. `gfx_draw_string()` — "Recovery `VERSION_BOOTLOADER`" zentriert in Cyan
4. `gfx_hline()` — graue horizontale Trennlinie unter dem Titel

#### `draw_menu_item(int index)`

Zeichnet eine einzelne Zeile neu. Das ausgewählte Element erhält eine
Hervorhebungsbox mit doppelter Umrandung (`MENU_HIGHLIGHT`) und helle Schrift
(`MENU_HIGHLIGHT_TXT`); nicht ausgewählte Elemente verwenden das `.color`-Feld des
Elements.

```
draw_menu_item(index)
  ├── gfx_fill_rect(…)     clear the row background
  ├── if selected:
  │   ├── gfx_rect(…)      outer highlight border (MENU_HIGHLIGHT)
  │   └── gfx_rect(…)      inner highlight border, 1 px inset
  └── gfx_draw_string(…)   label text (MENU_HIGHLIGHT_TXT or item.color)
```

#### `draw_sd_indicators()`

Liest die dateistatischen Flags `sd_has_fw` und `sd_has_res` (gesetzt von `probe_sd_files()`
in [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md))
und rendert die Tags "FW" (grün) und/oder "RES" (cyan), rechtsbündig innerhalb der Kopfbereichszone.

#### `draw_footer_zone()`

Rendert entweder:
- die aktuelle `last_status_msg` in `last_status_color`, wenn ein Status gesetzt ist, oder
- den standardmäßig abgedunkelten Hinweis "Power off to cancel", wenn kein Status aktiv ist.

Diese Funktion wird sowohl von `show_status()` / `clear_status()` für sofortige
Aktualisierungen **als auch** von `draw_menu()` während vollständiger Neuz(eich)nungen aufgerufen,
damit die Statuszeile immer konsistent bleibt.

### Statusverwaltung

#### `show_status(const char *msg, uint16_t color)`

Speichert `msg` und `color` in den file-statischen Puffern und ruft anschließend sofort
`draw_footer_zone()` auf. Wird von Update-Aktionen verwendet, um Fortschritt oder Fehler zu melden,
ohne ein vollständiges Neuzeichnen des Bildschirms auszulösen.

#### `clear_status()`

Setzt `last_status_msg[0]` auf null und zeichnet die Fußzeilenzone neu. Wird automatisch von
`menu_select()` aufgerufen, sobald der Benutzer den Cursor bewegt, nachdem eine Fehlermeldung
erscheinen konnte.

---

### Zeichnen der Button-Hinweise

Die Button-Hinweisleiste ist der untere Streifen des Bildschirms. Sie zeigt immer drei Kreisicons:
**↑** (BTN_1, blau), **↓** (BTN_2, blau), **✓** (BTN_3, grün).

#### `draw_button_hints()`

Zeichnet die Trennlinie bei `BTN_HINT_BASE_Y` und ruft dann `draw_button_hint_at()` für jede der
drei festen Positionen auf (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`).

#### `draw_button_hint_at(int cx, int cy, button_id_t btn, uint16_t color)`

Zeichnet ein vollständiges Icon:
1. Zwei konzentrische Kreise mit dem Radius R und R-1 — doppelt gezeichnete Kontur
2. Leitet an `draw_up_arrow`, `draw_down_arrow` oder `draw_check_mark` weiter

Alle Icon-Primitiven verwenden `gfx_hline()`-Aufrufe mit pixelgenauen Koordinaten, die auf
`BTN_CIRCLE_R` des Boards skaliert sind. Die Koordinatentabellen sind von Hand für jede Board-Variante
abgestimmt (unterschiedliche Skalierungsfaktoren relativ zum pibot-Referenzwert r=20).

#### `draw_button_hint_pressed(button_id_t btn)`

Färbt einen einzelnen Hinweis unmittelbar beim Niederdrücken in `BTN_PRESSED_COLOR` (violett) ein.
Der Aufrufer stellt die normalen Farben nach kurzer Verzögerung mit `draw_button_hints()` wieder her:

```
touch press detected
  ├── draw_button_hint_pressed(vbtn)   violet flash (instant)
  ├── buzzer_beep_short()              audible click
  ├── vTaskDelay(80 ms)               hold feedback visible
  ├── draw_button_hints()             restore blue/green colors
  └── dispatch_button(vbtn)           execute the action
```

---

### Icon-Primitiven

Alle drei Icon-Funktionen nehmen `(cx, cy)` als **Mittelpunkt** des umgebenden Kreises an.

#### `draw_up_arrow(int cx, int cy, uint16_t color)`

Pixelgezeichneter Pfeil nach oben: eine 7 Zeilen hohe Pfeilspitze (die von der Spitze aus breiter wird) über einem 10 Zeilen langen Schaft. Die Koordinaten werden relativ zum pibot-Referenzwert r=20 mit ×4/3 (bzm) oder ×1.5 (hmi / 070c) skaliert.

#### `draw_down_arrow(int cx, int cy, uint16_t color)`

Spiegelung des Pfeils nach oben: 10 Zeilen Schaft oben + 7 Zeilen Pfeilspitze, die sich zu einer Spitze verjüngt.

#### `draw_check_mark(int cx, int cy, uint16_t color)`

Ein Häkchen mit zwei Armen (✓): ein kurzer linker Arm, der schräg nach unten rechts zu einem Scheitelpunkt führt, dazu ein langer rechter Arm, der schräg nach oben rechts verläuft. Gerendert wird mit horizontalen Scanlines von 3–4 px Dicke plus einer Verbindungszeile am Scheitelpunkt für visuelle Kontinuität.

#### `draw_circle(int cx, int cy, int r, uint16_t color)`

Standard-Midpoint-Kreisalgorithmus — zeichnet Scanlines aus einzelnen Pixeln und nutzt dabei die 8-fache Oktantensymmetrie. Wird pro Button-Hinweis zweimal aufgerufen (Radius R und R-1), um eine zwei Pixel breite Kontur zu erzeugen.

---

## Touch-Trefferprüfung

`touch_hint_hit_test(int x, int y)` (definiert in
[`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md))
wandelt eine rohe Touch-Koordinate in einen `button_id_t` um. Für jeden Touch
oberhalb von `BTN_HINT_BASE_Y` gibt es `BTN_NONE` zurück.

Je nach Canvas-Geometrie werden zwei Strategien für Spaltengrenzen verwendet:

### Strategie mit Bildschirm-Dritteln (Hochformat-Boards: pibot, bzm)

```c
int col_w = SCREEN_WIDTH / 3;
if (x < col_w)       return BTN_1;
if (x < 2 * col_w)   return BTN_2;
return BTN_3;
```

Funktioniert korrekt, wenn die Icons gleichmäßig über die gesamte Bildschirmbreite verteilt sind.

### Mittelstrategie (breite Querformat-Boards: hmi, 070c, zx3d)

```c
int b12 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int b23 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
if (x < b12)   return BTN_1;
if (x < b23)   return BTN_2;
return BTN_3;
```

Erforderlich, weil auf Leinwänden mit 480–800 px Breite die drei Icons nahe der horizontalen Mitte
geballt sind (±100 px). Eine Einteilung in Bildschirm-Drittel würde BTN_1 und BTN_3 dem schmalen
mittleren Bereich zuordnen.

---

## Datenfluss: Haupt-Event-Loop

```mermaid
sequenceDiagram
    participant Main as app_main-Schleife
    participant ENC as encoder_read()
    participant BTN as button_wait_press()
    participant TCH as touch_read()
    participant MENU as Menüsystem
    participant ACT as factory_update_actions

    Main->>ENC: poll (nicht blockierend)
    alt Drehung im Uhrzeigersinn
        ENC-->>Main: +1
        Main->>MENU: menu_move(-1)  [hoch]
    else Drehung gegen den Uhrzeigersinn
        ENC-->>Main: -1
        Main->>MENU: menu_move(+1)  [runter]
    end

    Main->>BTN: button_wait_press(100 ms timeout)
    alt Physische Taste gedrückt
        BTN-->>Main: BTN_1 / BTN_2 / BTN_3
        Main->>MENU: dispatch_button(btn)
    end

    Main->>TCH: touch_read() (nicht blockierend)
    alt Neues Touch-Down-Ereignis
        TCH-->>Main: touch_point_t {x, y, pressed=true}
        Main->>MENU: touch_hint_hit_test(x, y)
        alt Berührung innerhalb der Schaltflächenleiste
            MENU-->>Main: BTN_1 / BTN_2 / BTN_3
            Main->>MENU: draw_button_hint_pressed()
            Main->>Main: vTaskDelay(80 ms)
            Main->>MENU: draw_button_hints()
            Main->>MENU: dispatch_button(vbtn)
        end
    end

    MENU->>ACT: execute_selected_action()
    ACT-->>MENU: show_status() oder draw_menu()
```

---

## Diagramm der Komponenteninteraktion

```mermaid
graph LR
    subgraph "factory_menu_system"
        MENU["draw_menu()\ndraw_menu_item()\nmenu_move()\nmenu_select()\nshow_status()\nclear_status()"]
        BTNH["draw_button_hints()\ndraw_button_hint_at()\ndraw_button_hint_pressed()"]
        ICONS["draw_up_arrow()\ndraw_down_arrow()\ndraw_check_mark()\ndraw_circle()"]
        BTNH --> ICONS
    end

    subgraph "factory_graphics"
        GFX["gfx_clear()\ngfx_draw_string()\ngfx_fill_rect()\ngfx_rect()\ngfx_hline()"]
    end

    subgraph "factory_input_dispatch"
        DISP["dispatch_button()\ntouch_hint_hit_test()"]
    end

    subgraph "factory_update_actions"
        UPD["execute_selected_action()\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()\nprobe_sd_files()"]
    end

    subgraph "factory_visual_feedback"
        VFB["draw_flashing_screen()\ndraw_progress()\ndraw_result()"]
    end

    subgraph "factory_snapshot"
        SNAP["snapshot_take()\nsnapshot_check()"]
    end

    MENU -- gfx_* primitives --> GFX
    BTNH -- gfx_hline --> GFX
    ICONS -- gfx_hline --> GFX
    DISP -- "menu_move()\nexecute_selected_action()" --> MENU
    UPD -- "show_status()\ndraw_menu() on failure" --> MENU
    UPD -- "sd_has_fw / sd_has_res flags" --> MENU
    SNAP -- "draw_menu() inside snapshot_take()" --> MENU
    UPD --> VFB
```

---

## Startablauf: Menüaufbau

`app_main()` (siehe [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md))
initialisiert die Hardware und baut das Menü anschließend dynamisch auf Basis der verfügbaren
Partitionen auf:

```mermaid
flowchart TD
    A["restore_otadata_from_backup()"]
    B["Hardware-Initialisierung\n(Display · Tasten · Encoder · Touch · Summer)"]
    C{"app1-Partition\nvorhanden?"}
    D["menu_items:\n+ Boot app0 (weiß)"]
    E["+ Boot app1 (weiß)"]
    F["+ SD → app1 (grün)"]
    G["+ SD → app0 (grün)"]
    H["+ SD → Ressourcen (cyan)\nimmer zuletzt"]
    I["probe_sd_files()\nsetzt sd_has_fw / sd_has_res"]
    J["draw_menu()  ← erstes vollständiges Rendern"]
    K["Haupt-Abfrageschleife betreten"]

    A --> B --> C
    C -- ja --> D --> E --> G --> F --> H --> I --> J --> K
    C -- nein  --> D --> G --> H --> I --> J --> K
```

Die Farben der Menüpunkte vermitteln den Risikostufen der einzelnen Aktionen auf einen Blick:

| Farbe | Bedeutung |
|---|---|
| **Weiß** | Boot-Partition — sicher, kein Flash-Schreibvorgang |
| **Grün** | Firmware von SD flashen — ersetzt die App-Partition |
| **Cyan** | Ressourcen von SD flashen — ersetzt die `ui_resources`-Partition |

---

## Snapshot-Integration

Wenn `ENABLE_SNAPSHOT` einkompiliert ist, löst `snapshot_take()` (siehe
[`factory_app_core_factory_snapshot.md`](factory_sdcard.md))
ein vollständiges Neuzeichnen des Bildschirms durch `draw_menu()` oder das Flash-Bildschirm-Paar aus.
Da alle Zeichnungen dieselben `gfx_*`-Primitiven verwenden, erfasst die Snapshot-Datei
genau das, was auf dem Bildschirm zu sehen ist, einschließlich der aktuellen Auswahlmarkierung und der Statusmeldung.

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (BOOT-Taste)
    participant SNAP as factory_snapshot
    participant MENU as Menüsystem
    participant GFX as factory_graphics
    participant LCD as LCD-Panel
    participant FILE as sdcard snap.raw

    GPIO->>SNAP: logic-low (50 ms entprellt)
    SNAP->>GFX: gfx_snapshot_begin(filepath)
    Note over GFX: Öffnet FILE und fängt alle gfx_*-Aufrufe ab
    SNAP->>MENU: draw_menu()
    MENU->>GFX: gfx_clear / gfx_draw_string / gfx_hline
    GFX->>FILE: Rohe RGB565-Pixel schreiben
    GFX->>LCD: An das Panel senden (normaler Anzeigepfad)
    SNAP->>GFX: gfx_snapshot_end()
    Note over GFX: Schließt FILE und stellt den Normalmodus wieder her
```

Das Tool `snap2png.py` in `Factory/tools/raw2png/` jedes Boards konvertiert `.raw`-Dateien
in anzeigbare PNGs.

---

## Fehlerbehandlung und Wiederherstellung

| Szenario | Reaktion des Menüsystems |
|---|---|
| Update-Aktion ruft `show_status("…", COLOR_RED)` auf | Fußzeile wird rot neu gezeichnet; die nächste Cursorbewegung löscht automatisch via `clear_status()` |
| Flash-Aktion schlägt fehl | `draw_menu()` vollständiges Neuzeichnen + `show_status("FAILED! …", COLOR_RED)` |
| Display-Initialisierung in `app_main` schlägt fehl | `abort()` — das Menü startet nie |
| SD fehlt beim Start | `probe_sd_files()` lässt `sd_has_fw/res = false`; die SD-Zeile zeigt nichts an |
| SD wird nach dem Start entfernt | Update-Aktion meldet `"No SD card!"` via `show_status()` |
| Zielpartition nicht gefunden | Update-Aktion meldet `"Partition not found!"` via `show_status()` |

Die Statuszeile in der Fußzeile ist der einzige Rückkanal zwischen den Update-Aktionen
und dem Menü. Jeder Fehlerpfad ruft schließlich `draw_menu()` auf, um einen sauberen,
interaktiven Zustand für die nächste Benutzeraktion wiederherzustellen.

---

## Wichtige Designentscheidungen

1. **Kein LVGL / keine RTOS-Tasks** — Die Factory-App ist ein privilegiertes
   Wiederherstellungswerkzeug, das auch dann funktionieren muss, wenn die
   Haupt-Firmware beschädigt ist. Sie verwendet die rohe `gfx_*`-Ebene direkt und
   führt alles in einem einzigen FreeRTOS-Task aus.

2. **Teilweises Neuzeichnen bei der Navigation** — `menu_select()` zeichnet nur die
   beiden betroffenen Zeilen neu. Ein vollständiges `draw_menu()` ist der
   Initialisierung, der Wiederherstellung nach einer Aktion und der Snapshot-Aufnahme
   vorbehalten, damit die Weboberfläche auf langsamen SPI-Panels reaktionsfreudig
   bleibt.

3. **Einheitlicher Eingabepfad** — `dispatch_button()` akzeptiert sowohl physische
   Tasten-IDs als auch virtuelle Tasten-IDs, die von `touch_hint_hit_test()`
   aufgelöst werden. Die Reaktion ist unabhängig von der Eingabequelle (physische
   Taste, Encoder oder Touch) identisch.

4. **Board-Portabilität durch Konstanten, nicht durch `#ifdef`s** — Die gesamte
   Menülogik ist pro Board dupliziert, wobei nur der Layout-Konstantenblock
   unterschiedlich ist. Dadurch lassen sich board-spezifische Layout-Probleme
   trivial lokalisieren, und es werden komplexe bedingte Kompilierungen innerhalb der
   Zeichenfunktionen vermieden.

5. **Touch-Trefferzonen größer als die gezeichneten Kreise** — `touch_hint_hit_test()`
   deckt die volle Höhe der Hinweisleiste und ein großzügiges horizontales Band um
   jedes Symbol ab, sodass sie auf kleinen Touchscreens ohne präzises Zielen leicht
   zu tippen sind.

6. **Statusbeständigkeit über teilweises Neuzeichnen hinweg** — `last_status_msg[]`
   und `last_status_color` sind file-statisch. `draw_footer_zone()` liest immer daraus,
   sodass die Statuszeile teilweises Neuzeichnen durch `draw_menu_item()` übersteht und
   in `snapshot_take()` korrekt wiedergegeben wird.
