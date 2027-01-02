---
title: "Storage & Configuration-Modul"
---

# Storage & Configuration-Modul

## Zweck

Das Modul `Storage_&_Configuration` (`main/modules/`) bietet einen einheitlichen, speichersicheren Zugriff auf alle persistenten Speicher- und Konfigurationsdaten auf dem ESP32-Handbediengerät. Es kapselt die internen Flash- und SD-Karten-Dateisysteme hinter einer einzigen POSIX-ähnlichen API, führt alle Firmware- und Ressourcenaktualisierungen, die von der SD-Karte stammen, während des Bootens durch, parst INI-ähnliche Konfigurationsdateien und verwaltet das optionale Auslesen der Sensorhardware. Jedes andere Modul, das Dateien liest oder schreibt — HTTP-Handler, GCode-Host, Aktualisierungsansicht, Übersetzungsdienst — greift auf diese Schicht zu.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Consumers["Verbraucher"]
        HTTP[HTTP-Handler]
        CMD[ESP-Befehle\n720 / 740 / 780]
        GH[GCode-Host]
        UI[CNC-Datei-Ansichten]
        TRANS[Übersetzungsdienst]
        MACRO[Makro-Manager]
    end

    subgraph Storage_Configuration["Speicher & Konfiguration"]
        direction TB

        GFS["globalFs\nESP3DGlobalFileSystem\n(Pfad-Router)\nmain/modules/filesystem/esp3d_globalfs.h"]

        subgraph Flash["Flash-Backend"]
            FLH["flashFs · ESP3DFlash\nEinbindung: /fs\nmain/modules/filesystem/esp3d_flash.h"]
            FATFS["esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE"]
            LFSF["esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE"]
        end

        subgraph SD["SD-Backend (ESP3D_SD_CARD_FEATURE)"]
            SDDRV["sd · ESP3DSd\nEinbindung: /sd\nmain/modules/filesystem/esp3d_sd.h"]
            SPI["esp_sd_spi.cpp\nSD_INTERFACE_TYPE=0"]
            SDIO["esp_sd_sdio.cpp\nSD_INTERFACE_TYPE=1"]
        end

        UPD["ESP3DUpdateService\nmain/modules/update/"]
        CFG["ESP3DConfigFile\nmain/modules/config_file/"]
        SEN["ESP3DSensor\nmain/modules/sensors/\n(inaktiv - kein aktives SKU)"]
    end

    Consumers --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SDDRV
    FLH --> FATFS
    FLH --> LFSF
    SDDRV --> SPI
    SDDRV --> SDIO
    UPD --> GFS
    UPD --> CFG
    CFG --> GFS
```

---

## Details zum Sub-Modul

### 1. Dateisystem — Pfad-Router mit drei Ebenen

```mermaid
graph LR
    path([Pfadargument]) --> pfx{Präfix?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(interner Flash-Speicher)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(SD-Karte)"]
    pfx -->|"/"| ROOT["virtuelles Wurzelverzeichnis\nlistet fs/ und sd/ auf"]
    pfx -->|sonstige| ERR["NULL / false"]
```

**Ebene 1 — Router** (`esp3d_globalfs.h`): Prüft das Pfadpräfix und leitet den Aufruf an das richtige Backend weiter. Stellt eine einheitliche, POSIX-ähnliche API bereit (`open`, `close`, `exists`, `remove`, `rename`, `opendir`, `readdir`, `stat`, `getSpaceInfo`).

**Ebene 2 — Backends**:
- `ESP3DFlash` (`esp3d_flash.h`): Interner Flash-Speicher, Mount-Punkt `/fs`, Partitionsbezeichnung `flashfs`. Verwendet einen `uint16_t`-Verschachtelungszähler für die Zugriffskontrolle.
- `ESP3DSd` (`esp3d_sd.h`): SD-Karte, Mount-Punkt `/sd`. Verwendet ein `pthread_mutex_t` + Watchdog-Zähler für sicheren gleichzeitigen und langlebigen Zugriff.

**Ebene 3 — Implementierungen** (beim Kompilieren ausgewählt, eine pro Medium):
- Flash: `esp_flash_fatFs.cpp` (`ESP3D_FATFS_FEATURE`) oder `esp_flash_littleFs.cpp` (`ESP3D_LITTLEFS_FEATURE`)
- SD: `esp_sd_spi.cpp` (`SD_INTERFACE_TYPE=0`) oder `esp_sd_sdio.cpp` (`SD_INTERFACE_TYPE=1`)

---

### 2. Update-Dienst

Läuft **einmal beim Hochfahren**, bevor LVGL startet. Erkennt und führt pro Hochfahrzyklus ein Update von der SD-Karte aus, und zwar in der Reihenfolge der Priorität:

```mermaid
flowchart LR
    P1["① Firmware\nesp3dfw.bin\n→ OTA-Partition"]
    P2["② Konfiguration\nesp3dcnf.ini\n→ NVS"]
    P3["③ Ressourcen\nui_resources.bin\n→ ui_resources-Partition"]
    P4["④ Theme-Farben\nesp3dtheme.ini\n→ ui_resources-Partition"]
    P5["⑤ Sprachpakete\n/ui_*.lng\n→ ui_resources-Partition"]
    P6["⑥ Ressourcen-Patches\n/esp3dres/*.bin|*.fnt\n→ ui_resources-Partition"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

Nach jedem Update wird die Quelldatei in `.ok` (Erfolg, mit für die Konfiguration unkenntlich gemachten Geheimnissen) oder `.bad` (Fehler) umbenannt, und das Gerät startet neu. Der Fortschritt wird über `ESP3DValues` an den LVGL-Update-Bildschirm übermittelt.

---

### 3. Konfigurationsdatei — INI-Parser

`ESP3DConfigFile` (`esp3d_config_file.h`) ist ein leichtgewichtiger INI-Parser, der vollständig mit Stack-Puffern fester Größe arbeitet (keine Heap-Allokierung). Verwendet von:

| Aufrufer | Datei | Aktion |
|---|---|---|
| Update-Dienst | `/sd/esp3dcnf.ini` | Alle Einstellungen parsen → NVS; Bereinigung mit maskierten Geheimnissen |
| Übersetzungsdienst | `/fs/*.lng` | Sprachschlüssel-/Wert-Paare parsen |
| UIManager | `/sd/esp3dtheme.ini` | Design-Token-Überschreibungen parsen |
| Makro-Verwaltung | `/fs/macros.ini` | Gespeicherte GCode-Makro-Liste parsen |

Zwei Modi: **Vollscan mit Callback** (`processingFunction_t`) oder **Einzel-Schlüsselsuche** (`processFile(section, key, buf, size)`). `revokeFile()` ersetzt das Original atomar durch eine bereinigte Kopie, die geschützte Schlüssel (Passwörter, Tokens, PINs) unkenntlich macht.

---

### 4. Sensoren (inaktiv)

`ESP3DSensor` (`esp3d_sensor.h`) verwaltet die periodische Abfrage eines zur Kompilierzeit ausgewählten Hardware-Sensors — DHT11/22, BMP280/BME280 oder ADC analog. Die Ergebnisse werden in `ESP3DSensorData` normalisiert und über den Befehl `[ESP210]` und mDNS bereitgestellt. **Derzeit aktiviert kein Board `SENSOR_SERVICE`**; dies ist vorbereitender Grundstein für zukünftige Varianten.

---

## Abhängigkeitsübersicht

```mermaid
graph TD
    GFS["globalFs\nESP3DGlobalFileSystem"]
    FLH["flashFs\nESP3DFlash"]
    SDDRV["sd\nESP3DSd"]
    UPD["ESP3DUpdateService"]
    CFG["ESP3DConfigFile"]
    SET["ESP3DSettings\n(NVS)"]
    RES["esp3d_resources\n(ui_resources partition)"]
    VAL["ESP3DValues\n(observables)"]
    TRANS["ESP3DTranslationService"]
    UI_SCR["Update-Bildschirm\n(LVGL)"]

    UPD --> GFS
    UPD --> CFG
    UPD --> SET
    UPD --> RES
    UPD --> VAL
    CFG --> GFS
    TRANS --> CFG
    GFS --> FLH
    GFS --> SDDRV
    VAL --> UI_SCR
```

## Referenz der Kernkomponenten

| Komponente | Datei | Beschreibung |
|---|---|---|
| `ESP3DGlobalFileSystem` | `main/modules/filesystem/esp3d_globalfs.h` | Fassade für das Pfadrouting — bevorzugter Einstiegspunkt für alle Aufrufer |
| `ESP3DFlash` | `main/modules/filesystem/esp3d_flash.h` | Treiber für das interne Flash-Dateisystem |
| `ESP3DSd` | `main/modules/filesystem/esp3d_sd.h` | SD-Karten-Dateisystemtreiber mit Watchdog und Mutex |
| `esp3d_sd_config_t` | `main/modules/filesystem/esp3d_sd_config.h` | Konfigurationsstruktur für SD-Pins/Schnittstelle auf Board-Ebene |
| `ESP3DUpdateService` | `main/modules/update/esp3d_update_service.h` | Orchestrierung des SD-Updates beim Booten |
| `ESP3DConfigFile` | `main/modules/config_file/esp3d_config_file.h` | Parser und Revoker für Dateien im INI-Stil |
| `ESP3DSensor` / `ESP3DSensorData` | `main/modules/sensors/esp3d_sensor.h` | Fassade für die Sensorabfrage (inaktiv) |

## Verwandte Dokumentation

- `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` — Gemeinsames SD-Bus-Protokoll (Übergabe der Eigentümerzuordnung ESP32 ↔ MCU)
- `docs/guides/esp32_memory_constraints.md` — Heap-Budget; Zuweisungsregeln für SD/Flash
- `docs/guides/ui_resources_guide.md` — Format der UI-Ressourcen-Partition, validiert durch den Update-Service
- `docs/ui_resources/development.md` — Binärformat, Partitionsstruktur und Patch-Mechanismus
- `main/core/includes/esp3d_settings.h` — NVS-Einstellungen, gelesen vom Update-Service und vom Sensor-Modul
- `main/modules/values/esp3d_values.h` — Observable-System für die Rückmeldung des Update-Fortschritts an LVGL

## Verwandte Module

- [sensors](sensors.md)


## Designdokumente (Repository)

- [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)
- [update_ota.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
