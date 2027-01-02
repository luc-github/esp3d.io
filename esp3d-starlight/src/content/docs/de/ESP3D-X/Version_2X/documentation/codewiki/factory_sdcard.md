---
title: "Factory-SD-Karten-Modul (`factory_sdcard`)"
---

# Factory-SD-Karten-Modul (`factory_sdcard`)

Das Modul `factory_sdcard` stellt die Vorgänge zum Einhängen und Aushängen der SD-Karte für die Factory-Anwendung bereit. Es ist die einzige Schicht für den Speicherzugriff, die bei Firmware-Updates im Factory-Modus verwendet wird — die Factory-App hängt die Karte ein, liest Binärdateien von ihr (Firmware, UI-Ressourcen), flasht sie in die entsprechenden Partitionen und hängt sie nach Abschluss wieder aus.

Jedes unterstützte Board stellt seine eigene `sdcard.c` bereit, aber alle Implementierungen sind **funktional identisch**: SPI-basierter Zugriff über `esp_vfs_fat` von ESP-IDF, wobei board-spezifische Pin-Nummern über `hw_config.h` eingebunden werden.

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Position des Moduls in der Factory-App](#position-des-moduls-in-der-factory-app)
3. [Unterstützte Boards](#unterstützte-boards)
4. [Öffentliche API](#öffentliche-api)
5. [Interner Zustand](#interner-zustand)
6. [Ablauf des Einhängens](#ablauf-des-einhängens)
7. [Design für die gemeinsame Nutzung des SPI-Bus](#design-zur-gemeinsamen-spi-bus-nutzung)
8. [Konfigurationsreferenz (`hw_config.h`)](#konfigurationsreferenz-hw_configh)
9. [Protokollierung](#protokollierung)
10. [Abhängigkeiten](#abhängigkeiten)
11. [Verwandte Module](#verwandte-module)

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Fabrik-Anwendung"
        FM[factory_core / main.c<br/>app_main]
        FUA[factory_update_actions<br/>action_sd_update<br/>action_sd_update_res<br/>probe_sd_files]
        FSD[factory_sdcard<br/>sdcard_mount / sdcard_unmount]
        FGX[factory_graphics<br/>gfx_*]
    end

    subgraph "ESP-IDF-Stack"
        SDSPI[driver/sdspi_host<br/>SDSPI_HOST_DEFAULT]
        SPIBUS[driver/spi_common<br/>spi_bus_initialize]
        VFSFAT[esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount]
        SDMMC[sdmmc_cmd<br/>sdmmc_card_t]
    end

    subgraph "Hardware"
        SPI_HW[SPI-Bus<br/>MOSI / MISO / CLK]
        CS[CS-Pin]
        SD_CARD[SD-Karte<br/>FAT-Dateisystem]
    end

    FM --> FUA
    FUA -->|sdcard_mount / sdcard_unmount| FSD
    FUA -->|draw_progress / draw_result| FGX
    FSD --> VFSFAT
    FSD --> SDSPI
    FSD --> SPIBUS
    FSD --> SDMMC
    VFSFAT --> SPI_HW
    SDSPI --> CS
    SPI_HW --> SD_CARD
```

---

## Position des Moduls in der Factory-App

Die Factory-Anwendung läuft als eigenständige ESP-IDF-Anwendung (unabhängig von der Firmware des Haupt-Handbediengeräts). `factory_sdcard` befindet sich am Ende des Aufrufstapels für den Speicherzugriff — sie weiß nicht, welche Dateien gelesen werden; diese Verantwortung liegt bei [`factory_update_actions`](factory_app.md).

```mermaid
graph LR
    A[app_main] --> B[factory_menu_system]
    B --> C[factory_input_dispatch]
    C --> D[factory_update_actions]
    D -->|"sdcard_mount()"| E[factory_sdcard]
    D -->|"action_sd_update / probe_sd_files"| F[Partitionen über esp_ota_* flashen]
    D -->|"sdcard_unmount()"| E
    E -->|"SD_MOUNT_POINT z. B. /sdcard"| F
```

`factory_sdcard` wird von `factory_update_actions` für drei Operationen aufgerufen:

| Aufrufende Funktion | `factory_sdcard`-Aufruf |
|---|---|
| `probe_sd_files` | `sdcard_mount()` → Dateien scannen → `sdcard_unmount()` |
| `action_sd_update` | `sdcard_mount()` → Firmware-Binary streamen → `sdcard_unmount()` |
| `action_sd_update_res` | `sdcard_mount()` → Ressourcen-Binary streamen → `sdcard_unmount()` |

---

## Unterstützte Boards

Alle aufgeführten Boards verwenden die identische Implementierung von `sdcard_mount` / `sdcard_unmount`. Die Pin-Belegungen unterscheiden sich und werden vollständig über die `hw_config.h` des jeweiligen Boards gesteuert.

| Board | Dateipfad |
|---|---|
| `esp32_2432s028r` | `boards/esp32_2432s028r/Factory/main/sdcard.c` |
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/sdcard.c` |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/sdcard.c` |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/sdcard.c` |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/sdcard.c` |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/sdcard.c` |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/sdcard.c` |
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/Factory/main/sdcard.c` |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/Factory/main/sdcard.c` |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/Factory/main/sdcard.c` |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c` |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` |

---

## Öffentliche API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Bindet die SD-Karte über das FAT-VFS an `SD_MOUNT_POINT` ein.

**Verhalten:**
- **Idempotent**: gibt sofort `ESP_OK` zurück, wenn die Karte bereits eingehängt ist (`card != NULL`).
- Initialisiert den SPI-Bus nur beim ersten Aufruf (geschützt durch `spi_bus_inited`).
- Hängt die Karte mit `esp_vfs_fat_sdspi_mount()` ein, wobei `format_if_mount_failed = false` gesetzt ist — die Karte wird von der Factory-App **nie neu formatiert**.
- Aktiviert die Prüfung des Datenträgerstatus (`disk_status_check_enable = true`).
- Erlaubt bis zu 4 gleichzeitig geöffnete Dateien.
- Gibt Karteninformationen auf stdout aus, wenn `FACTORY_LOG_LEVEL` ungleich null ist.

**Rückgabewerte:**

| Wert | Bedeutung |
|---|---|
| `ESP_OK` | Karte erfolgreich eingehängt (oder war bereits eingehängt) |
| `ESP_ERR_*` (von `spi_bus_initialize`) | SPI-Bus-Initialisierung fehlgeschlagen |
| `ESP_ERR_*` (von `esp_vfs_fat_sdspi_mount`) | Einhängen fehlgeschlagen (Karte fehlt, Formatierungsfehler usw.) |

Aufrufer können `sdcard_mount()` mehrfach sicher aufrufen — doppelte Aufrufe sind No-ops.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Hängt die SD-Karte vom VFS aus. Die SPI-Bus-Peripherie wird nach dem Aushängen absichtlich **initialisiert belassen** (siehe [Design zur gemeinsamen SPI-Bus-Nutzung](#design-zur-gemeinsamen-spi-bus-nutzung)).

**Verhalten:**
- Keine Aktion, wenn `card == NULL` (derzeit nicht eingehängt).
- Ruft `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` auf.
- Setzt `card` auf `NULL` zurück.
- Ruft **nicht** `spi_bus_free()` auf.

---

## Interner Zustand

Das Modul verwendet zwei statische Variablen im Dateibereich, wodurch die Implementierung nicht wiederaufrufbar ist (akzeptabel — die Factory-App arbeitet mit nur einer Aufgabe):

```c
static sdmmc_card_t *card = NULL;    // NULL = not mounted
static bool spi_bus_inited = false;  // true once spi_bus_initialize() succeeds
```

```mermaid
stateDiagram-v2
    [*] --> Unmounted : Einschalten

    Unmounted --> BusInit : sdcard_mount()\n[spi_bus_inited == false]
    BusInit --> Mounted : esp_vfs_fat_sdspi_mount() OK
    BusInit --> Unmounted : spi_bus_initialize() FAIL

    Unmounted --> Mounted : sdcard_mount()\n[spi_bus_inited == true]
    Mounted --> Mounted : sdcard_mount()\n[card != NULL - keine Aktion]
    Mounted --> Unmounted : sdcard_unmount()
    Unmounted --> Unmounted : sdcard_unmount()\n[card == NULL - keine Aktion]

    note right of Mounted
        spi_bus_inited bleibt true
        auch nach dem Aushängen
    end note
```

---

## Ablauf des Einhängens

```mermaid
flowchart TD
    A([sdcard_mount aufgerufen]) --> B{card != NULL?}
    B -- Ja --> C([return ESP_OK\nbereits eingebunden])
    B -- Nein --> D{spi_bus_inited?}

    D -- Nein --> E["spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)"]
    E --> F{ret == ESP_OK?}
    F -- Nein --> G([return ret\nSPI-Initialisierung fehlgeschlagen])
    F -- Ja --> H[spi_bus_inited = true]

    D -- Ja --> I
    H --> I["esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, &host, &slot_config, &mount_config, &card)"]

    I --> J{ret == ESP_OK?}
    J -- Nein --> K([return ret\nEinbinden fehlgeschlagen])
    J -- Ja --> L{FACTORY_LOG_LEVEL != 0?}
    L -- Ja --> M[sdmmc_card_print_info stdout]
    L -- Nein --> N
    M --> N([return ESP_OK])
```

---

## Design zur gemeinsamen SPI-Bus-Nutzung

Viele Boards teilen sich denselben SPI-Bus zwischen dem TFT-Anzeigetreiber und der SD-Karte. Die Factory-App initialisiert den Bildschirm, bevor sie überhaupt auf die SD-Karte zugreift.

**Wichtige Einschränkung**: Ein Aufruf von `spi_bus_free()` nach dem Aushängen der SD-Karte würde den gemeinsamen SPI-Bus zerstören, wodurch der Anzeigetreiber bei allen anschließenden Neuzeichnungen (Fortschrittsbalken, Ergebnisanzeigen usw.) fehlerhaft arbeiten würde.

**Lösung**: `sdcard_unmount()` ruft niemals `spi_bus_free()` auf. Das Flag `spi_bus_inited` stellt sicher, dass der Bus nur einmal pro Einschaltzyklus initialisiert wird. Der Bus bleibt über die gesamte Lebensdauer der Factory-App hinweg aktiv.

```mermaid
sequenceDiagram
    participant App as Factory-App (main)
    participant LCD as LCD-Treiber (SPI)
    participant SDCard as factory_sdcard
    participant SPI as SPI-Bus-Hardware

    App->>LCD: lcd_init() - reserviert den SPI-Bus
    App->>SDCard: sdcard_mount()
    SDCard->>SPI: spi_bus_initialize() [nur beim ersten Aufruf]
    SDCard-->>App: ESP_OK

    App->>SDCard: [liest Firmware-Dateien über FAT-VFS]
    App->>SDCard: sdcard_unmount()
    Note over SDCard,SPI: spi_bus_free() wird absichtlich NICHT aufgerufen
    SDCard-->>App: fertig

    App->>LCD: draw_progress(), draw_result()
    Note over LCD,SPI: LCD weiterhin funktionsfähig - Bus intakt
```

> **Hinweis**: Dieses Design ist spezifisch für den Kontext der Factory-App. Die Firmware des Haupt-Handbediengeräts verwaltet die Freigabe der SD-Karte über einen anderen Arbitrierungsmechanismus — siehe [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Konfigurationsreferenz (`hw_config.h`)

Jedes Board stellt eine `hw_config.h` bereit, die die von `sdcard.c` verwendeten Konstanten definiert. Alle folgenden Symbole müssen vorhanden sein:

| Symbol | Typ | Beschreibung |
|---|---|---|
| `SD_MOSI` | `int` / `gpio_num_t` | GPIO-Nummer von SPI-MOSI |
| `SD_MISO` | `int` / `gpio_num_t` | GPIO-Nummer von SPI-MISO |
| `SD_CLK` | `int` / `gpio_num_t` | GPIO-Nummer des SPI-Takts |
| `SD_CS` | `int` / `gpio_num_t` | GPIO-Nummer des Chip-Selects der SD-Karte |
| `SD_SPI_HOST` | `spi_host_device_t` | SPI-Peripherie (z. B. `SPI2_HOST`, `SPI3_HOST`) |
| `SD_FREQ_KHZ` | `int` | Maximale SPI-Taktfrequenz in kHz (z. B. `4000`) |
| `SD_MOUNT_POINT` | `const char *` | Zeichenkette mit dem VFS-Mount-Pfad (z. B. `"/sdcard"`) |

Dies sind die **einzigen** board-spezifischen Unterschiede — der Inhalt von `sdcard.c` ist vollständig boardunabhängig.

---

## Protokollierung

| Makro / Aufruf | Aktiv wenn | Zweck |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `FACTORY_LOG_LEVEL != 0` | Debug-Meldungen: Mount-Versuch, Erfolg, Bestätigung des Unmounts. In Produktions-Builds durch `factory_log_silence_sd_stack` stummgeschaltet. |
| `ESP_LOGE(TAG, ...)` | Immer | Schwerer Fehler: SPI-Bus-Initialisierung fehlgeschlagen — immer sichtbar, unabhängig von `FACTORY_LOG_LEVEL`. |
| `ESP_LOGW(TAG, ...)` | Immer | Warnung: Mount fehlgeschlagen (Karte fehlt, Dateisystemfehler usw.). |
| `sdmmc_card_print_info(stdout, card)` | `#if FACTORY_LOG_LEVEL` | Gibt bei erfolgreichem Mount Kapazität, Geschwindigkeitsklasse und CID der Karte aus. |

Siehe [`factory_logging`](factory_app.md), wie `FACTORY_LOGD` und `factory_log_silence_sd_stack` definiert sind und wie sie die ausführliche Ausgabe der ESP-IDF-SD-Stacks während des normalen Factory-Betriebs unterdrücken.

---

## Abhängigkeiten

```mermaid
graph LR
    subgraph "factory_sdcard"
        SC["sdcard.c<br/>sdcard_mount()<br/>sdcard_unmount()"]
    end

    subgraph "ESP-IDF"
        VF["esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount"]
        SH["driver/sdspi_host<br/>sdspi_device_config_t<br/>SDSPI_HOST_DEFAULT"]
        SB["driver/spi_common<br/>spi_bus_initialize<br/>spi_bus_config_t"]
        SM["sdmmc_cmd<br/>sdmmc_card_t<br/>sdmmc_card_print_info"]
        EL["esp_log<br/>ESP_LOGE / ESP_LOGW"]
    end

    subgraph "Board-Ebene"
        HW["hw_config.h<br/>SD_MOSI, SD_MISO, SD_CLK<br/>SD_CS, SD_SPI_HOST<br/>SD_FREQ_KHZ, SD_MOUNT_POINT"]
    end

    subgraph "Factory-App"
        FL["factory_log.h<br/>FACTORY_LOGD<br/>FACTORY_LOG_LEVEL"]
    end

    SC --> VF
    SC --> SH
    SC --> SB
    SC --> SM
    SC --> EL
    SC --> HW
    SC --> FL
```

**Verwendete ESP-IDF-APIs:**

| API | Header | Zweck |
|---|---|---|
| `spi_bus_initialize()` | `driver/spi_common.h` | SPI-Bus-Peripherie initialisieren (einmal pro Einschaltzyklus) |
| `SDSPI_DEVICE_CONFIG_DEFAULT()` | `driver/sdspi_host.h` | SD-SPI-Slot-Konfiguration auf sichere Standardwerte setzen |
| `SDSPI_HOST_DEFAULT()` | `driver/sdspi_host.h` | SDSPI-Host-Konfiguration auf sichere Standardwerte setzen |
| `esp_vfs_fat_sdspi_mount()` | `esp_vfs_fat.h` | FAT-Dateisystem über SPI in das VFS einhängen |
| `esp_vfs_fat_sdcard_unmount()` | `esp_vfs_fat.h` | FAT-Dateisystem kontrolliert vom VFS aushängen |
| `sdmmc_card_print_info()` | `sdmmc_cmd.h` | Karteninformationen auf stdout ausgeben (nur Debug-Builds) |

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [`factory_update_actions`](factory_app.md) | **Hauptaufrufer** — kapselt jede SD-basierte Flash-Operation mit `sdcard_mount()` / `sdcard_unmount()` |
| [`factory_logging`](factory_app.md) | Stellt das Makro `FACTORY_LOGD` und `factory_log_silence_sd_stack` bereit, die in `sdcard.c` verwendet werden |
| [`factory_lcd_drivers`](factory_app.md) | Teilt sich auf vielen Boards den SPI-Bus — der Grund, warum `spi_bus_free()` beim Unmount nie aufgerufen wird |
| [`factory_core`](factory_app.md) | Einstiegspunkt der Factory-App auf oberster Ebene; steuert den gesamten Lebenszyklus Mount → Flash → Unmount |
| [`bsp_bus_drivers`](Hardware_Peripheral_Drivers.md) | SPI/I2C-Bus-Abstraktion der Haupt-Firmware — **nicht verwendet** von der Factory-App; die Factory verwaltet SPI direkt |
| [`filesystem` (Haupt-Firmware)](Core_Platform_and_Infrastructure.md) | SD-Abstraktion der Haupt-Firmware (`esp3d_sd.h`, `esp_sd_spi.cpp`) — anderer Codepfad und anderer Lebenszyklus; Details zum Nebeneinander siehe [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
