---
title: "esp32s3_zx3d50ce02s_usrc_4832 — Factory-App: Speichermodul"
---

# esp32s3_zx3d50ce02s_usrc_4832 — Factory-App: Speichermodul

## Übersicht

Das **Storage**-Submodul der Factory-Anwendung `esp32s3_zx3d50ce02s_usrc_4832` stellt der Recovery-Firmware den Zugriff auf die SD-Karte bereit. Es ist in einer einzigen Quelldatei implementiert:

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c
```

Seine beiden öffentlichen Funktionen — `sdcard_mount` und `sdcard_unmount` — sind das einzige Tor zwischen der Factory-Anwendung und dem auf der SD-Karte eingebundenen FAT-Dateisystem. Jeder Vorgang, der von der SD-Karte liest oder auf sie schreibt (Flashen der Firmware, Flashen der UI-Ressourcen, Bildschirm-Snapshots, Dateiprüfung), läuft über dieses Modul.

> **Übergeordneter Kontext:** Siehe [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) für die vollständige Factory-Anwendung und [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) für die Hardware-Konfiguration des Boards.

---

## Platzierung des Moduls in der Factory-Anwendung

```mermaid
graph TD
    subgraph FactoryApp ["Fabrik-Anwendung - esp32s3_zx3d50ce02s_usrc_4832"]
        MAIN["main.c\n(app_main)"]
        DISPLAY["Anzeige\ngfx.c / st7796_i80.c"]
        INPUT["Eingabe\nTasten / Encoder / Touch / Summer"]
        STORAGE["★ Speicher\nsdcard.c"]
        TOOLS["Entwicklungstools\nflash_all.py / flash_factory.py"]
    end

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN --> DISPLAY
    MAIN --> INPUT

    STORAGE -->|"VFS-Pfad /sdcard/"| ESPIDF["ESP-IDF\nesp_vfs_fat\nsdspi_host\nsdmmc_cmd"]
    ESPIDF --> SDCARD[("SD-Karte\n(SPI)")]
```

---

## Architektur

### Beziehungen zwischen den Komponenten

```mermaid
graph LR
    subgraph sdcard_c ["sdcard.c"]
        MOUNT["sdcard_mount()"]
        UNMOUNT["sdcard_unmount()"]
        STATE_CARD["static sdmmc_card_t *card"]
        STATE_BUS["static bool spi_bus_inited"]
        MOUNT --> STATE_CARD
        MOUNT --> STATE_BUS
        UNMOUNT --> STATE_CARD
    end

    subgraph main_c ["main.c - Aufrufer"]
        PROBE["probe_sd_files()"]
        ACTION_FW["action_sd_update()"]
        ACTION_RES["action_sd_update_res()"]
        SNAP["snapshot_take()"]
    end

    subgraph hw_config_h ["hw_config.h - Board-Pin-Konstanten"]
        PINS["SD_MOSI / SD_MISO\nSD_CLK / SD_CS\nSD_SPI_HOST\nSD_FREQ_KHZ\nSD_MOUNT_POINT"]
    end

    PROBE --> MOUNT
    PROBE --> UNMOUNT
    ACTION_FW --> MOUNT
    ACTION_FW --> UNMOUNT
    ACTION_RES --> MOUNT
    ACTION_RES --> UNMOUNT
    SNAP --> MOUNT

    MOUNT -->|"liest zur Kompilierzeit"| PINS
```

### Abhängigkeiten von ESP-IDF

| ESP-IDF-Komponente | Rolle |
|---|---|
| `driver/spi_common.h` | `spi_bus_initialize()` — initialisiert den gemeinsamen SPI-Bus |
| `driver/sdspi_host.h` | `sdspi_device_config_t`, SD-over-SPI-Hostadapter |
| `esp_vfs_fat.h` | `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` — FAT-VFS-Integration |
| `sdmmc_cmd.h` | `sdmmc_card_t`, `sdmmc_card_print_info()` |
| `esp_log.h` | `ESP_LOGE` / `ESP_LOGW` für die dauerhaft aktive Protokollierung auf Fehlerstufe |
| `factory_log.h` | `FACTORY_LOGD` — Debug-Protokollierung, abgesichert durch `FACTORY_LOG_LEVEL` |

---

## Öffentliche API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

Initialisiert den SPI-Bus (nur beim ersten Aufruf) und bindet die SD-Karte als FAT-VFS unter dem durch `SD_MOUNT_POINT` definierten Pfad ein (typischerweise `/sdcard`).

**Idempotent:** Wenn der interne Pointer `card` ungleich NULL ist, gibt die Funktion sofort `ESP_OK` zurück, ohne die Karte erneut einzubinden.

**Rückgabe:**
- `ESP_OK` — Die Karte ist eingebunden; der VFS-Pfad ist über Standard-POSIX-Aufrufe erreichbar (`fopen`, `fread`, `fwrite`, `fclose`, `rename`, `remove`).
- Ein beliebiger `esp_err_t`-Fehlercode — Die SPI-Bus-Initialisierung ist fehlgeschlagen oder die Karte war nicht vorhanden / konnte nicht eingebunden werden.

**Verhalten beim ersten Aufruf:**
1. Erstellt eine `spi_bus_config_t` aus den Pin-Konstanten aus `hw_config.h` und ruft `spi_bus_initialize()` auf.
2. Konfiguriert `sdspi_device_config_t` mit `SD_CS` und `SD_SPI_HOST`.
3. Setzt `sdmmc_host_t.max_freq_khz = SD_FREQ_KHZ`.
4. Ruft `esp_vfs_fat_sdspi_mount()` mit `format_if_mount_failed = false` auf.
5. Speichert den resultierenden Handle `sdmmc_card_t *`.
6. Gibt optional Karteninformationen auf `stdout` aus, wenn `FACTORY_LOG_LEVEL` gesetzt ist.

**Seiteneffekte:**
- Setzt das modulweite Flag `spi_bus_inited = true`.
- Füllt den statischen Pointer `card`.

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

Hängt das FAT-VFS aus und leert den `sdmmc_card_t`-Handle.

**Hinweis:** Der SPI-Bus selbst bleibt beim Aushängen und erneuten Einhängen **absichtlich initialisiert**. Die SPI-Peripherie wird mit dem TFT-Anzeigetreiber (`st7796_i80`) geteilt oder befindet sich in seiner Nähe; das Deinitialisieren des Busses könnte ihn stören. Der Bus wird beim nächsten Aufruf von `sdcard_mount()` transparent wiederverwendet.

---

## Zustandsautomat

```mermaid
stateDiagram-v2
    [*] --> Uninitialised : Einschalten\n(card=NULL, spi_bus_inited=false)

    Uninitialised --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited=true
    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\ncard != NULL
    Mounted --> Mounted : sdcard_mount() erneut aufgerufen\nfrühe Rückgabe ESP_OK, keine Aktion
    Mounted --> BusReady : sdcard_unmount()\ncard=NULL, Bus bleibt aktiv
    BusReady --> Mounted : sdcard_mount()\nüberspringt spi_bus_initialize()\ncard != NULL

    Uninitialised --> Uninitialised : sdcard_mount() fehlgeschlagen\nFehler bei der Bus-Initialisierung
    BusReady --> BusReady : sdcard_mount() fehlgeschlagen\nKarte fehlt oder FS-Fehler
```

---

## Datenfluss

### Flashen der Firmware / Ressourcen über die SD-Karte

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORAGE as sdcard.c
    participant VFS as ESP-IDF VFS/FAT
    participant SD as SD-Karte (SPI)
    participant FLASH as Interner Flash-Speicher (OTA / Partition)

    MAIN->>STORAGE: sdcard_mount()
    STORAGE->>VFS: spi_bus_initialize() [nur erster Aufruf]
    STORAGE->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
    VFS->>SD: SPI - Karteninitialisierung + FAT-Parsing
    VFS-->>STORAGE: ESP_OK
    STORAGE-->>MAIN: ESP_OK

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    loop 1-KB-Chunks lesen
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>SD: SPI-Lesen
        SD-->>VFS: Daten
        VFS-->>MAIN: read_len Bytes
        MAIN->>FLASH: esp_ota_write(ota_handle, buf, read_len)
        MAIN->>MAIN: draw_progress(percent)
    end
    MAIN->>VFS: fclose(fw_file)
    MAIN->>VFS: rename("esp3dfw.bin", "esp3dfw.ok")

    MAIN->>STORAGE: sdcard_unmount()
    STORAGE->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    Note over STORAGE: SPI-Bus bleibt aktiv (geteilt mit TFT)
    STORAGE-->>MAIN: void
    MAIN->>MAIN: esp_restart()
```

### Datei-Suche beim Start

```mermaid
sequenceDiagram
    participant MAIN as main.c (probe_sd_files)
    participant STORAGE as sdcard.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK oder Fehler

    alt Einhängen erfolgreich
        MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        VFS-->>MAIN: FILE* oder NULL
        Note over MAIN: sd_has_fw = (f != NULL)

        MAIN->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        VFS-->>MAIN: FILE* oder NULL
        Note over MAIN: sd_has_res = (f != NULL)

        MAIN->>STORAGE: sdcard_unmount()
    end

    Note over MAIN: Menüeinträge farbig nach sd_has_fw / sd_has_res
```

### Bildschirm-Snapshot auf die SD-Karte (optional `ENABLE_SNAPSHOT`)

```mermaid
sequenceDiagram
    participant MAIN as main.c (snapshot_take)
    participant STORAGE as sdcard.c
    participant GFX as gfx.c
    participant VFS as VFS/FAT

    MAIN->>STORAGE: sdcard_mount()
    STORAGE-->>MAIN: ESP_OK

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>VFS: fopen(..., "wb")

    MAIN->>GFX: draw_menu() / draw_flashing_screen()
    Note over GFX: Jeder gfx_flush() schreibt zusätzlich Pixel in die offene .raw-Datei

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>VFS: fclose(raw_file)

    Note over MAIN: Die SD-Karte bleibt für den nächsten Snapshot in dieser Sitzung gemountet
```

---

## Hardware-Konfiguration

Alle Pin-Zuweisungen und Busparameter sind board-spezifische Konstanten, die zur Kompilierzeit aus `hw_config.h` aufgelöst werden. In `sdcard.c` selbst kommen keine rohen GPIO-Nummern vor.

| Konstante | Rolle |
|---|---|
| `SD_MOSI` | GPIO — SPI-MOSI zur SD-Karte |
| `SD_MISO` | GPIO — SPI-MISO von der SD-Karte |
| `SD_CLK` | GPIO — SPI-Takt |
| `SD_CS` | GPIO — Chip-Select der SD-Karte |
| `SD_SPI_HOST` | Index der SPI-Peripherie (`SPI2_HOST` oder `SPI3_HOST`) |
| `SD_FREQ_KHZ` | Maximale SPI-Taktfrequenz in kHz |
| `SD_MOUNT_POINT` | Mount-Pfad-String des VFS, typischerweise `"/sdcard"` |

> Dieses Board steuert das ST7796-Anzeigepanel über eine **parallele Intel-8080-(i80)-Schnittstelle** — nicht über SPI. Die SD-Karte ist das einzige Gerät am SPI-Bus. Die `spi_bus_inited`-Prüfung stellt sicher, dass der Bus genau einmal initialisiert wird.

---

## Hinweis zum Design des gemeinsam genutzten SPI-Busses

`sdcard_unmount()` verzichtet bewusst auf jeden Aufruf von `spi_bus_free()`:

```c
void sdcard_unmount(void)
{
    if (card) {
        esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card);
        card = NULL;
    }
    /* Keep SPI bus initialized - freeing it can interfere with TFT SPI.
     * The bus will be reused on next mount. */
    FACTORY_LOGD(TAG, "SD card unmounted");
}
```

Begründung:
- `spi_bus_free()` ist destruktiv für ein aktives Peripheriegerät, das möglicherweise von einem anderen Treiber verwendet wird.
- Den Bus ohne einen aktiven Karten-Handle am Leben zu halten, ist wenig aufwendig.
- Beim erneuten Mounten wird `spi_bus_inited = true` erkannt und `spi_bus_initialize()` übersprungen, sodass die vorhandene Bus-Registrierung ohne Aufwand wiederverwendet wird.

---

## Details zur Mount-Konfiguration

```c
esp_vfs_fat_sdmmc_mount_config_t mount_config = {
    .format_if_mount_failed   = false,  // Never auto-format: protects the user's firmware binary
    .max_files                = 4,      // Small ceiling: only a few files opened at a time
    .allocation_unit_size     = 0,      // Use FAT default cluster size
    .disk_status_check_enable = true,   // Detect card removal between successive mounts
};
```

`format_if_mount_failed = false` ist eine harte Sicherheitsanforderung: Die Factory-App darf niemals eine SD-Karte formatieren, die die Firmware oder die UI-Ressourcenbilder des Benutzers enthält.

---

## Verwendungsmuster in der Factory-Anwendung

Alle Aufrufer folgen einem strikten Muster **mounten → verwenden → aushängen**. Jeder Aufrufer ist dafür verantwortlich, `sdcard_unmount()` aufzurufen, bevor er zum Hauptmenü zurückkehrt.

### Muster 1 — Vorübergehende Prüfung (beim Start und nach einem Fehler)

```c
static void probe_sd_files(void)
{
    sd_has_fw  = false;
    sd_has_res = false;
    if (sdcard_mount() != ESP_OK) { return; }
    FILE *f;
    f = fopen(FW_FILENAME,  "rb"); if (f) { sd_has_fw  = true; fclose(f); }
    f = fopen(RES_FILENAME, "rb"); if (f) { sd_has_res = true; fclose(f); }
    sdcard_unmount();
    // result drives menu item highlighting
}
```

### Muster 2 — Flash-Vorgang (vom Benutzer im Menü ausgelöste Aktion)

```c
// action_sd_update() / action_sd_update_res()
if (sdcard_mount() != ESP_OK) {
    show_status("No SD card!", COLOR_RED);
    return;
}
// ... open file, validate size, flash 1 KB chunks, draw progress bar ...
fclose(fw_file);
sdcard_unmount();
if (ok) { esp_restart(); } else { probe_sd_files(); draw_menu(); }
```

### Muster 3 — Bildschirm-Snapshot (optional `ENABLE_SNAPSHOT`)

```c
// snapshot_take() — triggered by BOOT button (GPIO0)
if (sdcard_mount() != ESP_OK) { return; }
// gfx_snapshot_begin() opens "/sdcard/snapNNN.raw"
// draw_menu() / draw_flashing_screen() writes pixels to both display and file
// gfx_snapshot_end() closes the raw file
// SD intentionally stays mounted for the next snapshot in the same session
```

> **Hinweis:** `snapshot_take()` ist der einzige Aufrufer, der **nicht** sofort nach jedem Vorgang aushängt. Die Karte bleibt gemountet, um den Mehraufwand durch eine erneute SPI-Verhandlung zwischen aufeinanderfolgenden Snapshots innerhalb derselben Boot-Session zu vermeiden.

---

## Dateibestand der SD-Karte

| Dateiname | Beschreibung |
|---|---|
| `esp3dfw.bin` | Haupt-Firmware-Binärdatei zum Flashen per OTA |
| `esp3dfw.ok` | Umbenannt aus `esp3dfw.bin` nach erfolgreichem Flashen |
| `esp3dfw.bad` | Umbenannt aus `esp3dfw.bin` nach fehlgeschlagenem Flashen |
| `ui_resources.bin` | Partition-Image der UI-Ressourcen (Symbole, Schriftarten, Design-Paletten) |
| `ui_resources.ok` | Umbenannt aus `ui_resources.bin` nach erfolgreichem Flashen |
| `ui_resources.bad` | Umbenannt aus `ui_resources.bin` nach fehlgeschlagenem Flashen |
| `snapNNN.raw` | Rohe Bildschirmaufnahmen (480×320, RGB565), fortlaufend nummeriert |

Die Strategie zum Umbenennen bei Erfolg / bei Fehlschlag ermöglicht es dem Bediener, einen erfolgreich abgeschlossenen Update (`*.ok`) von einer beschädigten Übertragung (`*.bad`) bei der nächsten Kontrolle der Karte zu unterscheiden.

---

## Fehlerbehandlung

| Fehlerbedingung | Erkennungsstelle | Verhalten |
|---|---|---|
| Fehler bei der SPI-Bus-Initialisierung | `sdcard_mount()` — `spi_bus_initialize()` gibt einen Fehler zurück | `ESP_LOGE`, Fehlercode zurückgeben; der Aufrufer zeigt einen roten Status auf dem Bildschirm an |
| Karte nicht vorhanden / Einhängen fehlgeschlagen | `sdcard_mount()` — `esp_vfs_fat_sdspi_mount()` gibt einen Fehler zurück | `ESP_LOGW`, Fehlercode zurückgeben; die Aufrufer schalten alle Datei-I/O am Rückgabewert ab |
| Bereits eingehängt (`card != NULL`) | `sdcard_mount()` — frühere Prüfung | Stille Rückgabe von `ESP_OK` — vollständig idempotent |
| Datei nach erfolgreichem Einhängen nicht gefunden | Aufrufer — `fopen()` gibt `NULL` zurück | `sdcard_unmount()`, danach rote Statusmeldung auf dem Bildschirm |
| Dateigröße ungültig oder überschreitet die Partition | Aufrufer — Bereichsprüfung vor Beginn des Schreibens | `sdcard_unmount()`, danach rote Statusmeldung; das Schreiben beginnt nie |
| Lesefehler während des Flashens | Aufrufer — `fread()` gibt 0 zurück | `ok = false`; OTA abgebrochen; Binärdatei in `*.bad` umbenannt; `esp_restart()` übersprungen |

---

## Beziehung zu anderen Board-Speichermodulen

Alle Boards in diesem Repository nutzen dieselbe Schnittstelle mit den beiden Funktionen `sdcard_mount` / `sdcard_unmount`. Der einzige Unterschied zwischen den Boards liegt in den Hardware-Pin-Zuweisungen, die aus der jeweiligen `hw_config.h` des Boards aufgelöst werden. Funktionell gleichwertige Speichermodule existieren für:

| Board | Dokumentation |
|---|---|
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) |
| esp32s3_hmi43v3 | [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) |

Zum SD-Karten-Subsystem der Produktions-Firmware (im Gegensatz zu diesem Modul aus der Fertigung) siehe den Abschnitt [Speicherung & Konfiguration](Storage_and_Configuration.md) und `main/modules/filesystem/esp3d_sd.h`.
