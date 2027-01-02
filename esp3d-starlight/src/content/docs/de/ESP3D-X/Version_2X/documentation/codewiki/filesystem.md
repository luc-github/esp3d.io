---
title: "Dateisystem-Modul"
---

# Dateisystem-Modul

Das Dateisystem-Modul bietet eine einheitliche, pfadbasierte Speicherabstraktion für die ESP3D-Handbediengerät-Firmware. Es baut drei Ebenen übereinander — einen globalen Pfad-Router, Backend-Treiber pro Medium und plattformspezifische Implementierungen — sodass jeder Verwender (HTTP-Handler, ESP-Befehle, CNC-Benutzeroberflächen-Ansichten, Update-Dienst) über eine einzige, konsistente POSIX-ähnliche API arbeitet, unabhängig davon, ob sich die Daten im internen Flash-Speicher oder auf einer SD-Karte befinden.

---

## Inhaltsverzeichnis

1. [Architekturübersicht](#architekturübersicht)
2. [Ebene 1 — Globaler Router (`ESP3DGlobalFileSystem`)](#stufe-1--globaler-router-esp3dglobalfilesystem)
3. [Ebene 2 — Backend-Treiber](#tier-2--backend-treiber)
   - [Flash-Treiber (`ESP3DFlash`)](#flash-treiber-esp3dflash)
   - [SD-Karten-Treiber (`ESP3DSd`)](#sd-karten-treiber-esp3dsd)
4. [Ebene 3 — Plattformeimplementierungen](#stufe-3--plattformeimplementierungen)
   - [Flash: FatFS](#flash-fatfs-esp_flash_fatfscpp)
   - [Flash: LittleFS](#flash-littlefs-esp_flash_littlefscpp)
   - [SD: SPI](#sd-spi-esp_sd_spicpp)
   - [SD: SDIO](#sd-sdio-esp_sd_sdiocpp)
5. [Pfadkonventionen](#pfadkonventionen)
6. [Feature-Flags und Build-Auswahl](#feature-flags-und-build-auswahl)
7. [SD-Karten-Konfiguration](#konfiguration-der-sd-karte)
8. [Zugriffskontrolle und Nebenläufigkeit](#zugriffskontrolle-und-nebenläufigkeit)
9. [Gemeinsames SD (optional)](#gemeinsame-sd-karte-optional)
10. [Datenflussdiagramme](#datenflussdiagramme)
11. [Globale Instanzen](#globale-instanzen)
12. [API-Referenz](#api-referenz)
13. [Verwender](#verwender)
14. [Verwandte Dokumentation](#verwandte-dokumentation)

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP Service\nHandlers]
        CMD[ESP Commands\n720 / 740 / 780]
        UI[CNC File Screens\ngrbl / fluidnc / grblhal]
        UPD[Update-Service]
        TRANS[Übersetzungs-Service]
    end

    GFS["globalFs\nESP3DGlobalFileSystem\n(path router)"]

    subgraph Flash_Backend["Flash-Backend"]
        FLH["flashFs  •  ESP3DFlash\nmount: /fs\npartition: flashfs"]
        subgraph Flash_Impl["(Auswahl zur Kompilierzeit)"]
            FATFS[esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE]
            LFSF[esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE]
        end
    end

    subgraph SD_Backend["SD-Backend  (ESP3D_SD_CARD_FEATURE)"]
        SD["sd  •  ESP3DSd\nmount: /sd"]
        subgraph SD_Impl["(Auswahl zur Kompilierzeit)"]
            SPI[esp_sd_spi.cpp\nSD_INTERFACE_TYPE == 0]
            SDIO[esp_sd_sdio.cpp\nSD_INTERFACE_TYPE == 1]
        end
    end

    HTTP & CMD & UI & UPD & TRANS --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SD
    FLH --> FATFS
    FLH --> LFSF
    SD --> SPI
    SD --> SDIO
```

Das Modul folgt einer strikten Trennung der Verantwortlichkeiten:

| Stufe | Klasse | Datei | Verantwortung |
|------|-------|------|----------------|
| 1 | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h/.cpp` | Pfadpräfix prüfen, an das richtige Backend weiterleiten |
| 2a | `ESP3DFlash` | `esp3d_flash.h` | Flash-Lebenszyklus, Zustand, POSIX-API |
| 2b | `ESP3DSd` | `esp3d_sd.h` | SD-Lebenszyklus, Zustand, Watchdog, POSIX-API |
| 3a | *(FatFS-Implementierung)* | `flash/esp_flash_fatFs.cpp` | Mount/Unmount/Operationen über `esp_vfs_fat` + Wear-Leveling |
| 3a | *(LittleFS-Implementierung)* | `flash/esp_flash_littleFs.cpp` | Mount/Unmount/Operationen über `esp_littlefs` |
| 3b | *(SPI-Implementierung)* | `sd/esp_sd_spi.cpp` | SD über `sdspi` + `esp_vfs_fat` |
| 3b | *(SDIO-Implementierung)* | `sd/esp_sd_sdio.cpp` | SD über `sdmmc` + `esp_vfs_fat` |

---

## Stufe 1 — Globaler Router (`ESP3DGlobalFileSystem`)

**Datei:** `main/modules/filesystem/esp3d_globalfs.h` / `esp3d_globalfs.cpp`  
**Globale Instanz:** `globalFs`

`ESP3DGlobalFileSystem` ist eine dünne Pfad-Routing-Schicht. Sie stellt dieselbe POSIX-ähnliche API wie die Backend-Treiber bereit, leitet aber jeden Aufruf durch Prüfung des Pfadpräfixes an das richtige Backend weiter.

### Pfadauflösung

```mermaid
flowchart LR
    path([Pfadargument]) --> pfx{Präfix?}
    pfx -->|"/fs/..."| FLASH["flashFs\n(strip /fs prefix)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(strip /sd prefix)"]
    pfx -->|"/"| ROOT["virtual root\n(in-memory dirent)"]
    pfx -->|sonstige| ERR["NULL / false zurückgeben"]
```

`getFSType(const char *path)` realisiert diese Logik, indem der Pfad mit `rootDirsHeaders[]` verglichen wird:

```c
const char *rootDirsHeaders[] = { "/fs/", "/sd/" };   // ESP3D_FLASH_FS_HEADER, ESP3D_SD_FS_HEADER
```

Beim Weiterleiten an ein Backend wird das Präfix entfernt — d. h. aus `/fs/config.ini` wird `/config.ini`, bevor es an `flashFs` weitergeleitet wird.

### Virtuelles Root-Verzeichnis (`/`)

Das virtuelle Root-Verzeichnis stellt alle eingebundenen Sub-Dateisysteme als Verzeichniseinträge dar, ohne den realen Speicher zu berühren. Der Router hält ein einzelnes statisches Paar aus `DIR _rootDir` und `dirent _rootEntry`; es ist nicht nebenläufigkeitssicher für mehrere gleichzeitige `opendir`-Aufrufer des Root-Verzeichnisses, was akzeptabel ist, da die Firmware das Root-Verzeichnis niemals aus mehr als einem Task gleichzeitig auflistet.

```
/ (virtual root)
├── fs/    →  flashFs  (always present)
└── sd/    →  sd       (only when ESP3D_SD_CARD_FEATURE)
```

DIR-Einträge werden intern mit eindeutigen Marker-Konstanten identifiziert, damit `closedir` / `readdir` / `rewinddir` wissen, an welches Backend sie weitergeleitet werden:

| Konstante | Wert | Backend |
|---|---|---|
| `GLOBAL_ROOT_DIR_ID` | 8888 | virtuelles Root-Verzeichnis |
| `GLOBAL_FLASH_DIR_ID` | 1111 | `flashFs` |
| `GLOBAL_SD_DIR_ID` | 2222 | `sd` |

---

## Tier 2 — Backend-Treiber

Beide Backend-Treiber teilen eine identische öffentliche API-Oberfläche; der Unterschied liegt in ihrem Lebenszyklus.

### Flash-Treiber (`ESP3DFlash`)

**Datei:** `main/modules/filesystem/esp3d_flash.h`  
**Globale Instanz:** `flashFs`  
**Einhängepunkt:** `/fs`  
**Partitionsbezeichnung:** `flashfs`

#### Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> idle: begin() / mount() OK
    idle --> busy: accessFS()
    busy --> idle: releaseFS() (Verschachtelung = 0)
    busy --> busy: accessFS() verschachtelt
    idle --> unknown: Fehler
    unknown --> idle: mount() erneuter Versuch
```

| Zustand | Bedeutung |
|---|---|
| `idle` | Eingebunden, kein aktiver Aufrufer |
| `busy` | Ein oder mehrere Aufrufer innerhalb `accessFS()` / `releaseFS()` blockieren |
| `unknown` | Initialisierung fehlgeschlagen |

`_access_nesting` ist ein `uint16_t`-Zähler, der verschachtelte `accessFS()`-Aufrufe aus demselben Teilsystem ermöglicht. `releaseFS()` dekrementiert ihn; das Dateisystem wechselt erst dann zurück zu `idle`, wenn der Zähler Null erreicht.

#### Wichtige Methoden

| Methode | Beschreibung |
|---|---|
| `begin()` | Bindet ein und cached die Speicherinformationen; idempotent |
| `mount()` | Ruft das zur Compile-Zeit ausgewählte VFS-Backend auf |
| `unmount()` | Ruft `onBeforeUnmount()` auf und meldet anschließend das VFS ab |
| `format()` | Bindet aus, formatiert die Partition, bindet wieder ein |
| `accessFS()` | Erhöht `_access_nesting`; blockiert ein gleichzeitiges Ausbinden |
| `releaseFS()` | Verringert `_access_nesting` |
| `getSpaceInfo()` | Gibt die Gesamt-/belegten/free Bytes zurück; cacht das Ergebnis, sofern nicht `refreshStats=true` |

---

### SD-Karten-Treiber (`ESP3DSd`)

**Datei:** `main/modules/filesystem/esp3d_sd.h`  
**Globale Instanz:** `sd`  
**Einhängepunkt:** `/sd`  
**Format:** FAT (über `esp_vfs_fat`)

#### Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> not_present: begin() - Karte nicht gefunden
    [*] --> idle: begin() + mount() OK
    not_present --> idle: accessFS() + mount() erfolgreich
    idle --> busy: accessFS()
    busy --> idle: releaseFS()
    idle --> not_present: Karte entfernt / unmount()
    idle --> unknown: kritischer Fehler
```

| Zustand | Bedeutung |
|---|---|
| `idle` | Eingebunden, keine aktive Zugriffsinstanz |
| `not_present` | Karte nicht vorhanden oder nicht eingebunden |
| `busy` | Aktive Zugriffsinstanz hält den Bus |
| `unknown` | Nicht behebbarer Fehler |

#### Watchdog

`ESP3DSd` pflegt einen Zeitstempel für den Zugriff (`_acquireTimestamp`). Jede Operation, die eine Datei für längere Zeit geöffnet hält — etwa das GCode-Streaming, während ein Job pausiert ist —, ruft `refreshWatchdog()` auf, um den Timer neu zu starten. Läuft der Watchdog ab, ohne dass er zurückgesetzt wurde, kann der Treiber die SD-Karte zwangsweise freigeben, damit andere Subsysteme darauf zugreifen können. Dieses Design wird im [GCode-Host-Streaming-Ablauf](gcode_host.md) ausdrücklich berücksichtigt.

#### Mutex

Alle Zustandsübergänge — `accessFS()`, `releaseFS()`, Watchdog-Resets und Übergaben der gemeinsam genutzten SD-Karte — werden durch `pthread_mutex_t _state_mutex` serialisiert. Dadurch ist `ESP3DSd` sicher aufrufbar aus verschiedenen FreeRTOS-Tasks, die auf unterschiedlichen Kernen laufen.

#### Wichtige Methoden (jenseits der gemeinsamen API)

| Methode | Beschreibung |
|---|---|
| `configure(config)` | Injiziert die boardspezifische `esp3d_sd_config_t` |
| `begin()` | Initialisiert SPI-Bus oder SDIO-Host; **nicht** mounten |
| `getSPISpeedDivider()` | Gibt den aktuellen SPI-Geschwindigkeitsteiler zurück |
| `setSPISpeedDivider()` | Passt den SPI-Taktteiler zur Laufzeit an |
| `refreshWatchdog()` | Startet den Zugriffs-Watchdog neu |

---

## Stufe 3 — Plattformeimplementierungen

Die Dateien von Stufe 3 implementieren die Methoden von `ESP3DFlash` oder `ESP3DSd` für eine bestimmte Hardwareschnittstelle. Pro Medium wird nur eine Implementierung in die Firmware kompiliert, gesteuert durch Präprocessor-Guards.

### Flash: FatFS (`esp_flash_fatFs.cpp`)

**Guard:** `#if ESP3D_FATFS_FEATURE`

Verwendet den Wear-Levelling- + FAT-Stack von ESP-IDF:

```
esp_vfs_fat_spiflash_mount_rw_wl()  →  wl_handle_t  →  standard VFS calls
```

- Partitionsbezeichnung: `"flashfs"` auf der Partition `flashfs`
- Maximale Pfadlänge: `CONFIG_FATFS_MAX_LFN`
- Speicherplatzinformationen: über `f_getfree("0:", ...)`
- Formatieren: `esp_vfs_fat_spiflash_format_rw_wl()`, danach erneutes Einhängen

### Flash: LittleFS (`esp_flash_littleFs.cpp`)

**Bedingung:** `#if ESP3D_LITTLEFS_FEATURE`

Verwendet den LittleFS-Port von ESP-IDF:

```
esp_vfs_littlefs_register()  →  standard VFS calls
```

- Gleiche Partitionsbezeichnung `"flashfs"`, gleicher Einhängepunkt `/fs`
- `grow_on_mount = true` — erweitert beim ersten Booten auf den verfügbaren Partitionsplatz
- Maximale Pfadlänge: `CONFIG_LITTLEFS_OBJ_NAME_LEN`
- Speicherplatzinformationen: über `esp_littlefs_info()`

Beide Flash-Implementierungen nutzen einen lokalen Helfer `flash_vfs_path()`, der eingehende Pfade normalisiert und so Fehler mit doppeltem Präfix vermeidet, wenn ein Aufrufer einen vollständigen VFS-Pfad wie `/fs/config.ini` statt einen relativen Pfad übergibt.

### SD: SPI (`esp_sd_spi.cpp`)

**Bedingung:** `#if SD_INTERFACE_TYPE == 0`

```
spi_bus_initialize()  →  esp_vfs_fat_sdspi_mount()  →  standard VFS calls
```

- SPI-Host ausgewählt aus `_config->spi.host` (SPI2 / SPI3)
- Geschwindigkeit: `_config->freq / 1000 / speed_divider` kHz — Teiler wird zur Laufzeit aus NVS über `ESP3DSettings` geladen
- `disk_status_check_enable = true` — hilft beim Erkennen von Karten, die ohne Unmount entfernt wurden
- `_resetWatchdog()` wird bei jedem `open()` und `readdir()` aufgerufen

### SD: SDIO (`esp_sd_sdio.cpp`)

**Schutzbedingung:** `#if SD_INTERFACE_TYPE == 1`

```
sdmmc_host (SDMMC_HOST_DEFAULT)  →  esp_vfs_fat_sdmmc_mount()  →  standard VFS calls
```

- Auf Chips mit GPIO-Matrix (z. B. ESP32-S3): CLK/CMD/D0–D3 sind frei zuweisbar über `_config->sdio.*`
- 1-Bit- oder 4-Bit-Busbreite über `_config->sdio.bit_width`
- `SDMMC_SLOT_FLAG_INTERNAL_PULLUP` standardmäßig aktiviert

---

## Pfadkonventionen

| Pfad | Wird aufgelöst in | Hinweise |
|---|---|---|
| `/` | Virtuelles Wurzelverzeichnis | Listet `fs/` und optional `sd/` auf |
| `/fs` | `flashFs.mount_point()` | Flash-Wurzelverzeichnis |
| `/fs/config.ini` | Flash-Datei | Präfix wird vor dem Backend-Aufruf entfernt |
| `/sd` | `sd.mount_point()` | SD-Karten-Wurzelverzeichnis |
| `/sd/job.nc` | SD-Datei | Präfix wird vor dem Backend-Aufruf entfernt |

**Details zur Präfixentfernung:** `&path[strlen(ESP3D_FLASH_FS_HEADER) - 1]` — das `- 1` behält den führenden `/` bei, damit das Backend einen absoluten POSIX-Pfad wie `/config.ini` erhält und nicht nur `config.ini`.

---

## Feature-Flags und Build-Auswahl

```mermaid
graph LR
    subgraph CMake["CMakeLists.txt / sdkconfig"]
        F1[ESP3D_FATFS_FEATURE]
        F2[ESP3D_LITTLEFS_FEATURE]
        F3[ESP3D_SD_CARD_FEATURE]
        F4[SD_INTERFACE_TYPE]
        F5[ESP3D_SD_SHARED_FEATURE]
    end

    F1 -->|ON| FATFS[FatFS-Flash-Implementierung]
    F2 -->|ON| LFS[LittleFS-Flash-Implementierung]
    F3 -->|ON| SDENA[SD-Backend einkompiliert]
    F4 -->|0| SPI[SPI-SD-Implementierung]
    F4 -->|1| SDIO[SDIO-SD-Implementierung]
    F5 -->|EIN| SHARED[Koordination des gemeinsamen Busses]
```

> ⚠️ `ESP3D_FATFS_FEATURE` und `ESP3D_LITTLEFS_FEATURE` schließen sich gegenseitig aus — pro Build darf nur eines aktiv sein. Das Buildsystem erzwingt dies über `cmake/sanity_check.cmake`.

---

## Konfiguration der SD-Karte

`esp3d_sd_config_t` (definiert in `esp3d_sd_config.h`) ist eine union-basierte Struktur, die beide Schnittstellen in einem einzigen Speicherlayout abdeckt und so RAM auf dem speicherbegrenzten ESP32 spart:

```c
typedef struct {
    uint8_t    interface_type;   // 0 = SPI, 1 = SDIO
    gpio_num_t detect_pin;       // GPIO_NUM_NC if unused
    uint8_t    detect_value;     // 0 = active-low, 1 = active-high
    uint32_t   freq;             // Hz  (e.g. 20 000 000 for SPI)
    union {
        struct {
            gpio_num_t mosi, miso, clk, cs;
            uint8_t    host;           // SPI2_HOST / SPI3_HOST
            uint8_t    speed_divider;  // runtime-adjustable via ESP3DSettings
            int        max_transfer_sz;
            uint32_t   allocation_size;
        } spi;
        struct {
            gpio_num_t cmd, clk, d0, d1, d2, d3;
            uint8_t    bit_width;      // 1 or 4
        } sdio;
    };
} esp3d_sd_config_t;
```

Die BSP-Schicht für jedes unterstützte Board (`boards/<board>/components/bsp/board_init.c`) füllt diese Struktur und ruft `sd.configure(&config)` während `board_init()` auf. Siehe [bsp_board_initialization.md](bsp_board_initialization.md) für boardspezifische Pin-Zuweisungen.

---

## Zugriffskontrolle und Nebenläufigkeit

Die beiden Backends verwenden unterschiedliche Synchronisierungsstrategien, die zu ihren Hardwareeigenschaften passen.

### Flash-Zugriff (Verschachtelungszähler)

```mermaid
sequenceDiagram
    participant A as Aufgabe A
    participant B as Aufgabe B (z. B. HTTP-Upload)
    participant F as flashFs

    A->>F: accessFS()   → _access_nesting = 1
    B->>F: accessFS()   → _access_nesting = 2
    A->>F: releaseFS()  → _access_nesting = 1
    B->>F: releaseFS()  → _access_nesting = 0 (idle)
```

Flash verwendet einen Zähler `uint16_t _access_nesting` anstelle eines Mutex. Die Annahme ist, dass die Flash-VFS-Operationen auf der POSIX-Ebene einzeln atomar sind und dass die Aufrufer auf einer höheren Ebene koordinieren.

### SD-Zugriff (Mutex + Watchdog)

```mermaid
sequenceDiagram
    participant GH as GCode-Host-Task
    participant UI as UI-Task
    participant SD as sd (ESP3DSd)

    GH->>SD: accessFS()  [Mutex-Sperre → Zustand = busy]
    GH->>SD: open("job.nc")
    loop während der Job pausiert ist
        GH->>SD: refreshWatchdog()
    end
    GH->>SD: close(fd)
    GH->>SD: releaseFS()  [Zustand = idle, Mutex-Entsperrung]
    UI->>SD: accessFS()  [jetzt erfolgreich]
```

`pthread_mutex_t _state_mutex` stellt sicher, dass alle Zustandsübergänge, Watchdog-Resets und Übergaben des gemeinsam genutzten SD-Busses atomar sind – auch über FreeRTOS-Tasks auf verschiedenen Kernen hinweg.

---

## Gemeinsame SD-Karte (optional)

Einige Boards teilen sich den SD-Bus zwischen dem ESP32 und einem externen MCU (z. B. einem CNC-Controller-Board). Wenn `ESP3D_SD_SHARED_FEATURE` aktiviert ist, ergänzt `ESP3DSd` eine Eigentümer-Zustandsmaschine mit drei Zuständen, die auf dem Standard-Zugriffsmodell aufbaut:

```mermaid
stateDiagram-v2
    MCU_OWNS --> ACQUIRING: accessFS() angefordert
    ACQUIRING --> ESP_OWNS: MCU hat die Freigabe des Busses bestätigt
    ESP_OWNS --> MCU_OWNS: releaseFS() - MCU hat erneut gemountet
```

| Gemeinsamer Zustand | Beschreibung |
|---|---|
| `MCU_OWNS` | Externes MCU hat den Busbesitz; ESP32 muss warten |
| `ACQUIRING` | Übergabe läuft; Warten auf die Bestätigung des MCU |
| `ESP_OWNS` | ESP32 hat exklusiven Zugriff auf SD |

Das BSP registriert drei Callbacks über `setMCUBusyCallback()`, `setMCUReleaseCallback()` und `setMCURemountCallback()`, damit der Treiber das MCU abfragen und die Übergabe koordinieren kann, bevor auf den Bus zugegriffen wird.

Die vollständige Protokollspezifikation finden Sie in dem in [esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) referenzierten Dokument `shared_sd_mechanism`.

---

## Datenflussdiagramme

### Datei lesen (z. B. Streaming eines GCode-Jobs von SD)

```mermaid
sequenceDiagram
    participant GH as GCode-Host
    participant GFS as globalFs
    participant SD as sd (ESP3DSd)
    participant VFS as ESP-IDF VFS / FAT

    GH->>GFS: accessFS("/sd/job.nc")
    GFS->>SD: accessFS(sd, "/sd/job.nc")
    SD-->>GFS: OK (Mutex belegt, Zustand = busy)
    GH->>GFS: open("/sd/job.nc", "r")
    GFS->>SD: open("/job.nc", "r")
    SD->>VFS: fopen("/sd/job.nc", "r")
    VFS-->>SD: FILE*
    SD-->>GFS: FILE*
    GFS-->>GH: FILE*
    loop Zeilen lesen
        GH->>SD: refreshWatchdog()
        GH->>VFS: fgets / fread
    end
    GH->>GFS: close(fd, "/sd/job.nc")
    GFS->>SD: close(fd)
    GH->>GFS: releaseFS("/sd/job.nc")
    GFS->>SD: releaseFS()  [Zustand = idle]
```

### Reihenfolge des Flash-Mounts

```mermaid
sequenceDiagram
    participant MAIN as app_main / ESP3DX::begin()
    participant FL as flashFs (ESP3DFlash)
    participant IDF as ESP-IDF VFS

    MAIN->>FL: begin()
    FL->>FL: mount()
    alt ESP3D_FATFS_FEATURE
        FL->>IDF: esp_vfs_fat_spiflash_mount_rw_wl()\n"flashfs"-Partition → /fs
        IDF-->>FL: OK + wl_handle
    else ESP3D_LITTLEFS_FEATURE
        FL->>IDF: esp_vfs_littlefs_register()\n"flashfs"-Partition → /fs
        IDF-->>FL: OK
    end
    FL->>FL: getSpaceInfo() - initiale Statistiken cachen
    FL-->>MAIN: true (_mounted = true, _started = true)
```

---

## Globale Instanzen

| Symbol | Typ | Header | Beschreibung |
|---|---|---|---|
| `flashFs` | `ESP3DFlash` | `esp3d_flash.h` | Internes Flash-Dateisystem, immer vorhanden |
| `sd` | `ESP3DSd` | `esp3d_sd.h` | SD-Karten-Dateisystem, wird kompiliert, wenn `ESP3D_SD_CARD_FEATURE` |
| `globalFs` | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h` | Pfad-Routing-Fassade — bevorzugter Einstiegspunkt für alle Aufrufer |

Alle drei sind statisch allozierte Objekte im Dateibereich — keine Heap-Allokation zur Laufzeit.

---

## API-Referenz

Alle drei Objekte (`globalFs`, `flashFs`, `sd`) stellen dieselbe POSIX-ähnliche Kernschnittstelle bereit. Aufrufer sollten immer `globalFs` bevorzugen, damit das Pfad-Routing transparent bleibt.

### Lebenszyklus

| Methode | Flash | SD | Hinweise |
|---|---|---|---|
| `begin()` | ✅ | ✅ | Initialisieren und mounten |
| `mount()` | ✅ | ✅ | Dateisystem (re-)mounten |
| `unmount()` | ✅ | ✅ | Puffer leeren und VFS trennen |
| `isMounted()` | ✅ | ✅ | Gibt das `_mounted`-Flag zurück |
| `format()` | ✅ | ❌ | Formatierung auf niedriger Ebene, danach erneutes Mounten (nur Flash) |
| `configure(cfg)` | ❌ | ✅ | Nur SD — Board-Pin-Konfiguration vor `begin()` injizieren |

### Zugriffskontrolle

| Methode | Beschreibung |
|---|---|
| `accessFS(path)` | Exklusiven oder verschachtelten Zugriff anfordern; muss immer mit `releaseFS` gekoppelt werden |
| `releaseFS(path)` | Anspruch freigeben; wechselt in den Zustand `idle`, wenn die Verschachtelung Null erreicht |
| `getState()` | Gibt `ESP3DFsState` oder `ESP3DSdState` zurück |
| `refreshWatchdog()` | Nur SD — Halten des Anspruchs bei langlaufenden Dateioperationen verlängern |

### Speicherinformationen

| Methode | Beschreibung |
|---|---|
| `getSpaceInfo(total, used, free, refresh)` | Verfügbare, belegte und freie Bytes; gecacht, außer `refresh = true` |
| `getFileSystemName()` | Lesbarer Name: `"LittleFS"`, `"FatFS"`, `"SDFat native"` |
| `maxPathLength()` | Maximale Länge von Dateiname/Pfad für dieses Dateisystem |
| `mount_point()` | Gibt `"/fs"` oder `"/sd"` zurück |
| `getFSType(path)` | Gibt den Enum-Wert `ESP3DFileSystemType` zurück |

### Datei- und Verzeichnisoperationen

| Methode | Beschreibung |
|---|---|
| `open(path, mode)` | `fopen`-Entsprechung → `FILE*` |
| `close(fd)` / `close(fd, path)` | `fclose`-Entsprechung (globalFs benötigt `path`, um den Aufruf weiterzuleiten) |
| `exists(path)` | `stat` + Prüfung → `bool` |
| `remove(path)` | `unlink` → `bool` |
| `rename(oldpath, newpath)` | Verschieben/umbenennen (nur im selben Dateisystem; umbenennen über Dateisystemgrenzen wird abgelehnt) |
| `mkdir(path)` | Verzeichnis erstellen |
| `rmdir(path)` | Leeres Verzeichnis entfernen |
| `stat(path, &st)` | POSIX `stat` → `int` |
| `opendir(path)` | `opendir` → `DIR*` |
| `closedir(dir)` | `closedir` → `int` |
| `readdir(dir)` | `readdir` → `dirent*` |
| `rewinddir(dir)` | Verzeichnisstrom an den Anfang zurücksetzen |

---

## Verwender

| Verwendermodul | Worauf es zugreift | Pfadpräfix |
|---|---|---|
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — Flash-Datei-Handler | Dateien auf Flash über HTTP bereitstellen, hochladen und löschen | `/fs/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — SD-Datei-Handler | GCode und Konfiguration von SD bereitstellen, hochladen und löschen | `/sd/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — WebDAV-Handler | PROPFIND-Verzeichnisauflistungen | beide |
| [esp3d_commands.md](esp3d_commands.md) — ESP720 | Flash-Dateiliste und -Operationen | `/fs/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP740 | SD-Dateiliste und -Operationen | `/sd/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP780 | Auflistung des globalen Dateisystems | `/` |
| [Storage_&_Configuration.md](Storage_and_Configuration.md) — Update-Dienst | Firmware-Images und UI-Ressourcen von SD lesen | `/sd/` |
| [translations.md](translations.md) — Übersetzungsdienst | `.lng`-Sprachpakete laden | `/fs/` oder `/sd/` |
| [gcode_host.md](gcode_host.md) — GCode-Host | `.nc`-Jobdateien streamen | `/sd/` |
| [grbl_module.md](grbl_module.md), [fluidnc_module.md](fluidnc_module.md), [grblhal_module.md](grblhal_module.md) — Dateiansichten | Jobs durchsuchen, starten, löschen, umbenennen | `/sd/` |
| [cnc_shared.md](cnc_shared.md) — Makro-Manager | Makro-Definitionen dauerhaft speichern | `/fs/` |
| SD-Log-Backend | Logeinträge in eine Datei auf SD schreiben | `/sd/` |

---

## Verwandte Dokumentation

- [Storage_&_Configuration.md](Storage_and_Configuration.md) — Übergeordnetes Modul: Update-Dienst, Konfigurationsdatei, Sensoren
- [gcode_host.md](gcode_host.md) — GCode-Host: wie er SD-Zugriff erhält und Jobdateien streamt
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — Watchdog-Interaktion bei pausierten Streaming-Jobs
- [bsp_board_initialization.md](bsp_board_initialization.md) — SD-Pin-Zuweisungen pro Board, festgelegt in `board_init.c`
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — Bustreiber für SPI/SDIO auf niedriger Ebene, die vom SD-Backend verwendet werden
- [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — `ESP3DSettings`-NVS (speichert den SPI-Geschwindigkeitsteiler); `ESP3DX::begin()` (ruft `flashFs.begin()` auf)
- [esp3d_log.md](esp3d_log.md) — SD-Log-Backend, das über dieses Modul schreibt


## Design-Dokumente (Repository)

- [ESP32_Flash_Conflict_Management](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md)
