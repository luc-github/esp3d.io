---
title: "esp32s3_hmi43v3_factory_app_storage"
---

# esp32s3_hmi43v3_factory_app_storage

SD-Karten-Speichertreiber für die Factory-/Recovery-Anwendung des ESP32-S3 HMI43V3. Dieses Modul stellt den einzigen Zugriffspunkt auf externen Speicher bereit: Es hängt die SD-Karte über SPI ein, stellt sie als POSIX-VFS-Pfad bereit und hängt sie nach jeder Operation sauber wieder aus. Die gesamte Geschäftslogik (Dateiüberprüfung, OTA-Schreibvorgänge, Flashen von Partitionen) befindet sich im [Hauptmodul der Factory-App](esp32s3_hmi43v3_factory_app_main.md); dieses Modul verantwortet nur den Lebenszyklus des SPI-Bus und den FAT-VFS-Einhängepunkt.

---

## Übersicht

Das Speichermodul ist ein Subsystem aus einer einzigen Datei (`sdcard.c`), das den ESP-IDF-Stack `sdspi_host` + `esp_vfs_fat` in zwei einfache Operationen einbettet: **Einhängen** und **Aushängen**.

### Wesentliche Merkmale

| Eigenschaft | Wert |
|----------|-------|
| Schnittstelle | SPI (`sdspi_host`) |
| Dateisystem | FAT über `esp_vfs_fat` |
| Einhängepunkt | Definiert durch `SD_MOUNT_POINT` in `hw_config.h` |
| Maximal geöffnete Dateien | 4 |
| Automatisches Formatieren bei Fehler | **Deaktiviert** — die Factory-App darf eine Benutzerkarte niemals neu formatieren |
| Prüfung des Laufwerksstatus | Aktiviert |
| Abbauen des SPI-Bus beim Aushängen | **Nein** — der Bus bleibt zwischen den Operationen aktiv (siehe [Designentscheidungen](#designentscheidungen)) |
| RTOS-Tasks | Keine — alle Operationen laufen synchron im Haupt-Task der Factory-App |

---

## Position des Moduls in der Factory-App

Dieses Speicher-Submodul ist eines von fünf Submodulen, die zusammen [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) bilden:

```mermaid
graph TD
    FACTORY["esp32s3_hmi43v3_factory_app"]

    FACTORY --> MAIN["esp32s3_hmi43v3_factory_app_main\nmain.c - Menüsteuerung, OTA-Logik"]
    FACTORY --> DISPLAY["esp32s3_hmi43v3_factory_app_display\ngfx.c + rm68120.c - Framebuffer & i80-LCD-Treiber"]
    FACTORY --> INPUT["esp32s3_hmi43v3_factory_app_input\ntouch / Tasten / Encoder / Summer (meist ohne Funktion auf diesem Board)"]
    FACTORY --> STORAGE["esp32s3_hmi43v3_factory_app_storage\nsdcard.c - SPI-SD-Karte ein-/aushängen"]
    FACTORY --> TOOLS["esp32s3_hmi43v3_factory_app_tools\nflash_all.py / flash_factory.py / Schriftart- & Snapshot-Tools"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN -. "fopen / fread / fwrite\nvia POSIX VFS" .-> STORAGE

    style STORAGE fill:#d0e8ff,stroke:#2277cc,color:#000
```

> Nur `main.c` ruft dieses Modul auf. Die Display- und Eingangs-Sub-Module haben keine Speicher-Abhängigkeit.

---

## Architektur

```mermaid
graph LR
    subgraph "Factory-Anwendung (Haupttask)"
        MAIN["main.c\napp_main / probe_sd_files\naction_sd_update\naction_sd_update_res"]
    end

    subgraph "esp32s3_hmi43v3_factory_app_storage (sdcard.c)"
        SDMOUNT["sdcard_mount()"]
        SDUNMOUNT["sdcard_unmount()"]
        STATE["Modulzustand\nsdmmc_card_t *card\nbool spi_bus_inited"]
    end

    subgraph "ESP-IDF-Treiber"
        SPIDRV["spi_bus_initialize()\nSPI_DMA_CH_AUTO"]
        VFSFAT["esp_vfs_fat_sdspi_mount()\nesp_vfs_fat_sdcard_unmount()"]
        SDSPI["driver/sdspi_host\nsdmmc_cmd"]
        POSIX["POSIX VFS\n(fopen / fread / fclose)"]
    end

    subgraph "Hardware"
        SPIBUS["SPI-Bus\n(SD_SPI_HOST)"]
        SDCARD["MicroSD-Karte\nFAT32"]
    end

    MAIN -->|"sdcard_mount()"| SDMOUNT
    MAIN -->|"sdcard_unmount()"| SDUNMOUNT
    MAIN -. "fopen / fread über VFS" .-> POSIX
    SDMOUNT --> STATE
    SDUNMOUNT --> STATE
    SDMOUNT --> SPIDRV
    SDMOUNT --> VFSFAT
    SDUNMOUNT --> VFSFAT
    VFSFAT --> SDSPI
    VFSFAT --> POSIX
    SPIDRV --> SPIBUS
    SDSPI --> SPIBUS
    SPIBUS --> SDCARD
```

---

## Komponentenbeziehungen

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
    factory_app_main ..> esp_vfs_fat : verwendet VFS (fopen / fread)
```

---

## Hardware-Konfiguration

Alle GPIO-Zuweisungen und Timing-Konstanten sind in `hw_config.h` definiert (board-spezifische Header-Datei, nicht Teil dieses Sub-Moduls). Dieses Modul verweist nur auf die folgenden Makros:

| Konstante | Rolle |
|----------|------|
| `SD_MOSI` | SPI-Datenausgang zur SD-Karte |
| `SD_MISO` | SPI-Dateneingang von der SD-Karte |
| `SD_CLK` | SPI-Takt |
| `SD_CS` | Chip Select der SD-Karte (active low) |
| `SD_SPI_HOST` | ESP-IDF SPI-Host-Kennung (z. B. `SPI2_HOST`) |
| `SD_FREQ_KHZ` | Maximale SPI-Taktfrequenz für den SD-Zugriff in kHz |
| `SD_MOUNT_POINT` | VFS-Mount-Pfad (z. B. `"/sdcard"`) |

Der SPI-Bus wird mit `max_transfer_sz = 4096` Bytes und `SPI_DMA_CH_AUTO` für die automatische Auswahl des DMA-Kanals konfiguriert.

> **Board-Kontext:** Beim HMI43V3 verwendet das RM68120-Display einen **16-Bit-i80-Parallelbus** — kein SPI. Die SD-Karte ist daher das einzige SPI-Gerät am Peripheriegerät `SD_SPI_HOST`. Siehe [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) für die physischen Pin-Zuweisungen.

### VFS-FAT-Mount-Parameter

| Parameter | Wert | Begründung |
|-----------|-------|-----------|
| `format_if_mount_failed` | `false` | Darf niemals stillschweigend die Karte eines Technikers formatieren |
| `max_files` | `4` | Ausreichend für den Fabrikablauf (Firmware + Ressourcen + Reserve-Handle) |
| `allocation_unit_size` | `0` | Standard-Clustergröße des Dateisystems verwenden |
| `disk_status_check_enable` | `true` | Aktiviert die Prüfung der Kartenpräsenz auf Hardware-Ebene |

---

## API-Referenz

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

Bindet die SD-Karte als FAT-VFS unter `SD_MOUNT_POINT` ein.

**Verhalten:**

1. **Idempotente Prüfung** — wenn `card != NULL` ist, gibt die Funktion sofort `ESP_OK` zurück, ohne etwas neu zu initialisieren.
2. Initialisiert beim ersten Aufruf den SPI-Bus mit `spi_bus_initialize()` und `SPI_DMA_CH_AUTO`. Bei späteren Aufrufen (nach einem Unmount) wird der Initialisierungsschritt übersprungen, weil `spi_bus_inited` den Wert `true` behält.
3. Konfiguriert das SDSPI-Gerät mit dem CS-Pin des Boards und der Frequenz aus `hw_config.h`.
4. Ruft `esp_vfs_fat_sdspi_mount()` auf, um die Karte im VFS unter `SD_MOUNT_POINT` zu registrieren.
5. Wenn `FACTORY_LOG_LEVEL` ungleich null ist, gibt `sdmmc_card_print_info()` die Karten Geometrie aus.

**Rückgabewerte:**

| Wert | Bedeutung |
|-------|---------|
| `ESP_OK` | Karte erfolgreich eingebunden (oder war bereits eingebunden) |
| `ESP_ERR_*` (von `spi_bus_initialize`) | Initialisierung des SPI-Bus fehlgeschlagen — protokolliert mit `ESP_LOGE` |
| `ESP_ERR_*` (von `esp_vfs_fat_sdspi_mount`) | FAT-Einbindung fehlgeschlagen (z. B. Karte nicht vorhanden) — protokolliert mit `ESP_LOGW` |

**Verantwortung des Aufrufers:** Der Rückgabewert muss immer geprüft werden, bevor an `SD_MOUNT_POINT` eine Datei-Ein-/Ausgabe durchgeführt wird.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Hebt das FAT-VFS aus und löscht den internen Karten-Handle.

**Verhalten:**

1. Wenn `card == NULL` (nicht eingebunden), ist die Funktion ein No-op und kehrt still zurück.
2. Ruft `esp_vfs_fat_sdcard_unmount()` auf und setzt `card = NULL`.
3. **Macht den SPI-Bus nicht frei.** `spi_bus_inited` bleibt `true`, damit der bereits initialisierte Bus beim nächsten Aufruf von `sdcard_mount()` ohne zusätzlichen Initialisierungsaufwand wiederverwendet werden kann.

---

## Statischer Zustand

| Variable | Typ | Zweck |
|----------|------|---------|
| `card` | `sdmmc_card_t *` | Handle, das von `esp_vfs_fat_sdspi_mount` zurückgegeben wird; `NULL`, wenn nicht eingebunden |
| `spi_bus_inited` | `bool` | Verhindert eine doppelte Initialisierung des SPI-Bus bei wiederholten Mount/Unmount-Zyklen |

Beide Variablen sind file-statisch, wodurch das Modul ein Singleton ist — appropriate für diese Einzel-Task-Factory-Anwendung.

---

## Zustandsmodell

```mermaid
stateDiagram-v2
    [*] --> UNINITIALIZED : Einschalten\ncard=NULL, spi_bus_inited=false

    UNINITIALIZED --> BUS_INIT_FAILED : spi_bus_initialize() != ESP_OK
    BUS_INIT_FAILED --> UNINITIALIZED : Aufrufer versucht sdcard_mount() erneut

    UNINITIALIZED --> BUS_READY : spi_bus_initialize() == ESP_OK\nspi_bus_inited = true

    BUS_READY --> MOUNT_FAILED : esp_vfs_fat_sdspi_mount() != ESP_OK
    MOUNT_FAILED --> BUS_READY : Aufrufer versucht sdcard_mount() erneut

    BUS_READY --> MOUNTED : esp_vfs_fat_sdspi_mount() == ESP_OK\ncard != NULL

    MOUNTED --> MOUNTED : sdcard_mount() wird erneut aufgerufen\n(gibt sofort ESP_OK zurück)

    MOUNTED --> BUS_READY : sdcard_unmount()\ncard = NULL\nspi_bus_inited bleibt true

    BUS_READY --> MOUNTED : sdcard_mount() erneut versucht\n(überspringt spi_bus_initialize)
```

| Zustand | `card` | `spi_bus_inited` |
|-------|--------|-----------------|
| `UNINITIALIZED` | `NULL` | `false` |
| `BUS_READY` | `NULL` | `true` |
| `MOUNTED` | gültiger Pointer | `true` |

---

## Datenfluss

### Mount-Sequenz

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt bereits eingebunden (card != NULL)
        STORE-->>MAIN: ESP_OK (keine Aktion)
    else Erstes Einbinden oder erneutes Einbinden nach dem Ausbinden
        alt SPI-Bus noch nicht initialisiert
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / Fehler
            alt Fehler
                STORE-->>MAIN: Fehler zurückgeben (ESP_LOGE)
            end
            Note over STORE: spi_bus_inited = true
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / Fehler
        alt Fehler
            STORE-->>MAIN: Fehler zurückgeben (ESP_LOGW)
        else Erfolg
            Note over STORE: card != NULL
            STORE-->>MAIN: ESP_OK
        end
    end
```

### Unmount-Sequenz

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card == NULL
        Note over STORE: keine Aktion, stille Rückkehr
    else card ist eingebunden
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        Note over STORE: card = NULL\nspi_bus_inited bleibt true
        STORE-->>MAIN: (void)
    end
```

---

## Verwendungsmuster in der Factory-App

Die SD-Karte wird nie dauerhaft gemountet gehalten. Jeder Verwender in `main.c` folgt dem gleichen Muster **mounten → verwenden → unmounten**:

```mermaid
flowchart TD
    START([Benutzeraktion oder Start])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{Einhängen OK?}
    USE["fopen / fread / fwrite\n(POSIX über VFS bei SD_MOUNT_POINT)"]
    UNMOUNT["sdcard_unmount()"]
    ERR["Fehlerstatus auf dem Display anzeigen\n(roter Text)"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- Nein --> ERR
    CHECK -- Ja --> USE
    USE --> UNMOUNT
```

### Übersicht der Aufrufer

| Aufrufer in `main.c` | Wann aufgerufen | Zweck der SD-Karte |
|--------------------|--------------|-----------------|
| `probe_sd_files()` | Beim Start und nach bestimmten Wiederherstellungspfaden bei Fehlern | Erkennt das Vorhandensein von `esp3dfw.bin` / `ui_resources.bin`, um Menüeinträge zu aktivieren oder auszugrauen; mountet direkt nach dem Scannen wieder aus |
| `action_sd_update()` | Benutzer berührt Confirm (✓) bei "SD → app0" oder "SD → app1" | Liest `esp3dfw.bin` in 1-KB-Chunks via `fread` und schreibt sie in die OTA-Partition via `esp_ota_write`; benennt sie bei Abschluss in `.ok` / `.bad` um |
| `action_sd_update_res()` | Benutzer berührt Confirm (✓) bei "SD → resources" | Liest `ui_resources.bin`, prüft den 16 Byte langen Build-Header und schreibt direkt in die Datenpartition `ui_resources` via `esp_partition_write` |

---

## Ablauf des Flash-Vorgangs

Diese Abbildung zeigt, wie das Speichermodul am vollständigen Firmware-Update-Ablauf von der Auswahl im Benutzermenü bis zum Neustart beteiligt ist:

```mermaid
flowchart TD
    A([Benutzer wählt SD-Firmware-Update]) --> B["sdcard_mount()"]
    B --> C{Mounten OK?}
    C -- Nein --> D["Status 'No SD card!' anzeigen\n(sdcard_unmount ist ein No-op)"]
    C -- Ja --> E["fopen(esp3dfw.bin)"]
    E --> F{Datei gefunden?}
    F -- Nein --> G["'No esp3dfw.bin!' anzeigen\nfclose\nsdcard_unmount()"]
    F -- Ja --> I["Dateigröße\ngegen Zielpartitionsgröße prüfen"]
    I --> J{Größe gültig?}
    J -- Nein --> K["'Invalid size!' anzeigen\nfclose\nsdcard_unmount()"]
    J -- Ja --> L["esp_ota_begin()"]
    L --> M["Schleife: fread 1-KB-Datenblock\n-> esp_ota_write\n-> draw_progress()"]
    M --> N{Alle Bytes geschrieben?}
    N -- Fehler --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- Ja --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\nUmbenennen in esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## Protokollierung

| Makro | Sichtbarkeit | Verwendung |
|-------|-----------|---------|
| `FACTORY_LOGD(TAG, ...)` | Nur, wenn `FACTORY_LOG_LEVEL != 0` | Ausführlicher Fortschritt: Mount gestartet, gemounteter Pfad, Schutz vor bereits erfolgtem Mount, nicht gemountet |
| `ESP_LOGE(TAG, ...)` | Immer | Schwere Fehler: Fehler bei der Initialisierung des SPI-Bus |
| `ESP_LOGW(TAG, ...)` | Immer | Nicht schwere Warnungen: FAT-Mount fehlgeschlagen (Karte fehlt oder ist nicht lesbar) |
| `sdmmc_card_print_info(stdout, card)` | Nur, wenn `FACTORY_LOG_LEVEL != 0` | Gibt die Karten Geometrie (Kapazität, Geschwindigkeitsklasse, Busbreite) bei erfolgreichem Mount aus |

### Stummschaltung des SD-Stacks

Beim Start der Anwendung setzt `factory_log_silence_sd_stack()` (aus `factory_log.h`) alle Log-Tags des SD-Subsystems von ESP-IDF auf `ESP_LOG_NONE`:

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

Dies verhindert, dass die ausführlichen Initialisierungsausgaben des ESP-IDF-SD-Stacks die Konsole der Factory-App zumüllt. Fehler aus `sdcard.c` selbst bleiben weiterhin immer sichtbar, da sie direkt `ESP_LOGE` / `ESP_LOGW` verwenden — diese umgehen den pro Tag angewendeten Filter der SDK-Treiber.

---

## Designentscheidungen

### SPI-Bus nach dem Unmount beibehalten

Der SPI-Bus wird einmalig beim ersten Aufruf von `sdcard_mount()` initialisiert und wird **niemals freigegeben**, auch nach `sdcard_unmount()` nicht. Der Inline-Kommentar im Quellcode lautet:

> *"SPI-Bus initialisiert lassen — das Freigeben kann den TFT-SPI beeinträchtigen. Der Bus wird beim nächsten Mounten erneut verwendet."*

**Hinweis zum Board:** Beim HMI43V3 verwendet das RM68120-Display einen **i80-Parallelbus** (kein SPI), sodass kein TFT-Gerät um `SD_SPI_HOST` konkurriert. Der Inline-Kommentar stammt aus der gemeinsamen Factory-App-Vorlage, die in der BSP-Sammlung für alle Boards geteilt wird (auf Boards wie `esp32s3_bzm_tft35_gt911` teilt sich das ST7796-Display den SPI-Peripherie — siehe [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md)). Auf diesem Board ist das Beibehalten des Busses dennoch der richtige Ansatz, denn:

1. Es vermeidet den Overhead von `spi_bus_initialize()` bei jedem Mount-/Unmount-Zyklus (wird innerhalb einer einzelnen Factory-Sitzung mehrfach aufgerufen).
2. Es hält einen konsistenten, vorhersagbaren Code-Standard über alle Boards hinweg aufrecht, ohne boardspezifische `#ifdef`-Zweige in dieser gemeinsamen Vorlagendatei.

### Kein automatisches Formatieren

`format_if_mount_failed = false` stellt sicher, dass die Factory-App niemals versehentlich den Inhalt der SD-Karte zerstört. Bei der Karte handelt es sich typischerweise um eine Karte des Technikers, die Firmware-Binärdateien für mehrere Board-Varianten enthalten kann.

### Mount / Unmount bei Bedarf

Die SD-Karte wird nur für die Dauer jeder einzelnen Operation gemountet und danach sofort wieder unmountet. Dies:

- Hält die FAT-Schicht während des displayintensiven Renderns inaktiv (das Neuzeichnen des Factory-Menüs wird per i80-DMA angestoßen und hat nichts mit SD zu tun).
- Vermeidet, dass die Karte in einem inkonsistenten Zustand verbleibt, wenn das Board während des Vorgangs die Spannung verliert.
- Ermöglicht es dem VFS-Pfad, die Anwesenheit der Karte sauber widerzuspiegeln: Aufrufer, die einen Mount-Fehler erhalten, wissen, dass die Karte fehlt, anstatt dies mitten beim Lesen festzustellen.

### Idempotente Mount-Prüfung

Die Prüfung `card != NULL` am Anfang von `sdcard_mount()` macht die Funktion mehrfach aufrufbar, ohne die FAT-Schicht doppelt zu initialisieren. `probe_sd_files()` wird beim Start und nach bestimmten Wiederherstellungspfaden bei Fehlern aufgerufen — Aufrufer müssen den Mount-Zustand nicht selbst verfolgen.

---

## Verwandte Module

| Modul | Beziehung |
|--------|-------------|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Einziger Aufrufer — ruft `sdcard_mount()` / `sdcard_unmount()` auf und führt alle POSIX-Datei-I/O über das VFS aus (`probe_sd_files`, `action_sd_update`, `action_sd_update_res`) |
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | Verwendet den i80-Parallelbus (kein SPI); keine Laufzeitabhängigkeit vom SPI-Bus dieses Moduls |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Keine direkte Abhängigkeit; Touch-Ereignisse in `main.c` lösen SD-Vorgänge indirekt aus |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Hostseitige Flash-Skripte, mit denen die auf der SD-Karte abgelegten Binärdateien ursprünglich programmiert werden; keine Laufzeitabhängigkeit |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Stellt `hw_config.h` mit den hier verwendeten Pin- und Frequenz-Makros `SD_*` bereit |
| [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) | Übergeordnetes Modul — vollständiger Factory-App-Kontext einschließlich Partitionslayout, Bootloader-Interaktion, i80-Display-Design und OTA-Workflow |
| [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) | Analoges Modul auf dem PiBot-Handbediengerät (dasselbe SPI-FAT-Muster; dieses Board hat einen physischen Buzzer/Encoder/Tasten) |
| [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Nächstverwandtes Geschwistermodul — dieselbe Implementierungsvorlage; das Display teilt sich den SPI-Bus, weshalb der Kommentar zum beibehaltenen Bus auf TFT SPI verweist |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | Analoges Modul auf dem Board mit dem 7"-RGB-Display |
