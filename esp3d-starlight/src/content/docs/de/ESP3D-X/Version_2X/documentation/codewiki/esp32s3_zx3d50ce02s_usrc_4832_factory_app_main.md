---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_main

Einstiegspunkt und Orchestrierungslogik der Factory-Wiederherstellungsanwendung für das Board **ESP32S3-ZX3D50CE02S-USRC-4832** (480×320, ST7796 über Intel 8080). Dieses Modul implementiert das vollständige Wiederherstellungsmenü: Hardware-Bring-up, Wiederherstellung des OTA-Backups, per Touch navigierbares Menü, Flashen der Firmware von der SD-Karte, Flashen der UI-Ressourcen und optional die Aufnahme eines Bildschirm-Snapshots.

---

## Inhaltsverzeichnis

1. [Modulrolle und Umfang](#1-modulrolle-und-umfang)
2. [Board-Kontext](#2-board-kontext)
3. [Architekturübersicht](#3-architekturübersicht)
4. [Modulzerlegung](#4-modulaufschlüsselung)
5. [Sequenz der Hardware-Initialisierung](#5-initialisierungsreihenfolge-der-hardware)
6. [Mechanismus zur Wiederherstellung des OTA-Backups](#6-mechanismus-zum-wiederherstellen-eines-ota-backups)
7. [Menüsystem](#7-menüsystem)
8. [Flash-Vorgänge](#8-flash-vorgänge)
9. [Display-Layout](#9-layout-der-anzeige)
10. [Virtuelle Tasten und Touch-System](#10-virtuelle-buttons-und-touch-system)
11. [Snapshot-System](#11-snapshot-system)
12. [Logging-System](#12-protokollierungssystem)
13. [Wichtige Konstanten und Konfiguration](#13-wichtige-konstanten-und-konfiguration)
14. [Datenfluss](#14-datenfluss)
15. [Verwandte Module](#15-verwandte-module)

---

## 1. Modulrolle und Umfang

Dieses Modul ist der **Orchestrierung auf oberster Ebene** der Factory-Wiederherstellungsanwendung für das Board ZX3D50CE02S-USRC-4832. Es läuft aus der OTA-Partition `factory` des ESP32-S3 und wird ausschließlich über den Software-Befehl `[ESP444]FACTORY` aufgerufen, den die Hauptfirmware des Handbediengeräts sendet — **nicht** über eine physische Taste, die beim Booten gedrückt wird (das Board hat keine physischen Tasten).

**Was dieses Modul übernimmt:**

| Verantwortung | Funktion |
|---|---|
| Einstiegspunkt der Anwendung | `app_main()` |
| Orchestrierung der Hardware-Initialisierung | Initialisierung in der Reihenfolge Display → Hintergrundbeleuchtung → gfx → Tasten → Drehgeber → Touch → Buzzer |
| Wiederherstellung des OTA-Backups | `restore_otadata_from_backup()` |
| Darstellung und Navigation des Menüs | `draw_menu()`, `menu_move()`, `menu_select()` |
| Wechsel der Boot-Partition | `boot_partition()`, `action_boot_partition()` |
| OTA-Flashen der Firmware von der SD-Karte | `action_sd_update()` |
| Flashen der UI-Ressourcen von der SD-Karte | `action_sd_update_res()` |
| Verteilung der Eingaben (Touch + physisch) | `dispatch_button()`, `touch_hint_hit_test()` |
| Darstellung von Fortschritt und Ergebnis | `draw_progress()`, `draw_result()` |
| Bildschirm-Snapshot (optional) | `snapshot_take()`, `snapshot_check()` |

**Was dieses Modul NICHT übernimmt** (delegiert an Geschwistermodule):

- Roher Display-Treiber und Zeichenprimitiven auf Pixelebene → siehe [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)
- Treiber für Tasten, Drehgeber, Touch und Buzzer → siehe [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)
- Einhängen/Aushängen der SD-Karte → siehe [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)
- Flashen und Werkzeuge für die Factory-Bereitstellung → siehe [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)

---

## 2. Board-Kontext

| Eigenschaft | Wert |
|---|---|
| SoC | ESP32-S3 |
| Board-ID | ESP32S3-ZX3D50CE02S-USRC-4832 |
| Display | 480×320, ST7796-Controller über Intel-8080-Parallelbus (I80) |
| Display-Treiber | `st7796_i80` (siehe [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)) |
| Touch-Controller | Kapazitiv (teilt den RESET-GPIO mit dem Display) |
| Physische Tasten | **Keine** — alle `GPIO_NUM_NC` |
| Physischer Drehgeber | **Keiner** — `GPIO_NUM_NC` |
| Buzzer | **Keiner** — `GPIO_NUM_NC` |
| IO-Expander | **Keiner** (anders als esp32s3\_hmi43v3, das TCA9554 verwendet) |
| Hintergrundbeleuchtung | Einfacher GPIO, aktiv hoch (`TFT_LED`) |
| Benutzerdefinierter Bootloader | **Keiner** — es gibt keinen physischen Triggermechanismus |
| Factory-Zugangspfad | Nur Software: Befehl `[ESP444]FACTORY` der Hauptfirmware |

Das Fehlen physischer Eingaben ist der wesentliche Designunterschied zu Boards wie `pibot_pendant_v1_0` oder `esp32s3_hmi43v3`. Die gesamte Benutzerinteraktion erfolgt über die **virtuellen Tasten-Hinweise**, die am unteren Rand des Touchscreens dargestellt werden.

---

## 3. Architekturübersicht

```mermaid
graph TB
    subgraph "Haupt-Firmware (CNC-Handbediengerät-App)"
        ESP444["[ESP444]FACTORY-Befehl"]
    end

    subgraph "Factory-Wiederherstellungspartition"
        AppMain["app_main()\nmain.c"]
    end

    subgraph "Hardware-Inbetriebnahme"
        DisplayInit["st7796_i80_init()\n(setzt auch Touch zurück)"]
        BacklightGPIO["gpio_config / gpio_set_level\n(TFT_LED, aktiv hoch)"]
        GFXInit["gfx_init()"]
        InputInit["buttons_init() / encoder_init()\ntouch_init() / buzzer_init()"]
    end

    subgraph "Wiederherstellungslogik (main.c)"
        OtaRestore["restore_otadata_from_backup()"]
        MenuBuild["menu_items[] erstellen"]
        ProbeSD["probe_sd_files()"]
        DrawMenu["draw_menu()"]
        MainLoop["Haupt-Ereignisschleife"]
    end

    subgraph "Benutzereingabequellen"
        TouchInput["touch_read()"]
        ButtonInput["button_wait_press()"]
        EncoderInput["encoder_read()"]
    end

    subgraph "Aktionen"
        BootAction["action_boot_partition()\nboot_partition()"]
        FWFlash["action_sd_update()\nOTA-API-Flashen"]
        ResFlash["action_sd_update_res()\nPartition direkt schreiben"]
    end

    subgraph "Geschwister-Module"
        DisplayMod["factory_app_display\ngfx + st7796_i80"]
        InputMod["factory_app_input\nButtons/Encoder/Touch/Buzzer"]
        StorageMod["factory_app_storage\nsdcard_mount/unmount"]
    end

    ESP444 -->|"setzt Boot-Partition auf Werkseinstellungen\nsichert otadata"| AppMain
    AppMain --> DisplayInit
    DisplayInit --> BacklightGPIO
    BacklightGPIO --> GFXInit
    GFXInit --> InputInit
    InputInit --> OtaRestore
    OtaRestore --> MenuBuild
    MenuBuild --> ProbeSD
    ProbeSD --> DrawMenu
    DrawMenu --> MainLoop

    MainLoop --> TouchInput
    MainLoop --> ButtonInput
    MainLoop --> EncoderInput

    TouchInput -->|"touch_hint_hit_test()"| MainLoop
    ButtonInput --> MainLoop
    EncoderInput --> MainLoop

    MainLoop -->|"dispatch_button()"| BootAction
    MainLoop -->|"dispatch_button()"| FWFlash
    MainLoop -->|"dispatch_button()"| ResFlash

    AppMain -.->|"gfx_*()-Aufrufe"| DisplayMod
    AppMain -.->|"buttons_*, touch_*, encoder_*"| InputMod
    AppMain -.->|"sdcard_mount/unmount"| StorageMod
```

---

## 4. Modulaufschlüsselung

Das Modul `esp32s3_zx3d50ce02s_usrc_4832_factory_app_main` besteht aus genau zwei Quelldateien:

```mermaid
graph LR
    subgraph "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
        MainC["main.c\nGesamte Recovery-Logik\nUI-Zeichnung, OTA, SD-Flash"]
        FactoryLog["factory_log.h\nBedingtes Debug-Logging\nStummschaltung des SD-Stacks"]
    end

    MainC -->|"#include"| FactoryLog
```

### `main.c` — Funktionsgruppen

```mermaid
graph TB
    subgraph "Funktionale Gruppen von main.c"
        G1["OTA-Backup/Wiederherstellung\nrestore_otadata_from_backup()"]
        G2["Hilfsfunktionen für Partitionen\nboot_partition()\nget_active_ota_label()"]
        G3["SD-Prüfung\nprobe_sd_files()"]
        G4["Menüsystem\nmenu_item_t, menu_move()\nmenu_select(), draw_menu_item()"]
        G5["Zeichnung der Benutzeroberfläche\ndraw_header(), draw_menu()\ndraw_footer_zone(), draw_progress()\ndraw_flashing_screen(), draw_result()\ndraw_sd_indicators()"]
        G6["Hinweissymbole für Buttons\ndraw_circle(), draw_up_arrow()\ndraw_down_arrow(), draw_check_mark()\ndraw_button_hint_at(), draw_button_hints()\ndraw_button_hint_pressed()"]
        G7["Touch-Navigation\ntouch_hint_hit_test()"]
        G8["Aktionen\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        G9["Eingabeverteilung\ndispatch_button()\nexecute_selected_action()"]
        G10["Snapshot (optional)\nsnap_find_next_number()\nsnapshot_take()\nsnapshot_check()"]
        G11["Einstiegspunkt\napp_main()"]
        G12["Statusleiste\nshow_status(), clear_status()"]
    end
```

### `factory_log.h` — Log-Gate zur Kompilierzeit

| Symbol | Verhalten |
|---|---|
| `FACTORY_LOGD(tag, fmt, ...)` | Erweitert zu `ESP_LOGI`, wenn `FACTORY_LOG_LEVEL != 0`, sonst zu `do {} while (0)` |
| `FACTORY_LOG_LEVEL` | Wird durch `ENABLE_FACTORY_DEBUG_LOG` in `Factory/CMakeLists.txt` festgelegt; Standard `0` (still) |
| `factory_log_silence_sd_stack()` | Ruft `esp_log_level_set()` für 8 SD/FAT-Treiber-Tags auf, um Laufzeit-Meldungen zu unterdrücken |

`ESP_LOGW` und `ESP_LOGE` bleiben unabhängig von `FACTORY_LOG_LEVEL` immer aktiv.

---

## 5. Initialisierungsreihenfolge der Hardware

Die Initialisierungsreihenfolge in `app_main()` ist durch gemeinsame Hardware-Leitungen **strikt eingeschränkt**:

```mermaid
sequenceDiagram
    participant App as app_main()
    participant Display as st7796_i80_init()
    participant BL as Hintergrundbeleuchtung-GPIO
    participant GFX as gfx_init()
    participant Btn as buttons_init()
    participant Enc as encoder_init()
    participant Touch as touch_init()
    participant Buzz as buzzer_init()

    App->>Display: st7796_i80_init()
    Note over Display,Touch: KRITISCH: Der RESET-GPIO des Displays ist physisch<br/>mit dem RESET des Touch-Controllers geteilt.<br/>st7796_i80_init() erzeugt den Panel-Reset-Impuls,<br/>der den Touch-Controller ebenfalls aus dem Reset führt.
    Display-->>App: ESP_OK oder abort()

    App->>BL: gpio_config(TFT_LED, OUTPUT)
    App->>BL: gpio_set_level(TFT_LED, 1)
    Note over BL: Aktiv hoch, kein IO-Expander,<br/>kein PWM auf diesem Board

    App->>GFX: gfx_init()
    Note over GFX: Einrichtung von Frame-Puffer und Schriftart

    App->>Btn: buttons_init()
    Note over Btn: Keine Funktion - BUTTON_n_PIN alle NC

    App->>Enc: encoder_init()
    Note over Enc: Keine Funktion - ENCODER_n_PIN alle NC

    App->>Touch: touch_init()
    Note over Touch: Muss NACH st7796_i80_init() ausgeführt werden.<br/>touch.c rst_pin ist NC.

    App->>Buzz: buzzer_init()
    Note over Buzz: Keine Funktion - BUZZER_PIN ist NC
```

> **Kritische Einschränkung:** Auf diesem Board darf `touch_init()` immer erst nach `st7796_i80_init()` aufgerufen werden. Anzeige und Touch-Controller nutzen denselben GPIO `TFT_RST_PIN`. Wenn `touch_init()` den Reset vor der Initialisierung der Anzeige unabhängig betätigen würde, könnte der Zustand des Panels beschädigt werden. Das ist anders als bei Boards mit IO-Expander (z. B. `esp32s3_hmi43v3` mit TCA9554), bei denen die Leitungen unabhängig gesteuert werden können.

---

## 6. Mechanismus zum Wiederherstellen eines OTA-Backups

### Zweck

Die Haupt-Firmware des CNC-Handbediengeräts schreibt ein Backup der OTA-Metadaten des ESP32 (`otadata`-Partition) in einen reservierten Flash-Sektor, **bevor** die Boot-Partition auf `factory` gewechselt wird. So wird sichergestellt, dass beim Gerät die Stromversorgung während der Wiederherstellung entzogen wird, ein anschließender Boot-Vorgang weiterhin auf die korrekte Haupt-Firmware-Partition (`app0`) zielt und nicht unbegrenzt zur Factory zurückkehrt.

### Flash-Layout

```
Flash address space
┌────────────────────┬──────────┐
│ 0x0000  Bootloader │          │
├────────────────────┤          │
│ 0x8000  ... (gap)  │          │
├────────────────────┤          │
│ 0xB000  BACKUP     │ ← OTADATA_BACKUP_OFFSET (4 KB sector)
│         sector     │   Written by main firmware (esp444.cpp)
│  +0x00  entry1[32] │   Magic at +0x40 = 0xAA55AA55
│  +0x20  entry2[32] │
│  +0x40  MAGIC[4]   │
├────────────────────┤          │
│ 0xC000  Partition  │          │
│         table      │          │
├────────────────────┤          │
│ 0xD000  NVS part.  │          │
├────────────────────┤          │
│ 0x10000 otadata    │ ← OTADATA_OFFSET (2×4 KB)
│  entry1[32]        │   Restored to here from backup
│  entry2[32]        │
├────────────────────┤          │
│ ...     app0       │          │
│ ...     app1       │          │
│ ...     factory    │ ← We are here
│ ...     ui_res     │          │
└────────────────────┘
```

### Wiederherstellungsablauf

```mermaid
flowchart TD
    Start["restore_otadata_from_backup()"]
    ReadMagic["esp_flash_read(NULL, &magic,\nOTADATA_BACKUP_OFFSET + 0x40, 4)"]
    CheckMagic{magic == 0xAA55AA55?}
    LogNoBackup["FACTORY_LOGD: Kein Backup gefunden\nreturn false"]
    ReadEntries["entry1[32] und entry2[32] lesen\nvon OTADATA_BACKUP_OFFSET"]
    CheckEmpty{Beide Einträge\nnur 0xFF?}
    LogEmpty["ESP_LOGW: Leeres Backup\ngoto clear_backup"]
    EraseOtadata["esp_flash_erase_region(NULL,\n0x10000, 0x1000)\nesp_flash_erase_region(NULL,\n0x11000, 0x1000)"]
    WriteEntry1{entry1 nicht leer?}
    WriteE1["esp_flash_write(NULL, entry1, 0x10000, 32)"]
    WriteEntry2{entry2 nicht leer?}
    WriteE2["esp_flash_write(NULL, entry2, 0x11000, 32)"]
    ClearBackup["esp_flash_erase_region(NULL,\n0xB000, 0x1000)\n(verhindert ein erneutes Wiederherstellen beim nächsten Boot)"]
    ReturnTrue["return true"]

    Start --> ReadMagic
    ReadMagic --> CheckMagic
    CheckMagic -->|Nein| LogNoBackup
    CheckMagic -->|Ja| ReadEntries
    ReadEntries --> CheckEmpty
    CheckEmpty -->|Ja| LogEmpty
    LogEmpty --> ClearBackup
    CheckEmpty -->|Nein| EraseOtadata
    EraseOtadata --> WriteEntry1
    WriteEntry1 -->|Ja| WriteE1
    WriteE1 --> WriteEntry2
    WriteEntry1 -->|Nein| WriteEntry2
    WriteEntry2 -->|Ja| WriteE2
    WriteE2 --> ClearBackup
    WriteEntry2 -->|Nein| ClearBackup
    ClearBackup --> ReturnTrue
```

### Wichtige Einschränkungen

| Einschränkung | Detail |
|---|---|
| Ausrichtung von `OTADATA_BACKUP_OFFSET` | Muss an einer 4-KB-Grenze ausgerichtet sein |
| Bereich von `OTADATA_BACKUP_OFFSET` | Nach dem Ende des Bootloaders, vor der Partitionstabelle bei `0xC000` |
| Keine Überschneidung von Partitionen | Erste Partition (NVS) beginnt bei `0xD000` |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | In der factory-`sdkconfig` erforderlich — Adressen unterhalb der ersten Partition werden direkt beschrieben. Die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug; das ist beabsichtigt. |
| Muss mit der Haupt-Firmware übereinstimmen | Die Werte von `OTADATA_BACKUP_OFFSET` und `BACKUP_MAGIC` **müssen identisch** in beiden `main.c` und der `esp444.cpp` der Haupt-Firmware sein. |

---

## 7. Menüsystem

### Menüpunkte

Menüpunkte werden beim Start dynamisch anhand der erkannten Partitionen und der statischen Struktur `menu_item_t` aufgebaut:

```c
typedef struct {
    const char *label;      // Display label
    menu_action_t action;   // Action enum
    uint16_t color;         // Text color when not selected
} menu_item_t;
```

| Bedingung | Hinzugefügte Einträge |
|---|---|
| Immer | `"Boot app0"` (MENU_ACTION_BOOT_APP0) |
| `has_app1 == true` | `"Boot app1"` (MENU_ACTION_BOOT_APP1) |
| Immer | `"SD -> app0"` (MENU_ACTION_SD_UPDATE_APP0) |
| `has_app1 == true` | `"SD -> app1"` (MENU_ACTION_SD_UPDATE_APP1) |
| Immer | `"SD -> resources"` (MENU_ACTION_SD_UPDATE_RES) |

`has_app1` wird beim Start mit `esp_partition_find_first(APP, ANY, "app1")` erkannt. Bei dieser Board-Variante wird standardmäßig nur `app0` mitgeliefert.

### Menüstatus

```
Static state:
  menu_items[]      — array of up to MENU_MAX_ITEMS (8) items
  menu_count        — actual item count (3 without app1, 5 with app1)
  menu_selected     — index of currently highlighted item
  last_status_msg   — footer status text (or "" for default message)
  last_status_color — footer text color
  sd_has_fw         — true if /sdcard/esp3dfw.bin exists
  sd_has_res        — true if /sdcard/ui_resources.bin exists
  has_app1          — true if app1 partition found
```

### Navigationslogik

```mermaid
flowchart LR
    subgraph "Navigation (menu_move)"
        MoveUp["menu_move(-1)\ndirection = -1"]
        MoveDown["menu_move(+1)\ndirection = +1"]
        CalcTarget["target = selected + direction"]
        WrapTop{target < 0?}
        WrapBot{target >= count?}
        SetBottom["target = count - 1"]
        SetTop["target = 0"]
        MenuSelect["menu_select(target)"]
    end

    MoveUp --> CalcTarget
    MoveDown --> CalcTarget
    CalcTarget --> WrapTop
    WrapTop -->|Ja| SetBottom
    WrapTop -->|Nein| WrapBot
    WrapBot -->|Ja| SetTop
    WrapBot -->|Nein| MenuSelect
    SetBottom --> MenuSelect
    SetTop --> MenuSelect
```

`menu_select()` ruft zusätzlich `clear_status()` auf, wenn eine Statusmeldung angezeigt wird, und zeichnet anschließend nur die beiden betroffenen Menüeinträge (alte und neue Auswahl) neu, anstatt den gesamten Bildschirm.

---

## 8. Flash-Vorgänge

### 8.1 Flashen der Firmware (`action_sd_update`)

Flasht `esp3dfw.bin` von der SD-Karte in eine Ziel-OTA-Partition mithilfe der ESP-IDF-OTA-API.

```mermaid
sequenceDiagram
    participant Main as action_sd_update()
    participant Part as esp_partition_find_first()
    participant SD as sdcard_mount()
    participant File as fopen(FW_FILENAME)
    participant OTA as esp_ota_begin/write/end
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Zielpartition anhand des Labels finden
    Part-->>Main: update_part oder NULL → show_status error

    Main->>SD: sdcard_mount()
    SD-->>Main: ESP_OK oder → show_status error

    Main->>File: fopen("/sdcard/esp3dfw.bin", "rb")
    File-->>Main: fw_file oder NULL → show_status error

    Main->>Main: fw_size prüfen (>0, ≤ Partitionsgröße)

    Main->>Display: draw_flashing_screen()

    Main->>OTA: esp_ota_begin(update_part, fw_size, &handle)

    loop 1-KB-Blöcke, bis fw_size geschrieben ist
        Main->>File: fread(buf, 1, 1024, fw_file)
        File-->>Main: read_len Bytes
        Main->>OTA: esp_ota_write(handle, buf, read_len)
        Main->>Display: draw_progress(percent) bei Änderung
    end

    Main->>OTA: esp_ota_end(handle)
    Main->>OTA: esp_ota_set_boot_partition(update_part)
    Main->>Main: esp3dfw.bin → esp3dfw.ok umbenennen (oder .bad)
    Main->>SD: sdcard_unmount()
    Main->>Main: draw_result(ok, ...) und dann esp_restart() oder draw_menu()
```

**Fehlerbehandlung:** Wenn ein Schritt fehlschlägt, wird `esp_ota_abort()` aufgerufen, die Datei wird in `.bad` umbenannt und das Recovery-Menü neu gezeichnet. Die Heap-Größe wird vor und nach dem Einhängen der SD-Karte protokolliert, um die Diagnose von Allokationsfehlern bei Builds mit knappem Speicher zu erleichtern.

### 8.2 Flashen der Ressourcen (`action_sd_update_res`)

Flasht `ui_resources.bin` von der SD-Karte in die Partition `ui_resources` mittels direktem Schreiben in die Partition (nicht über die OTA-API, da es sich um eine Datenpartition handelt).

```mermaid
sequenceDiagram
    participant Main as action_sd_update_res()
    participant Part as esp_partition_find_first(DATA, ANY, "ui_resources")
    participant SD as sdcard_mount()
    participant File as fopen(RES_FILENAME)
    participant Flash as esp_partition_erase_range + write
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: Datenpartition "ui_resources" finden
    Main->>SD: sdcard_mount()
    Main->>File: fopen("/sdcard/ui_resources.bin", "rb")

    Note over File: Liest die ersten 16 Bytes, um den Build-Header zu prüfen:<br/>'ESP3'-Magic-Wert + Variantenstring mit 12 Zeichen.<br/>Protokolliert die Variante zur Erkennung von Abweichungen.

    Main->>Main: res_size prüfen (>0, ≤ Partitionsgröße)
    Main->>Display: draw_flashing_screen()
    Main->>Flash: esp_partition_erase_range(res_part, 0, res_part->size)

    loop 1-KB-Blöcke, bis res_size geschrieben wurde
        Main->>File: fread(buf, 1, 1024, res_file)
        Main->>Flash: esp_partition_write(res_part, offset, buf, read_len)
        Main->>Display: draw_progress(percent) bei Änderung
    end

    Main->>Main: ui_resources.bin umbenennen in .ok oder .bad
    Main->>SD: sdcard_unmount()
    Main->>Main: esp_restart() bei Erfolg, sonst draw_menu() bei Fehler
```

**Prüfung des Build-Headers:** Die ersten 16 Bytes von `ui_resources.bin` enthalten `"ESP3"` + eine Variante-Zeichenkette mit 12 Zeichen (erzeugt von `generate_resources.py`). Dies wird protokolliert, um Abweichungen zwischen Board und Transport früh zu erkennen — das Flashen wird durch eine Abweichung nicht blockiert, es wird lediglich eine Warnung protokolliert.

### Namenskonvention für Dateien

| Phase | Dateiname der Firmware | Dateiname der Ressourcen |
|---|---|---|
| Vor dem Flashen | `esp3dfw.bin` | `ui_resources.bin` |
| Nach Erfolg | `esp3dfw.ok` | `ui_resources.ok` |
| Nach Fehlschlag | `esp3dfw.bad` | `ui_resources.bad` |

Dies verhindert, dass bei späteren Aufrufen eine defekte Binärdatei erneut geflasht wird, sofern das Umbenennen vor dem Neustart erfolgreich war.

---

## 9. Layout der Anzeige

Die Recovery-Oberfläche verwendet **font8×16** (nicht font12×24), da die Leinwand mit 480 px schmaler ist als bei Boards, die die breitere Schrift verwenden (z. B. `esp32s3_hmi43v3` mit 800 px). Die Höhe von 320 px bietet mehr vertikalen Platz als bei einigen anderen Boards (z. B. `esp32s3_4827s043c` mit 272 px), sodass mit denselben Layout-Konstanten zusätzlicher Rand bleibt.

```
┌──────────────────────────────────────────────────┐ y=0
│          Recovery v1.x.x   (COLOR_CYAN)          │ y=13
│──────────────────────────────────────── y=40 ────│
│        Active: app0 (default)  (YELLOW)           │ y=45
│ SD:  FW  RES  (right-aligned, GREEN/CYAN)         │ y=68
│──────────────────────────────────────── y=88 ────│
│ ┌────────────────────────────────────┐            │ y=94  MENU_START_Y
│ │  Boot app0   ← highlight box      │ item 0     │       MENU_ITEM_H=34
│ └────────────────────────────────────┘            │
│   Boot app1                                       │ item 1
│   SD -> app0                                      │ item 2
│   SD -> app1                                      │ item 3
│   SD -> resources                                 │ item 4
│                                                   │
│─────────────────────────────── STATUS_Y-7 ───────│
│    Power off to cancel  (or status message)       │ STATUS_Y
│─────────────────────────────── BTN_HINT_BASE_Y ──│
│     ↑              ↓              ✓               │ BTN_HINT_CY
│  (BTN_1/blue)  (BTN_2/blue)  (BTN_3/green)       │
└──────────────────────────────────────────────────┘ y=319
 x=0                                            x=479
```

### Layout-Konstanten

| Konstante | Wert | Beschreibung |
|---|---|---|
| `MENU_START_Y` | 94 | Y des ersten Menüpunkts |
| `MENU_ITEM_H` | 34 | Höhe pro Menüpunkt (inkl. Abstand) |
| `MENU_PAD_X` | 20 | Linker/rechter Innenabstand für Menüpunkte |
| `FONT_WIDTH` | 8 | Pixelbreite eines Zeichens |
| `FONT_HEIGHT` | 16 | Pixelhöhe eines Zeichens |
| `BTN_CIRCLE_R` | 22 | Radius der virtuellen Button-Kreise |
| `BTN_HINT_H` | 53 | Gesamthöhe der Button-Hinweisleiste (2×22+9) |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y der Status-/Fußzeile |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Y des oberen Trenners der Hinweisleiste |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Mittelpunkt-Y aller Hinweiskreise |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` = 140 | Mittelpunkt-X: Aufwärts-Button |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 240 | Mittelpunkt-X: Abwärts-Button |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 340 | Mittelpunkt-X: OK-Button |

### Farbpalette

| Konstante | RGB-Werte | Verwendung |
|---|---|---|
| `MENU_HIGHLIGHT` | `GFX_RGB565(0,80,160)` | Füllung des Auswahlkastens |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)` | Text des ausgewählten Menüpunkts |
| `BTN_NAV_COLOR` | `GFX_RGB565(100,160,255)` | Symbole für Aufwärts-/Abwärts-Button |
| `BTN_OK_COLOR` | `GFX_RGB565(100,220,100)` | Symbol für OK/Auswählen-Button |
| `BTN_PRESSED_COLOR` | `GFX_RGB565(180,80,220)` | Aufleuchten als Feedback bei Touch-Druck |

---

## 10. Virtuelle Buttons und Touch-System

Da das Board keine physischen Tasten hat, ist der kapazitive Touchscreen die einzige echte Eingabemöglichkeit. Die Recovery-App zeichnet drei **virtuelle Button-Hinweise** am unteren Rand des Bildschirms und ordnet die Touch-Koordinaten diesen zu.

### Zuordnung der virtuellen Buttons

| Virtueller Button | Symbol | Aktion | Mittelpunkt-X des Kreises |
|---|---|---|---|
| `BTN_1` | ↑ Aufwärts-Pfeil | `menu_move(-1)` | 140 (`SCREEN_WIDTH/2 - 100`) |
| `BTN_2` | ↓ Abwärts-Pfeil | `menu_move(+1)` | 240 (`SCREEN_WIDTH/2`) |
| `BTN_3` | ✓ Häkchen | `execute_selected_action()` | 340 (`SCREEN_WIDTH/2 + 100`) |

### Touch-Trefferprüfung

Die Trefferprüfung verwendet **Spaltenmittelpunkte zwischen den Button-Mittelpunkten** und keine Bildschirm-Drittel, da die Symbole um die Bildschirmmitte gruppiert sind. Mit Bildschirm-Dritteln würden BTN_1 und BTN_3 den falschen Spalten zugeordnet.

```mermaid
flowchart TD
    Touch["touch_hint_hit_test(x, y)"]
    CheckY{y < BTN_HINT_BASE_Y?}
    ReturnNone["return BTN_NONE"]
    Boundary12["boundary_1_2 = (CX1 + CX2) / 2\n= (140 + 240) / 2 = 190"]
    Boundary23["boundary_2_3 = (CX2 + CX3) / 2\n= (240 + 340) / 2 = 290"]
    CheckX1{x < 190?}
    CheckX2{x < 290?}
    RetBtn1["return BTN_1 (nach oben)"]
    RetBtn2["return BTN_2 (nach unten)"]
    RetBtn3["return BTN_3 (OK)"]

    Touch --> CheckY
    CheckY -->|Ja| ReturnNone
    CheckY -->|Nein| Boundary12
    Boundary12 --> Boundary23
    Boundary23 --> CheckX1
    CheckX1 -->|Ja| RetBtn1
    CheckX1 -->|Nein| CheckX2
    CheckX2 -->|Ja| RetBtn2
    CheckX2 -->|Nein| RetBtn3
```

### Verarbeitung von Touch-Ereignissen (Hauptschleife)

```mermaid
flowchart TD
    ReadTouch["touch = touch_read()"]
    WasPressed{touch.pressed &&\n!touch_was_pressed?}
    HitTest["vbtn = touch_hint_hit_test(touch.x, touch.y)"]
    ValidBtn{vbtn != BTN_NONE?}
    PressFeedback["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80ms)"]
    RedrawHints["draw_button_hints()"]
    Dispatch["dispatch_button(vbtn)"]
    UpdateState["touch_was_pressed = touch.pressed"]

    ReadTouch --> WasPressed
    WasPressed -->|Ja| HitTest
    WasPressed -->|Nein| UpdateState
    HitTest --> ValidBtn
    ValidBtn -->|Ja| PressFeedback
    ValidBtn -->|Nein| UpdateState
    PressFeedback --> RedrawHints
    RedrawHints --> Dispatch
    Dispatch --> UpdateState
```

Die Flankenerkennung `touch_was_pressed` (`pressed && !was_pressed`) verhindert wiederholte Auslöser durch einen dauerhaft gedrückten Finger. Das violette Aufleuchten (`BTN_PRESSED_COLOR`) und die Verzögerung von 80 ms liefern ein visuelles Feedback, das der Haptik entspricht, bevor die Aktion ausgeführt wird.

### Primitive zum Zeichnen von Symbolen

Alle Symbol-Primitive bestehen ausschließlich aus `gfx_hline()`-Spannen (keine diagonale Linienunterstützung erforderlich):

| Funktion | Symbol | Geometrie |
|---|---|---|
| `draw_circle(cx,cy,r,color)` | Kreis-Kontur | Midpoint-Algorithmus, 8-fache Symmetrie |
| `draw_up_arrow(cx,cy,color)` | ↑ Pfeil | 7 Zeilen Kopf + 10 Zeilen Schaft; passt innerhalb r=22 |
| `draw_down_arrow(cx,cy,color)` | ↓ Pfeil | 10 Zeilen Schaft + 7 Zeilen Kopf; passt innerhalb r=22 |
| `draw_check_mark(cx,cy,color)` | ✓ Häkchen | 4 px dick, zwei Arme mit Verbindungszeile |

Jeder Button-Kreis wird zweimal gezeichnet (Radien `r` und `r-1`), um eine kräftigere Kontur ohne Füllung zu erhalten.

---

## 11. Snapshot-System

Das Snapshot-System wird über `#ifdef ENABLE_SNAPSHOT` **bedingt kompiliert**. Wenn es aktiviert ist, erfasst das Drücken von GPIO0 (die BOOT-Taste des ESP32-S3 auf dem Devkit-Board) den aktuellen Bildschirmzustand in einer `.raw`-Datei auf der SD-Karte. Dies ist in erster Linie ein Hilfsmittel für Entwicklung und Dokumentation.

```mermaid
flowchart TD
    Check["snapshot_check()\nwird bei jedem Durchlauf der Hauptschleife\nund bei wichtigen Schritten des Flashens aufgerufen"]
    GPIO0{"gpio_get_level(GPIO_NUM_0) == 0?"}
    Debounce["vTaskDelay(50ms)"]
    Recheck{weiterhin gedrückt?}
    Take["snapshot_take()"]
    WaitRelease["Auf Freigabe von GPIO0 warten\n+ 50ms Entprellzeit"]
    Return["return (kein Snapshot)"]

    Check --> GPIO0
    GPIO0 -->|Nein| Return
    GPIO0 -->|Ja| Debounce
    Debounce --> Recheck
    Recheck -->|Nein| Return
    Recheck -->|Ja| Take
    Take --> WaitRelease
    WaitRelease --> Return
```

### Sequenz der Snapshot-Aufnahme

```mermaid
sequenceDiagram
    participant Snap as snapshot_take()
    participant SD as sdcard_mount()
    participant GFX as gfx_snapshot_begin/end()
    participant Draw as Vollständiges Neuzeichnen des Bildschirms

    Snap->>SD: sdcard_mount()
    Snap->>Snap: snap_find_next_number() beim ersten Aufruf\n(durchsucht /sdcard/snap000.raw .. snap999.raw)
    Snap->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: Alle weiteren gfx_*-Aufrufe<br/>schreiben Pixel sowohl in den Bildschirm als auch in die Datei
    Snap->>Draw: draw_menu() - oder - draw_flashing_screen() + draw_progress()
    Snap->>GFX: gfx_snapshot_end()
    Snap->>Snap: s_snapshot_count++
```

### Snapshot-Zustandsvariablen

| Variable | Zweck |
|---|---|
| `s_snap_in_flash` | `true` während des Flashens von OTA/Ressourcen; der Snapshot zeichnet den Flash-Fortschrittsbildschirm anstelle des Menüs neu |
| `s_flash_last_percent` | Letzter Fortschrittsprozentsatz; wird an `draw_progress()` übergeben, wenn während eines Flash-Snapshots neu gezeichnet wird |
| `s_snapshot_count` | Wird nach jeder Aufnahme monoton erhöht; beim ersten Snapshot durch Scannen vorhandener Dateien initialisiert |

`snapshot_check()` wird auch an diesen strategischen Flash-Prüfpunkten aufgerufen: nach `draw_flashing_screen()`, bei jeder Aktualisierung des Fortschrittsprozentsatzes und nach `draw_result()`.

---

## 12. Protokollierungssystem

### Design von `factory_log.h`

```mermaid
graph LR
    ENABLE_FLAG["ENABLE_FACTORY_DEBUG_LOG\n(Option in Factory/CMakeLists.txt)"]
    LOG_LEVEL["FACTORY_LOG_LEVEL\n(Define zur Compile-Zeit:\n0=stumm, 1=aktiv)"]
    LOGD_MACRO["FACTORY_LOGD(tag, fmt, ...)\n→ ESP_LOGI, wenn level≠0\n→ do {} while(0), wenn level=0"]
    SILENCE_FN["factory_log_silence_sd_stack()\n→ esp_log_level_set() × 8 Tags\n→ ESP_LOG_NONE zur Laufzeit"]

    ENABLE_FLAG -->|"ON → =1"| LOG_LEVEL
    ENABLE_FLAG -->|"OFF → =0"| LOG_LEVEL
    LOG_LEVEL --> LOGD_MACRO
```

### SD-Stack-Tags zur Laufzeit stummgeschaltet

`factory_log_silence_sd_stack()` (erster Aufruf in `app_main`) setzt diese Tags auf `ESP_LOG_NONE`:

```
"sdmmc"         "vfs_fat_sdmmc"   "sdmmc_periph"   "sdmmc_req"
"sdmmc_common"  "fatfs"           "sdspi"          "sd_diskio"
```

Diese werden aus folgenden Gründen stummgeschaltet:
- **Produktions-Builds (Stufe 0):** `sdkconfig.prod_log` unterdrückt sie bereits, aber das Stumschalten zur Laufzeit stellt die Korrektheit sicher, falls die sdkconfig-Basis irgendwann geändert wird.
- **Debug-Builds (Stufe 1):** Die Obergrenze in `sdkconfig` wird für alles auf `INFO` angehoben, was den SD-Stack redselig macht und die eigene Logik der Factory-App verdeckt.

Interne Start-Logs von ESP-IDF, die vor `app_main()` ausgegeben werden, werden separat über `sdkconfig.prod_log` behandelt und nicht über diesen Laufzeitmechanismus.

---

## 13. Wichtige Konstanten und Konfiguration

### Konstanten des Flash-Layouts

| Konstante | Wert | Hinweise |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Standardadresse der otadata auf dem ESP32-S3 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes pro OTA-Eintrag |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | **Muss mit `esp444.cpp` in der Hauptfirmware übereinstimmen** |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Byte-Offset im Backup-Sektor für das Magic-Word |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel-Wert; **muss mit der Hauptfirmware übereinstimmen** |

### SD-Dateipfade

| Konstante | Pfad | Beschreibung |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binärdatei der Hauptfirmware |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Zielname beim Umbenennen bei Erfolg |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Zielname beim Umbenennen bei Fehlschlag |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binärdatei der UI-Ressourcen |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Zielname beim Umbenennen bei Erfolg |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Zielname beim Umbenennen bei Fehlschlag |

### Flash-Puffer

```c
uint8_t buf[1024];   // 1 KB static read buffer — shared by both flash operations
```

Ein statischer Puffer mit 1 KB verhindert eine Fragmentierung des Arbeitsspeichers während der Wiederherstellung. Sowohl `action_sd_update()` als auch `action_sd_update_res()` verwenden dieses Muster mit separaten lokalen Deklarationen.

### Menü-Grenzen

| Konstante | Wert | Beschreibung |
|---|---|---|
| `MENU_MAX_ITEMS` | 8 | Maximale Anzahl an Menüeinträgen insgesamt (Array-Größe) |
| Typische Anzahl (ohne app1) | 3 | Boot app0, SD→app0, SD→Ressourcen |
| Typische Anzahl (mit app1) | 5 | + Boot app1, SD→app1 |

---

## 14. Datenfluss

### Hauptschleife der Ereignisse

```mermaid
flowchart TD
    Start["app_main() - Initialisierung abgeschlossen\nMenü gezeichnet"]
    Loop["Hauptschleife (endlos)"]

    Snap["snapshot_check()\nif ENABLE_SNAPSHOT"]
    Enc["encoder_read()"]
    EncUp{enc > 0?}
    EncDown{enc < 0?}
    MoveUp["menu_move(-1)\nCW = hoch"]
    MoveDown["menu_move(+1)\nCCW = runter"]

    Btn["button_wait_press(100ms timeout)"]
    DispBtn["dispatch_button(btn)"]

    Touch["touch_read()"]
    EdgeDetect{pressed &&\n!was_pressed?}
    HitTest["touch_hint_hit_test(x,y)"]
    ValidBtn{BTN_NONE?}
    Feedback["draw_button_hint_pressed\nbuzzer_beep_short\nvTaskDelay(80ms)\ndraw_button_hints"]
    DispTouch["dispatch_button(vbtn)"]
    UpdateWas["touch_was_pressed = touch.pressed"]

    Start --> Loop
    Loop --> Snap
    Snap --> Enc
    Enc --> EncUp
    EncUp -->|Ja| MoveUp
    EncUp -->|Nein| EncDown
    EncDown -->|Ja| MoveDown
    EncDown -->|Nein| Btn
    MoveUp --> Btn
    MoveDown --> Btn
    Btn --> DispBtn
    DispBtn --> Touch
    Touch --> EdgeDetect
    EdgeDetect -->|Nein| UpdateWas
    EdgeDetect -->|Ja| HitTest
    HitTest --> ValidBtn
    ValidBtn -->|Ja, keine| UpdateWas
    ValidBtn -->|Nein, gefunden| Feedback
    Feedback --> DispTouch
    DispTouch --> UpdateWas
    UpdateWas --> Loop
```

### Pfad der Aktionsausführung

```mermaid
flowchart TD
    Dispatch["dispatch_button(btn)"]
    BTN1{BTN_1?}
    BTN2{BTN_2?}
    BTN3{BTN_3?}
    MenuUp["menu_move(-1)"]
    MenuDown["menu_move(+1)"]
    Execute["execute_selected_action()"]
    GetAction["switch(menu_items[selected].action)"]
    BootApp0["action_boot_partition('app0')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    BootApp1["action_boot_partition('app1')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    SDApp0["action_sd_update('app0')\n→ OTA-API-Schreibvorgang\n→ esp_restart() bei OK"]
    SDApp1["action_sd_update('app1')\n→ OTA-API-Schreibvorgang\n→ esp_restart() bei OK"]
    SDRes["action_sd_update_res()\n→ direkter Schreibvorgang auf die Partition\n→ esp_restart() bei OK"]

    Dispatch --> BTN1
    BTN1 -->|Ja| MenuUp
    BTN1 -->|Nein| BTN2
    BTN2 -->|Ja| MenuDown
    BTN2 -->|Nein| BTN3
    BTN3 -->|Ja| Execute
    Execute --> GetAction
    GetAction --> BootApp0
    GetAction --> BootApp1
    GetAction --> SDApp0
    GetAction --> SDApp1
    GetAction --> SDRes
```

---

## 15. Verwandte Module

Dieses Modul steuert die Wiederherstellungsanwendung, indem es alle Geschwistermodule von `esp32s3_zx3d50ce02s_usrc_4832_factory_app` aufruft. Dokumentation der einzelnen Teilsysteme:

| Modul | Dokumentation | Aufgabe |
|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_display` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | GFX-Abstraktionsschicht (`gfx_*`) und ST7796-I80-Treiber (`st7796_i80_init`, `st7796_i80_flush_ready_cb`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_input` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | Physische Eingabetreiber: Tasten, Drehgeber, Touch (`touch_read`, `touch_point_t`), Summer — alle sind auf diesem Board No-ops |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) | Einhängen und Aushängen der SD-Karte (`sdcard_mount`, `sdcard_unmount`) |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md) | Tools auf der Host-Seite: `flash_all.py`, `flash_factory.py`, Schriftgenerator, Raw-zu-PNG-Konverter |
| `esp32s3_zx3d50ce02s_usrc_4832_bsp` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_bsp.md](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | Board Support Package für die Haupt-Firmware des Handbediengeräts (LVGL-Integration, `board_init`, I80-Vsync-Callback) — getrennt von der Factory-App |

Für ähnliche Factory-Apps auf anderen Boards:

- **PiBot Pendant v1.0** (mit physischen Tasten, Drehgeber, Summer, ILI9341-SPI-Display): [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md)
- **esp32s3\_hmi43v3** (I80-Display wie dieses Board, aber mit TCA9554-IO-Expander für einen unabhängigen Display-/Touch-Reset und RM68120-Controller): [esp32s3\_hmi43v3\_factory\_app\_main.md](esp32s3_hmi43v3_factory_app_main.md)

Für die Referenzdokumentation auf Projektebene:

- `docs/Factory/` — Dokumentation der Factory-App und des Bootloaders
- `docs/guides/esp32_memory_constraints.md` — Referenz zum Arbeitsspeicher und zur Fragmentierung
- `docs/guides/board_build_guidelines.md` — Build-Konfiguration pro Board
- `docs/ui_resources/development.md` — Binärformat der `ui_resources`-Partition und Update-Mechanismen
