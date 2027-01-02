---
title: "esp32s3_8048s070c_factory_app_storage"
---

# esp32s3_8048s070c_factory_app_storage

## Einführung

Das Modul `esp32s3_8048s070c_factory_app_storage` ist die SD-Karten-Speicherschicht für die Factory-Wiederherstellungsanwendung auf dem Board **ESP32-S3 8048S070C** (800×480, kapazitives Touch-Panel mit 7,0 Zoll). Es kapselt das VFS-FAT von ESP-IDF über SDSPI in einer minimalen API mit zwei Funktionen — `sdcard_mount` / `sdcard_unmount` — die die Hauptlogik der Factory-Anwendung aufruft, wann immer sie ein Firmware-Binary oder ein UI-Ressourcen-Image von einer SD-Karte lesen muss.

Dieses Modul ist bewusst eng begrenzt. Es ist nur für die SPI-Bus-Konfiguration, den Lebenszyklus des Karten-Handles und die VFS-Registrierung zuständig. Datei-I/O, OTA-Flashen und Fortschrittsmeldungen werden ausschließlich vom Übermodul [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) behandelt.

---

## Position des Moduls in der Factory-Anwendung

Die Factory-Anwendung ist als fünf gleichrangige Untermodulen unter dem Übermodul `esp32s3_8048s070c_factory_app` strukturiert. Das Speichermodul ist das einzige, das sich mit persistenter Massenspeicherung befasst:

```mermaid
graph TD
    FAP["esp32s3_8048s070c_factory_app"]

    FAP --> MAIN["esp32s3_8048s070c_factory_app_main<br/>(main.c - Orchestrierung, OTA, Menü)"]
    FAP --> DISP["esp32s3_8048s070c_factory_app_display<br/>(gfx.c - Framebuffer, Zeichenprimitive)"]
    FAP --> INPUT["esp32s3_8048s070c_factory_app_input<br/>(Tasten, Drehgeber, Touch, Summer)"]
    FAP --> STORE["esp32s3_8048s070c_factory_app_storage<br/>(sdcard.c - SPI-SD einhängen/aushängen) ◀ aktuelles Modul"]
    FAP --> TOOLS["esp32s3_8048s070c_factory_app_tools<br/>(flash_all.py, flash_factory.py, …)"]

    style STORE fill:#2d5a27,color:#fff,stroke:#5a9e50
```

Die BSP-Schicht, die von der **main**-Firmware verwendet wird (LVGL-Task, Touch, Display-Flush), befindet sich im Geschwistermodul [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md); dieser Code ist bei der Ausführung der Factory-App **nicht** aktiv.

---

## Quelldateien

| Datei | Rolle |
|---|---|
| `boards/esp32s3_8048s070c/Factory/main/sdcard.c` | Implementierung — SPI-Bus-Initialisierung, VFS-FAT-Mount, Lebenszyklus des Kartenhands |
| `boards/esp32s3_8048s070c/Factory/main/sdcard.h` | Öffentliche Header-Datei — deklariert `sdcard_mount()` und `sdcard_unmount()` |
| `boards/esp32s3_8048s070c/Factory/main/hw_config.h` | Pin- und Buskonstanten, die von `sdcard.c` verwendet werden |
| `boards/esp32s3_8048s070c/Factory/main/factory_log.h` | Makro `FACTORY_LOGD` + `factory_log_silence_sd_stack()` |

---

## Hardware-Konfiguration

Alle SD-bezogenen Konstanten sind in `hw_config.h` definiert und werden von `sdcard.c` zur Compile-Zeit verwendet. Eine Pin-Auswahl zur Laufzeit findet nicht statt.

### SPI-Pin-Zuweisung

| Signal | GPIO | Richtung |
|---|---|---|
| `SD_MOSI` | GPIO 11 | Host → Karte |
| `SD_MISO` | GPIO 13 | Karte → Host |
| `SD_CLK`  | GPIO 12 | Takt |
| `SD_CS`   | GPIO 10 | Chip Select (aktiv low) |

### Bus- und Mount-Konstanten

| Konstante | Wert | Beschreibung |
|---|---|---|
| `SD_SPI_HOST` | `SPI2_HOST` | ESP-IDF-Kennung der SPI-Peripherie |
| `SD_FREQ_KHZ` | `20000` (20 MHz) | Maximale SPI-Taktfrequenz für SD-Übertragungen |
| `SD_MOUNT_POINT` | `"/sdcard"` | VFS-Mount-Pfad für den POSIX-Dateizugriff |

> **Hinweis zur SPI-Bus-Nutzung:** Der SPI-Bus (`SPI2_HOST`) ist innerhalb der Factory-App ausschließlich der SD-Karte gewidmet. Das 7-Zoll-Panel verwendet eine **16-Bit parallele RGB-Schnittstelle** (EK9716-Treiber), kein SPI — daher gibt es auf diesem Board keinen Buskonflikt zwischen Display und SD-Karte. Siehe [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) für die Konfiguration des parallelen EK9716-Bus.

---

## Architektur: Schichten und Abhängigkeiten

```mermaid
graph TD
    MAIN["Hauptprogramm der Factory-App\n(main.c)"]

    subgraph StorageModule["esp32s3_8048s070c_factory_app_storage"]
        SDAPI["sdcard_mount() / sdcard_unmount()"]
        STATE["Statischer Zustand\ncard: sdmmc_card_t*\nspi_bus_inited: bool"]
    end

    subgraph ESPIDF["ESP-IDF-Treiber"]
        SDSPI["driver/sdspi_host\n(SPI↔SD-Protokoll)"]
        SPIDRV["driver/spi_common\n(SPI2_HOST-Bus)"]
        VFS["esp_vfs_fat\n(FAT über SD → POSIX-VFS)"]
        SDMMC["sdmmc_cmd\n(Karteninfo / sdmmc_card_t)"]
    end

    HW["SD-Karten-Hardware\nGPIO 10/11/12/13"]
    HWCFG["hw_config.h\nPin- und Frequenzkonstanten"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| SDAPI
    SDAPI --> STATE
    SDAPI --> SDSPI
    SDAPI --> SPIDRV
    SDAPI --> VFS
    SDAPI --> SDMMC
    SPIDRV --> HW
    HWCFG -.->|"Kompilierzeit-Konstanten"| SDAPI
```

---

## API-Referenz

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Bindet die SD-Karte unter dem VFS-Pfad `/sdcard` über SPI ein.

**Verhalten:**
- Wenn die Karte bereits eingebunden ist (`card != NULL`), wird sofort `ESP_OK` zurückgegeben — idempotent, mehrfaches Aufrufen ist unkritisch.
- Wenn der SPI-Bus (`SPI2_HOST`) für diese Sitzung noch nicht initialisiert wurde, wird `spi_bus_initialize()` mit den Pin-Konstanten aus `hw_config.h` aufgerufen und die interne Flag-Variable `spi_bus_inited` gesetzt.
- Konfiguriert den SDSPI-Geräteslot mit `SD_CS` und `SD_SPI_HOST`.
- Konfiguriert den Host mit `SD_FREQ_KHZ` (max. 20 MHz).
- Bindet über `esp_vfs_fat_sdspi_mount()` ein mit:
  - `format_if_mount_failed = false` — die Factory-App formatiert niemals eine SD-Karte.
  - `max_files = 4` — konservativer Grenzwert; während der Flash-Vorgänge ist immer nur eine Datei gleichzeitig geöffnet.
  - `disk_status_check_enable = true` — aktiviert die Erkennung, ob eine Karte eingelegt ist.
- Bei Erfolg wird die Karteninformation protokolliert (nur wenn `FACTORY_LOG_LEVEL` gesetzt ist).

**Rückgabe:** `ESP_OK` bei Erfolg oder der `esp_err_t`-Code des fehlgeschlagenen ESP-IDF-Aufrufs.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Hängt die SD-Karte vom VFS aus.

**Verhalten:**
- Ruft `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` auf und setzt den Handle `card` auf `NULL`.
- **De-initialisiert den SPI-Bus NICHT.** Der Bus-Handle wird absichtlich über Mount-/Unmount-Zyklen hinweg aufrecht erhalten, um Störungen mit anderen SPI-Peripheriegeräten zu vermeiden. Siehe [Designentscheidungen](#designentscheidungen) unten.

---

## Interner Zustand

Das Modul verwendet zwei dateiscoped (statische) Variablen:

| Variable | Typ | Startwert | Beschreibung |
|---|---|---|---|
| `card` | `sdmmc_card_t *` | `NULL` | Handle auf die gemountete SD-Karte. `NULL` = nicht gemountet. |
| `spi_bus_inited` | `bool` | `false` | Verfolgt, ob `spi_bus_initialize()` aufgerufen wurde. Verhindert eine erneute Initialisierung bei späteren Mount-Aufrufen. |

---

## Datenfluss: Sequenz für das Mounten und Dateioperationen

Dieses Diagramm zeigt den vollständigen Ablauf von einer Menüaktion der Factory-App über dieses Modul bis zur SD-Karten-Hardware und zurück zum OTA-Schreibpfad:

```mermaid
sequenceDiagram
    participant MAIN as main.c<br/>(Hauptprogramm der Factory App)
    participant SD as sdcard.c<br/>(dieses Modul)
    participant SPIDRV as SPI-Treiber<br/>(SPI2_HOST)
    participant VFS as ESP-IDF VFS FAT
    participant CARD as SD-Karten-HW

    Note over MAIN: Benutzer wählt 'SD → app0'

    MAIN->>SD: sdcard_mount()
    alt Karte bereits eingebunden
        SD-->>MAIN: ESP_OK (sofortige Rückgabe)
    else erste Einbindung
        SD->>SPIDRV: spi_bus_initialize(SPI2_HOST, bus_cfg)
        SPIDRV-->>SD: ESP_OK
        SD->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
        VFS->>CARD: SPI-Initialisierung + Sequenz CMD0/CMD8/ACMD41
        CARD-->>VFS: Karte bereit
        VFS-->>SD: ESP_OK + sdmmc_card_t*
        SD-->>MAIN: ESP_OK
    end

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    VFS-->>MAIN: FILE*

    loop 1-KB-Chunks lesen
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>CARD: SPI-Lesen
        CARD-->>VFS: Daten
        VFS-->>MAIN: gelesene Bytes
        MAIN->>MAIN: esp_ota_write(ota_handle, buf, len)
        MAIN->>MAIN: draw_progress(percent)
    end

    MAIN->>VFS: fclose(fw_file)
    MAIN->>SD: sdcard_unmount()
    SD->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    VFS-->>SD: fertig
    SD->>SD: card = NULL
    Note over SD: SPI-Bus bleibt aktiv (spi_bus_inited=true)
    SD-->>MAIN: (void)
```

---

## Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : Einschalten / Zurücksetzen

    Uninitialized --> BusReady : spi_bus_initialize() OK\n(spi_bus_inited = true)
    Uninitialized --> Uninitialized : spi_bus_initialize() FEHLER\n(gibt Fehler an den Aufrufer zurück)

    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\n(card != NULL)
    BusReady --> BusReady : Mount FEHLER\n(Karte bleibt NULL, gibt Fehler zurück)

    Mounted --> Mounted : sdcard_mount() erneut aufgerufen\n(idempotent, gibt ESP_OK zurück)
    Mounted --> BusReady : sdcard_unmount()\n(Karte = NULL, Bus bleibt aktiv)

    note right of BusReady
        SPI-Bus initialisiert, aber
        keine Karte bei VFS registriert.
        Erneutes Mounten überspringt die Bus-Initialisierung.
    end note

    note right of Mounted
        /sdcard erreichbar über
        standard POSIX-Aufrufe
        (fopen, fread, rename, remove).
    end note
```

---

## Integration: Wie das Hauptprogramm der Factory-App dieses Modul verwendet

Das Hauptprogramm der Factory-App (`main.c`) ruft dieses Modul in drei unterschiedlichen Kontexten auf:

### 1. Startprüfung (`probe_sd_files`)

Einmal beim Booten aufgerufen, um zu erkennen, welche Update-Dateien auf der SD-Karte vorhanden sind. Das Ergebnis steuert die Farbcodierung der Menüpunkte (grün = Firmware verfügbar, cyan = Ressourcen verfügbar):

```
app_main()
  └─ probe_sd_files()
       ├─ sdcard_mount()          ← storage module
       ├─ fopen(FW_FILENAME)      → sd_has_fw  = true/false
       ├─ fopen(RES_FILENAME)     → sd_has_res = true/false
       └─ sdcard_unmount()        ← storage module
```

### 2. Flashen der Firmware (`action_sd_update`)

Bindet die Karte ein, öffnet `esp3dfw.bin`, streamt sie in 1-KB-Blöcken durch `esp_ota_write` und hängt sie wieder aus. Bei Erfolg wird die Quelldatei in `esp3dfw.ok` umbenannt, bei Fehlschlag in `esp3dfw.bad`:

```
action_sd_update(target_label)
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/esp3dfw.bin")
  ├─ [OTA write loop with progress]
  ├─ fclose()
  ├─ rename(FW_FILENAME → FW_OK_FILENAME or FW_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### 3. Flashen der UI-Ressourcen (`action_sd_update_res`)

Bindet die Karte ein, validiert den Build-Header von `ui_resources.bin` (4 Byte `"ESP3"`-Magie + 12-Zeichen-Varianten-Tag), löscht die Flash-Partition `ui_resources` und schreibt das Image direkt. Die Datei wird bei Abschluss in `ui_resources.ok` oder `ui_resources.bad` umbenannt:

```
action_sd_update_res()
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/ui_resources.bin")
  ├─ fread(16-byte header) → variant validation
  ├─ esp_partition_erase_range(ui_resources)
  ├─ [partition write loop with progress]
  ├─ fclose()
  ├─ rename(RES_FILENAME → RES_OK_FILENAME or RES_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### Namenskonvention für SD-Dateien

| Dateiname auf SD | Rolle |
|---|---|
| `esp3dfw.bin` | Zu flashendes Firmware-Image (Eingabe) |
| `esp3dfw.ok` | Nach erfolgreichem Flashen der Firmware umbenannt |
| `esp3dfw.bad` | Nach fehlgeschlagenem Flashen der Firmware umbenannt |
| `ui_resources.bin` | Zu flashendes UI-Ressourcen-Image (Eingabe) |
| `ui_resources.ok` | Nach erfolgreichem Flashen der Ressourcen umbenannt |
| `ui_resources.bad` | Nach fehlgeschlagenem Flashen der Ressourcen umbenannt |

---

## Protokollierung

Das Modul verwendet zwei Protokollierungsmechanismen:

| Makro / Funktion | Quelle | Aktiv wann |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `factory_log.h` | `FACTORY_LOG_LEVEL > 0` (zur Compile-Zeit) |
| `ESP_LOGE(TAG, ...)` | ESP-IDF `esp_log.h` | Immer (Fehler werden nie unterdrückt) |
| `sdmmc_card_print_info(stdout, card)` | `sdmmc_cmd.h` | `FACTORY_LOG_LEVEL > 0` |

Beim Start von `app_main()` setzt `factory_log_silence_sd_stack()` alle SD-bezogenen ESP-IDF-Log-Tags (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`) auf `ESP_LOG_NONE`. Dadurch wird verhindert, dass der ESP-IDF-SD-Stack die UART-Konsole während des normalen Betriebs des Recovery-Menüs überflutet. Fehler aus diesem Modul werden weiterhin angezeigt, da `ESP_LOGE` die Unterdrückung pro Tag auf der Schwereebene `ERROR` umgeht.

---

## Designentscheidungen

### SPI-Bus wird nie zurückgebaut

`sdcard_unmount()` lässt bewusst einen `spi_bus_free()`-Aufruf weg. Der Kommentar im Quellcode lautet:
> *"SPI-Bus initialisiert lassen — das Freigeben kann den TFT-SPI stören. Der Bus wird beim nächsten Mounten wiederverwendet."*

Bei diesem speziellen Board verwendet der TFT einen 16-Bit-parallelen RGB-Bus (nicht SPI), daher ist das Konfliktrisiko geringer als bei Boards mit SPI-Panel. Dennoch wird die bewusste Entscheidung, den Bus nicht freizugeben, aus zwei Gründen beibehalten:
1. **Konsistenz** über alle Boards der BSP-Familie hinweg — dasselbe Muster in `sdcard.c` findet sich in `pibot_pendant_v1_0`, `esp32s3_8048s043c`, `esp32s3_8048s050c` und weiteren.
2. **Sicherheit** — künftige Board-Varianten oder zusätzliche SPI-Peripheriegeräte können nicht unbeabsichtigt durch das Abbauen des Busses gestört werden.

Der praktische Vorteil besteht darin, dass wiederholte Zyklen `mount → unmount → mount` (z. B. Probe beim Booten, späteres Flashen) den Aufwand vermeiden, `spi_bus_initialize()` erneut aufzurufen.

### `format_if_mount_failed = false`

Die Factory-App darf die SD-Karte des Benutzers niemals stillschweigend formatieren. Schlägt das Mounten fehl (Karte fehlt, falsches Format, beschädigte Dateisystemstruktur), wird dem Aufrufer ein Fehler zurückgegeben und auf dem Bildschirm angezeigt. Der Benutzer muss die SD-Karte extern vorbereiten.

### `max_files = 4`

Konservative Begrenzung. Während der Factory-Vorgänge ist zu jedem Zeitpunkt nur eine Datei geöffnet. Der Reservebereich schützt vor unerwarteter interner Zuweisung von Datei-Deskriptoren durch ESP-IDF.

### Idempotentes Mounten

`sdcard_mount()` prüft `card != NULL`, bevor irgendeine Arbeit erledigt wird. Dadurch können Aufrufer mounten ohne weitere Verwaltung unbedingt aufrufen, und die API bleibt bei künftigen Umstrukturierungen sicher, die mount aus mehreren Code-Pfaden aufrufen könnten.

---

## Boardübergreifendes Gegenstück

Ein **identisches** Muster für das Speichermodul wird von anderen Boards in dieser BSP-Familie verwendet. Das Schwestermodul in `pibot_pendant_v1_0` ist unter [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) dokumentiert. Die einzigen Unterschiede zwischen den Boards sind die Pin-Konstanten in der jeweiligen `hw_config.h` des Boards und die Kennung des SPI-Hosts — die Logik in `sdcard.c` ist funktional über alle Boards hinweg identisch.

---

## Verwandte Dokumentation

| Dokument | Relevanz |
|---|---|
| [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) | Haupt-Orchestrierer — ruft `sdcard_mount`/`sdcard_unmount` auf, übernimmt die Logik für OTA und Partitionsbeschreibvorgänge |
| [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) | GFX-Schicht — zeichnet Fortschrittsbalken des Flashens während der SD-Aktualisierungsvorgänge |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | Eingabeschicht — stellt Tasten-/Encoder-/Touch-Ereignisse bereit, die SD-Aktionen auslösen |
| [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) | Flash-Skripte auf der PC-Seite für die initiale Programmierung im Werk |
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | BSP-Schicht — wird nur von der Haupt-Firmware verwendet, während der Factory-App nicht aktiv |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Gegenstück auf dem PiBot-Pendant-Board (gleiches Muster, andere Pins) |
| `docs/Factory/` | Architekturübersicht über Factory-App und Bootloader |
| `docs/ui_resources/development.md` | Binärformat der Partition `ui_resources`, das während `action_sd_update_res` validiert wird |
