---
title: "esp32s3_bzm_tft35_gt911_factory_app_storage"
---

# esp32s3_bzm_tft35_gt911_factory_app_storage

SD-Karten-Speichertreiber für die ESP32-S3 BZM TFT3.5" GT911 Factory-/Recovery-Anwendung. Dieses Modul stellt den einzigen Zugriffspunkt auf externen Speicher bereit, über den die Factory-App die SD-Karte über SPI einhängt, Firmware- und UI-Ressourcen-Binärdateien daraus liest und nach jedem Vorgang sauber aushängt.

---

## Übersicht

Das Speichermodul ist ein eingleisiges Teilsubsystem (`sdcard.c`), das den ESP-IDF-Stack `sdspi_host` + `esp_vfs_fat` in zwei einfache Operationen kapselt: **Einhängen** und **Aushängen**. Es ist bewusst minimal gehalten — die gesamte Geschäftslogik (Dateiprüfung, OTA-Schreibvorgänge, Flashen von Partitionen) liegt im Hauptmodul der Factory-App. Dieses Modul ist nur für den Lebenszyklus des SPI-Bus und den FAT-VFS-Einhängepunkt zuständig.

### Wesentliche Merkmale

| Eigenschaft | Wert |
|---|---|
| Schnittstelle | SPI (`sdspi_host`) |
| Dateisystem | FAT über `esp_vfs_fat` |
| Einhängepunkt | Definiert durch `SD_MOUNT_POINT` in `hw_config.h` |
| Maximal geöffnete Dateien | 4 |
| Automatisches Formatieren bei Fehler | Deaktiviert |
| Prüfung des Datenträgerstatus | Aktiviert |
| Abbau des SPI-Bus beim Aushängen | **Nein** — der Bus bleibt aktiv, um keine Störung des TFT-Displays zu verursachen |

---

## Architektur

Das Speichermodul befindet sich innerhalb der Ebene der Factory-Anwendung, eine Ebene unter der Haupt-Orchestrierungslogik und eine Ebene über den ESP-IDF-SPI-/FAT-Treibern.

```mermaid
graph TD
    subgraph Factory_Application ["Factory-Anwendung - esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["main.c\n(App-Orchestrator)"]
        STORAGE["sdcard.c\n← dieses Modul →\nsdcard_mount()\nsdcard_unmount()"]
        DISPLAY["gfx.c + st7796.c\n(Anzeige)"]
        INPUT["buttons.c + encoder.c\ntouch.c + buzzer.c\n(Eingabe)"]
    end

    subgraph ESP_IDF_Drivers ["ESP-IDF-Treiber"]
        SPI_DRV["spi_master / sdspi_host"]
        FAT_DRV["esp_vfs_fat\nsdmmc_cmd"]
        VFS["POSIX-VFS\n(fopen / fread / fclose)"]
    end

    SD_HW["SD-Karte\n(SPI)"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    STORAGE --> SPI_DRV
    STORAGE --> FAT_DRV
    FAT_DRV --> VFS
    SPI_DRV --> SD_HW
    MAIN -->|"fopen / fread / fwrite\nüber VFS"| VFS
```

### Position des Moduls in der Board-Hierarchie

```mermaid
graph LR
    BSP["esp32s3_bzm_tft35_gt911_bsp\n(board_init, LVGL, Touch)"]
    FACTORY["esp32s3_bzm_tft35_gt911\n_factory_app"]
    MAIN_MOD["_factory_app_main"]
    DISPLAY_MOD["_factory_app_display"]
    INPUT_MOD["_factory_app_input"]
    STORAGE_MOD["_factory_app_storage ◄"]
    TOOLS_MOD["_factory_app_tools"]

    FACTORY --> MAIN_MOD
    FACTORY --> DISPLAY_MOD
    FACTORY --> INPUT_MOD
    FACTORY --> STORAGE_MOD
    FACTORY --> TOOLS_MOD
    BSP -.->|"BSP für Normalbetrieb\n(separate Binärdatei)"| FACTORY
```

---

## Beziehungen zwischen den Komponenten

```mermaid
classDiagram
    class sdcard_storage {
        -sdmmc_card_t* card
        -bool spi_bus_inited
        +sdcard_mount() esp_err_t
        +sdcard_unmount() void
    }

    class hw_config {
        <<header>>
        +SD_MOSI : gpio_num_t
        +SD_MISO : gpio_num_t
        +SD_CLK  : gpio_num_t
        +SD_CS   : gpio_num_t
        +SD_SPI_HOST : spi_host_device_t
        +SD_FREQ_KHZ : int
        +SD_MOUNT_POINT : const char*
    }

    class factory_app_main {
        +probe_sd_files()
        +action_sd_update()
        +action_sd_update_res()
    }

    class esp_vfs_fat {
        <<ESP-IDF>>
        +esp_vfs_fat_sdspi_mount()
        +esp_vfs_fat_sdcard_unmount()
    }

    class sdspi_host {
        <<ESP-IDF>>
        +spi_bus_initialize()
        +SDSPI_HOST_DEFAULT()
        +SDSPI_DEVICE_CONFIG_DEFAULT()
    }

    sdcard_storage ..> hw_config : liest Pin-Konfiguration
    sdcard_storage --> esp_vfs_fat : hängt FAT-Dateisystem ein
    sdcard_storage --> sdspi_host : initialisiert SPI-Bus
    factory_app_main --> sdcard_storage : ruft Mount / Unmount auf
    factory_app_main ..> esp_vfs_fat : verwendet VFS (fopen/fread)
```

---

## API-Referenz

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Bingt die SD-Karte über SPI an `SD_MOUNT_POINT` ein.

**Verhalten:**

1. Gibt `ESP_OK` sofort zurück, wenn die Karte bereits eingebunden ist — idempotente Absicherung über `card != NULL`.
2. Initialisiert den SPI-Bus (`spi_bus_initialize`) einmal — abgesichert durch `spi_bus_inited`; spätere Aufrufe überspringen diesen Schritt.
3. Konfiguriert das SDSPI-Gerät mit `SD_CS` und `SD_SPI_HOST`.
4. Bindet über `esp_vfs_fat_sdspi_mount` mit der folgenden Richtlinie ein:
   - `format_if_mount_failed = false` — die Karte wird niemals destruktiv formatiert
   - `max_files = 4`
   - `disk_status_check_enable = true`
5. Gibt Karteninformationen auf `stdout` aus, wenn `FACTORY_LOG_LEVEL` ungleich null ist.

**Rückgabe:** `ESP_OK` bei Erfolg oder der erste `esp_err_t`-Fehler aus der SPI-Bus-Initialisierung oder dem FAT-Mount.

**Fehlerbehandlung:** Fehler werden mit `ESP_LOGE` protokolliert (immer sichtbar). Aufrufer prüfen den Rückgabewert und zeigen Statusmeldungen dem Benutzer über das Anzeigemodul an.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Hängt die SD-Karte aus und gibt die FAT-Schicht frei, behält aber **absichtlich den SPI-Bus bei**.

**Verhalten:**

1. Kein Vorgang, wenn `card == NULL`.
2. Ruft `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` auf und setzt `card = NULL` zurück.
3. Ruft `spi_bus_free` **nicht** auf — dies ist absichtlich so, um Konflikte mit dem ST7796-TFT-Anzeigetreiber zu vermeiden, der denselben Zustand der SPI-Peripherie teilt oder von ihm abhängt. Der Bus bleibt für die Wiederverwendung beim nächsten Aufruf von `sdcard_mount` verfügbar.

---

## Statischer Zustand

| Variable | Typ | Zweck |
|---|---|---|
| `card` | `sdmmc_card_t *` | Von `esp_vfs_fat_sdspi_mount` zurückgegebener Handle; `NULL` nach dem Aushängen |
| `spi_bus_inited` | `bool` | Verhindert eine doppelte Initialisierung des SPI-Bus bei wiederholten Mount-/Unmount-Zyklen |

Beide Variablen sind file-statisch, wodurch das gesamte Modul ein Singleton ist — angemessen für diese Factory-Anwendung mit nur einem Task.

---

## Datenfluss

### Ablauf des Einhängens

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt bereits eingebunden (card != NULL)
        STORE-->>MAIN: ESP_OK (keine Aktion)
    else Erstes Einbinden / erneutes Einbinden nach dem Ausbinden
        alt SPI-Bus noch nicht initialisiert
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / Fehler
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / Fehler
        STORE-->>MAIN: ESP_OK / Fehler
    end
```

### Aushänge-Sequenz

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card != NULL
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        STORE->>STORE: card = NULL
        Note over STORE: spi_bus_inited bleibt true\nSPI-Bus bleibt aktiv
    end
    STORE-->>MAIN: (void)
```

---

## Verwendungsmuster in der Factory-App

Die SD-Karte wird nie dauerhaft eingebunden gehalten. Jeder Konsument in `main.c` folgt dem gleichen Muster **einbinden → verwenden → aushängen**:

```mermaid
flowchart TD
    START([Benutzeraktion / Start])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{Einbindung OK?}
    USE["fopen / fread / fwrite\n(POSIX über VFS)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Fehler auf dem Display anzeigen\nFarbe ROT"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- Nein --> ERR
    CHECK -- Ja --> USE
    USE --> UNMOUNT
```

### Übersicht der Aufrufer

| Aufrufer in `main.c` | Aufrufzeitpunkt | Zweck |
|---|---|---|
| `probe_sd_files()` | Beim Start und nach jeder fehlgeschlagenen Flash-Operation | Erkennt, ob `esp3dfw.bin` / `ui_resources.bin` vorhanden sind, um Menüeinträge zu aktivieren oder auszugrauen |
| `action_sd_update()` | Benutzer wählt "SD → app0" oder "SD → app1" | Liest `esp3dfw.bin` und schreibt sie in Chunks von 1 KB über `esp_ota_write` in die Ziel-OTA-Partition; ruft `sdcard_unmount` nach Erfolg oder Fehlschlag auf |
| `action_sd_update_res()` | Benutzer wählt "SD → resources" | Liest `ui_resources.bin` und schreibt sie direkt über `esp_partition_write` in die Datenpartition `ui_resources`; prüft den 16 Byte langen Build-Header vor dem Flashen |

---

## Ablauf der Flash-Operation

Dieses Diagramm zeigt, wie das Speichermodul am vollständigen Firmware-Update-Ablauf beteiligt ist:

```mermaid
flowchart TD
    A([Benutzer wählt SD-Update aus]) --> B["sdcard_mount()"]
    B --> C{Einhängen OK?}
    C -- Nein --> D["Status 'Keine SD-Karte!' anzeigen"]
    C -- Ja --> E["fopen(esp3dfw.bin)"]
    E --> F{Datei gefunden?}
    F -- Nein --> G["Status 'Keine esp3dfw.bin!' anzeigen"]
    G --> H["sdcard_unmount()"]
    F -- Ja --> I["Dateigröße \nund Partitionsgröße prüfen"]
    I --> J{Größe gültig?}
    J -- Nein --> K["Status 'Ungültige Größe!' anzeigen\nsdcard_unmount()"]
    J -- Ja --> L["esp_ota_begin()"]
    L --> M["Schleife: fread 1-KB-Chunk\n→ esp_ota_write\n→ draw_progress()"]
    M --> N{Alle Bytes geschrieben?}
    N -- Fehler --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Ja --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nUmbenennen in esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Logging

Das Logging in diesem Modul folgt der Konvention der Factory-App:

| Makro | Sichtbarkeit | Verwendung für |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | Nur wenn `FACTORY_LOG_LEVEL != 0` | Ausführlicher Fortschritt: Mount gestartet, gemounteter Pfad, ungemountet |
| `ESP_LOGE(TAG, ...)` | Immer | Schwere Fehler: Fehler bei der SPI-Bus-Initialisierung, Mount-Fehler |
| `ESP_LOGW(TAG, ...)` | Immer | Nicht kritische Warnungen: Mount fehlgeschlagen (Karte fehlt) |

### Stummschaltung des SD-Stacks

Beim Start der Anwendung setzt `factory_log_silence_sd_stack()` (aus `factory_log.h`) alle Log-Tags des SD-Subsystem von ESP-IDF auf `ESP_LOG_NONE`:

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Dies verhindert, dass die ausführliche Init-Ausgabe des ESP-IDF-SD-Stacks die Konsole der Factory-App zumüllt. Fehler aus `sdcard.c` selbst werden weiterhin ausgegeben, da sie direkt `ESP_LOGE` / `ESP_LOGW` verwenden — diese werden nicht durch den pro Tag angewendeten Filter für die SDK-Treiber unterdrückt.

---

## Designentscheidungen

### SPI-Bus nach dem Unmount beibehalten

Der für die SD-Karte initialisierte SPI-Bus wird niemals freigegeben, auch nicht nach `sdcard_unmount`. Dies ist direkt im Quellcode dokumentiert:

> *"SPI-Bus initialisiert lassen — das Freigeben kann den TFT-SPI stören. Der Bus wird beim nächsten Mount wieder verwendet."*

Der ST7796-Anzeigetreiber (`st7796.c`) in derselben Factory-App verwendet ebenfalls SPI. `spi_bus_free` zwischen SD-Zugriffen aufzurufen, birgt das Risiko, die Display-Peripherie zu stören. Den Bus beizubehalten ist der richtige Kompromiss in diesem eingeschränkten Factory-Kontext mit nur einer Aufgabe, in dem es keine Schicht zur externen Ressourcenverwaltung gibt.

### Kein automatisches Formatieren

`format_if_mount_failed = false` stellt sicher, dass die Factory-App den Inhalt der SD-Karte nie versehentlich zerstört. Das ist entscheidend: Die SD-Karte ist in der Regel eine Karte des Technikers, die mehrere Firmware-Binärdateien für verschiedene Boards enthalten kann.

### Mount / Unmount bei Bedarf

Die SD-Karte wird nur für die Dauer jedes Vorgangs gemountet und danach sofort wieder unmountet. So bleibt die FAT-Schicht während der anzeigeintensiven Darstellung inaktiv, und es wird vermieden, die Karte in einem inkonsistenten Zustand zurückzulassen, wenn dem Board die Energie während des Vorgangs entzogen wird.

### Idempotente Mount-Prüfung

Die Prüfung `card != NULL` am Anfang von `sdcard_mount` macht die Funktionaufrufe mehrfach sicher, ohne die FAT-Schicht doppelt zu initialisieren. Das ist wichtig, weil `probe_sd_files` sowohl beim Start als auch nach bestimmten Fehlertoleranz-Pfaden aufgerufen wird — die Aufrufer müssen den Mount-Zustand nicht selbst verfolgen.

---

## Hardware-Konfiguration

Alle Pin-Zuweisungen und Bus-Parameter sind zentral in `hw_config.h` zusammengefasst. Das Speichermodul liest die folgenden Konstanten:

| Konstante | Rolle |
|---|---|
| `SD_MOSI` | SPI-Datenausgang zur SD-Karte |
| `SD_MISO` | SPI-Dateneingang von der SD-Karte |
| `SD_CLK` | SPI-Takt |
| `SD_CS` | Chip Select der SD-Karte (aktiv low) |
| `SD_SPI_HOST` | ESP-IDF-SPI-Host-Kennung (z. B. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Maximale SPI-Taktfrequenz für SD-Zugriffe |
| `SD_MOUNT_POINT` | VFS-Mount-Pfad (z. B. `"/sdcard"`) |

Der SPI-Bus ist mit `max_transfer_sz = 4096` Bytes und `SPI_DMA_CH_AUTO` für die automatische Auswahl des DMA-Kanals konfiguriert.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app_main](esp32s3_bzm_tft35_gt911_factory_app_main.md) | Direkter Verbraucher — ruft `sdcard_mount` / `sdcard_unmount` auf und führt alle POSIX-Datei-I/O über das VFS aus |
| [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Teilt die SPI-Peripherie (ST7796); die absichtliche Beibehaltung des SPI-Busses ergibt sich aus dieser Abhängigkeit |
| [esp32s3_bzm_tft35_gt911_factory_app_input](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Keine direkte Abhängigkeit; Eingabereignisse lösen SD-Vorgänge indirekt über `main.c` aus |
| [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Flash-Skripte auf der Host-Seite, mit denen die SD-basierten Binärdateien ursprünglich aufgespielt werden; keine Laufzeitabhängigkeit von diesem Modul |
| [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) | Board-Support-Paket für die Firmware im Normalbetrieb; während der Ausführung der Factory-App nicht aktiv |

Für das analoge Speichermodul auf Boards mit demselben Factory-App-Muster siehe:
- [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md)
- [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md)

Für den weiteren Factory-App-Kontext (Partitionslayout, Bootloader-Interaktion, OTA-Workflow) siehe [`factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md).
