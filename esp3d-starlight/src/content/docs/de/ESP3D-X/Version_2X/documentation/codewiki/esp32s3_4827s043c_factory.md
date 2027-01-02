---
title: "esp32s3_4827s043c_factory"
---

# esp32s3_4827s043c_factory

Das Modul `esp32s3_4827s043c_factory` ist die **Werkstoff-/Wiederherstellungs-Partitionsanwendung** für das Board ESP32-S3 4827S043C — ein 4,3″ kapazitives Touch-Display-Panel auf Basis des ILI9485-RGB-Controllers und des GT911-I2C-Touch-ICs. Es stellt ein eigenständiges, per Touch navigierbares Firmware-Wiederherstellungsmenü bereit, das die OTA-Partitions der Hauptanwendung und die Datenpartition `ui_resources` direkt von einer microSD-Karte neu flashen kann. Da diese Board-Variante ohne physische Tasten, ohne Summer und ohne Drehgeber ausgeliefert wird (alle Pins sind `GPIO_NUM_NC`), erfolgt die gesamte Navigation ausschließlich über drei virtuelle Button-Bereiche, die unten auf dem Bildschirm dargestellt werden.

---

## Inhaltsverzeichnis

1. [Position des Moduls im System](#1-position-des-moduls-im-system)
2. [Hardware-Kontext](#2-hardware-kontext)
3. [Modularchitektur](#3-modularchitektur)
4. [Werkstattanwendung (`Factory/main/`)](#4-factory-anwendung-factorymain)
   - 4.1 [Initialisierungsablauf](#41-initialisierungsablauf)
   - 4.2 [Wiederherstellung des OTA-Backups](#42-wiederherstellung-des-ota-backups)
   - 4.3 [Menüsystem](#43-menüsystem)
   - 4.4 [Touch-Navigation](#44-touch-navigation)
   - 4.5 [Flash-Aktion für die Firmware](#45-firmware-flash-aktion)
   - 4.6 [Flash-Aktion für die Ressourcen](#46-aktion-zum-flashen-der-ressourcen)
   - 4.7 [Snapshot-Subsystem (optional)](#47-snapshot-subsystem-optional)
5. [Grafikebene (`gfx.c`)](#5-grafik-layer-gfxc)
6. [Peripherie-Treiber](#6-periphere-treiber)
   - 6.1 [Touch — GT911 (I2C)](#61-touch--gt911-i2c)
   - 6.2 [SD-Karte (SPI)](#62-sd-karte-spi)
   - 6.3 [Tasten](#63-tasten)
   - 6.4 [Summer](#64-summer)
   - 6.5 [Drehgeber](#65-drehgeber)
   - 6.6 [Logging-Gate (`factory_log.h`)](#66-logging-gate-factory_logh)
7. [Board Support Package (`components/bsp/`)](#7-board-support-package-componentsbsp)
   - 7.1 [Display-Initialisierung — ILI9485 RGB](#71-displayinitialisierung--ili9485-rgb)
   - 7.2 [VSYNC-synchronisierter Flush](#72-vsync-synchronisierter-flush)
   - 7.3 [LVGL-Initialisierung](#73-lvgl-initialisierung)
   - 7.4 [Touch-Read-Callback](#74-touch-lese-callback)
   - 7.5 [Benutzerdefinierte Control-Events](#75-benutzerdefinierte-steuerungseignisse)
8. [Builtsystem (`build_scripts/`)](#8-build-system-build_scripts)
9. [Flash-Map und OTA-Layout](#9-flash-map-und-ota-layout)
10. [Datenflussdiagramme](#10-datenflussdiagramme)
11. [Verwandte Module](#11-verwandte-module)

---

## 1. Position des Moduls im System

Dieses Modul ist ein **Untermodule** des Board-Ziels `esp32s3_4827s043c` und eines von drei Submodulen, die das vollständige Board-Paket bilden:

```mermaid
graph TD
    esp32s3_4827s043c["esp32s3_4827s043c<br/>(Wurzelverzeichnis des Boards)"]
    esp32s3_4827s043c_factory["esp32s3_4827s043c_factory<br/>(dieses Modul - Factory/main/)"]
    esp32s3_4827s043c_bsp["esp32s3_4827s043c_bsp<br/>(components/bsp/)"]
    esp32s3_4827s043c_build["esp32s3_4827s043c_build_scripts<br/>(build_scripts/)"]

    esp32s3_4827s043c --> esp32s3_4827s043c_factory
    esp32s3_4827s043c --> esp32s3_4827s043c_bsp
    esp32s3_4827s043c --> esp32s3_4827s043c_build
```

Die Factory-App ist **von der Haupt-Firmware getrennt**. Sie liegt in der `factory`-OTA-Partition des ESP32-S3 und wird nur über den Software-Trigger `[ESP444]FACTORY` aufgerufen, den die Haupt-Firmware sendet (siehe `esp444.cpp`). Auf diesem Board gibt es keinen eigenen Bootloader-Hook — das Board hat keine physische Taste, die man beim Einschalten gedrückt halten könnte, daher ist `ENABLE_CUSTOM_BOOT_LOADER` in `CMakeLists.txt` auf `OFF` gesetzt. Die Haupt-Firmware selbst sichert den Zustand der OTA-Partition, bevor sie das Boot-Ziel wechselt.

Im Gegensatz dazu stehen Boards, die **einen** eigenen Bootloader-Hook haben (z. B. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), bei denen der Benutzer beim Einschalten eine physische Taste gedrückt halten kann, um in die Wiederherstellung zu gelangen — siehe [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Hardware-Kontext

| Merkmal | Wert |
|---|---|
| SoC | ESP32-S3 (Dual-Core Xtensa LX7, 240 MHz) |
| Display-Panel | ILI9485 — 480 × 272 physisch (RGB-parallel) |
| Logische Ausrichtung | um 90° gedreht → 272 × 480 Hochformat-Leinwand |
| Touch-IC | Goodix GT911 (kapazitiv, I2C) |
| Physische Tasten | **Keine** — alle `GPIO_NUM_NC` |
| Drehgeber | **Keiner** — alle `GPIO_NUM_NC` |
| Buzzer | **Keiner** — `GPIO_NUM_NC` |
| SD-Karte | SPI (dedizierter SPI-Host) |
| PSRAM | Ja — LVGL-Zeichenpuffer in SPIRAM alloziert |

Das Panel ist im Gehäuse physisch um 90° montiert. Das Koordinatensystem von `gfx` behandelt den Bildschirm als **272 px breit × 480 px hoch** (Hochformat). Alle Layout-Konstanten in `main.c` werden von einem 320 × 480-Referenzformat (andere Boards wie `esp32_3248s035r`) mit dem Faktor `272/320 ≈ 0.85` skaliert. Werte für die Pixeldicke von Rahmen und Umrandungen (1–2 px Einrückungen) bleiben unskaliert.

---

## 3. Modularchitektur

```mermaid
graph TB
    subgraph Factory["Factory-Anwendung - Factory/main/"]
        main["main.c<br/>(app_main, Menü, Aktionen)"]
        gfx["gfx.c<br/>(Pixeldarstellung, Snapshot)"]
        touch["touch.c<br/>(GT911-Abfrage)"]
        sdcard["sdcard.c<br/>(SPI-Ein-/Aushängen)"]
        buttons["buttons.c<br/>(GPIO-Eingang, Entprellen)"]
        buzzer["buzzer.c<br/>(Bit-Bang-Piepton)"]
        encoder["encoder.c<br/>(PCNT-Quadratur)"]
        flog["factory_log.h<br/>(Log-Freigabe)"]
    end

    subgraph BSP["Board Support Package - components/bsp/"]
        board_init["board_init.c<br/>(board_init, init_lvgl usw.)"]
        ctrl_event["control_event.h<br/>(control_event_t)"]
        ctrl_types["control_types.c<br/>(control_events_init)"]
    end

    subgraph HW_Drivers["Gemeinsame Hardware-Treiber - hardware/common/drivers/"]
        gt911["touch_gt911"]
        bus_i2c["bus_i2c"]
        ili9485["disp_ili9485<br/>(RGB-Parallel)"]
        backlight["disp_backlight"]
    end

    subgraph ESP_IDF["ESP-IDF-APIs"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd (RGB-Panel)"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog

    touch --> gt911
    touch --> bus_i2c
    gfx --> ili9485

    board_init --> ili9485
    board_init --> backlight
    board_init --> gt911
    board_init --> bus_i2c
    board_init --> ctrl_types
    ctrl_types --> ctrl_event

    ili9485 --> lcd
    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    main --> ota
    main --> flash
```

---

## 4. Factory-Anwendung (`Factory/main/`)

### 4.1 Initialisierungsablauf

`app_main()` führt vor dem Betreten der Ereignisschleife die folgende Startsequenz aus:

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["ili9485_init()"]
    D --> E{Init OK?}
    E -- Nein --> ABORT["abort()"]
    E -- Ja --> F["ili9485_backlight(true) + gfx_init()"]
    F --> G["buttons_init()"]
    G --> H["encoder_init()"]
    H --> I["touch_init()"]
    I --> J["buzzer_init()"]
    J --> K["Partitionen erkennen<br/>(has_app1?)"]
    K --> L["Menüpunkte erstellen"]
    L --> M["probe_sd_files()"]
    M --> N["draw_menu()"]
    N --> O{ENABLE_SNAPSHOT?}
    O -- Ja --> P["gpio_config GPIO0<br/>(BOOT-Taste = Snapshot-Auslöser)"]
    O -- Nein --> Q
    P --> Q["Haupt-Event-Loop"]
```

Auf diesem Board erkennen `buttons_init()`, `buzzer_init()` und `encoder_init()` alle `GPIO_NUM_NC`-Pins und kehren sofort zurück, ohne einen GPIO zu konfigurieren. Anzeige und Touch sind die einzigen aktiven Peripheriegeräte.

### 4.2 Wiederherstellung des OTA-Backups

Die Haupt-Firmware (siehe `esp444.cpp`) schreibt **vor** dem Wechsel der Boot-Partition zu `factory` ein Backup der beiden OTA-Dateneinträge in einen reservierten 4-KB-Sektor. Dieses Backup liegt bei `OTADATA_BACKUP_OFFSET = 0xB000`, sicher zwischen dem Ende des Bootloaders und der Partitionstabelle bei `0xC000`. Ein 32-Bit-Magic-Word (`0xAA55AA55`) bei `+0x40` kennzeichnet ein gültiges Backup.

`restore_otadata_from_backup()` wird zu Beginn von `app_main()` ausgeführt, bevor eine Anzeige- oder Peripherie-Initialisierung erfolgt. Der Algorithmus ist:

```mermaid
flowchart TD
    R1["Magic-Wert bei BACKUP+0x40 lesen"] --> R2{magic == 0xAA55AA55?}
    R2 -- Nein --> R_SKIP["false zurückgeben"]
    R2 -- Ja --> R3["2 × 32-Byte-Einträge<br/>aus OTADATA_BACKUP_OFFSET lesen"]
    R3 --> R4{Beide Einträge 0xFF?}
    R4 -- Ja --> CLEAR["Backup-Sektor löschen → zurückgeben"]
    R4 -- Nein --> R5["OTADATA-Sektoren löschen<br/>(0x10000 + 0x11000)"]
    R5 --> R6["Nicht leere Einträge<br/>zurück nach OTADATA schreiben"]
    R6 --> CLEAR
    CLEAR["OTADATA_BACKUP_OFFSET löschen<br/>(doppeltes Wiederherstellen verhindern)"]
```

> **Kritische Einschränkung:** `esp_flash_erase_region(NULL, 0xB000, …)` zielt auf eine Adresse unterhalb der ersten VFS-Partition. Der Standard-`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` von ESP-IDF lehnt das ab. Die `sdkconfig` des Factory-Builds muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen. Das ist absichtlich — die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug mit direktem Zugriff auf den Flash-Speicher.

Wenn dieses Board auf ein neues Flash-Layout portiert wird, muss `OTADATA_BACKUP_OFFSET` neu berechnet und mit `esp444.cpp` in der Haupt-Firmware synchron gehalten werden.

### 4.3 Menüsystem

Das Menü ist ein statisch alloziertes Array aus `menu_item_t`-Strukturen, das beim Start aufgebaut wird:

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

Verfügbare Aktionen (`menu_action_t`):

| Aktion | Beschreibung |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Boot-Partition auf `app0` setzen und neu starten |
| `MENU_ACTION_BOOT_APP1` | Boot-Partition auf `app1` setzen und neu starten (wird nur angezeigt, wenn `app1` vorhanden ist) |
| `MENU_ACTION_SD_UPDATE_APP0` | `esp3dfw.bin` von SD → `app0` flashen |
| `MENU_ACTION_SD_UPDATE_APP1` | `esp3dfw.bin` von SD → `app1` flashen (wenn `app1` vorhanden ist) |
| `MENU_ACTION_SD_UPDATE_RES` | `ui_resources.bin` von SD → Partition `ui_resources` flashen |

Die SD-Karte wird beim Start geprüft und nach jeder fehlgeschlagenen Flash-Operation erneut geprüft (`probe_sd_files()`). Die SD-Anzeigen `FW` (grün) und `RES` (cyan) erscheinen im Kopfbereich, wenn die entsprechende `.bin`-Datei auf der Karte erkannt wird.

Menü-Navigationsfunktionen:

- `menu_select(index)` — verschiebt die Auswahl, zeichnet den alten und den neuen hervorgehobenen Eintrag neu und löscht jede aktive Statusmeldung.
- `menu_move(direction)` — Navigation mit Umbruch (`+1` / `-1`), ruft `menu_select` auf.
- `execute_selected_action()` — führt die aktuell hervorgehobene Aktion aus.

Die Layout-Konstanten sind auf die logische Zeichenfläche von 272 × 480 skaliert (× 0,85 gegenüber den Referenz-Boards mit 320 × 480):

| Konstante | Wert | Rolle |
|---|---|---|
| `MENU_START_Y` | 94 | Y des ersten Menüeintrags |
| `MENU_ITEM_H` | 34 | Höhe pro Eintrag |
| `MENU_PAD_X` | 20 | Horizontaler Innenabstand |
| `STATUS_Y` | `SCREEN_HEIGHT − 28 − BTN_HINT_H` | Y des Statustexts |
| `BTN_HINT_H` | `2×22 + 9 = 53` | Höhe der virtuellen Schaltflächenleiste |

Das Bildschirmlayout von oben nach unten:

```
┌──────────────────────────────────┐  ← y=0
│  "Recovery vX.Y"  (header)       │
│  ──────────────────────────────  │  ← y=40
│  Active: app0          SD: FW RES│  ← y=45 / y=68
│  ──────────────────────────────  │  ← y=88
│  [ Boot app0              ]      │  ← MENU_START_Y=94
│  [ SD -> app0             ]      │
│  [ SD -> resources        ]      │
│  ──────────────────────────────  │
│  Power off to cancel (status)    │  ← STATUS_Y
│  ══════════════════════════════  │  ← BTN_HINT_BASE_Y
│    ▲        ▼         ✓          │  ← virtual button bar
└──────────────────────────────────┘  ← y=479
```

### 4.4 Touch-Navigation

Da keine physischen Tasten vorhanden sind, werden am unteren Rand des Bildschirms drei **virtuelle Schaltflächenbereiche** gezeichnet. Jeder belegt die volle Höhe der Leiste und ein Drittel der Bildschirmbreite, wodurch die effektive Tippfläche weit größer ist als das gezeichnete Kreis-Symbol.

```mermaid
flowchart LR
    subgraph Bar["Virtuelle Button-Leiste - BTN_HINT_BASE_Y bis SCREEN_HEIGHT"]
        B1["Spalte 0 .. col_w-1<br/>▲ HOCH  (BTN_1)"]
        B2["Spalte col_w .. 2×col_w-1<br/>▼ RUNTER (BTN_2)"]
        B3["Spalte 2×col_w .. SCREEN_WIDTH<br/>✓ OK   (BTN_3)"]
    end
```

`touch_hint_hit_test(x, y)` ordnet eine Touch-Koordinate zu `BTN_1 / BTN_2 / BTN_3 / BTN_NONE` zu. Touches oberhalb von `BTN_HINT_BASE_Y` liefern immer `BTN_NONE`.

Touch-Eingaben in der Hauptschleife verwenden die Flankenerkennung (`touch_was_pressed`-Flag), um nur an der steigenden Flanke eines Drückens zu reagieren:

```mermaid
sequenceDiagram
    participant ML as Hauptschleife
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / Buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: Abfrage
    Touch-->>ML: pressed=true, x, y
    ML->>HitTest: Trefferprüfung (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)
    ML->>GFX: buzzer_beep_short() - keine Wirkung auf diesem Board
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints() - Farben wiederherstellen
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` ist der einzige vereinheitlichte Handler für beide physischen Tasten (sofern auf anderen Boards vorhanden) und für die virtuellen Touch-Tasten:

| Taste | Aktion |
|---|---|
| `BTN_1` | `menu_move(-1)` — nach oben scrollen |
| `BTN_2` | `menu_move(+1)` — nach unten scrollen |
| `BTN_3` | `execute_selected_action()` — bestätigen |

### 4.5 Firmware-Flash-Aktion

`action_sd_update(target_label)` flashet `esp3dfw.bin` von der SD-Karte in die benannte OTA-Partition mithilfe der standardmäßigen ESP-IDF-OTA-API:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{Found?}
    C -- No --> ERR1["show_status: Partition not found"]
    C -- Yes --> D["sdcard_mount()"]
    D --> E{OK?}
    E -- No --> ERR2["show_status: No SD card!"]
    E -- Yes --> F["fopen(FW_FILENAME)"]
    F --> G{File exists?}
    G -- No --> ERR3["show_status: No esp3dfw.bin"]
    G -- Yes --> H["fseek → get file size, validate"]
    H --> I{size valid?}
    I -- No --> ERR4["show_status: Invalid size"]
    I -- Yes --> J["draw_flashing_screen()"]
    J --> K["esp_ota_begin()"]
    K --> L["Read+write loop (1 KB chunks)<br/>draw_progress() per changed percent"]
    L --> M["esp_ota_end()"]
    M --> N["esp_ota_set_boot_partition()"]
    N --> O["rename esp3dfw.bin → esp3dfw.ok"]
    O --> P["sdcard_unmount()"]
    P --> Q["vTaskDelay 2 s → esp_restart()"]
    L -- read/write error --> FAIL["esp_ota_abort()<br/>rename → esp3dfw.bad<br/>probe_sd_files() + draw_menu()"]
```

Nach einem erfolgreichen Flashen wird die Quelldatei auf der SD-Karte in `esp3dfw.ok` umbenannt. Bei einem Fehlschlag lautet sie `esp3dfw.bad`. So kann der Bediener ein erfolgreiches Flashen von einem fehlgeschlagenen unterscheiden, ohne die Karte entfernen zu müssen.

### 4.6 Aktion zum Flashen der Ressourcen

`action_sd_update_res()` schreibt `ui_resources.bin` von der SD-Karte in die Datenpartition `ui_resources`. Anders als beim Flashen der Firmware verwendet sie direkt `esp_partition_erase_range` + `esp_partition_write` (kein OTA-Handle), da `ui_resources` eine rohe Datenpartition und kein OTA-Anwendungsslot ist.

Die Binärdatei beginnt mit einer 16 Byte langen Build-Header-Datei (`"ESP3"` + 12-Zeichen-Variantenzeichenfolge), die von `generate_resources.py` erzeugt wird. Die Factory-App liest diesen Header und protokolliert ihn, um bei abweichenden Varianten die Diagnose zu erleichtern, blockiert das Flashen bei einer Abweichung jedoch nicht — der Bediener muss das richtige Binärdatei vorab selbst prüfen.

Nach dem Flashen wird die Datei nach derselben Konvention wie beim Firmware-Flashen in `ui_resources.ok` oder `ui_resources.bad` umbenannt.

### 4.7 Snapshot-Subsystem (optional)

Wenn `ENABLE_SNAPSHOT` zur Compile-Zeit definiert ist, löst das Drücken von `GPIO0` (die ESP32-S3 `BOOT`-Taste, die auf dem Modul immer physisch vorhanden ist) eine vollständige Bildschirmaufnahme auf die SD-Karte aus:

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 niedrig?}
    B -- Nein --> SKIP["sofort zurückgeben"]
    B -- Ja --> C["vTaskDelay 50 ms Entprellung"]
    C --> D{Immer noch niedrig?}
    D -- Nein --> SKIP
    D -- Ja --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(snap000.raw .. snap999.raw durchsuchen)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{Flash-Vorgang aktiv?}
    I -- Ja --> J["draw_flashing_screen() + draw_progress()"]
    I -- Nein --> K["draw_menu() + show_status()"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["Warten auf Freigabe von GPIO0 + Entprellen"]
```

Das Rohdateiformat ist: `uint32_t width` + `uint32_t height` (little-endian), gefolgt von nativen RGB565-Pixeln in Zeilenreihenfolge (row-major). Ein begleitendes Python-Tool `snap2png.py` (zu finden in `Factory/tools/raw2png/` anderer Boards) wandelt diese Dateien in PNG um. Die Factory-App dieses Boards enthält dieses Tool derzeit nicht, aber das Dateiformat ist identisch.

Snapshots werden an strategischen Punkten im Flash-Loop (einmal pro Fortschrittsprozent) und im Ergebnisbildschirm erstellt, sodass der gesamte Flash-Vorgang visuell erfasst werden kann.

---

## 5. Grafik-Layer (`gfx.c`)

Der GFX-Layer ist eine schlanke, zustandslose Zeichen-API, die auf einem einzelnen statischen Zeilenpuffer `uint16_t line_buf[SCREEN_WIDTH]` arbeitet. Alle Zeichnung erfolgt Zeile für Zeile, um den Stack- und Heap-Verbrauch auf dem speicherbegrenzten ESP32-S3 zu minimieren.

```mermaid
graph LR
    caller["main.c<br/>draw_*-Funktionen"]
    gfx_api["gfx.c-API<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush() - interner Wrapper"]
    ili9485_flush["ili9485_flush()<br/>(SPI → Panel)"]
    snap_write["snap_write()<br/>(SD-Karten-Pixelschreiber)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> ili9485_flush
    gfx_flush_int -.->|"Nur ENABLE_SNAPSHOT"| snap_write
```

Alle Pixeldaten werden vor der Übertragung byte-getauscht (der ILI9485 erwartet Big-Endian-RGB565 über SPI). `snap_write()` tauscht die Bytes beim Schreiben in die Snapshot-Datei auf der SD-Karte wieder in natives RGB565 um und springt dabei für jede Zeile an den richtigen Datei-Offset.

**Zusammenfassung der GFX-API:**

| Funktion | Beschreibung |
|---|---|
| `gfx_init()` | Kein Vorgang auf diesem Board (reservierter Hook) |
| `gfx_clear(color)` | Füllt den gesamten Bildschirm mit einer Farbe, zeilenweise |
| `gfx_hline(x, y, w, color)` | Horizontale Linie, auf die Bildschirmgrenzen beschnitten |
| `gfx_vline(x, y, h, color)` | Vertikale Linie (ein einzelner Pixel-Flush pro Zeile) |
| `gfx_rect(x, y, w, h, color)` | Umrissrechteck (vier Aufrufe von h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Gefülltes Rechteck, zeilenweise |
| `gfx_draw_char(x, y, c, fg, bg)` | 8 × 16-Bitmap-Glyphe aus `font8x16` |
| `gfx_draw_string(x, y, str, fg, bg)` | Zeichenkettenausgabe durch wiederholtes `gfx_draw_char` |
| `gfx_snapshot_begin(filepath)` | Öffnet die `.raw`-Datei, schreibt einen 8-Byte-Header, füllt vorher schwarz |
| `gfx_snapshot_end()` | Leert und schließt die Snapshot-Datei |
| `gfx_snapshot_is_capturing()` | Gibt `true` zurück, solange eine Aufnahme läuft |

---

## 6. Periphere Treiber

### 6.1 Touch — GT911 (I2C)

`touch.c` ist ein dünner Wrapper über der gemeinsamen Komponente `hardware/common/drivers/touch_gt911` — derselbe Treiber, der auch im BSP der Hauptfirmware verwendet wird. Eine eigene Neimplementierung findet hier nicht statt; die gemeinsame Komponente übernimmt die I2C-Kommunikation, die Flaggen zum Tauschen/Invertieren der Koordinaten aus `hw_config.h` und die automatische Erkennung der nativen Maximalkoordinaten des Panels aus den GT911-Geräteregistern.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column */
    int16_t y;      /* display pixel row   */
} touch_point_t;
```

`touch_read()` ruft `touch_gt911_read()` auf und kopiert das Ergebnis direkt. Eine zusätzliche Skalierung der Koordinaten ist nicht erforderlich, da der GT911-Treiber die Swap-/Invert-Flags intern anwendet.

### 6.2 SD-Karte (SPI)

`sdcard.c` bindet die SD-Karte über `esp_vfs_fat_sdspi_mount()` unter `/sdcard` ein. Der SPI-Bus bleibt über Unmount-/Remount-Zyklen hinweg initialisiert, um Konflikte mit der TFT-SPI-Peripherie zu vermeiden — `spi_bus_free()` wird in `sdcard_unmount()` bewusst nicht aufgerufen. Der Bus wird nur einmal initialisiert (abgesichert durch ein `spi_bus_inited`-Flag).

Erwartete Dateien im Wurzelverzeichnis der SD-Karte:

| Dateiname | Rolle | Umbenennung nach dem Flashen |
|---|---|---|
| `esp3dfw.bin` | Haupt-Firmware-Binärdatei | → `esp3dfw.ok` (Erfolg) / `esp3dfw.bad` (Fehler) |
| `ui_resources.bin` | Partition-Image der UI-Ressourcen | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Tasten

`buttons.c` implementiert GPIO-Polling mit 50 ms Entprellzeit. Auf diesem Board sind alle drei Tastenpins `GPIO_NUM_NC`, daher erkennt `buttons_init()` eine `pin_mask` aus ausschließlich Nullen und überspringt `gpio_config()` vollständig. `button_wait_press(timeout_ms)` pollt alle 20 ms und gibt bei Timeout `BTN_NONE` zurück. Der Code ist strukturell identisch mit `pibot_pendant_v1_0`, funktioniert also unverändert, wenn diese Board-Variante je mit physischen Tasten bestückt wird.

### 6.4 Summer

`buzzer.c` verwendet Bit-Bang-Quadratwellenerzeugung mit 2700 Hz für eine Dauer von 40 ms (`buzzer_beep_short()`). Auf diesem Board gilt `BUZZER_PIN == GPIO_NUM_NC`; sowohl `buzzer_init()` als auch `buzzer_beep_short()` geben unmittelbar nach der `GPIO_IS_VALID_GPIO()`-Abfrage zurück. Die Aufrufstellen in `main.c` sind nicht konditional — sie bleiben unabhängig von der Fähigkeit des Boards unverändert.

### 6.5 Drehgeber

`encoder.c` verwendet die ESP32-S3-PCNT-Peripherie für die Quadratur-Dekodierung (4 Impulse/Rastung, 1000 ns Glitchfilter). `encoder_init()` prüft `GPIO_IS_VALID_GPIO()` für `ENCODER_A_PIN` und `ENCODER_B_PIN` und überspringt die PCNT-Konfiguration vollständig, wenn diese `GPIO_NUM_NC` sind. `encoder_read()` gibt `0` zurück, solange `s_initialized` false ist. Die Hauptschleife pollt den Encoder alle ~100 ms (gesteuert durch `button_wait_press(100)`).

### 6.6 Logging-Gate (`factory_log.h`)

Die Factory-App verwendet ein Compile-Time-Logging-Gate, das unabhängig vom Log-Level der main sdkconfig ist:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` wird durch die Option `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt` gesetzt. Warnungen (`ESP_LOGW`) und Fehler (`ESP_LOGE`) sind unabhängig von dieser Bedingung immer aktiv.

`factory_log_silence_sd_stack()` — wird am allerersten Anfang von `app_main()` aufgerufen — unterdrückt redselige Laufzeit-Logs von `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` und verwandten Tags über `esp_log_level_set()`. Dies ist getrennt von der Unterdrückung auf sdkconfig-Ebene, die auf die IDF-Meldungen des frühen Bootvorgangs angewendet wird (sie werden ausgegeben, bevor `app_main()` läuft, und sind daher zur Laufzeit nicht unterdrückbar).

---

## 7. Board Support Package (`components/bsp/`)

Das BSP wird von der **Hauptfirmware** verwendet, nicht von der Factory-App (die ihre eigenen minimalen Peripherie-Treiber aus §6 verwendet). Es wird hier dokumentiert, weil es die kanonische Hardware-Konfiguration für dieses Board definiert.

### 7.1 Displayinitialisierung — ILI9485 RGB

`board_init()` initialisiert das System in der folgenden Reihenfolge:

```mermaid
flowchart TD
    board_init --> A1["activity_manager_init()"]
    A1 --> A2["backlight_configure() + backlight_set(0)"]
    A2 --> A3["disp_ili9485_configure()"]
    A3 --> A4["init_touch_controller()"]
    A4 --> A5["init_lvgl()"]
    A5 --> A6["backlight_set(BACKLIGHT_DEFAULT_LEVEL_PCT)"]
    A6 --> A7["control_events_init()"]
```

Der ILI9485 wird über die ESP-IDF-API `esp_lcd_rgb_panel` und den gemeinsamen Treiber `disp_ili9485` aus `hardware/drivers_video_rgb/` angesteuert. Details auf Treiberebene finden Sie in [display_rgb_drivers.md](display_rgb_drivers.md).

### 7.2 VSYNC-synchronisierter Flush

Das RGB-Panel teilt sich einen einzigen Frame-Puffer zwischen der CPU und dem Display-Controller. Um Tearing zu vermeiden, synchronisiert der LVGL-Flush-Callback sich mit dem VSYNC-Interrupt des Panels mithilfe eines Paares von zwei FreeRTOS-Binär-Semaphoren:

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Render-Task (Kern 1)
    participant Flush as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]

    LVGL->>Flush: Flush-Callback aufgerufen
    Flush->>Flush: Optionales Schreiben eines Snapshots (ENABLE_SNAPSHOT)
    Flush->>Flush: RGB565-Byte-Swap (DISPLAY_SWAP_COLOR_FLAG)
    Flush->>ISR: xSemaphoreGive(sem_gui_ready)
    ISR->>Flush: xSemaphoreGive(sem_vsync_end) - wird bei VSYNC ausgelöst
    Flush->>LVGL: esp_lcd_panel_draw_bitmap()
    Flush->>LVGL: lv_display_flush_ready()
```

`sem_gui_ready` signalisiert der ISR, dass das Rendering durch die CPU abgeschlossen ist; `sem_vsync_end` signalisiert dem Flush-Callback, dass VSYNC ausgelöst wurde und der Puffer sicher an das Panel übergeben werden kann.

### 7.3 LVGL-Initialisierung

`init_lvgl()` nimmt die folgende Einrichtung vor:

1. Ruft `lv_init()` auf
2. Erstellt die Semaphore `sem_vsync_end` und `sem_gui_ready`
3. Registriert `disp_on_vsync_event` als VSYNC-Callback des RGB-Panels
4. Erstellt das LVGL-Display-Objekt mit `DISPLAY_WIDTH_PX × DISPLAY_HEIGHT_PX`
5. Reserviert ein oder zwei Zeichenpuffer aus dem **SPIRAM** (`MALLOC_CAP_SPIRAM`)
6. Konfiguriert `LV_COLOR_FORMAT_RGB565`, den partiellen Render-Modus und `lvgl_flush_cb`
7. Startet den LVGL-Tick-Zeitgeber `esp_timer` (Periode: `LVGL_TICK_PERIOD_MS`)
8. Erstellt und registriert das GT911-Touch-Eingabegerät mit einer Abtastperiode von 10 ms

### 7.4 Touch-Lese-Callback

`touch_read_cb()` überträgt die nativen GT911-Koordinaten mithilfe eines Verhältnisses zu `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` in Bildschirmpixelkoordinaten und übergibt das Ergebnis anschließend an LVGL als `LV_INDEV_STATE_PRESSED` oder `LV_INDEV_STATE_RELEASED`.

Er ist zudem mit dem **Aktivitätsmanager** verzahnt: Der erste Touch, der das Display aus dem Ruhezustand nach Bildschirm-Timeout aufweckt, wird für das Aufweckereignis verbraucht und nicht an LVGL weitergeleitet; so wird eine versehentliche Aktivierung der Benutzeroberfläche verhindert.

### 7.5 Benutzerdefinierte Steuerungseignisse

`control_events_init()` registriert drei boardspezifische LVGL-Ereigniscodes mit `lv_event_register_id()`:

| Symbol | Rolle |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Physisches Drücken des Schalters (auf diesem Board nicht bestückt) |
| `LV_EVENT_SWITCH_RELEASED` | Loslassen des physischen Schalters |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Änderung des analogen Potentiometers (nicht bestückt) |

Diese werden in `control_event_t`-Payloads durch das LVGL-Ereignissystem transportiert. Auf diesem Board sind nur Touch-Ereignisse aktiv; Schalter- und Potentiometer-Ereignisse sind für künftige Hardware-Varianten reserviert, die diese Komponenten bestücken könnten.

```c
typedef struct {
    lv_indev_t      *indev;
    uint32_t         btn_id;
    lv_indev_type_t  type;
    control_family_t family_id;
    int32_t          steps;
    uint32_t         press_duration;  /* milliseconds */
} control_event_t;
```

---

## 8. Build-System (`build_scripts/`)

Die Build-Skripte steuern alle ESP-IDF-Builds für die Firmware-Varianten dieses Boards. Es handelt sich um Python-Wrapper um `idf.py`, die pro Variante CMake-Argumente einfügen.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["argv analysieren<br/>(Variantenname, --clean, --check)"]
    parse --> lookup["Name in<br/>VARIANTS | FACTORY_VARIANTS Dict nachschlagen"]
    lookup --> dispatch{--check-Flag?}
    dispatch -- Ja --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- Nein --> build_variant["build_variant(config)"]

    build_variant --> clean{--clean-Flag?}
    clean -- Ja --> clean_dirs["clean_build_dir()<br/>installer_dir löschen"]
    clean -- Nein --> gen_res["generate_resources()<br/>(ui_resources-Partition)"]
    gen_res --> cmake_build["run_cmake_build()"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` in `variants.py` erstellt die Liste der CMake-`-D`-Flags aus `DEFAULT_OFF_CMAKE_ARGS` (alle Funktionen standardmäßig deaktiviert) sowie aus allen Funktions-Flags, die für die Variante ausdrücklich aktiviert sind — zum Beispiel `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` oder Transportauswahl-Flags.

---

## 9. Flash-Map und OTA-Layout

Die Factory-App und die Hauptfirmware teilen sich eine gemeinsame Flash-Map. Wichtige Adressen:

| Bereich | Offset | Anmerkungen |
|---|---|---|
| Bootloader | `0x0000` | Standard-IDF-Bootloader — kein benutzerdefinierter Hook auf diesem Board |
| OTA-Daten-Backup | `0xB000` | Wird von der Hauptfirmware geschrieben, bevor zur Factory gewechselt wird |
| Partitionstabelle | `0xC000` | Standard-IDF-Partitionstabelle |
| NVS | `0xD000` | Erste Partition, Beginn des vom VFS verwalteten Bereichs |
| OTA-Daten (`otadata`) | `0x10000` | Zwei 4-KB-Sektoren (Einträge bei `+0x0000` und `+0x1000`) |
| `factory`-Partition | laut Tabelle | Diese Recovery-App befindet sich hier |
| `app0`-Partition | laut Tabelle | Primärer OTA-Slot der Hauptfirmware |
| `app1`-Partition | laut Tabelle | Sekundärer Slot (falls in der Partitionstabelle vorhanden) |
| `ui_resources` | laut Tabelle | Rohdatenpartition für UI-Bilder, Schriftarten und Designs |

Der OTA-Backup-Sektor bei `0xB000` erfüllt alle Bedingungen:
- Nach dem Ende des Bootloaders
- Vor der Partitionstabelle (`0xC000`)
- Überschneidet sich mit keiner Partition (NVS beginnt bei `0xD000`)
- 4-KB-ausgerichtet

> **Hinweis zum Portieren:** Wenn sich die Größe des Bootloaders ändert (z. B. bei der Aktivierung eines benutzerdefinierten Bootloaders auf einem abgeleiteten Board), muss `OTADATA_BACKUP_OFFSET` neu berechnet und der neue Wert identisch in `Factory/main/main.c` (Factory-App) und `esp444.cpp` (Hauptfirmware) angewendet werden.

---

## 10. Datenflussdiagramme

### Gesamter Ablauf von Einstieg und Ausstieg der Recovery

```mermaid
flowchart TD
    MFW["Haupt-Firmware<br/>(läuft von app0 oder app1)"]
    ESP444["Benutzer sendet ESP444-FACTORY-Befehl"]
    Backup["Haupt-Firmware: Backup von otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["Factory-App startet<br/>(dieses Modul)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Wiederherstellungsmenü anzeigen"]

    UserBoot["Benutzer wählt: Boot appX"]
    UserFlash["Benutzer wählt: SD → appX"]
    UserRes["Benutzer wählt: SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)"]
    WriteRes["esp_partition_erase + write<br/>(Partition ui_resources)"]

    Reboot2["esp_restart() → Haupt-Firmware"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot --> Reboot2
    Menu --> UserFlash --> WriteOTA --> Reboot2
    Menu --> UserRes --> WriteRes --> Reboot2
```

### Datenfluss des SD-Updates (Firmware)

```mermaid
flowchart LR
    SD["SD-Karte<br/>esp3dfw.bin"] -->|"fread - 1-KB-Blöcke"| Buf["uint8_t buf[1024]<br/>(Stack-Puffer)"]
    Buf -->|"esp_ota_write()"| Flash["NOR-Flash<br/>Partition app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata aktualisiert"]
    OTA -->|"esp_restart()"| Boot["Beim nächsten Start: aktualisierte Firmware"]
```

---

## 11. Verwandte Module

| Modul | Beziehung |
|---|---|
| [esp32s3_4827s043c_bsp.md](esp32s3_4827s043c_bsp.md) | BSP, das von der Haupt-Firmware auf diesem Board verwendet wird — definiert die ILI9485-/GT911-/LVGL-Integration |
| [esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md) | Steuerung des Build-Systems für alle Firmware-Varianten dieses Boards |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Referenzimplementierung desselben Factory-Musters mit physischen Tasten, Summer, Encoder und ILI9341-SPI-Display |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Benutzerdefinierte Bootloader-Hooks, die den Eintritt in die Recovery durch langes Gedrückthalten der Taste ermöglichen — auf diesem Board nicht verwendet |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Gemeinsamer `disp_ili9485`-RGB-Treiber, der vom BSP verwendet wird |
| [touch_drivers.md](touch_drivers.md) | Gemeinsamer `touch_gt911`-Treiber, der sowohl von der Factory-App (`touch.c`) als auch vom BSP (`board_init.c`) verwendet wird |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | Paralleles Board mit 800 × 480 RGB-Panel (ST7262) — gleiches Factory-Muster, anderes Display |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | 7″-RGB-Panel-Variante — gleiches Factory-Muster |
