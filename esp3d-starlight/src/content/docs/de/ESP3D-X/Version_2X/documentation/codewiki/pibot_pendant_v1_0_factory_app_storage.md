---
title: "pibot_pendant_v1_0_factory_app_storage"
---

# pibot\_pendant\_v1\_0\_factory\_app\_storage

SD-Karten-Speichermodul für die Factory-App des PiBot Pendant v1.0. Es stellt die
Zwei-Funktions-Schnittstelle (`sdcard_mount` / `sdcard_unmount`) bereit, über die die Factory-App
Firmware- und Ressourcen-Binärdateien von einer SD-Karte liest und sie über die ESP-IDF-VFS-FAT-
Schicht in Flash-Partitionen streamt.

> **Kontext über Boards hinweg:** Jedes unterstützte Board hat eine eigene `sdcard.c` mit derselben
> `sdcard_mount` / `sdcard_unmount`-API. Das generische Verhalten und die Designbegründung, die für
> alle Boards gelten, sind in [factory\_sdcard.md](factory_sdcard.md) dokumentiert. Dieses Dokument
> behandelt die Details, die speziell für den PiBot Pendant v1.0 gelten: die genaue
> Hardware-Verdrahtung, die Pin-Belegungen, die Zwei-Bus-Topologie und wie sich das Modul in den
> Untermodul-Baum der PiBot-Factory-App einfügt.

---

## Inhaltsverzeichnis

1. [Zweck des Moduls](#1-zweck-des-moduls)
2. [Position in der Factory-App](#2-position-in-der-factory-app)
3. [Architektur und Komponenten](#3-architektur--komponenten)
4. [Öffentliche API](#4-öffentliche-api)
5. [Hardware-Konfiguration](#5-hardware-konfiguration)
6. [Lebenszyklus des SPI-Bus](#6-lebenszyklus-des-spi-bus)
7. [Zustandsautomat für Mount / Unmount](#7-zustandsmaschine-für-mount--unmount)
8. [Datenfluss — SD-Vorgänge in der Factory-App](#8-datenfluss--sd-vorgänge-in-der-factory-app)
9. [Steuerung der Protokollierung](#9-steuerung-des-loggings)
10. [Designentscheidungen und Einschränkungen](#10-designentscheidungen-und-einschränkungen)
11. [Dateiinventar](#11-dateiverzeichnis)

---

## 1. Zweck des Moduls

Die Factory-App für den PiBot Pendant v1.0 ist eine eigenständige, minimale ESP-IDF-Anwendung, die
in einer dedizierten `factory`-Partition abgelegt ist. Ihre Hauptaufgabe besteht darin, das Flashen
der Haupt-Firmware des Handbediengeräts und der UI-Ressourcen-Binärdatei vor Ort zu ermöglichen,
ohne dass ein USB-Kabel oder ein OTA-Server erforderlich ist — der Bediener kopiert eine Binärdatei
auf eine SD-Karte und wählt die entsprechende Update-Aktion im Menü der Factory-App aus.

Dieses Speichermodul umfasst die gesamte Schicht für die SD-Karte:

- Einmaliges Initialisieren des SPI-Bus pro Einschalten.
- Mounten und Unmounten des FAT-Dateisystems bei Bedarf.
- Bereitstellen eines sauberen `mount` / `unmount`-Paars, damit der Rest der Factory-App Dateien
  über Standard-POSIX-Aufrufe öffnen kann, ohne etwas über SPI oder die VFS-Konfiguration wissen zu
  müssen.

Das Modul hält seinen Umfang bewusst klein. Es liest und schreibt **keine** Dateien — diese
Verantwortung liegt bei den Aufrufern in `main.c` (`action_sd_update`, `action_sd_update_res`,
`probe_sd_files`), die Standard-`fopen` / `fread` / `fclose`-Aufrufe gegen den VFS-Mount-Punkt
`/sdcard` verwenden.

---

## 2. Position in der Factory-App

Die Factory-App ist in fünf klar abgegrenzte Untermodule gegliedert. Dieses Speichermodul ist der
einzige Ort, der die SD-Karten-Hardware berührt.

```mermaid
graph TD
    FACTORY["pibot_pendant_v1_0_factory_app"]

    MAIN["pibot_pendant_v1_0_factory_app_main<br/>(main.c - Menü, OTA-Flash-Logik)"]
    DISPLAY["pibot_pendant_v1_0_factory_app_display<br/>(gfx.c + ili9341.c - roher Framebuffer)"]
    INPUT["pibot_pendant_v1_0_factory_app_input<br/>(Tasten, Encoder, Touch, Buzzer)"]
    STORAGE["⬛ pibot_pendant_v1_0_factory_app_storage<br/>(sdcard.c - dieses Modul)"]
    TOOLS["pibot_pendant_v1_0_factory_app_tools<br/>(hostseitige Flash- und Font-Skripte)"]

    FACTORY --> MAIN
    FACTORY --> DISPLAY
    FACTORY --> INPUT
    FACTORY --> STORAGE
    FACTORY --> TOOLS

    MAIN -->|sdcard_mount / sdcard_unmount| STORAGE
    MAIN -->|gfx_*-Zeichenaufrufe| DISPLAY
    MAIN -->|Auslesen von Tasten / Encoder / Touch| INPUT
```

Der Bootloader, der entscheidet, ob die Factory-App oder die Haupt-Firmware gestartet wird, ist in
[pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) dokumentiert.

---

## 3. Architektur & Komponenten

### 3.1 Abhängigkeitsdiagramm der Komponenten

```mermaid
graph LR
    subgraph "Speichermodul der Factory-App"
        sdcard_c["sdcard.c"]
    end

    subgraph "ESP-IDF-Framework"
        VFS["esp_vfs_fat<br/>FAT über VFS"]
        SDSPI["sdspi_host<br/>SPI ↔ SDMMC-Brücke"]
        SPIDRV["spi_common<br/>SPI-Bustreiber"]
        SDMMC["sdmmc_cmd<br/>Karteninfo-Helfer"]
    end

    subgraph "Board-Unterstützung"
        HWCFG["hw_config.h<br/>Pin- und Frequenzkonstanten"]
        FACTLOG["factory_log.h<br/>FACTORY_LOGD-Makro<br/>+ Helfer zum Stummschalten"]
    end

    sdcard_c --> VFS
    sdcard_c --> SDSPI
    sdcard_c --> SPIDRV
    sdcard_c --> SDMMC
    sdcard_c --> HWCFG
    sdcard_c --> FACTLOG
```

### 3.2 Symbole im Modulinneren

| Symbol | Art | Sichtbarkeit | Zweck |
|---|---|---|---|
| `card` | `static sdmmc_card_t *` | dateiintern | Zeigt auf den eingebundenen Karten-Deskriptor; `NULL`, wenn nicht eingebunden |
| `spi_bus_inited` | `static bool` | dateiintern | Schützt die einmalige Initialisierung des SPI-Busses |
| `sdcard_mount()` | Funktion | **public** | Initialisiert den SPI-Bus (einmalig) und bindet das FAT-Volumen ein |
| `sdcard_unmount()` | Funktion | **public** | Bindet das FAT-Volumen aus; hält den SPI-Bus am Laufen |

---

## 4. Öffentliche API

Deklariniert in `boards/pibot_pendant_v1_0/Factory/main/sdcard.h`.

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

**Ablauf der Operationen:**

1. Gibt `ESP_OK` sofort zurück, wenn `card != NULL` — Aufrufer können die Funktion spekulativ aufrufen,
   ohne die Kosten eines erneuten Einhängens in Kauf zu nehmen.
2. Wenn `spi_bus_inited == false`, ruft `spi_bus_initialize(SD_SPI_HOST, …)` mit der Pin-Konfiguration
   aus `hw_config.h` und `max_transfer_sz = 4096` auf. Setzt `spi_bus_inited = true` bei Erfolg.
3. Erzeugt `sdspi_device_config_t` mit `gpio_cs = SD_CS` und `host_id = SD_SPI_HOST`.
4. Erzeugt `sdmmc_host_t` mit `slot = SD_SPI_HOST` und `max_freq_khz = SD_FREQ_KHZ`.
5. Ruft `esp_vfs_fat_sdspi_mount()` mit einer Mount-Konfiguration auf, die:
   - `format_if_mount_failed = false` setzt — das Werks-Tool darf niemals stillschweigend Benutzerdaten löschen
   - offene Dateien auf `max_files = 4` begrenzt
   - `disk_status_check_enable = true` aktiviert, um das Entfernen der Karte zwischen den Operationen zu erkennen
6. Speichert bei Erfolg den Kartenzeiger in `card` und gibt, wenn `FACTORY_LOG_LEVEL` ungleich null ist,
   Karteninformationen über `sdmmc_card_print_info` aus.

**Rückgabewerte:**

| Wert | Bedeutung |
|---|---|
| `ESP_OK` | Karte eingehängt (oder war bereits eingehängt) |
| `ESP_ERR_*` von `spi_bus_initialize` | SPI-Bus-Initialisierung fehlgeschlagen |
| `ESP_ERR_*` von `esp_vfs_fat_sdspi_mount` | Keine Karte eingelegt, defekte Karte oder VFS-Fehler |

Bei jeder Rückgabe ungleich `ESP_OK` zeigen die Aufrufer einen Fehlerstatus an und fahren nicht mit der
Datei-I/O fort.
Das Modul wiederholt den Vorgang nicht intern.

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

Wenn `card != NULL`, wird `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` aufgerufen und
`card = NULL` gesetzt. Der SPI-Bus (`SD_SPI_HOST`) wird beim Unmount **nicht** freigegeben.
Die Begründung siehe [§6](#6-lebenszyklus-des-spi-bus).

---

## 5. Hardware-Konfiguration

Alle Konstanten sind in `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` definiert.

### SPI-Bus der SD-Karte (`SPI3_HOST` / VSPI)

| Konstante | Wert | Rolle |
|---|---|---|
| `SD_SPI_HOST` | `SPI3_HOST` | ESP32-VSPI-Peripherie |
| `SD_MOSI` | `GPIO_NUM_23` | SPI-MOSI |
| `SD_MISO` | `GPIO_NUM_19` | SPI-MISO |
| `SD_CLK` | `GPIO_NUM_18` | SPI-Takt |
| `SD_CS` | `GPIO_NUM_5` | SD-Chip-Select (aktiv niedrig) |
| `SD_FREQ_KHZ` | `20000` | 20 MHz maximaler Takt |
| `SD_MOUNT_POINT` | `"/sdcard"` | VFS-Pfad-Präfix für alle Datei-I/O |

### SPI-Bus des TFT-Displays (`SPI2_HOST` / HSPI) — zur Referenz

| Konstante | Wert |
|---|---|
| `TFT_HOST` | `SPI2_HOST` |
| `TFT_MOSI` | `GPIO_NUM_13` |
| `TFT_CLK` | `GPIO_NUM_14` |
| `TFT_MISO` | `GPIO_NUM_12` |
| `TFT_CS` | `GPIO_NUM_15` |

Der PiBot Pendant v1.0 verbindet die SD-Karte und das TFT mit **verschiedenen ESP32-SPI-Peripherien**
(`SPI3_HOST` vs. `SPI2_HOST`) an **unterschiedlichen GPIO-Pins** — sie sind elektrisch unabhängig.
Dies unterscheidet den PiBot von Boards, bei denen beide Geräte einen einzigen SPI-Host teilen. Warum
`SPI3_HOST` nach dem Unmount weiterhin aufrechterhalten wird, siehe [§6](#6-lebenszyklus-des-spi-bus).

---

## 6. Lebenszyklus des SPI-Bus

```mermaid
sequenceDiagram
    participant APP as Factory-App (main.c)
    participant STORE as sdcard.c
    participant SPI3 as SPI3_HOST - SD (VSPI)
    participant SPI2 as SPI2_HOST - TFT (HSPI)

    Note over SPI2: Wird beim Booten von ili9341_init() initialisiert - vollständig unabhängig

    APP->>STORE: sdcard_mount()
    STORE->>SPI3: spi_bus_initialize() [nur beim ersten Aufruf]
    Note right of SPI3: spi_bus_inited = true
    STORE->>SPI3: esp_vfs_fat_sdspi_mount()
    SPI3-->>STORE: Karten-Handle
    STORE-->>APP: ESP_OK

    APP->>APP: fopen / fread / fclose über VFS

    APP->>STORE: sdcard_unmount()
    STORE->>SPI3: esp_vfs_fat_sdcard_unmount()
    Note right of SPI3: VFS + SDMMC-Hostschicht entfernt<br/>SPI3-Bustreiber bleibt aktiv<br/>spi_bus_inited bleibt true

    APP->>STORE: sdcard_mount() [zweiter Aufruf, z. B. nach probe_sd_files]
    STORE->>SPI3: esp_vfs_fat_sdspi_mount() [überspringt spi_bus_initialize]
    SPI3-->>STORE: Karten-Handle
    STORE-->>APP: ESP_OK
```

**Warum der SPI-Bus nie freigegeben wird:**

Obwohl `SPI3_HOST` und `SPI2_HOST` auf diesem Board separate Peripheriegeräte sind, führt der Aufruf
von `spi_bus_free()` und anschließend `spi_bus_initialize()` bei jedem Mount/Unmount-Zyklus zu
unnötigem Overhead und birgt das Risiko, die interne Verwaltung der DMA-Kanäle von ESP-IDF zu
stören. Wenn `SPI3_HOST` aktiv bleibt, überspringen nachfolgende `sdcard_mount`-Aufrufe die
Bus-Initialisierung und gehen direkt zu `esp_vfs_fat_sdspi_mount`, was schneller ist und jedes
Risiko einer Beschädigung des internen IDF-Zustands vermeidet. Das Flag `spi_bus_inited` stellt
sicher, dass `spi_bus_initialize` pro Einschalten höchstens einmal aufgerufen wird, unabhängig
davon, wie viele Mount/Unmount-Zyklen stattfinden.

Dieselbe Code-Struktur läuft auf Boards, auf denen TFT und SD **tatsächlich** einen einzigen
SPI-Host teilen — auf diesen Boards würde das Freigeben des Busses das Display sofort unbrauchbar
machen. Das Zwei-Bus-Layout des PiBot macht die Einschränkung weniger gravierend, aber das
konservative Design wird aus Gründen der Portabilität und Sicherheit beibehalten.

---

## 7. Zustandsmaschine für Mount / Unmount

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : Einschalten\nspi_bus_inited = false\ncard = NULL

    Uninitialized --> BusReady : sdcard_mount()\nspi_bus_initialize() OK\nspi_bus_inited = true

    Uninitialized --> Uninitialized : sdcard_mount()\nspi_bus_initialize() FEHLGESCHLAGEN\n(Zustand unverändert)

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\ncard != NULL

    BusReady --> BusReady : sdcard_mount()\nMount FEHLGESCHLAGEN (keine Karte / defekte Karte)\ncard bleibt NULL

    Mounted --> Mounted : sdcard_mount() erneut aufgerufen\ncard != NULL → return ESP_OK\n(keine Aktion)

    Mounted --> BusReady : sdcard_unmount()\nesp_vfs_fat_sdcard_unmount()\ncard = NULL\nSPI3-Bus bleibt aktiv

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() OK\n(überspringt spi_bus_initialize)
```

**Wichtige Invariante:** `spi_bus_inited` wird nie auf `false` zurückgesetzt. Sobald der SPI-Bus
aktiv ist, bleibt er für die gesamte Dauer der Factory-App-Sitzung aktiv.

---

## 8. Datenfluss — SD-Vorgänge in der Factory-App

Drei Funktionen in `main.c` verwenden dieses Modul. Alle folgen demselben Muster anfordern →
verwenden → freigeben, wobei `sdcard_mount` und `sdcard_unmount` jede Datei-I/O-Sitzung umschließen.

```mermaid
sequenceDiagram
    participant MENU as main.c-Menü
    participant STORE as sdcard.c
    participant VFS as VFS / FAT (/sdcard)
    participant FLASH as esp_partition / esp_ota

    rect rgb(230, 245, 255)
        Note over MENU,VFS: probe_sd_files() - wird beim Start und nach fehlgeschlagenen Updates aufgerufen
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin")
        VFS-->>MENU: FILE* oder NULL → setzt sd_has_fw
        MENU->>VFS: fopen("/sdcard/ui_resources.bin")
        VFS-->>MENU: FILE* oder NULL → setzt sd_has_res
        MENU->>STORE: sdcard_unmount()
    end

    rect rgb(230, 255, 230)
        Note over MENU,FLASH: action_sd_update() - Menüaktion 'Flash firmware'
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK (Bus bereits aktiv)
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        MENU->>FLASH: esp_ota_begin(update_part, fw_size)
        loop 1-KiB-Chunks bis EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_ota_write(ota_handle, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>FLASH: esp_ota_end() → esp_ota_set_boot_partition()
        MENU->>VFS: esp3dfw.bin → esp3dfw.ok umbenennen  [bei Erfolg]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end

    rect rgb(255, 245, 220)
        Note over MENU,FLASH: action_sd_update_res() - Menüaktion 'UI-Ressourcen flashen'
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        MENU->>FLASH: esp_partition_erase_range(ui_resources, 0, size)
        loop 1-KiB-Chunks bis EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_partition_write(ui_resources, offset, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>VFS: ui_resources.bin → ui_resources.ok umbenennen  [bei Erfolg]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end
```

### Konventionen für Dateien auf der SD-Karte

Die Dateien müssen im Wurzelverzeichnis des FAT-Dateisystems der SD-Karte abgelegt werden:

| Dateiname | Zweck | Nach Erfolg umbenannt | Nach Fehlschlag umbenannt |
|---|---|---|---|
| `esp3dfw.bin` | Haupt-Firmware des Handbediengeräts (OTA-Binary) | `esp3dfw.ok` | `esp3dfw.bad` |
| `ui_resources.bin` | Abbild der Ressourcen-Partition für UI-Symbole / Schriften | `ui_resources.ok` | `ui_resources.bad` |

Das Umbenennen der Quelldatei nach jedem Vorgang verhindert ein versehentliches erneutes Flashen
beim nächsten Booten und lässt gleichzeitig ein Diagnose-Artefakt auf der Karte zurück. Die
Dateiendung `.ok` / `.bad` erlaubt es einem Bediener, einen zuvor erfolgreichen Durchlauf von
einem fehlgeschlagenen zu unterscheiden, ohne einen UART-Monitor zu benötigen.

> Das Binärformat von `ui_resources.bin` und die Vorgehensweise bei der Erstellung sind in der
> Anleitung [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) beschrieben.

---

## 9. Steuerung des Loggings

### Makro `FACTORY_LOGD`

`sdcard.c` gibt Trace-Meldungen über `FACTORY_LOGD(TAG, ...)` mit dem Tag `"SDCARD"` aus. Das
Makro wird zu `ESP_LOGI` erweitert, wenn `FACTORY_LOG_LEVEL` ungleich null ist, und zu einem
No-op ohne Overhead in Produktions-Builds:

```c
/* factory_log.h */
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)   /* compiled out */
#endif
```

`FACTORY_LOG_LEVEL` wird zur Compile-Zeit durch `ENABLE_FACTORY_DEBUG_LOG` in
`Factory/CMakeLists.txt` gesetzt. Harte Fehler (`ESP_LOGE`) und Warnungen (`ESP_LOGW`) in `sdcard.c`
sind **nicht** durch dieses Makro abgeschaltet — sie bleiben in allen Builds aktiv. Die
Karteninformationsausgabe (`sdmmc_card_print_info`) ist zusätzlich durch `#if FACTORY_LOG_LEVEL`
geschützt.

### `factory_log_silence_sd_stack()`

Der SD/FAT-Treiber-Stack von ESP-IDF ist auf der Ebene `INFO` redselig. In Debug-Builds
(`FACTORY_LOG_LEVEL = 1`) wird die Log-Obergrenze in der sdkconfig für alle Tags auf `INFO`
angehoben, wodurch SD-Subsystem-Ausgaben erscheinen, obwohl sie für das Debuggen der eigenen Logik
der Factory-App keinen Mehrwert bieten. `factory_log_silence_sd_stack()` wendet zur Laufzeit
dynamische Level-Overrides an, um acht bestimmte interne Treiber-Tags zu unterdrücken:

| Stummgeschalteter Tag | Ebene |
|---|---|
| `sdmmc` | SDMMC-Protokollebene |
| `vfs_fat_sdmmc` | VFS-FAT ↔ SDMMC-Brücke |
| `sdmmc_periph` | Initialisierung der SPI-Peripherie |
| `sdmmc_req` | SDMMC-Anforderungshandler |
| `sdmmc_common` | Gemeinsame SDMMC-Helfer |
| `fatfs` | FatFs-Bibliothek |
| `sdspi` | SPI ↔ SDMMC-Host-Treiber |
| `sd_diskio` | Disk-I/O-Ebene |

Diese Funktion wird aus `main.c` aufgerufen, bevor `sdcard_mount()` zum ersten Mal ausgeführt wird.
Sie hat keine Auswirkung auf den Tag `"SDCARD"`, den `sdcard.c` selbst verwendet.

> IDF-interne Logs, die vor `app_main()` ausgegeben werden (SPI-Flash-Initialisierung,
> Partitionstabelle, Start-Banner), können nicht zur Laufzeit abgeschaltet werden. Sie werden
> separat durch `sdkconfig.prod_log` stummgeschaltet, angewendet von `cmake/targets.cmake`, wenn
> `ENABLE_FACTORY_DEBUG_LOG` auf OFF steht.

---

## 10. Designentscheidungen und Einschränkungen

| Entscheidung | Begründung |
|---|---|
| `format_if_mount_failed = false` | Ein Factory-Tool darf niemals stillschweigend Benutzerdaten löschen. Ein Mount-Fehler wird als sichtbarer Anzeigefehler ausgegeben; die SD-Karte wird nie neu formatiert. |
| `max_files = 4` | Die Factory-App öffnet höchstens zwei Dateien gleichzeitig. Ein kleines Limit verkleinert die interne Datei-Deskriptor-Tabelle der FAT-Ebene und spart RAM auf einem speicherbegrenzten Gerät. |
| `disk_status_check_enable = true` | Erkennt das Entfernen der Karte zwischen einem Aufruf von `probe_sd_files` und einem anschließenden Aufruf von `action_sd_update`, sodass der Mount korrekt fehlschlägt, anstatt mit einem veralteten Zustand zu arbeiten. |
| `max_transfer_sz = 4096` | Entspricht dem 1-KiB-Lesepuffer in der Flash-Schleife und lässt der DMA-Engine Spielraum. `SPI_DMA_CH_AUTO` wählt den Kanal automatisch aus. |
| `SD_FREQ_KHZ = 20000` (20 MHz) | Konservative Taktung, deutlich innerhalb des zuverlässigen Bereichs für übliche SD-Karten. Höhere Geschwindigkeiten werden für ein einmaliges Flashen der Firmware nicht benötigt. |
| SPI-Bus wird nie freigegeben | Vermeidet den Overhead durch `spi_bus_free` / `spi_bus_initialize` bei jedem Mount/Unmount-Zyklus und schließt jedes Risiko einer Störung des internen IDF-DMA-Zustands aus. Das Muster ist auch auf Boards sicher, die einen SPI-Host zwischen TFT und SD teilen. Siehe [§6](#6-lebenszyklus-des-spi-bus). |
| Wiedereintrittssicherer Mount-Schutz (`card != NULL`) | Aufrufer können `sdcard_mount` aufrufen, ohne zu verfolgen, ob die Karte bereits gemountet ist — nützlich, wenn `probe_sd_files` und `action_sd_update*` direkt hintereinander ausgeführt werden. |
| Einmaliger SPI-Init-Schutz (`spi_bus_inited`) | `spi_bus_initialize` ist nicht idempotent: ein zweiter Aufruf auf demselben Host gibt einen Fehler zurück. Das boolesche Flag stellt sicher, dass es pro Einschalten genau einmal aufgerufen wird. |

---

## 11. Dateiverzeichnis

| Datei | Rolle |
|---|---|
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` | Modulimplementierung — `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` | Öffentlicher Header — deklariert `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` | Boardseitige Pin- und Frequenzkonstanten (Gruppe `SD_*`, Gruppe `TFT_*`) |
| `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` | `FACTORY_LOGD`-Makro + `factory_log_silence_sd_stack()` |

### Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [factory\_sdcard.md](factory_sdcard.md) | Boardübergreifende Referenz für dasselbe Muster `sdcard_mount` / `sdcard_unmount` — behandelt alle unterstützten Boards, die allgemeine Design-Begründung und den Symbolvertrag von `hw_config.h` |
| [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md) | Einziger Aufrufer von `sdcard_mount` / `sdcard_unmount`; implementiert `probe_sd_files`, `action_sd_update`, `action_sd_update_res` |
| [pibot\_pendant\_v1\_0\_factory\_app\_display.md](pibot_pendant_v1_0_factory_app_display.md) | ILI9341-Anzeigetreiber, der `SPI2_HOST` besitzt; Kontext für die in §5 und §6 beschriebene Zwei-Bus-Topologie |
| [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Benutzerdefinierter Bootloader, der die Factory-App beim Tastendruck startet; dokumentiert die Sequenz zum Sichern und Wiederherstellen von otadata |
| [pibot\_pendant\_v1\_0\_factory\_app\_tools.md](pibot_pendant_v1_0_factory_app_tools.md) | Hostseitige Python-Tools (`flash_all.py`, `flash_factory.py`) für das initiale Produktions-Flashen ohne SD-Karte |
