---
title: "`factory_core`-Modulübersicht"
---

# `factory_core`-Modulübersicht

## Zweck

`factory_core` ist die Schicht der Anwendungslogik der Factory-Recovery-Firmware. Sie läuft als eigenständige ESP-IDF-Anwendung von der dedizierten `factory`-Flash-Partition — vollständig getrennt von der Haupt-Firmware und unabhängig von LVGL. Ihre Aufgaben sind:

- Direkt nach dem Einschalten im Recovery-Modus ein interaktives Recovery-Menü auf dem Bildschirm anzuzeigen.
- Neue Firmware (`esp3dfw.bin`) oder UI-Ressourcen (`ui_resources.bin`) von einer SD-Karte auf OTA-Partitionen zu flashen.
- Die aktive Boot-Partition (`app0` / `app1`) zu wechseln und neu zu starten.
- Den ESP32-OTA-Datensektor aus einem Backup wiederherzustellen, das von der Haupt-Firmware geschrieben wurde, bevor sie an das Recovery übergeben hat.

Das Modul ist bewusst minimal: kein heap-basiertes UI-Framework, keine Hintergrundtasks, eine einzige `app_main`-FreeRTOS-Task, durchgehend statische Puffer.

---

## Architektur

### Position in der Codebasis

```
Factory_Application_&_Bootloader
└── factory_app  (ESP32 boards)  /  factory_app_core  (ESP32-S3 boards)
    └── factory_core  ◄── this module
        ├── factory_app_entry
        ├── factory_menu_system
        ├── factory_update_actions
        │   ├── factory_update_actions_otadata
        │   ├── factory_update_actions_sd_flash
        │   └── factory_update_actions_dispatch
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

Unterstützungsmodule, die von `factory_core` verwendet, aber außerhalb davon liegen:

```
factory_graphics  ·  factory_buttons  ·  factory_touch
factory_encoder   ·  factory_buzzer   ·  factory_sdcard
factory_lcd_drivers  ·  factory_logging
```

### Zusammenwirken der Module

```mermaid
graph TD
    BSP["Board BSP\n(LCD-Treiber, GPIO)"]
    GFX["factory_graphics\n(gfx.c - Ebene für rohe Pixel)"]
    HW["factory_buttons\nfactory_encoder\nfactory_touch\nfactory_buzzer"]
    SD["factory_sdcard\nsdcard_mount/unmount"]

    ENTRY["factory_app_entry\napp_main()"]
    MENU["factory_menu_system\ndraw_menu, menu_move"]
    UPDATE["factory_update_actions\naction_sd_update\nrestore_otadata_from_backup"]
    VFB["factory_visual_feedback\ndraw_progress, draw_result"]
    SNAP["factory_snapshot\nsnapshot_check"]
    DISP["factory_input_dispatch\ndispatch_button\ntouch_hint_hit_test"]

    ENTRY --> MENU
    ENTRY --> DISP
    ENTRY --> UPDATE
    DISP --> MENU
    DISP --> UPDATE
    UPDATE --> VFB
    UPDATE --> SD
    MENU --> VFB
    MENU --> GFX
    VFB --> GFX
    SNAP --> GFX
    GFX --> BSP
    DISP --> HW
```

### Startablauf

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant E as app_main
    participant F as esp_flash OTA API
    participant LCD as Board-LCD-Treiber
    participant HW as Tasten/Encoder/Touch/Buzzer
    participant SD as SD-Karte / Menü

    RTOS->>E: app_main() wird aufgerufen
    E->>E: factory_log_silence_sd_stack()
    E->>F: restore_otadata_from_backup()
    E->>LCD: <board>_init() + Hintergrundbeleuchtung EIN
    E->>E: gfx_init()
    E->>HW: buttons_init(), encoder_init(), touch_init()
    E->>HW: buzzer_init()
    E->>F: esp_partition_find_first("app1") → has_app1-Flag
    E->>SD: probe_sd_files()
    E->>SD: draw_menu()
    E->>E: endlose Event-Schleife betreten
```

### Haupt-Ereignisschleife

```mermaid
flowchart TD
    L([Schleife]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- Ja --> SC[snapshot_check\nGPIO0-Entprellung]
    SNAP -- Nein --> ENC
    SC --> ENC[encoder_read]
    ENC -- delta --> MV[menu_move ±1]
    ENC -- 0 --> BTN
    MV --> BTN
    BTN[button_wait_press 100ms] -- BTN_1/2/3 --> DB[dispatch_button]
    BTN -- keine --> TCH
    DB --> TCH
    TCH[touch_read] -- neuer Druck --> HIT[touch_hint_hit_test]
    HIT -- vbtn --> FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms delay\ndraw_button_hints]
    FB --> DB2[dispatch_button vbtn]
    DB2 --> DONE
    TCH -- kein Druck --> DONE
    DONE --> L
```

### Ablauf für OTA-Daten-Backup / -Wiederherstellung

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{magic @ 0xB040\n== 0xAA55AA55?}
    B -- Nein --> Z([return false - überspringen])
    B -- Ja --> D[Einträge aus 0xB000 und 0xB020 lesen]
    D --> E{Beide alle 0xFF?}
    E -- Ja --> I
    E -- Nein --> G[0x10000 + 0x11000 löschen\nEinträge zurückschreiben]
    G --> I[Backup-Sektor 0xB000 löschen]
    I --> J([return true])
```

---

## Sub-Module

| Sub-Modul | Pfad | Zuständigkeit |
|---|---|---|
| `factory_app_entry` | `boards/*/Factory/main/main.c::app_main` | Hardware-Initialisierung, OTA-Wiederherstellung, Menü-Bootstrap, endlose Ereignisschleife |
| `factory_menu_system` | `main.c::draw_menu, menu_move, menu_select, …` | Scrollbares Recovery-Menü rendern; Navigation verarbeiten; Status anzeigen |
| `factory_update_actions` | `main.c::action_sd_update, action_sd_update_res, boot_partition, …` | Firmware/Ressourcen von SD flashen; Boot-Partition wechseln; OTA-Daten wiederherstellen |
| `factory_visual_feedback` | `main.c::draw_flashing_screen, draw_progress, draw_result, …` | Fortschrittsbalken, Warnbildschirm für das Flashen, Erfolgs-/Fehlerbanner, SD-Anzeigen |
| `factory_snapshot` | `main.c::snapshot_check, snapshot_take, snap_find_next_number` | Entwicklerwerkzeug: über GPIO0 ausgelöste Rohdatenaufnahme im RGB565-Format über den gesamten Bildschirm auf SD (opt-in zur Compile-Zeit) |
| `factory_input_dispatch` | `main.c::dispatch_button, touch_hint_hit_test` | Encoder / physische Taste / Touchscreen auf `button_id_t` normalisieren; Weiterleitung an Menü oder Update-Aktionen |

---

## Unterstützte Board-Varianten

Das Modul ist pro Board dupliziert. Alle Boards verwenden die gleiche Logik; Unterschiede beschränken sich auf den LCD-Treiber, die Bildschirmdimensionen und die Initialisierung des IO-Expanders.

| Board | Anzeige | Bus | Besonderheit |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | SPI | — |
| `esp32_3248s035c/r` | ST7796 | SPI | — |
| `esp32s3_4827s043c` | ILI9485 | SPI | — |
| `esp32s3_8048s043c/050c/070c` | ST7262 | RGB | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 | RGB | CH422G-IO-Expander für SD_CS |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | — |
| `esp32s3_hmi43v3` | RM68120 | I80 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 | I80 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | Physische Tasten + Encoder + Potentiometer |

---

## Wichtige Konstanten (alle Boards, müssen mit `esp444.cpp` übereinstimmen)

| Konstante | Wert | Beschreibung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse der aktiven OTA-Datenpartition |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Backup-Sektor vor der Partitionstabelle |
| `BACKUP_MAGIC` | `0xAA55AA55` | Prüft, ob ein echtes Backup vorhanden ist |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Eingabe der Firmware-Binärdatei |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Eingabe der UI-Ressourcen-Binärdatei |

> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` ist in der `sdkconfig` des Factory-Builds erforderlich, weil der Backup-Sektor bei `0xB000` unterhalb des ersten Eintrags der Partitionstabelle liegt.

---

## Referenzen

| Dokument | Thema |
|---|---|
| `docs/Factory/factory_app_technical_doc.md` | Design der Factory-App, Bootloader-Integration |
| `docs/features/feature_resource_matrix.md` | Partitionslayout und OTA-Slot-Strategie |
| `docs/architecture/display_drivers.md` | Treiberarchitektur für SPI / I80 / RGB, Ausrichtung/Rotation |
| `docs/guides/esp32_memory_constraints.md` | Heap-Beschränkungen als Grundlage für den Ansatz mit statischen Puffern |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Verdrahtung von physischen Tasten und Encoder für `pibot_pendant_v1_0` |
