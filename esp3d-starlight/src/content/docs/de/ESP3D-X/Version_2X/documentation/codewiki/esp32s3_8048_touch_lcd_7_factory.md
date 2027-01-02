---
title: "esp32s3_8048_touch_lcd_7_factory"
---

# esp32s3_8048_touch_lcd_7_factory

Das Modul `esp32s3_8048_touch_lcd_7_factory` ist die **Factory-/Recovery-Partitions-Anwendung** für das Board ESP32-S3 8048 Touch LCD 7" — ein 7-Zoll-Board mit 800×480 RGB-Paralleldisplay und kapazitivem Touchscreen vom Typ Goodix GT911. Es läuft als unabhängige, eigenständige ESP-IDF-C-Anwendung ohne LVGL-Abhängigkeit, belegt den OTA-Slot `factory` im Flash-Speicher und stellt ein per Touch bedienbares Recovery-Menü bereit.

Die Recovery-Anwendung wird ausschließlich über einen **Software-Trigger** der Hauptfirmware aufgerufen (`[ESP444]FACTORY`-Befehl). Dieses Board hat keinen physischen Taster, daher gibt es keinen eigenen Bootloader-Hook. Die Hauptfirmware sichert `otadata`, bevor sie die Partitionen wechselt, und die Factory-Anwendung stellt es beim Start wieder her.

Seine vier Kernaufgaben sind:

1. **Wiederherstellung des OTA-Boot-Zustands** — das `otadata`-Backup wiederherstellen, das die Hauptfirmware geschrieben hat, bevor sie zur Factory-Partition gewechselt ist.
2. **Auswahl der Boot-Partition** — dem Bediener ermöglichen, den aktiven OTA-Slot (`app0` / `app1`) zu wechseln und neu zu starten.
3. **Firmware-Flashen** — `esp3dfw.bin` von der SD-Karte mit der ESP-IDF-OTA-API nach `app0` oder `app1` streamen.
4. **Flashen der UI-Ressourcen** — die Datenpartition `ui_resources` löschen und `ui_resources.bin` von der SD-Karte dorthin schreiben.

---

## Inhaltsverzeichnis

1. [Modulposition im System](#1-modulposition-im-system)
2. [Hardware-Kontext](#2-hardware-kontext)
3. [Modularchitektur](#3-modularchitektur)
4. [Factory-Anwendung (`Factory/main/`)](#4-factory-anwendung-factorymain)
   - 4.1 [Initialisierungsablauf](#41-initialisierungsablauf)
   - 4.2 [Wiederherstellung des OTA-Backups](#42-wiederherstellung-des-ota-backups)
   - 4.3 [Menüsystem](#43-menüsystem)
   - 4.4 [Touch-Navigation](#44-touch-navigation)
   - 4.5 [Firmware-Flash-Aktion](#45-flash-aktion-der-firmware)
   - 4.6 [Ressourcen-Flash-Aktion](#46-flash-aktion-für-ressourcen)
   - 4.7 [Snapshot-Subsystem (optional)](#47-snapshot-subsystem-optional)
5. [Grafikebene (`gfx.c`)](#5-grafikschicht-gfxc)
6. [Peripherie-Treiber](#6-peripherie-treiber)
   - 6.1 [Touch — GT911 (I2C)](#61-touch--gt911-i2c)
   - 6.2 [SD-Karte (SPI)](#62-sd-karte-spi)
   - 6.3 [Tasten](#63-tasten)
   - 6.4 [Buzzer](#64-buzzer)
   - 6.5 [Drehgeber](#65-drehgeber)
   - 6.6 [Logging-Gate (`factory_log.h`)](#66-logging-gate-factory_logh)
7. [CH422G-IO-Expander-Integration](#7-integration-des-ch422g-io-expanders)
8. [Build-System (`build_scripts/`)](#8-build-system-build_scripts)
9. [Flash-Map und OTA-Layout](#9-flash-map-und-ota-layout)
10. [Datenflussdiagramme](#10-datenflussdiagramme)
11. [Verwandte Module](#11-verwandte-module)

---

## 1. Modulposition im System

Dieses Modul ist ein **Untermodul** des Board-Ziels `esp32s3_8048_touch_lcd_7` und eines von drei Sub-Modulen, aus denen das vollständige Board-Paket besteht:

```mermaid
graph TD
    esp32s3_8048_touch_lcd_7["esp32s3_8048_touch_lcd_7<br/>(Board-Stammverzeichnis)"]
    esp32s3_8048_touch_lcd_7_factory["esp32s3_8048_touch_lcd_7_factory<br/>(dieses Modul - Factory/main/)"]
    esp32s3_8048_touch_lcd_7_bsp["esp32s3_8048_touch_lcd_7_bsp<br/>(components/bsp/)"]
    esp32s3_8048_touch_lcd_7_build["esp32s3_8048_touch_lcd_7_build_scripts<br/>(build_scripts/)"]

    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_factory
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_bsp
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_build
```

Die Factory-App ist **von der Hauptfirmware getrennt**. Sie liegt in der `factory`-OTA-Partition des ESP32-S3 und wird nur über den Software-Trigger `[ESP444]FACTORY` betreten, den die Hauptfirmware aussendet (siehe `esp444.cpp`). Auf diesem Board gibt es keinen eigenen Bootloader-Hook — das Board hat keine physische Taste, die beim Einschalten gedrückt werden könnte, daher ist `ENABLE_CUSTOM_BOOT_LOADER` in `CMakeLists.txt` auf `OFF` gesetzt.

Im Gegensatz dazu stehen Boards, die **einen** eigenen Bootloader-Hook **haben** (z. B. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`), bei denen der Benutzer beim Einschalten eine physische Taste gedrückt halten kann, um in die Recovery zu gelangen — siehe [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Hardware-Kontext

| Merkmal | Wert |
|---------|------|
| SoC | ESP32-S3 (Dual-Core Xtensa LX7, 240 MHz) |
| Displaypanel | ST7262-kompatibel, 800×480, 16-Bit RGB565 parallel, 7 Zoll |
| Logische Zeichenfläche | **800×480 quer** (nativ, keine Drehung in der Factory-App) |
| Touch-IC | Goodix GT911 (kapazitiv, I2C bei 0x5D oder 0x14) |
| IO-Expander | CH422G (I2C, derselbe Bus wie GT911) — SD-Karten-CS und Hintergrundbeleuchtung |
| Physische Tasten | **Keine** — `BUTTON_1/2/3_PIN` alle `GPIO_NUM_NC` |
| Drehgeber | **Keiner** — `ENCODER_A/B_PIN` alle `GPIO_NUM_NC` |
| Buzzer | **Kein** — `BUZZER_PIN` ist `GPIO_NUM_NC` |
| SD-Karten-CS | **Kein direkter GPIO** — Aktivierung über CH422G EXIO3 |
| PSRAM | Ja (wird nur von den LVGL-Puffern der Hauptfirmware verwendet, nicht von der Factory-App) |

Die Factory-App verwendet das Panel in **nativer Ausrichtung 800×480 quer** — es sind keine `swap_xy` / `mirror`-Flags gesetzt, keine Aufteilung zwischen physischer und logischer Auflösung erforderlich. Dies unterscheidet sich von einigen Schwester-Boards (z. B. `esp32s3_bzm_tft35_gt911`), die gedreht im Gehäuse des CNC-Handbediengeräts montiert sind.

> **Hinweis zur GT911-Koordinatenmeldung:** Der GT911 auf diesem Board meldet selbst `x_max` / `y_max`-Werte, die **nicht** der physischen Panelauflösung von 800×480 entsprechen. Rohkoordinaten müssen mit `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` umskaliert werden — ein Schritt, den die internen Flags des gemeinsamen `touch_gt911`-Treibers nicht automatisch übernehmen. Details siehe §6.1.

---

## 3. Modularchitektur

```mermaid
graph TB
    subgraph Factory["Factory-Anwendung - Factory/main/"]
        main["main.c<br/>(app_main, Menü, Aktionen)"]
        gfx["gfx.c<br/>(Pixeldarstellung, Snapshot)"]
        touch["touch.c<br/>(GT911-Polling-Wrapper)"]
        sdcard["sdcard.c<br/>(SPI-Ein-/Aushängen)"]
        buttons["buttons.c<br/>(GPIO-Entprellung, keine Aktion bei NC)"]
        buzzer["buzzer.c<br/>(Bit-Bang-Piepton, keine Aktion bei NC)"]
        encoder["encoder.c<br/>(PCNT-Quadraturauswertung, keine Aktion bei NC)"]
        flog["factory_log.h<br/>(Log-Gate zur Kompilierzeit)"]
    end

    subgraph SharedHW["Gemeinsame Hardware-Treiber"]
        gt911["touch_gt911<br/>(hardware/common/drivers/)"]
        bus_i2c["bus_i2c<br/>(hardware/common/drivers/)"]
        ch422g["io_ch422g<br/>(hardware/common/drivers/)"]
        st7262_drv["st7262<br/>(Factory/main/st7262.c)"]
        font["font12x24<br/>(Factory/main/)"]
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
    main --> ch422g

    touch --> gt911
    touch --> bus_i2c
    gfx --> st7262_drv
    gfx --> font
    ch422g --> bus_i2c

    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    st7262_drv --> lcd
    main --> ota
    main --> flash
```

---

## 4. Factory-Anwendung (`Factory/main/`)

### 4.1 Initialisierungsablauf

`app_main()` führt vor dem Betreten der Haupt-Ereignisschleife die folgende Startsequenz aus:

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["st7262_init()"]
    D --> E{Init OK?}
    E -- Nein --> ABORT["abort()  (zuerst 200 ms Verzögerung, um das UART zu leeren)"]
    E -- Ja --> F["st7262_backlight(true) + gfx_init()"]
    F --> G["buttons_init()  (keine Aktion: alle Pins NC)"]
    G --> H["encoder_init()  (keine Aktion: alle Pins NC)"]
    H --> I["touch_init()  ← initialisiert den I2C-Bus"]
    I --> J["io_ch422g_configure()  ← verwendet denselben I2C-Bus"]
    J --> K["buzzer_init()  (keine Aktion: Pin NC)"]
    K --> L["Partitionen erkennen (has_app1?)"]
    L --> M["Menüpunkte erstellen"]
    M --> N["probe_sd_files()"]
    N --> O["draw_menu()"]
    O --> P{ENABLE_SNAPSHOT?}
    P -- Ja --> Q["gpio_config GPIO0 (BOOT-Taste)"]
    P -- Nein --> R
    Q --> R["Haupt-Event-Schleife"]
```

**Kritische Reihenfolgebedingung:** `touch_init()` initialisiert den gemeinsamen I2C-Bus (`bus_i2c_init()`) als Nebeneffekt. `io_ch422g_configure()` **muss nach** `touch_init()` folgen — es verwendet denselben I2C-Bus und schlägt fehl, wenn es aufgerufen wird, bevor der Bus bereit ist. Ebenso muss `probe_sd_files()` nach `io_ch422g_configure()` folgen, das die CS-Leitung der SD-Karte über CH422G EXIO3 dauerhaft auf Low zieht.

### 4.2 Wiederherstellung des OTA-Backups

Die Haupt-Firmware (siehe `esp444.cpp`) schreibt **vor** dem Wechsel der Boot-Partition zu `factory` ein Backup der beiden OTA-Dateneinträge in einen reservierten 4-KB-Sektor. Dieses Backup liegt bei `OTADATA_BACKUP_OFFSET = 0xB000`, sicher zwischen dem Ende des Bootloaders und der Partitionstabelle bei `0xC000`. Ein 32-Bit-Magic-Word (`0xAA55AA55`) bei `+0x40` innerhalb des Backup-Sektors kennzeichnet ein gültiges Backup.

`restore_otadata_from_backup()` läuft ganz am Anfang von `app_main()`, vor jeder Initialisierung des Displays oder der Peripheriegeräte. Der Algorithmus ist:

```mermaid
flowchart TD
    R1["Magic bei 0xB000 + 0x40 lesen"] --> R2{magic == 0xAA55AA55?}
    R2 -- Nein --> R_SKIP["false zurückgeben (kein Backup)"]
    R2 -- Ja --> R3["2 × 32 Byte OTA-Einträge<br/>von 0xB000 lesen"]
    R3 --> R4{Sind beide Einträge vollständig 0xFF?}
    R4 -- Ja --> CLEAR["goto clear_backup"]
    R4 -- Nein --> R5["OTADATA-Sektoren löschen<br/>(0x10000 + 0x11000, je 4 KB)"]
    R5 --> R6["Nicht leere Einträge zurück<br/>nach OTADATA schreiben"]
    R6 --> CLEAR
    CLEAR["Backup-Sektor 0xB000 löschen<br/>(doppeltes Wiederherstellen beim nächsten Start verhindern)"]
    CLEAR --> DONE["true zurückgeben"]
```

> **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` erforderlich:** `esp_flash_erase_region(NULL, 0xB000, …)` zielt auf eine Adresse unterhalb der ersten ESP-IDF-Partition. Die Standardkonfiguration von ESP-IDF (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`) lehnt das ab. Das `sdkconfig` der Factory-Version muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen. Das ist absichtlich — die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug mit direktem Flash-Zugriff.

Siehe [factory_update_actions_otadata.md](factory_update_actions_otadata.md) für das boardübergreifende Design dieses Mechanismus.

### 4.3 Menüsystem

Das Menü ist ein statisch allokiertes Array aus `menu_item_t`-Strukturen, das beim Start erstellt wird:

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

Verfügbare Aktionen (`menu_action_t`):

| Aktion | Bezeichnung | Beschreibung |
|--------|-------------|--------------|
| `MENU_ACTION_BOOT_APP0` | "Boot app0" | Boot-Partition auf `app0` setzen und neu starten |
| `MENU_ACTION_BOOT_APP1` | "Boot app1" | Boot-Partition auf `app1` setzen und neu starten (nur wenn `app1` vorhanden ist) |
| `MENU_ACTION_SD_UPDATE_APP0` | "SD -> app0" | `esp3dfw.bin` von der SD-Karte nach `app0` flashen |
| `MENU_ACTION_SD_UPDATE_APP1` | "SD -> app1" | `esp3dfw.bin` von der SD-Karte nach `app1` flashen (nur wenn `app1` vorhanden ist) |
| `MENU_ACTION_SD_UPDATE_RES` | "SD -> resources" | `ui_resources.bin` von der SD-Karte in die Partition `ui_resources` flashen |

Die SD-Karte wird beim Start untersucht (`probe_sd_files()`) und nach jeder fehlgeschlagenen Flash-Operation erneut untersucht. Die SD-Anzeigen **FW** (grün) und **RES** (cyan) erscheinen im Kopfbereich, wenn die entsprechende `.bin`-Datei auf der Karte erkannt wird.

Navigationsfunktionen des Menüs:

- `menu_select(index)` — verschiebt die Auswahlmarkierung, zeichnet die alten und neuen Elemente neu und löscht jede aktive Statusmeldung.
- `menu_move(direction)` — springt am Ende um (`+1` / `-1`) und ruft `menu_select` auf.
- `execute_selected_action()` — führt die gerade markierte Aktion aus.
- `show_status(msg, color)` — zeigt eine vorübergehende Statusmeldung im Bereich der Fußzeile an.
- `clear_status()` — löscht den Status und stellt "Power off to cancel" wieder her.

Bildschirmaufbau auf der 800×480-Leinwand im Querformat:

```
┌──────────────────────────────────────────────────────────────────────┐  y=0
│             "Recovery vX.Y"          (title, centered)               │  y=13
│  ─────────────────────────────────────────────────────────────────── │  y=40
│  Active: app0                                          SD: FW RES    │  y=45/68
│  ─────────────────────────────────────────────────────────────────── │  y=88
│  [ Boot app0                                                        ] │  y=94
│  [ Boot app1                                                        ] │  y=128
│  [ SD -> app0                                                       ] │  y=162
│  [ SD -> app1                                                       ] │  y=196
│  [ SD -> resources                                                  ] │  y=230
│                  ...                                                  │
│  ─────────────────────────────────────────────────────────────────── │  STATUS_Y-7
│                    Power off to cancel                                │  STATUS_Y
│  ══════════════════════════════════════════════════════════════════ │  BTN_HINT_BASE_Y
│            ↑                  ↓                  ✓                   │  BTN_HINT_CY
└──────────────────────────────────────────────────────────────────────┘  y=479
```

Layout-Konstanten (800×480 Leinwand im Querformat, font12x24):

| Konstante | Wert | Rolle |
|----------|-------|------|
| `MENU_START_Y` | 94 | Y des ersten Menüpunkts |
| `MENU_ITEM_H` | 34 | Höhe pro Menüzeile |
| `MENU_PAD_X` | 20 | Horizontaler Abstand vom Rand |
| `FONT_WIDTH` | 12 | Breite einer Glyphenspalte (font12x24) |
| `FONT_HEIGHT` | 24 | Höhe einer Glyphenzeile (font12x24) |
| `BTN_CIRCLE_R` | 30 | Radius des Symbols der virtuellen Taste |
| `BTN_HINT_H` | 69 | Höhe der Leiste virtueller Tasten (2×30+9) |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 − 100` = 300 | X-Mittelpunkt der ↑-Taste |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 400 | X-Mittelpunkt der ↓-Taste |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 500 | X-Mittelpunkt der ✓-Taste |

### 4.4 Touch-Navigation

Alle physischen Eingangs-Pins sind `GPIO_NUM_NC` — die Navigation erfolgt ausschließlich über Touch. Drei **Bereiche virtueller Tasten** werden am unteren Rand des Bildschirms als Symbole mit Kreisumriss gezeichnet. Die effektiven Touch-Ziele werden durch die Mittelpunkte zwischen den Symbolzentren definiert:

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2 = (300 + 400) / 2 = 350
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2 = (400 + 500) / 2 = 450

x < 350         → BTN_1 (↑ Up)
350 ≤ x < 450   → BTN_2 (↓ Down)
x ≥ 450         → BTN_3 (✓ OK)
y < BTN_HINT_BASE_Y → BTN_NONE (above button bar)
```

Die Verwendung von Mitten-Grenzen anstelle von gleichen Dritteln der 800 px Bildschirmbreite ist entscheidend: Die Symbole sind innerhalb eines 200 px breiten Bands in der Bildschirmmitte gruppiert. Spalten mit gleichen Dritteln (0–267, 267–534, 534–800) würden sowohl BTN_1 (x=300) als auch BTN_3 (x=500) derselben mittleren Spalte zuordnen.

Die Touch-Eingabe in der Hauptschleife verwendet die Flankenerkennung (`touch_was_pressed`-Flag), um nur beim Druckbeginn auszulösen:

```mermaid
sequenceDiagram
    participant ML as Hauptschleife
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / Buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: poll (nicht blockierend)
    Touch-->>ML: pressed=true, x, y (neue Druckflanke)
    ML->>HitTest: Trefferprüfung (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)  [violett]
    ML->>GFX: buzzer_beep_short()  [keine Wirkung: Pin NC]
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()  [normale Farben wiederherstellen]
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` ist der einzige einheitliche Handler für physische und virtuelle Eingaben:

| Taste | Aktion |
|--------|--------|
| `BTN_1` | `menu_move(-1)` — nach oben scrollen |
| `BTN_2` | `menu_move(+1)` — nach unten scrollen |
| `BTN_3` | `execute_selected_action()` — bestätigen |

Der Encoder wird bei jedem Schleifendurchlauf ebenfalls abgefragt: CW-Drehung → `menu_move(-1)`, CCW → `menu_move(+1)`. Auf diesem Board ist der Encoder NC, daher gibt `encoder_read()` immer 0 zurück.

### 4.5 Flash-Aktion der Firmware

`action_sd_update(target_label)` flashet `esp3dfw.bin` von der SD-Karte in die benannte OTA-Partition unter Verwendung der Standard-ESP-IDF-OTA-API:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{Gefunden?}
    C -- Nein --> ERR1["show_status: Partition not found!"]
    C -- Ja --> D["sdcard_mount()"]
    D --> E{OK?}
    E -- Nein --> ERR2["show_status: No SD card!"]
    E -- Ja --> F["fopen(FW_FILENAME = /sdcard/esp3dfw.bin)"]
    F --> G{Datei vorhanden?}
    G -- Nein --> ERR3["show_status: No esp3dfw.bin on SD!"]
    G -- Ja --> H["fseek SEEK_END → fw_size, validieren"]
    H --> I{0 < size ≤ part.size?}
    I -- Nein --> ERR4["show_status: Ungültige Firmware-Größe!"]
    I -- Ja --> J["draw_flashing_screen()<br/>s_flash_title = 'Firmware wird geflasht...'"]
    J --> K["esp_ota_begin(update_part, fw_size, &handle)"]
    K --> L{OK?}
    L -- Nein --> ERR5["show_status: OTA-Start fehlgeschlagen!"]
    L -- Ja --> M["Lese-/Schreibschleife (buf[1024] auf dem Stack)<br/>draw_progress() bei jeder %-Änderung"]
    M --> N{Alle Chunks OK?}
    N -- Fehler --> FAIL["ok=false, break"]
    N -- Fertig --> O["esp_ota_end(handle)"]
    O --> P["esp_ota_set_boot_partition(update_part)"]
    P --> Q["esp3dfw.bin → esp3dfw.ok umbenennen"]
    Q --> R["sdcard_unmount()"]
    R --> S["draw_result(true, 'Success! Rebooting...')"]
    S --> T["vTaskDelay 2 s → esp_restart()"]
    FAIL --> U["esp_ota_abort(handle)<br/>Umbenennen → esp3dfw.bad<br/>sdcard_unmount()<br/>vTaskDelay 3 s<br/>probe_sd_files() + draw_menu()"]
```

### 4.6 Flash-Aktion für Ressourcen

`action_sd_update_res()` schreibt `ui_resources.bin` von der SD-Karte in die Datenpartition `ui_resources`. Verwendet werden `esp_partition_erase_range` + `esp_partition_write` (direkte Partitions-API) — nicht die OTA-API —, da `ui_resources` eine rohe Datenpartition ist und kein OTA-Anwendungsslot.

Ein 16 Byte großer Build-Header (`"ESP3"` + 12-Zeichen-Variantenzeichenfolge), der von `generate_resources.py` erzeugt wird, wird vor dem Flashen gelesen und protokolliert. Dadurch können Abweichungen bei der Variante früh erkannt werden (falscher Firmware-Typ oder falscher Transport). Das Flashen wird unabhängig davon fortgesetzt — vom Bediener wird erwartet, dass er die Binärdatei vorher überprüft.

Nach dem Flashen wird die Datei in `ui_resources.ok` (Erfolg) oder `ui_resources.bad` (Fehler) umbenannt, entsprechend der Konvention für das Flashen der Firmware.

### 4.7 Snapshot-Subsystem (optional)

Wenn `ENABLE_SNAPSHOT` zur Compile-Zeit definiert ist, löst das Drücken von `GPIO0` (die BOOT-Taste des ESP32-S3, die auf dem Entwicklungsmodul immer physisch vorhanden ist) eine vollständige Bildschirmaufnahme auf die SD-Karte aus.

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 niedrig?}
    B -- Nein --> SKIP["sofort zurückkehren (nicht blockierend)"]
    B -- Ja --> C["vTaskDelay 50 ms Entprellung"]
    C --> D{Immer noch niedrig?}
    D -- Nein --> SKIP
    D -- Ja --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(snap000..snap999.raw auf SD-Karte scannen)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{s_snap_in_flash?}
    I -- Ja --> J["draw_flashing_screen() + draw_progress(s_flash_last_percent)"]
    I -- Nein --> K["draw_menu() + show_status() wenn aktiv"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["s_snapshot_count++"]
    M --> N["Warten auf GPIO0-Freigabe + 50 ms Entprellzeit"]
```

`snapshot_check()` wird aufgerufen:
- Einmal pro Durchlauf der Hauptschleife (Menüzustand)
- Einmal beim Start jeder Flash-Aktion (vor der Fortschrittsschleife)
- Einmal pro geänderter Fortschritts-Prozentangabe innerhalb der Flash-Schleife (`s_snap_in_flash = true`)
- Einmal nach `draw_result()` (Endzustand)

Das Rohdateiformat ist für alle Boards identisch, die diese Funktion unterstützen:

```
Offset    Size    Content
0x0000    4       SCREEN_WIDTH  (uint32_t, little-endian)
0x0004    4       SCREEN_HEIGHT (uint32_t, little-endian)
0x0008    W×H×2  RGB565 pixels, row-major, native endian
```

Für dieses Board: `8 + 800 × 480 × 2 = 768 008` Bytes pro Snapshot.

> Konvertieren Sie `.raw`-Dateien mit `tools/images_converter/raw2png.py` in PNG. Das Begleitwerkzeug `snap2png.py`, das von den Schwester-Boards (`esp32s3_8048s070c`, `pibot_pendant_v1_0`) verwendet wird, befindet sich derzeit nicht im Verzeichnis `Factory/tools/` dieses Boards, akzeptiert aber dasselbe Dateiformat.

---

## 5. Grafikschicht (`gfx.c`)

Die Grafikschicht ist eine schlanke, zustandslose Zeichen-API, die auf einem einzigen statischen Puffer `uint16_t line_buf[SCREEN_WIDTH]` arbeitet (1600 Bytes bei 800 px Breite). Alle Zeichnung erfolgt zeilenweise, um den Verbrauch von Stack und Heap auf dem speicherbegrenzten ESP32-S3 zu minimieren. Es gibt keinen Framebuffer im Arbeitsspeicher.

```mermaid
graph LR
    caller["main.c<br/>draw_*-Funktionen"]
    gfx_api["gfx.c-API<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush()  interner Wrapper"]
    st7262_flush["st7262_flush()<br/>(RGB parallel → Panel)"]
    snap_write["snap_write()<br/>(Pixel-Writer für SD-Karte)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> st7262_flush
    gfx_flush_int -.->|"nur ENABLE_SNAPSHOT<br/>(s_snap_file != NULL)"| snap_write
```

Alle Pixeldaten werden vor der Übertragung byte-getauscht (die parallele RGB-Schnittstelle erwartet RGB565 in Big-Endian-Reihenfolge). `snap_write()` macht die Bytes beim Schreiben in die Snapshot-Datei auf der SD-Karte wieder in natives RGB565 um und setzt pro Zeile an den richtigen Datei-Offset an.

**Zusammenfassung der GFX-API:**

| Funktion | Beschreibung |
|----------|-------------|
| `gfx_init()` | Kein Vorgang (reservierter Hook — Snapshot auf Abruf) |
| `gfx_clear(color)` | Füllt den gesamten Bildschirm zeilenweise mit einer Farbe |
| `gfx_hline(x, y, w, color)` | Horizontale Linie, auf die Bildschirmgrenzen beschnitten |
| `gfx_vline(x, y, h, color)` | Vertikale Linie (ein einzelner Pixel pro Zeile) |
| `gfx_rect(x, y, w, h, color)` | Rahmenrechteck (vier Aufrufe von h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Gefülltes Rechteck, eine Linie pro Zeile |
| `gfx_draw_char(x, y, c, fg, bg)` | 12×24-Bitmap-Glyphe aus `font12x24` |
| `gfx_draw_string(x, y, str, fg, bg)` | Zeichenkette durch wiederholte Aufrufe von `gfx_draw_char`; stoppt am Bildschirmrand |
| `gfx_snapshot_begin(filepath)` | Öffnet die `.raw`-Datei, schreibt einen 8-Byte-Header, füllt sie vorher mit Schwarz |
| `gfx_snapshot_end()` | Schreibt den Puffer aus und schließt die Snapshot-Datei |
| `gfx_snapshot_is_capturing()` | Gibt `true` zurück, solange eine Aufnahme läuft |

Die vom Menüsystem gezeichneten Hilfspiktogramme (Kreisumrisse, Pfeile nach oben/unten, Häkchen) bestehen alle aus `gfx_hline`-Aufrufen, skaliert für den 30-px-Kreisradius auf der 800×480-Leinwand.

---

## 6. Peripherie-Treiber

### 6.1 Touch — GT911 (I2C)

`touch.c` ist ein dünner Wrapper um die gemeinsame Komponente `hardware/common/drivers/touch_gt911` — derselbe Treiber, den das BSP der Haupt-Firmware verwendet. Eine eigene Implementierung findet hier nicht statt; der gemeinsame Treiber übernimmt die I2C-Kommunikation und wendet intern die Flags `swap_xy` / `invert_x` / `invert_y` aus `hw_config.h` an.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column, 0..SCREEN_WIDTH-1 */
    int16_t y;      /* display pixel row, 0..SCREEN_HEIGHT-1   */
} touch_point_t;
```

**Das Skalieren der Koordinaten ist auf diesem Board explizit und zwingend erforderlich.** Der GT911 meldet selbst `x_max` / `y_max`-Werte, die nicht mit der physischen Panelauflösung von 800×480 übereinstimmen (~468×253 an echter Hardware gemessen). `touch_read()` wendet an:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Damit werden rohe GT911-Koordinaten auf die vollständige logische Fläche von 800×480 abgebildet. Das BSP (`board_init.c`) wendet dieselbe Skalierung in seinem `touch_read_cb` an. Auf Schwester-Boards, die denselben GT911-Treiber mit korrekter Hardwarekonfiguration verwenden (z. B. `esp32s3_4827s043c`), ist dieser Schritt nicht erforderlich.

`touch_init()` richtet als Nebeneffekt den I2C-Bus ein (`bus_i2c_init()` mit `TOUCH_I2C_PORT_IDX`, `TOUCH_I2C_SDA_PIN=8`, `TOUCH_I2C_SCL_PIN=9`, `TOUCH_I2C_FREQ_HZ=400000`). Der IO-Expander CH422G verwendet denselben I2C-Bus, weshalb `io_ch422g_configure()` **nach** `touch_init()` aufgerufen werden muss.

### 6.2 SD-Karte (SPI)

`sdcard.c` bindet die SD-Karte über `esp_vfs_fat_sdspi_mount()` unter `/sdcard` mit `SPI2_HOST` ein.

**SD_CS ist auf diesem Board kein direkter GPIO.** `hw_config.h` definiert `SD_CS = GPIO_NUM_NC` — der SPI-Host steuert keinen CS-Pin. Stattdessen zieht der IO-Expander CH422G den CS der SD-Karte dauerhaft über EXIO3 auf Low (einmalig initialisiert durch `io_ch422g_configure()` in `app_main`). Da auf diesem SPI-Bus kein anderes Gerät vorhanden ist, ist ein CS-Umschalten pro Transaktion nicht erforderlich.

Der SPI-Bus wird nach `sdcard_unmount()` **nie freigegeben**, um Störungen des parallelen RGB-Bus des Displays im selben ESP32-S3-Subsystem zu vermeiden. Das Flag `spi_bus_inited` schützt die Erstinitialisierung.

Erwartete Dateien im Wurzelverzeichnis der SD-Karte:

| Dateiname | Rolle | Umbenennung nach dem Flashen |
|----------|------|-------------------|
| `esp3dfw.bin` | Haupt-Firmware-Binary | → `esp3dfw.ok` (Erfolg) / `esp3dfw.bad` (Fehler) |
| `ui_resources.bin` | Partition-Image der UI-Ressourcen | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Tasten

`buttons.c` implementiert GPIO-Abfragen mit einer Entprellzeit von 50 ms. Auf diesem Board sind alle drei Tastenpins (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`) `GPIO_NUM_NC`. `buttons_init()` berechnet eine `pin_mask` von null über den internen Helfer `pin_bit()` (der über `GPIO_IS_VALID_GPIO()` für ungültige Pins 0 zurückgibt) und überspringt `gpio_config()` vollständig. `button_wait_press(timeout_ms)` gibt bei Timeout immer `BTN_NONE` zurück.

### 6.4 Buzzer

`buzzer.c` erzeugt per Bit-Bang ein Rechtecksignal mit 2700 Hz für die Dauer von 40 ms, um über `buzzer_beep_short()` einen kurzen Klick zu erzeugen. Auf diesem Board ist `BUZZER_PIN == GPIO_NUM_NC`; sowohl `buzzer_init()` als auch `buzzer_beep_short()` kehren unmittelbar nach der `GPIO_IS_VALID_GPIO()`-Abfrage zurück. Die Aufrufstellen in `main.c` (Feedback bei Touch-Betätigung) sind **nicht** bedingt — sie bleiben korrekt, unabhängig von den Fähigkeiten des Boards.

### 6.5 Drehgeber

`encoder.c` verwendet die ESP32-S3-PCNT-Peripherie zur Quadratur-Dekodierung (4 Impulse/Rastung, 1000-ns-Glitch-Filter). `encoder_init()` prüft `GPIO_IS_VALID_GPIO()` für `ENCODER_A_PIN` und `ENCODER_B_PIN` — beide `GPIO_NUM_NC` — und gibt ohne Eingriff in PCNT sofort `ESP_OK` zurück. `encoder_read()` gibt `0` zurück, solange `s_initialized == false` ist. Die Hauptschleife fragt alle ~100 ms ab (gesteuert durch `button_wait_press(100)`), erhält auf diesem Board jedoch keine Ereignisse.

### 6.6 Logging-Gate (`factory_log.h`)

Die Factory-App verwendet ein Logging-Gate zur Compile-Zeit, das unabhängig vom Haupt-Log-Level der sdkconfig ist:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` wird durch `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt` gesetzt. Warnungen (`ESP_LOGW`) und Fehler (`ESP_LOGE`) sind immer aktiv.

`factory_log_silence_sd_stack()` — der erste Aufruf in `app_main()` — unterdrückt Laufzeit-Logs von `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` und den zugehörigen ESP-IDF-Tags über `esp_log_level_set()`. IDF-Meldungen des frühen Bootvorgangs (die vor `app_main()` ausgegeben werden) werden separat durch das Produktions-`sdkconfig`-Overlay stummgeschaltet, das von `cmake/targets.cmake` angewendet wird, wenn `ENABLE_FACTORY_DEBUG_LOG` auf OFF steht.

---

## 7. Integration des CH422G IO-Expanders

Der CH422G ist ein I2C-IO-Expander, der auf diesem Board die Chip-Auswahl der SD-Karte und die Steuerung des Display-Hintergrundlichts bereitstellt. Die Factory-App initialisiert ihn einmalig in `app_main()`, unmittelbar nachdem `touch_init()` den I2C-Bus hochgefahren hat:

```c
io_ch422g_config_t ch422g_cfg = {
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  /* = 0x2E & ~(1 << 3) */
};
io_ch422g_configure(&ch422g_cfg);
```

Der `initial_output`-Wert `0x2E & ~(1 << 3)` ist derselbe Wert, den auch die `board_init.c` der Hauptfirmware verwendet. **Diese beiden Werte müssen identisch bleiben** — ein anderer Wert in der Factory-App könnte den CH422G in einen Zustand versetzen, den die Hauptfirmware nach einem Neustart der Factory-App nicht erwartet, was den SD-Zugriff möglicherweise beeinträchtigt.

Bit-Zuordnung von `CH422G_INITIAL_OUTPUT` (EXIO3 = SD_CS):

| Bit | EXIO | Rolle | Wert |
|-----|------|-------|------|
| 3 | EXIO3 | CS der SD-Karte (active-low) | **0** (aktiv = CS ausgewählt) |
| andere | — | Herstellerstandard / andere Peripheriegeräte | aus `0x2E` |

Der CS der SD-Karte wird während der gesamten Lebensdauer der Factory-App dauerhaft aktiv gehalten — es gibt kein Umschalten pro Transaktion, da auf demselben Bus kein anderes SPI-Gerät vorhanden ist.

Siehe [io_expanders.md](io_expanders.md) für die Treiber-API des CH422G (`io_ch422g_configure`, `io_ch422g_write_output_pins`).

---

## 8. Build-System (`build_scripts/`)

Die Build-Skripte steuern alle ESP-IDF-Builds für die Firmware-Varianten dieses Boards. Es handelt sich um Python-Wrapper um `idf.py`, die pro Variante CMake-Argumente einfügen.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["argv parsen<br/>(Variantenname, --clean, --check)"]
    parse --> lookup["Name in<br/>VARIANTS | FACTORY_VARIANTS dict<br/>(variants.py) nachschlagen"]
    lookup --> dispatch{--check-Flag gesetzt?}
    dispatch -- Ja --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- Nein --> build_variant["build_variant(config)<br/>(common.py)"]

    build_variant --> clean{--clean-Flag gesetzt?}
    clean -- Ja --> clean_dirs["clean_build_dir() + installer_dir"]
    clean -- Nein --> gen_res["generate_resources()<br/>(ui_resources-Partition-Binary)"]
    gen_res --> cmake_build["run_cmake_build()  (idf.py build)"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` in `variants.py` erzeugt die Liste der CMake-`-D`-Flags aus `DEFAULT_OFF_CMAKE_ARGS` (alle Funktionen standardmäßig deaktiviert) sowie eventuellen variantspezifischen Funktions-Flags — etwa `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` oder Transportauswahl-Flags.

Wichtige CMake-Flags für die Factory-Variante:

| Flag | Wert | Wirkung |
|------|------|---------|
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Kein Bootloader-Hook — das Board hat keine physische Taste |
| `ENABLE_FACTORY_DEBUG_LOG` | OFF (Standard) | Aktiviert `FACTORY_LOGD`, wenn ON |
| `ENABLE_SNAPSHOT` | OFF (Standard) | Aktiviert den GPIO0-Snapshot-Trigger, wenn ON |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | y (sdkconfig) | Erforderlich für die Wiederherstellung des OTA-Backups |

---

## 9. Flash-Map und OTA-Layout

Die Factory-App und die Haupt-Firmware teilen sich eine gemeinsame Flash-Map. Wichtige Adressen:

| Bereich | Offset | Anmerkungen |
|---------|--------|-------------|
| Bootloader | `0x0000` | Standard-IDF-Bootloader — kein eigener Hook |
| OTA-Daten-Backup | `0xB000` | Von der Haupt-Firmware geschrieben, bevor zur Factory gewechselt wird |
| Partitionstabelle | `0xC000` | Standard-IDF-Partitionstabelle |
| NVS | `0xD000` | Erste Partition |
| OTA-Daten (`otadata`) | `0x10000` | Zwei 4-KB-Sektoren (Einträge bei `+0x0000` und `+0x1000`) |
| Partition `factory` | gemäß Tabelle | Diese Recovery-App |
| Partition `app0` | gemäß Tabelle | Primärer OTA-Slot der Haupt-Firmware |
| Partition `app1` | gemäß Tabelle | Sekundärer Slot (falls vorhanden) |
| `ui_resources` | gemäß Tabelle | Raw-Datenpartition für UI-Bilder, Schriftarten und Designs |

Der OTA-Backup-Sektor bei `0xB000` erfüllt alle Bedingungen:
- Nach dem Ende des Bootloaders
- Vor der Partitionstabelle (`0xC000`)
- Überschneidet sich mit keiner Partition (NVS beginnt bei `0xD000`)
- 4-KB-ausgerichtet

> **Hinweis zum Portieren:** Wenn sich die Größe des Bootloaders ändert (z. B. beim Aktivieren eines eigenen Bootloaders auf einem abgeleiteten Board), muss `OTADATA_BACKUP_OFFSET` neu berechnet und der neue Wert **identisch** in `Factory/main/main.c` (Factory-App) und `esp444.cpp` (Haupt-Firmware) angewendet werden.

---

## 10. Datenflussdiagramme

### Gesamter Ablauf für Einstieg und Austritt der Recovery

```mermaid
flowchart TD
    MFW["Haupt-Firmware<br/>(läuft von app0 oder app1)"]
    ESP444["Benutzer sendet den Befehl ESP444 FACTORY"]
    Backup["Haupt-Firmware: otadata sichern → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["Factory-App startet (dieses Modul)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Wiederherstellungsmenü anzeigen"]

    UserBoot["Benutzer wählt: Boot appX"]
    UserFlash["Benutzer wählt: SD → appX"]
    UserRes["Benutzer wählt: SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)<br/>esp_restart()"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)<br/>esp_restart()"]
    WriteRes["esp_partition_erase + write<br/>(Partition ui_resources)<br/>esp_restart()"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot
    Menu --> UserFlash --> WriteOTA
    Menu --> UserRes --> WriteRes
```

### Datenfluss für das SD-Firmware-Update

```mermaid
flowchart LR
    SD["SD-Karte<br/>(SPI2_HOST, CS über CH422G)"] -->|"fread 1-KB-Blöcke<br/>buf[1024] auf dem Stack"| Buf["uint8_t buf[1024]"]
    Buf -->|"esp_ota_write()"| Flash["NOR-Flash<br/>app0 / app1-Partition"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata aktualisiert"]
    OTA -->|"esp_restart()"| Boot["Nächster Start: aktualisierte Firmware"]
```

### Gemeinsame Nutzung des I2C-Busses

```mermaid
flowchart LR
    I2C["I2C-Bus 0<br/>SDA=GPIO8, SCL=GPIO9<br/>400 kHz"]
    GT911["GT911 Touch<br/>0x5D oder 0x14"]
    CH422G_HW["CH422G IO-Expander<br/>(SD_CS + Hintergrundbeleuchtung)"]

    I2C --> GT911
    I2C --> CH422G_HW
```

Beide Geräte nutzen den I2C-Bus 0 gemeinsam. Die Factory-App initialisiert den Bus einmal (`touch_init()` → `bus_i2c_init()`) und konfiguriert anschließend beide Geräte nacheinander. Der Bus wird während des Betriebs der Factory-App nie abgebaut.

---

## 11. Verwandte Module

| Modul | Beziehung |
|--------|-------------|
| [esp32s3_8048_touch_lcd_7_bsp.md](esp32s3_8048_touch_lcd_7_bsp.md) | BSP, das von der Haupt-Firmware auf diesem Board verwendet wird — gleiche Hardware ST7262, GT911 und CH422G; siehe §8–9 zu den VSYNC-Sync- und FS-Pixel-Takt-Patches der Haupt-Firmware, die die Factory-App nicht benötigt |
| [esp32s3_8048_touch_lcd_7.md](esp32s3_8048_touch_lcd_7.md) | Übersicht des übergeordneten Board-Moduls |
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Nächstverwandtes Board — gleiches 800×480-RGB-Panel, gleiches CH422G-SD_CS-Muster; die Struktur der Factory-App ist nahezu identisch |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | Verwandte Factory-App — gleiche Menü-/Aktionsstruktur; 480×272-RGB-Panel, kein GT911-Rescaling, kein CH422G |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Referenzimplementierung, von der dieses Modul abgeleitet wurde; ergänzt ILI9341-SPI-Display und benutzerdefinierte Bootloader-Hooks |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Benutzerdefinierter Bootloader-Hook (Factory-Zugang durch gedrückte Taste) — auf diesem Board nicht verwendet |
| [factory_app.md](factory_app.md) | Boardübergreifende Übersicht der Factory-App und gemeinsame Muster |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Design des OTA-Backup-/Restore-Mechanismus |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Boardübergreifend geteiltes Design der SD-Flash-Aktion |
| [factory_graphics.md](factory_graphics.md) | Design der GFX-Bibliothek und der Snapshot-Aufnahme |
| [factory_touch.md](factory_touch.md) | Wrapper-Muster für den Touch-Treiber und GT911-Spezifikationen |
| [factory_logging.md](factory_logging.md) | Design des Logging-Gates in `factory_log.h` |
| [io_expanders.md](io_expanders.md) | Referenz für die Treiber der IO-Expander CH422G und TCA9554 |
| [touch_controllers.md](touch_controllers.md) | Hardware-Treiber für den GT911 und andere Touch-Controller |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Architektur des gemeinsamen RGB-Paralleldisplay-Treibers |
