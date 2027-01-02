---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app

## Einführung

`esp32s3_zx3d50ce02s_usrc_4832_factory_app` ist die **Werkseinstellungs-/Wiederherstellungs-Firmware** für das **ESP32-S3 ZX3D50CE02S-USRC-4832**-Board — ein 480×320-Anzeigemodul, das über den parallelen 8080/i80-Bus angesteuert wird (ST7796-Panel), mit einem kapazitiven Touch-Controller FT5x06 an I2C.

Diese Anwendung läuft von der **Werkseinstellungs-Partition** (einem dedizierten, geschützten OTA-Slot) und stellt eine minimale, in sich geschlossene Wiederherstellungsumgebung bereit. Anders als bei den meisten anderen Boards in der Board Support Package-Sammlung **hat dieses Board keine physischen Tasten, keinen Drehgeber und keinen Summer** (alle diese Pins sind `GPIO_NUM_NC`). Die Navigation erfolgt vollständig per Touch über drei virtuelle Tasten am unteren Rand des Bildschirms. Alle Treiber führen einfach nichts aus, wenn ihre Pins `GPIO_NUM_NC` sind, sodass die Codestruktur identisch zu Boards mit entsprechender Ausstattung bleibt.

### Zweck

| Ziel | Mechanismus |
|------|-----------|
| **OTA-Wiederherstellung beim Start** | Liest das Backup bei der Flash-Offset-Position `0xB000`, schreibt es an `otadata` nach `0x10000` und löscht anschließend das Backup, damit es nur einmal ausgeführt wird |
| **Firmware-Update** | Flasht `esp3dfw.bin` von der SD-Karte nach `app0` oder `app1` mithilfe von `esp_ota_begin/write/end` |
| **Ressourcen-Update** | Flasht `ui_resources.bin` von der SD-Karte direkt in die Datenpartition `ui_resources` |
| **Boot-Auswahl** | Ruft `esp_ota_set_boot_partition()` und `esp_restart()` auf, um `app0` oder `app1` auszuwählen |

### Boardspezifische Hinweise

- **Aufruf**: Ausschließlich über den Softwarebefehl `[ESP444]FACTORY`, gesendet von der Haupt-Firmware — es gibt keine physische Taste zum Gedrückthalten eines Resets.
- **Kein eigener Bootloader**: `ENABLE_CUSTOM_BOOT_LOADER` ist deaktiviert. Die `esp444.cpp` der Haupt-Firmware übernimmt selbst das Backup von `otadata` und den Partitionswechsel.
- **Gemeinsame Reset-Leitung**: `TFT_RST_PIN` setzt sowohl das ST7796-Panel als auch den FT5x06-Touch-Controller physisch zurück. `touch_init()` **muss** nach `st7796_i80_init()` ausgeführt werden — nicht davor.
- **Asynchrone i80-Übertragungen**: Anders als bei SPI- oder RGB-Parallel-Boards verwendet der ST7796-i80-Treiber eine DMA-artige Übertragungswarteschlange. Ein binärer Semaphor synchronisiert die GFX-Schicht mit dem ISR-Callback des Panels bei abgeschlossenem Flush.

---

## Architekturübersicht

Die Werkseinstellungs-Anwendung ist eine **Bare-Metal-ESP-IDF-Anwendung** — kein LVGL, keine OS-Abstraktion über die FreeRTOS-Primitive hinaus. Eine eigene leichte Grafikbibliothek (`gfx`), die direkt auf dem ST7796-i80-Panel-Treiber aufsetzt, rendert ein per Touch bedienbares Menü. Ein OTA-Helfer verwaltet das Flashen von Firmware und Ressourcen von der SD-Karte.

```mermaid
graph TD
    A[app_main] --> B[restore_otadata_from_backup]
    A --> C[st7796_i80_init\nDisplay-Treiber]
    A --> D[gfx_init\nGrafikebene]
    A --> E[touch_init\nFT5x06 über I2C]
    A --> F[buttons_init / encoder_init / buzzer_init\nauf diesem Board alle ohne Funktion]
    A --> G[probe_sd_files\nFW + RES auf SD erkennen]
    A --> H[draw_menu\nErste Darstellung]
    A --> I[Haupt-Event-Schleife]

    I --> J[encoder_read - ohne Funktion]
    I --> K[button_wait_press - ohne Funktion]
    I --> L[touch_read + touch_hint_hit_test]
    I --> M{dispatch_button}

    M --> N[menu_move\nAuswahl aktualisieren]
    M --> O[execute_selected_action]

    O --> P[action_boot_partition\napp0 oder app1]
    O --> Q[action_sd_update\nFirmware OTA flashen]
    O --> R[action_sd_update_res\nRessourcen flashen]

    Q --> S[sdcard_mount]
    Q --> T[esp_ota_begin / write / end]
    R --> S
    R --> U[esp_partition_erase + write]

    P --> V[esp_ota_set_boot_partition + esp_restart]
    Q --> V
    R --> V
```

### Diagramm der Interaktion zwischen den Komponenten

```mermaid
graph LR
    subgraph Factory-App
        MAIN[main.c\nMenü- und OTA-Orchestrierung]
        GFX[gfx.c\nGrafikprimitive]
        ST7796[st7796_i80.c\nDisplay-Treiber-Wrapper]
        TOUCH[touch.c\nFT5x06-Wrapper]
        BUTTONS[buttons.c\nGPIO-Tasten - keine Funktion]
        ENCODER[encoder.c\nPCNT-Encoder - keine Funktion]
        BUZZER[buzzer.c\nBit-Bang-Buzzer - keine Funktion]
        SDCARD[sdcard.c\nSPI-SD-Karte]
        FLOG[factory_log.h\nDebug-Log-Gate]
    end

    subgraph Gemeinsame Hardware-Treiber
        DRV_ST7796[disp_st7796_i80\nhardware/drivers_video_i80]
        DRV_TOUCH[touch_ft5x06\nhardware/common/drivers]
        DRV_I2C[bus_i2c\nhardware/common/drivers]
    end

    subgraph ESP-IDF-APIs
        OTA[esp_ota_ops]
        PART[esp_partition]
        FLASH[esp_flash]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> FLOG
    MAIN --> OTA
    MAIN --> PART
    MAIN --> FLASH
    GFX --> ST7796
    ST7796 --> DRV_ST7796
    TOUCH --> DRV_TOUCH
    TOUCH --> DRV_I2C
```

---

## Sub-Module

### 1. Hauptanwendungslogik
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)**

Steuert die gesamte Wiederherstellungssitzung:
- `app_main()` — Initialisierungssequenz, Partitions-Erkennung, Menüaufbau, Event-Loop
- `restore_otadata_from_backup()` — stellt den OTA-Zustand beim Start aus dem Flash-Backup wieder her
- `action_boot_partition()` / `action_sd_update()` / `action_sd_update_res()` — Handler für Menüaktionen mit Fortschrittsanzeige
- Vollständige Menürenerung: `draw_menu`, `draw_menu_item`, `draw_header`, `draw_footer_zone`, virtuelle Tastensymbole im Pixel-Art-Stil
- Touch-Trefferprüfung für die Leiste virtueller Tasten: `touch_hint_hit_test()`
- Optionales Snapshot-Subsystem (`snapshot_take`, `snapshot_check`), gesteuert durch `ENABLE_SNAPSHOT`
- `factory_log.h` — `FACTORY_LOGD`-Gate zur Compile-Zeit und SD-Stack-Stummschaltung (`factory_log_silence_sd_stack`)

### 2. Anzeige
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)**

Alle Grafik-Primitive und die Hardware-Schnittstelle ST7796 i80:
- `gfx.c` — Line-Buffer-Renderer ohne Framebuffer: Löschen, Füllen, horizontale/vertikale Linien, Rechtecke, 8×16-Bitmap-Text, optionale `.raw`-Snapshot-Aufnahme auf die SD-Karte
- `st7796_i80.c` — dünner Wrapper über der gemeinsamen Komponente `disp_st7796_i80`; binärer Semaphore für die Synchronisierung asynchroner Übertragungen; Byte-Swap pro Zeile (GFX Big-Endian → native Reihenfolge des Panels) in einen statischen `scratch[]`-Puffer

### 3. Eingabe
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)**

Alle physischen und virtuellen Eingabequellen — alle sind auf diesem Board wirkungslos (No-op):
- `buttons.c` — GPIO-Abfrage mit 50 ms Entprellung; überspringt `gpio_config()`, wenn alle Pins `GPIO_NUM_NC` sind
- `encoder.c` — PCNT-basierter Quadraturdecoder (4 Impulse pro Rastung, ±1000 Grenzwert, 1000-ns-Glitchfilter); überspringt die PCNT-Initialisierung, wenn die Encoder-Pins `GPIO_NUM_NC` sind
- `touch.c` / `touch.h` — FT5x06-I2C-Abfrage-Wrapper; feste `TOUCH_X_MAX`/`TOUCH_Y_MAX`; Koordinaten auf Bildschirmpixel skaliert; kein unabhängiger Reset (gemeinsamer `TFT_RST_PIN`)
- `buzzer.c` — Bit-Bang-Rechtecksignal mit 2700 Hz / 40 ms mittels `esp_rom_delay_us`; überspringt `gpio_config()`, wenn der Buzzer-Pin `GPIO_NUM_NC` ist

### 4. Speicher
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)**

SPI-Zugriff auf die SD-Karte für Firmware- und Ressourcendateien:
- `sdcard.c` — bindet die SD-Karte über `esp_vfs_fat_sdspi_mount()` unter `/sdcard` ein; behält den SPI-Bus über Unmount-Zyklen hinweg; idempotentes Einbinden (gibt `ESP_OK` zurück, wenn bereits eingebunden)

### 5. Entwicklungswerkzeuge
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)**

Python-Dienstprogramme für Fertigung und Entwicklung:
- `flash_all.py` — komplettes Flashen des Boards (Modi `--recovery` / `--full` / `--fw`); erkennt Port und Factory-Offset automatisch aus der CSV
- `flash_factory.py` — Factory-Flash einer einzelnen Partition mit automatischer CSV-Erkennung
- `generate_font/generate_font.py` — Generator für C-Quellcode von Bitmap-Schriften (auf Pillow basierend, TTF → `font8x16.c/.h`)
- `raw2png/snap2png.py` — konvertiert `.raw`-RGB565-Snapshot-Dateien in PNG zur visuellen Prüfung

---

## Start- und OTA-Ablauf

```mermaid
sequenceDiagram
    participant MF as Haupt-Firmware
    participant Flash as Flash-Speicher
    participant FA as Factory-App
    participant SD as SD-Karte

    MF->>Flash: otadata-Backup nach 0xB000 schreiben
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    note over FA: ESP32-S3 bootet die Factory-Partition
    FA->>Flash: restore_otadata_from_backup()
    note over Flash: 2×32-Byte-Einträge von 0xB000 lesen,<br/>in die otadata-Sektoren bei 0x10000 schreiben,<br/>Backup bei 0xB000 löschen
    FA->>FA: st7796_i80_init() - Anzeige + gemeinsamer Touch-Reset
    FA->>FA: gfx_init() + touch_init()
    FA->>SD: probe_sd_files() - esp3dfw.bin + ui_resources.bin erkennen
    FA->>FA: draw_menu()

    loop Ereignisschleife
        alt Touch: virtuelle Up/Down/OK-Taste angetippt
            FA->>FA: draw_button_hint_pressed() + buzzer_beep_short()
            FA->>FA: dispatch_button(vbtn)
        else Encoder gedreht
            FA->>FA: menu_move()
        end

        alt SD-Update (Firmware) ausgewählt
            FA->>SD: sdcard_mount() + fopen(esp3dfw.bin)
            FA->>FA: draw_flashing_screen()
            FA->>Flash: esp_ota_begin/write (1-KB-Chunks) /end
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>SD: esp3dfw.bin → esp3dfw.ok umbenennen
            FA->>FA: esp_restart()
        else SD-Update (Ressourcen) ausgewählt
            FA->>SD: sdcard_mount() + fopen(ui_resources.bin)
            FA->>Flash: esp_partition_erase_range + esp_partition_write
            FA->>SD: ui_resources.bin → ui_resources.ok umbenennen
            FA->>FA: esp_restart()
        else Boot-Partition ausgewählt
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>FA: esp_restart()
        end
    end
```

---

## Bildschirm-Layout

Die Factory-App verwendet die eingebettete 8×16-Bitmap-Schriftart auf einer 480×320-Zeichenfläche, die in feste Zonen unterteilt ist:

```
┌──────────────────────────────────────────────────────┐  y=0
│             Recovery v<VERSION>  (CYAN)              │  y=13
│  ──────────────────────────────────────────────────  │  y=40
│  Active: app0 (default)           (YELLOW)           │  y=45
│  SD: FW RES                       (indicators)       │  y=68
│  ──────────────────────────────────────────────────  │  y=88
│                                                      │
│  ┌──────────────────────────────────────────────┐   │  y=94
│  │  Boot app0                   (WHITE)         │   │
│  │► SD -> app0     ◄ selected   (BLUE BOX)      │   │  +34 px each
│  │  SD -> app1                  (GREEN)         │   │
│  │  SD -> resources             (CYAN)          │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ──────────────────────────────────────────────────  │  STATUS_Y-7
│         Power off to cancel                          │  STATUS_Y
│  ──────────────────────────────────────────────────  │  BTN_HINT_BASE_Y
│      ○↑ (BLUE)    ○↓ (BLUE)    ○✓ (GREEN)           │  y = BTN_HINT_CY
└──────────────────────────────────────────────────────┘  y=320
```

Die Trefferzonen der virtuellen Tasten werden an den Mittelpunkten zwischen den drei Symbolzentren aufgeteilt (`BTN_HINT_CX1` = Mitte−100, `BTN_HINT_CX2` = Mitte, `BTN_HINT_CX3` = Mitte+100), nicht in gleich große Dritteln der Bildschirmbreite.

---

## Flash-Speicher-Belegung (dieses Board)

```
Offset     Size      Contents
─────────  ────────  ─────────────────────────────────────────────────────
0x00000    48 KB     Bootloader (standard ESP-IDF, no custom hooks)
0x0B000     4 KB     otadata BACKUP  ← written by main fw, restored+erased here
0x0C000     4 KB     Partition table
0x10000     8 KB     otadata (2 × 4 KB sectors, one per OTA slot)
0x20000    ~6.5 MB   app0  (main firmware, primary OTA slot)
  ...
0x7A0000   ~384 KB   factory  (this recovery application)
  ...                ui_resources  (data partition, size board-specific)
```

> **Kritisch**: `OTADATA_BACKUP_OFFSET` (`0xB000`) muss mit dem Wert in der `esp444.cpp` der Haupt-Firmware übereinstimmen. Direkter Flash-Zugriff unterhalb der Partitionstabelle (`0x0C000`) erfordert `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` in der `sdkconfig` der Factory-App — beabsichtigt für dieses privilegierte Wiederherstellungswerkzeug.

---

## Build-Konfiguration

| CMake-Option | Standard | Wirkung |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON ordnet `FACTORY_LOGD` `ESP_LOGI` zu; OFF wendet `sdkconfig.prod_log` an, um die internen ESP-IDF-Logs zu unterdrücken, die vor `app_main()` auftreten |
| `ENABLE_SNAPSHOT` | OFF | ON aktiviert eine per GPIO0 ausgelöste Rohbild-Aufnahme im RGB565-Format auf die SD-Karte (nur für Entwicklung / QA) |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | **Bleibt OFF** — dieses Board hat keinen physischen Boot-Knopf |

---

## Wichtige Designentscheidungen

| Entscheidung | Begründung |
|----------|-----------|
| Kein LVGL | Hält die Factory-Partition klein und in sich geschlossen; vermeidet die vollständige LVGL-Initialisierungskette |
| Eigene `gfx`-Schicht | Line-Buffer-Renderer ohne Heap-Allokation pro Frame; gleiches Muster wie alle anderen Factory-Apps im BSP |
| Nur Touch-Navigation | `BUTTON_n_PIN`, `ENCODER_A/B_PIN`, `BUZZER_PIN` sind alle `GPIO_NUM_NC`; drei virtuelle Buttons, die in der unteren Leiste gezeichnet werden, ersetzen die physischen Bedienelemente |
| Nur softwarebasierter Factory-Zugang | Kein Bootloader-Hook (`ENABLE_CUSTOM_BOOT_LOADER=OFF`); `esp444.cpp` der Hauptfirmware übernimmt Backup + Partitionswechsel |
| SPI-Bus bleibt beim Unmount erhalten | `sdcard_unmount()` gibt den SPI-Bus nicht frei, um andere SPI-Peripheriegeräte nicht zu stören; beim nächsten Mount wird er transparent wiederverwendet |
| Feste maximale Touch-Koordinaten | `TOUCH_X_MAX`/`TOUCH_Y_MAX` sind feste Konstanten statt automatisch ermittelter Werte; die automatische Erkennung des FT5x06 liefert auf dem Schwesterboard `esp32s3_hmi43v3` unsinnige Werte |
| Semaphore für die asynchrone i80-Synchronisierung | Binäres Semaphore startet bereits freigegeben; der erste Flush läuft sofort durch; jeder weitere Flush wartet auf den vorherigen DMA-Callback, bevor der statische Puffer `scratch[]` überschrieben wird |

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | BSP der Hauptfirmware für dieses Board (LVGL, `board_init`, Steuerungsereignisse) |
| [`esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md`](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Build-Automatisierungsskripte der Variante |
| [`display_i80_drivers.md`](display_i80_drivers.md) | Gemeinsame Hardware-Komponente `disp_st7796_i80`, die von `st7796_i80.c` verwendet wird |
| [`touch_drivers.md`](touch_drivers.md) | Gemeinsame Hardware-Komponente `touch_ft5x06`, die von `touch.c` verwendet wird |
| [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) | Referenzdesign, von dem diese Factory-App abgeleitet ist (ILI9341 SPI, physische Buttons/Encoder/Buzzer) |
| [`esp32s3_hmi43v3_factory_app.md`](esp32s3_hmi43v3_factory_app.md) | Schwesterboard: gleiche i80-Bus-Topologie, anderes Panel (RM68120) und unabhängiger Reset (TCA9554 IO-Expander) |
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | Ähnliches Layout: ST7796-Panel, GT911-Touch |


## Dokumente im Detail (Deep Dive)

- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md)
- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)


## Design-Dokumente (Repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
