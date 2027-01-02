---
title: "Aktionen für das Factory-Update"
---

# Aktionen für das Factory-Update

## Übersicht

Das Modul `factory_update_actions` implementiert die **Wiederherstellungs- und Update-Vorgänge**, die von der Anwendung der Factory-Partition ausgeführt werden. Es ist der operative Kern des Recovery-Menüs: Es flashet neue Firmware oder UI-Ressourcen von einer SD-Karte, wechselt zwischen den OTA-Anwendungspartitionen und stellt den OTA-Datensektor wieder her, damit ein Power-Cycle aus der Recovery-Umgebung heraus immer den richtigen Anwendungsslot fortsetzt.

Dieses Modul läuft auf jeder unterstützten Board-Variante. Die Logik ist **auf allen Boards identisch**; nur die Includes des Display-Treibers und die Skalierungskonstanten des Layouts (`FONT_WIDTH`, `BTN_CIRCLE_R`, `SCREEN_WIDTH`) unterscheiden sich zwischen den Implementierungen. Jedes Board enthält eine eigene Kopie in `boards/<board>/Factory/main/main.c`.

### Position in der Factory-Anwendung

Die Factory-Anwendung ist eine eigenständige ESP-IDF-Anwendung, die in einer eigenen `factory`-Flash-Partition gespeichert ist, vollständig getrennt von der Haupt-Firmware und unabhängig von LVGL. Die Modul-Hierarchie innerhalb der Factory-App ist:

```
Factory_Application_&_Bootloader
└── factory_app / factory_app_core
    ├── factory_app_entry        – app_main, hardware init
    ├── factory_menu_system      – menu rendering, navigation
    ├── factory_update_actions   ← THIS MODULE
    ├── factory_visual_feedback  – draw_progress, draw_result, draw_flashing_screen
    ├── factory_snapshot         – GPIO0 screen-capture helper (optional)
    └── factory_input_dispatch   – dispatch_button, touch_hint_hit_test
```

---

## Architektur

```mermaid
flowchart TD
    AppMain["app_main\n(factory_app_entry)"]
    Restore["restore_otadata_from_backup\n(Start - vor allem anderen)"]
    Probe["probe_sd_files\n(Flags für die SD-Verfügbarkeit aktualisieren)"]
    Menu["factory_menu_system\n(Benutzerauswahl)"]
    Dispatch["execute_selected_action"]

    Boot["action_boot_partition\nboot_partition"]
    SDfw["action_sd_update\n(Firmware flashen)"]
    SDres["action_sd_update_res\n(Ressourcen flashen)"]

    OtaAPI["ESP-IDF OTA API\nesp_ota_begin / write / end\nesp_ota_set_boot_partition"]
    FlashAPI["ESP-IDF Flash API\nesp_flash_read / write / erase\nesp_partition_write"]
    SDCard["SD-Karte\nesp3dfw.bin → .ok / .bad\nui_resources.bin → .ok / .bad"]
    Visual["factory_visual_feedback\ndraw_progress / draw_result\ndraw_flashing_screen"]
    Snapshot["factory_snapshot\n(ENABLE_SNAPSHOT nur)"]

    AppMain -->|"erster Aufruf"| Restore
    AppMain -->|"Menü bereit"| Probe
    Probe --> SDCard

    Menu --> Dispatch
    Dispatch --> Boot
    Dispatch --> SDfw
    Dispatch --> SDres

    Boot --> OtaAPI
    SDfw --> OtaAPI
    SDfw --> SDCard
    SDfw --> Visual
    SDfw -.->|"optional"| Snapshot
    SDres --> FlashAPI
    SDres --> SDCard
    SDres --> Visual
    SDres -.->|"optional"| Snapshot
    Restore --> FlashAPI
```

---

## Sub-Modulen

Das Modul ist in drei Funktionsbereiche unterteilt, die jeweils separat vollständig dokumentiert sind.

### 1. [OTA-Datensicherung & Wiederherstellung](factory_update_actions_otadata.md)

Implementiert **`restore_otadata_from_backup`**. Einmal beim Start aufgerufen — vor der Initialisierung von Anzeige, SD-Karte oder Menü — liest es eine Sicherungskopie des ESP32-OTA-Datensektors von einer reservierten Flash-Adresse vor der Partitionstabelle (`0xB000`), prüft sie mit einer 32-Bit-Magic-Number (`0xAA55AA55`) und schreibt sie an die eigentliche OTA-Datenposition (`0x10000`/`0x11000`) zurück. Dadurch wird sichergestellt, dass ein Ausschalten und Wiedereinschalten aus der Recovery-Umgebung heraus den richtigen Slot der Hauptanwendung fortsetzt, ohne dass der Benutzer eingreifen muss.

Die wichtigsten Punkte:
- Die Sicherung wird **von der Haupt-Firmware** (in `esp444.cpp`) geschrieben, bevor sie die Boot-Partition auf `factory` umschaltet.
- Erfordert `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`, da `0xB000` unterhalb des ersten Eintrags der Partitionstabelle liegt.
- Nach einer erfolgreichen Wiederherstellung wird der Sicherungssektor sofort gelöscht, um mehrfaches Wiederherstellen bei den nächsten Starts zu verhindern.
- Gibt `false` zurück (no-op), wenn keine gültige Sicherung vorhanden ist — normale Kaltstarts werden still übersprungen.

### 2. [SD-Karten-Flash-Vorgänge](factory_update_actions_sd_flash.md)

Implementiert **`probe_sd_files`**, **`action_sd_update`** und **`action_sd_update_res`**.

- **`probe_sd_files`** — Bindet die SD-Karte ein und prüft auf `esp3dfw.bin` und `ui_resources.bin`. Setzt die booleschen Flags `sd_has_fw` und `sd_has_res`, mit denen das Menü die Anzeige der SD-Verfügbarkeit ein-/ausblendet. Wird beim Start und nach der Rückkehr von einem fehlgeschlagenen Update aufgerufen.

- **`action_sd_update(target_label)`** — Vollständiges OTA-Firmware-Flashen: öffnet `esp3dfw.bin`, prüft die Dateigröße gegen die Zielpartition, ruft `esp_ota_begin` auf → durchläuft `esp_ota_write` in 1-KB-Chunks (aktualisiert `draw_progress` in jeder Iteration) → ruft `esp_ota_end` auf, setzt die Boot-Partition, benennt die Datei in `esp3dfw.ok` um und startet neu. Bei einem Fehler wird über `esp_ota_abort` abgebrochen und die Datei in `esp3dfw.bad` umbenannt.

- **`action_sd_update_res`** — Flashen der Ressourcen-Partition: öffnet `ui_resources.bin`, liest den 16 Byte langen Build-Header (`"ESP3"` + 12-Zeichen-Variantenstring) zum Protokollieren von Variantenabweichungen, löscht die gesamte `ui_resources`-Datenpartition und schreibt dann in 1-KB-Chunks über `esp_partition_write`. Bei Erfolg wird die Datei in `ui_resources.ok` umbenannt und neu gestartet; bei einem Fehler wird sie in `ui_resources.bad` umbenannt.

### 3. [Boot-Partition & Aktionsweiterleitung](factory_update_actions_dispatch.md)

Implementiert **`boot_partition`**, **`action_boot_partition`** und **`execute_selected_action`**.

- **`boot_partition(label)`** — Helper auf niedriger Ebene: sucht eine Partition anhand des Labels mit `esp_partition_find_first`, ruft `esp_ota_set_boot_partition` auf und danach `esp_restart`.

- **`action_boot_partition(label)`** — UI-Wrapper: zeigt eine Statuszeile (z. B. "Booting app0…"), ruft `boot_partition` auf und zeigt einen Fehler über `show_status` an, wenn die Partition nicht gefunden wurde.

- **`execute_selected_action`** — Die zentrale Weiterleitung: liest den `menu_action_t`-Wert des ausgewählten Menüeintrags und leitet an die richtige Aktionsfunktion weiter.

---

## `menu_action_t` Enum

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,         // Switch boot partition → app0, restart
    MENU_ACTION_BOOT_APP1,         // Switch boot partition → app1, restart
    MENU_ACTION_SD_UPDATE_APP0,    // Flash esp3dfw.bin → app0, restart
    MENU_ACTION_SD_UPDATE_APP1,    // Flash esp3dfw.bin → app1, restart
    MENU_ACTION_SD_UPDATE_RES,     // Flash ui_resources.bin → ui_resources partition, restart
} menu_action_t;
```

`MENU_ACTION_BOOT_APP1` und `MENU_ACTION_SD_UPDATE_APP1` werden nur angezeigt, wenn die Partition `app1` zur Laufzeit von `esp_partition_find_first` erkannt wird.

---

## Wichtige Konstanten

| Konstante | Wert | Zweck |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Tatsächliche Adresse des OTA-Datensektors |
| `OTADATA_SECTOR_SIZE` | `0x1000` (4 KB) | Löscheinheit des Flash-Speichers |
| `OTADATA_ENTRY_SIZE` | `32` Bytes | Größe eines OTA-Dateneintrags |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Backup-Adresse vor der Partitionstabelle |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset innerhalb des Backup-Sektors für das Magic Word |
| `BACKUP_MAGIC` | `0xAA55AA55` | Validiert, dass ein echtes Backup existiert |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Firmware-Binärdatei auf der SD-Karte |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Umbenennungsziel bei Erfolg |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Umbenennungsziel bei Fehlschlag |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Ressourcen-Binärdatei auf der SD-Karte |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | Umbenennungsziel bei Erfolg |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | Umbenennungsziel bei Fehlschlag |

> ⚠️ `OTADATA_BACKUP_OFFSET` muss exakt dem Wert entsprechen, der in der Haupt-Firmware (`esp444.cpp`) verwendet wird. Eine Abweichung verhindert die Wiederherstellung völlig unbemerkt.

### Erforderlicher sdkconfig-Eintrag

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

Die Factory-App schreibt absichtlich in Flash-Adressen unterhalb der Partitionstabelle (`0xB000`). Dieses Flag ist zwingend erforderlich, damit die Wiederherstellung der OTA-Daten funktioniert.

---

## Diagramme des Update-Ablaufs

### Flashen der Firmware (`action_sd_update`)

```mermaid
sequenceDiagram
    participant User
    participant D as execute_selected_action
    participant SD as SD-Karte (sdcard_mount / fopen)
    participant OTA as ESP-IDF OTA API
    participant V as factory_visual_feedback

    User->>D: "SD → app0" oder "SD → app1" auswählen
    D->>SD: sdcard_mount()
    SD-->>D: ESP_OK
    D->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>D: FILE* fw_file
    D->>V: draw_flashing_screen()
    D->>OTA: esp_ota_begin(partition, fw_size, &handle)
    loop 1-KB-Chunks bis EOF
        D->>SD: fread(buf, 1, 1024, fw_file)
        D->>OTA: esp_ota_write(handle, buf, len)
        D->>V: draw_progress(written * 100 / fw_size)
    end
    D->>OTA: esp_ota_end(handle)
    D->>OTA: esp_ota_set_boot_partition(app0/app1)
    D->>SD: rename("esp3dfw.bin" → "esp3dfw.ok")
    D->>V: draw_result(true)
    D->>OTA: esp_restart()
```

### Flashen der Ressourcen (`action_sd_update_res`)

```mermaid
sequenceDiagram
    participant D as action_sd_update_res
    participant SD as SD-Karte
    participant P as ui_resources-Partition
    participant V as factory_visual_feedback

    D->>SD: sdcard_mount()
    D->>SD: fopen("/sdcard/ui_resources.bin", "rb")
    D->>SD: fread(bin_hdr, 1, 16) - log "ESP3" + Varianten-Tag
    D->>V: draw_flashing_screen()
    D->>P: esp_partition_erase_range(0, partition→size)
    loop 1-KB-Blöcke bis EOF
        D->>SD: fread(buf, 1, 1024)
        D->>P: esp_partition_write(offset, buf, len)
        D->>V: draw_progress(written * 100 / res_size)
    end
    D->>SD: rename("ui_resources.bin" → "ui_resources.ok")
    D->>V: draw_result(true)
    D->>P: esp_restart()
```

### Wiederherstellung der OTA-Daten (`restore_otadata_from_backup`)

```mermaid
flowchart TD
    A[app_main startet] --> B["esp_flash_read(NULL, &magic,\n0xB040, 4)"]
    B --> C{magic ==\n0xAA55AA55?}
    C -->|Nein / Lesefehler| Z[return false - Wiederherstellung überspringen]
    C -->|Ja| D["entry1 @ 0xB000 lesen\nentry2 @ 0xB020 lesen\n(je 32 Bytes)"]
    D --> E{Beide Einträge\nüberall 0xFF?}
    E -->|Ja - OTA war auf Werkseinstellungen| F[Schreiben der Partition überspringen]
    E -->|Nein| G["esp_flash_erase_region\n(0x10000, 0x1000)\n(0x11000, 0x1000)"]
    G --> H["esp_flash_write entry1 → 0x10000\nesp_flash_write entry2 → 0x11000"]
    H --> I
    F --> I["esp_flash_erase_region\n(0xB000, 0x1000)\nBackup löschen"]
    I --> J[return true]
```

---

## Board-Varianten

Alle unterstützten Boards verwenden dieselbe Update-Logik. Die Unterschiede beschränken sich auf die Einbindung des Display-Treibers und einen einzigen Initialisierungsauftrag des IO-Expanders für den Chip-Select der SD-Karte:

| Board | LCD-Treiber | SD CS | Hinweise |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | GPIO | Kernfunktionen vorhanden; Einträge des `app1`-Slots ausgeblendet (Single-Slot) |
| `esp32_3248s035c` | ST7796 | GPIO | Vollständiges Modul |
| `esp32_3248s035r` | ST7796 | GPIO | Vollständiges Modul |
| `esp32s3_4827s043c` | ILI9485 | GPIO | Vollständiges Modul |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | CH422G EXIO3 | Initialisierung des CH422G-I²C-IO-Expanders vor jedem SD-Zugriff erforderlich |
| `esp32s3_8048s043c` | ST7262 (RGB) | GPIO | Vollständiges Modul |
| `esp32s3_8048s050c` | ST7262 (RGB) | GPIO | Vollständiges Modul |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GPIO | Vollständiges Modul |
| `esp32s3_hmi43v3` | RM68120 (i80) | GPIO | Vollständiges Modul |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | GPIO | Vollständiges Modul |
| `pibot_pendant_v1_0` | ILI9341 | GPIO | Vollständiges Modul + benutzerdefinierter Bootloader-Hook |

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Sub-Modul: Backup und Wiederherstellung der OTA-Daten |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Sub-Modul: Flash-Vorgänge für Firmware und Ressourcen der SD-Karte |
| [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Sub-Modul: Verwaltung der Boot-Partition und Dispatching der Aktionen |
