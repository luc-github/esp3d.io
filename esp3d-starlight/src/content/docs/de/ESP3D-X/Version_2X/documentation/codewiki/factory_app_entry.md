---
title: "Einstiegspunkt der Factory-App (`factory_app_entry`)"
---

# Einstiegspunkt der Factory-App (`factory_app_entry`)

Das Modul `factory_app_entry` ist der **Anwendungseinstiegspunkt** für die Factory-Recovery-Firmware. Es implementiert `app_main()` — die Funktion, die ESP-IDF unmittelbar nach dem Start des RTOS-Schedulers aufruft — für jede unterstützte Board-Variante. Seine einzige Aufgabe besteht darin, alle Factory-Subsysteme zu verbinden und die interaktive Schleife des Recovery-Menüs auszuführen.

Dieses Modul ist ein Blatt der `factory_core`-Hierarchie. Es hängt von jedem anderen Factory-Submodul ab, enthält jedoch keine eigene wiederverwendbare Logik; die gesamte Menü-, Flash-, visuelle und Eingabelogik befindet sich in den Geschwistermodulen, die in [factory_app.md](factory_app.md) dokumentiert sind.

---

## Modulhierarchie

```
Factory_Application_&_Bootloader
└── factory_app
    └── factory_core
        ├── factory_app_entry          ← THIS MODULE (app_main per board)
        ├── factory_menu_system
        ├── factory_update_actions
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

---

## Unterstützte Board-Varianten

Jedes Board hat eine eigene Datei `boards/<board>/Factory/main/main.c`, die zu einem unabhängigen Binary kompiliert wird. Die Logik des Einstiegspunkts ist über alle Boards hinweg strukturell identisch; Unterschiede beschränken sich auf den LCD-Treiber, die Bildschirmgeometrie und die optionale Initialisierung des IO-Expanders.

| Board | Displaytreiber | Logische Auflösung | Spezielle Hardware |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 (SPI) | 240 × 320 Hochformat | — |
| `esp32_3248s035c` | ST7796 (SPI) | 320 × 480 Hochformat | — |
| `esp32_3248s035r` | ST7796 (SPI) | 320 × 480 Hochformat | — |
| `esp32s3_4827s043c` | ILI9485 (SPI) | 272 × 480 (Glas gedreht) | — |
| `esp32s3_8048s043c` | ST7262 (RGB) | 480 × 272 (Glas gedreht) | — |
| `esp32s3_8048s050c` | ST7262 (RGB) | 480 × 272 (Glas gedreht) | — |
| `esp32s3_8048s070c` | ST7262 (RGB) | 480 × 272 (Glas gedreht) | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | 800 × 480 | **CH422G IO-Expander** (SD_CS über EXIO3) |
| `esp32s3_bzm_tft35_gt911` | ST7796 (SPI) | 320 × 480 Hochformat | — |
| `esp32s3_hmi43v3` | RM68120 (I80) | unterschiedlich | I80-Parallelbus |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 (I80) | unterschiedlich | I80-Parallelbus |
| `pibot_pendant_v1_0` | ILI9341 (SPI) | 240 × 320 Hochformat | Physische Tasten + Encoder + Potentiometer |

---

## Aufruf der Factory-App

Die Factory-Wiederherstellungs-App läuft von der ESP-IDF-**factory partition** — einem dedizierten Flash-Bereich, der von `app0`/`app1` getrennt ist. Es gibt zwei Einstiegsmöglichkeiten:

```mermaid
flowchart LR
    A([Einschalten / Reset])
    A --> B{Custom bootloader\npresent?}

    B -- "Ja (pibot_pendant_v1_0)" --> C[Bootloader hook\nchecks physical button]
    C -- Taste gedrückt --> D[Bootloader erases otadata\n→ factory becomes default boot]
    C -- Taste nicht gedrückt --> E[Normal boot\n→ main firmware]

    B -- "Nein (alle anderen Boards)ds)" --> E

    E --> F[Hauptfirmware läuft]
    F -- "Benutzer sendet [ESP444]FACTORY" --> G["esp444.cpp:\n1. otadata sichern → 0xB000\n2. factory als Boot-Partition festlegen\n3. esp_restart()"]
    G --> H

    D --> H([factory app_main startet])
```

> **Zentrale Invariante:** Die Haupt-Firmware sichert die aktuelle `otadata` immer im Flash-Offset `0xB000`, *bevor* die Boot-Partition auf factory umgeschaltet wird. Dadurch wird sichergestellt, dass ein Power-Cycle aus dem Recovery-Modus heraus zum richtigen OTA-Slot zurückkehrt und nicht nur zu `app0`.

---

## OTA-Daten: Sicherung / Wiederherstellung

Einer der ersten Schritte von `app_main()` — vor dem Display, vor jeder Benutzerinteraktion — ist `restore_otadata_from_backup()`. Diese Funktion liest und schreibt direkt Roh-Flash über die `esp_flash_*`-APIs.

### Flash-Layout

```
0x0000  ┌──────────────────────────────┐
        │ Bootloader                   │
        │     ...                      │
0xB000  ├──────────────────────────────┤  ← OTADATA_BACKUP_OFFSET (4 KB sector)
        │ [0x00 – 0x1F] OTA Entry 1   │  (32 bytes)
        │ [0x20 – 0x3F] OTA Entry 2   │  (32 bytes)
        │ [0x40 – 0x43] BACKUP_MAGIC  │  = 0xAA55AA55
        │     ...                      │
0xC000  ├──────────────────────────────┤  Partition table
0xD000  ├──────────────────────────────┤  NVS
        │     ...                      │
0x10000 ├──────────────────────────────┤  ← OTADATA_OFFSET
        │ OTA data sector 0 (4 KB)     │  slot 0 descriptor
0x11000 ├──────────────────────────────┤
        │ OTA data sector 1 (4 KB)     │  slot 1 descriptor
        │     ...                      │
```

### Entscheidungslogik für die Wiederherstellung

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{Magic-Wert bei\n0xB040 lesen}
    B -- "≠ 0xAA55AA55" --> C([Kein gültiges Backup - return false])
    B -- "== 0xAA55AA55" --> D[Entry1 aus 0xB000 lesen\nEntry2 aus 0xB020 lesen]
    D --> E{Beide Einträge\nvollständig 0xFF?}
    E -- Ja --> F[Schreiben übersprungen - Flash-Speicher bereits gelöscht]
    E -- Nein --> G[otadata-Sektoren löschen\n0x10000 und 0x11000]
    G --> H[Entry1 → 0x10000 schreiben\nEntry2 → 0x11000 schreiben]
    H --> F
    F --> I[Erase backup sector 0xB000\nso it cannot retrigger]
    I --> J([return true])
```

> **⚠ HINWEIS ZUM PORTIEREN:** `OTADATA_BACKUP_OFFSET` (`0xB000`) muss an einer 4-KB-Grenze ausgerichtet sein und nach dem Bootloader, aber vor der Partitionstabelle liegen. Dieser Wert **muss exakt** der Konstante in `esp444.cpp` der Haupt-Firmware entsprechen. Die `sdkconfig` des Factory-Builds muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` enthalten, da dieser Sektor unterhalb der ersten Benutzerpartition liegt.

### Referenz zu den OTA-Konstanten

Alle Boards verwenden dieselben Werte. Diese müssen mit `esp444.cpp` synchron bleiben:

| Konstante | Wert | Beschreibung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Flash-Adresse der aktiven OTA-Datenpartition |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Größe eines OTA-Datensektors (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Größe eines OTA-Slot-Deskriptors (Bytes) |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Flash-Adresse des Sicherungssektors |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset innerhalb des Sicherungssektors, an dem das Magic Word liegt |
| `BACKUP_MAGIC` | `0xAA55AA55` | Magic Word, das ein gültiges Backup bestätigt |

---

## Initialisierungssequenz

`app_main()` führt eine strikte, geordnete Initialisierung durch. Die Sequenz ist über alle Boards hinweg strukturell identisch; board-spezifische Treiberaufrufe erscheinen beim Schritt der Display-Initialisierung.

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant Entry as app_main()
    participant Flash as esp_flash / OTA-API
    participant LCD as Board-LCD-Treiber
    participant GFX as gfx-Ebene
    participant HW as Tasten / Encoder / Touch / Buzzer
    participant IO as CH422G-IO-Expander
    participant SD as SD-Karte / Menü

    RTOS->>Entry: app_main() wird aufgerufen
    Entry->>Entry: factory_log_silence_sd_stack()
    Note over Entry,Flash: Muss an erster Stelle stehen - schützt otadata vor jeder anderen Aktion
    Entry->>Flash: restore_otadata_from_backup()
    Flash-->>Entry: Backup wiederhergestellt (oder nicht vorhanden - beides ist sicher)
    Entry->>LCD: <board>_init()
    Note over Entry,LCD: abort(), wenn dies != ESP_OK zurückgibt
    Entry->>LCD: <board>_backlight(true)
    Entry->>GFX: gfx_init()
    Entry->>HW: buttons_init()
    Entry->>HW: encoder_init()
    Entry->>HW: touch_init()
    opt Board benötigt IO-Expander (esp32s3_8048_touch_lcd_7)
        Entry->>IO: io_ch422g_configure()
        Note over Entry,IO: Muss nach touch_init() (I2C-Bus) und vor dem SD-Zugriff aufgerufen werden
    end
    Entry->>HW: buzzer_init()
    Entry->>Flash: esp_partition_find_first(APP, "app1")
    Entry->>SD: probe_sd_files()
    Entry->>SD: draw_menu()
    opt ENABLE_SNAPSHOT definiert
        Entry->>HW: gpio_config(GPIO_NUM_0) - BOOT-Taste als Snapshot-Auslöser
    end
    Entry->>Entry: endlose Event-Schleife betreten
```

---

## Zusammenfassung des Startablaufs

```mermaid
flowchart TD
    Start([ESP-IDF ruft app_main auf]) --> SilenceLog[SD-Stack-Logs stummschalten]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> InitLCD[board_init - LCD-Init + Hintergrundbeleuchtung ein]
    InitLCD --> Abort{Init OK?}
    Abort -- Nein --> Die["200 ms Verzögerung → abort()"]
    Abort -- Ja --> InitGFX[gfx_init]
    InitGFX --> InitInput["buttons_init\nencoder_init\ntouch_init"]
    InitInput --> InitIO["io_ch422g_configure()\nwenn das Board es benötigt"]
    InitIO --> InitBuzz[buzzer_init]
    InitBuzz --> DetectParts["esp_partition_find_first('app1')\n→ has_app1-Flag"]
    DetectParts --> BuildMenu[menu_items-Array erstellen]
    BuildMenu --> ProbeSD[probe_sd_files]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config(GPIO_NUM_0)\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Haupt-Ereignisschleife - endlos])
```

---

## Hauptschleife der Ereignisse

Nach der Initialisierung geht `app_main()` in eine endlose Polling-Schleife über. Es werden keine zusätzlichen RTOS-Tasks erstellt; die gesamte Factory-App läuft innerhalb des einzelnen `app_main`-Tasks.

```mermaid
flowchart TD
    L([Schleifenanfang]) --> S{ENABLE_SNAPSHOT?}
    S -- Ja --> SC["snapshot_check()\nGPIO0-Entprellung + Rohdatenerfassung auf SD"]
    S -- Nein --> ENC
    SC --> ENC["encoder_read() - nicht blockierend"]
    ENC -- CW > 0 --> MU["menu_move(-1)  ↑"]
    ENC -- CCW < 0 --> MD["menu_move(+1)  ↓"]
    ENC -- 0 --> BTN
    MU --> BTN
    MD --> BTN
    BTN["button_wait_press(100 ms)"] -- "BTN_1 / BTN_2 / BTN_3" --> DISP["dispatch_button(btn)"]
    BTN -- BTN_NONE --> TCH
    DISP --> TCH
    TCH["touch_read() - nicht blockierend"] -- "pressed && !was_pressed" --> HIT["touch_hint_hit_test(x, y)"]
    TCH -- kein neuer Druck --> DONE
    HIT -- BTN_NONE --> DONE
    HIT -- vbtn --> FB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FB --> VD["dispatch_button(vbtn)"]
    VD --> DONE[touch_was_pressed aktualisieren]
    DONE --> L
```

### Eingabequellen und Timing

| Quelle | Abfragemethode | Maximale Latenz |
|---|---|---|
| BOOT-Taste (nur Snapshot) | GPIO-Direktlesen + Software-Entprellung | ~50 ms |
| Drehgeber | `encoder_read()` nicht blockierend | < 1 ms |
| Physische Tasten | `button_wait_press(100 ms)` blockierend | 100 ms |
| Touchscreen (virtuelle Tasten) | `touch_read()` nicht blockierend + Trefferprüfung | < 1 ms |

> Boards ohne physische Tasten oder Drehgeber rufen trotzdem `buttons_init()` / `encoder_init()` auf, wobei alle Pins als `GPIO_NUM_NC` konfiguriert sind, sodass diese Aufrufe sichere No-ops sind. Dadurch bleibt `app_main()` über alle Board-Familien hinweg strukturell identisch.

---

## Tasten-Dispatch

Alle Eingabequellen laufen über einen einzigen `dispatch_button()`-Aufruf zusammen, der eine logische Tasten-ID einer Menüaktion zuordnet:

```mermaid
flowchart LR
    EncCW["Encoder CW → BTN_1"] --> DB["dispatch_button(btn)"]
    EncCCW["Encoder CCW → BTN_2"] --> DB
    PhysBtns["Physische BTN_1 / BTN_2 / BTN_3"] --> DB
    Touch["Touch → Trefferprüfung → vbtn"] --> DB

    DB -- BTN_1 --> MU["menu_move(-1)  ↑"]
    DB -- BTN_2 --> MD["menu_move(+1)  ↓"]
    DB -- BTN_3 --> EA["execute_selected_action()"]
    EA --> UpdateActions["factory_update_actions"]
```

Siehe [factory_app.md](factory_app.md) → `factory_input_dispatch` und `factory_update_actions` für die nachgelagerte Aktionslogik.

---

## Menüaufbau

Die Liste der Menüpunkte wird in `app_main()` dynamisch anhand der erkannten Hardware (Dual-Slot vs. Single-Slot OTA) und der Ergebnisse der SD-Karten-Prüfung erstellt:

```mermaid
flowchart TD
    A([Start: Aufbau des Menüs]) --> B["Immer hinzufügen: Boot app0"]
    B --> C{app1-Partition\nvorhanden?}
    C -- Ja --> D["Hinzufügen: Boot app1"]
    C -- Nein --> E
    D --> E["Immer hinzufügen: Firmware von SD → app0 flashen"]
    E --> F{app1 vorhanden?}
    F -- Ja --> G["Hinzufügen: Firmware von SD → app1 flashen"]
    F -- Nein --> H
    G --> H["Immer hinzufügen: UI-Ressourcen von SD flashen"]
    H --> I["probe_sd_files()\n→ setzt die Flags fw_found / res_found"]
    I --> J["draw_menu() - vollständigen Bildschirm rendern"]
```

Anzeigen für das Vorhandensein von SD-Dateien (`FW` / `RES`) erscheinen im Menükopf. Sie werden jedes Mal neu ausgewertet, wenn die SD-Karte erneut eingebunden wird (z. B. nach einem fehlgeschlagenen Flash-Versuch).

---

## Boardspezifische Unterschiede

### Initialisierung des LCD-Treibers

Jedes Board ruft beim Start ein anderes Treiberpaar auf:

| Board-Gruppe | `_init()`-Aufruf | Bus-Typ |
|---|---|---|
| `esp32_2432s028r`, `pibot_pendant_v1_0` | `ili9341_init()` | SPI |
| `esp32_3248s035c/r`, `esp32s3_bzm_tft35_gt911` | `st7796_init()` | SPI |
| `esp32s3_4827s043c` | `ili9485_init()` | SPI |
| `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7` | `st7262_init()` | RGB parallel |
| `esp32s3_hmi43v3` | RM68120 init | I80 parallel |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 I80 init | I80 parallel |

Wenn `<board>_init()` etwas anderes als `ESP_OK` zurückgibt, protokolliert `app_main()` den Fehler, wartet 200 ms, bis der UART-Puffer geleert ist, und ruft anschließend `abort()` auf. Innerhalb der Factory-App gibt es keinen Wiederherstellungspfad für einen Anzeigefehler.

### CH422G-IO-Expander (nur `esp32s3_8048_touch_lcd_7`)

Dieses Board führt SD_CS über einen CH422G-I2C-IO-Expander (EXIO3). Das `app_main()` der Factory-App muss `io_ch422g_configure()` **nach** `touch_init()` (das den gemeinsamen I2C-Bus hochfährt) und **vor** dem ersten SD-Zugriff über `probe_sd_files()` aufrufen. Die Bitmaske `CH422G_INITIAL_OUTPUT` (`0x2E & ~(1<<3)`) muss exakt mit `board_init.c` in der Haupt-Firmware übereinstimmen, um Buskonflikte zu vermeiden.

### Strategie für die Touch-Trefferprüfung

Die drei virtuellen Button-Kreise (BTN_1 = ↑, BTN_2 = ↓, BTN_3 = ✓) werden am unteren Rand des Bildschirms gezeichnet. Die Trefferprüfung teilt die Touch-Fläche in Zonen ein:

| Bildschirmbreite | Strategie |
|---|---|
| ≤ 320 px (Hochformat) | Einfache Drittel: `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, sonst BTN_3 |
| ≥ 480 px (Querformat / groß) | Mittige Grenzen zwischen den tatsächlichen X-Koordinaten der Button-Mitten — vermeidet eine falsche Zonenzuordnung auf breiten Bildschirmen, bei denen eine einfache Drittel-Teilung nicht mit den gezeichneten Kreisen übereinstimmt |

### Konstanten für die Layout-Skalierung

Die Rendering-Konstanten werden pro Board skaliert, um über verschiedene Bildschirmgrößen hinweg einheitliche Proportionen zu erhalten:

| Board / logische Auflösung | Schriftgröße | `BTN_CIRCLE_R` | `MENU_START_Y` | `MENU_ITEM_H` |
|---|---|---|---|---|
| 240 × 320 (ILI9341) | 8 × 16 | 20 | Standard | Standard |
| 320 × 480 (ST7796 SPI) | 11 × 21 (×4/3) | 27 | 111 | 40 |
| 272 × 480 (ILI9485) | 8 × 16 | 22 | 94 | 34 |
| 480 × 272 / 800 × 480 (ST7262) | 12 × 24 | 30 | boardspezifisch | boardspezifisch |

---

## Konstanten für SD-Dateipfade

| Konstante | Pfad | Zustand |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Eingabe: zu flashende Firmware-Binärdatei |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Nach erfolgreichem Flashen umbenannt |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Nach fehlgeschlagenem Flashen umbenannt |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Eingabe: Binärdatei mit UI-Ressourcen |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Nach erfolgreichem Flashen umbenannt |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Nach fehlgeschlagenem Flashen umbenannt |

---

## Abhängigkeitsdiagramm der Komponenten

```mermaid
graph TD
    Entry["factory_app_entry\napp_main()"]

    Entry --> FLog["factory_logging\nfactory_log_silence_sd_stack"]
    Entry --> OTA["ESP-IDF esp_flash / esp_ota_ops\nrestore_otadata_from_backup"]
    Entry --> LCD["Board-LCD-Treiber\nboard_init / board_backlight"]
    Entry --> GFX["factory_graphics\ngfx_init"]
    Entry --> Btn["factory_buttons\nbuttons_init / button_wait_press"]
    Entry --> Enc["factory_encoder\nencoder_init / encoder_read"]
    Entry --> Tch["factory_touch\ntouch_init / touch_read"]
    Entry --> Buz["factory_buzzer\nbuzzer_init / buzzer_beep_short"]
    Entry --> IOExp["CH422G-BSP-Treiber\nio_ch422g_configure\nnur board-spezifisch"]

    Entry --> Menu["factory_menu_system\ndraw_menu / menu_move"]
    Entry --> Upd["factory_update_actions\nexecute_selected_action"]
    Entry --> Vis["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    Entry --> Snap["factory_snapshot\nsnapshot_check"]
    Entry --> Inp["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    Menu --> GFX
    Upd --> OTA
    Snap --> GFX
    Inp --> Menu
    Inp --> Upd
```

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [factory_app.md](factory_app.md) | Übergeordnetes Modul — beschreibt den vollständigen Umfang der Factory-App und alle untergeordneten Schwestermodule |
| [docs/Factory/](Factory/) | Ergänzende Designhinweise zur Factory-App und Bootloader-Integration |
| [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Stellt einen Kontrast zum LVGL-Bildschirmmodell der Haupt-Firmware dar; die Factory-App verwendet Bare-Metal-GFX ohne LVGL |
| [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Partitionslayout und OTA-Slot-Strategie, von denen der Backup-/Restore-Mechanismus abhängt |
| [docs/hardware/pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Physische Verdrahtung von Tastern und Encoder für `pibot_pendant_v1_0` |
