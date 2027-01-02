---
title: "ESP32S3-BZM-TFT35-GT911 Factory App"
---

# ESP32S3-BZM-TFT35-GT911 Factory App

## Übersicht

Das `esp32s3_bzm_tft35_gt911_factory_app` ist die **Anwendung der Wiederherstellungs- (Factory-) Partition** für das Board ESP32-S3 BZM TFT35 GT911 — ein 3,5-Zoll-, 320×480-SPI-Anzeigepanel mit kapazitivem GT911-Touch-Controller.

Die Factory-App belegt eine eigene `factory`-Flash-Partition und läuft als **in sich geschlossene Wiederherstellungsumgebung**, unabhängig von der Haupt-Firmware des Handbediengeräts. Ihre Aufgaben sind:

- **Firmware-Wiederherstellung**: Eine neue Haupt-Firmware-Binärdatei (`esp3dfw.bin`) von der SD-Karte auf `app0` oder `app1` flashen.
- **Ressourcen-Wiederherstellung**: Eine neue Binärdatei mit UI-Ressourcen (`ui_resources.bin`) von der SD-Karte auf die Partition `ui_resources` flashen.
- **Umschalten der Boot-Partition**: Den Boot-Vorgang manuell auf `app0` oder `app1` umleiten.
- **Erhaltung des OTA-Zustands**: Den OTA-Boot-Pointer des ESP32 (`otadata`) aus einem Backup wiederherstellen, das von der Haupt-Firmware vor dem Wechsel in die Factory-App geschrieben wurde, damit ein Ausschalten während der Wiederherstellung zur richtigen Partition zurückkehrt.

### Boardspezifische Merkmale

| Funktion | Detail |
|---|---|
| Anzeige | 3,5" 320×480 SPI (ST7796-Controller), Hochformat |
| Touch | GT911 kapazitiv, I2C — **einziges Eingabegerät** |
| Physische Tasten | Keine — alle `GPIO_NUM_NC` |
| Drehgeber | Nicht bestückt — `GPIO_NUM_NC` |
| Summer | Nicht bestückt — `GPIO_NUM_NC` |
| SD-Karte | SPI-Schnittstelle (eigener Bus, getrennt von der Anzeige) |
| Schrift | 11×21 Bitmap (skaliert für 320×480) |
| Benutzerdefinierter Bootloader | **Nicht verwendet** — die Wiederherstellung wird softwareseitig ausgelöst (`[ESP444]FACTORY`) |

Da keine physischen Tasten, Drehgeber oder Summer bestückt sind, erfolgt die Benutzerinteraktion **ausschließlich per Touch** über drei virtuelle Tasten, die am unteren Rand des Bildschirms gezeichnet werden. Alle Guards der Hardware-Abstraktion (`GPIO_IS_VALID_GPIO`) stellen sicher, dass der Code korrekt kompiliert und läuft, auch wenn diese optionalen GPIOs fehlen.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Flash["Flash-Partitionen"]
        FACTORY["factory (diese App)"]
        APP0["app0 (Hauptfirmware)"]
        APP1["app1 (Hauptfirmware)"]
        UIRES["ui_resources"]
        OTADATA["otadata"]
        BACKUP["Backup-Sektor 0xB000"]
    end

    subgraph FactoryApp["esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["app_main\n(main.c)"]
        RESTORE["restore_otadata_from_backup"]
        MENU["Wiederherstellungsmenü\n(draw_menu / menu_move / dispatch_button)"]
        FLASH_FW["action_sd_update\n(OTA-Flashen der Firmware)"]
        FLASH_RES["action_sd_update_res\n(Ressourcen für Raw-Write)"]
        BOOT["action_boot_partition\n(esp_ota_set_boot_partition)"]

        subgraph Display["Anzeige-Subsystem"]
            GFX["gfx.c - GFX-Ebene"]
            ST7796["st7796.c - SPI-Treiber"]
            SNAP["Snapshot-Engine"]
        end

        subgraph InputSS["Eingabe-Subsystem"]
            TOUCH["touch.c (GT911 I2C)"]
            BTN["buttons.c (alle NC)"]
            ENC["encoder.c (NC)"]
            BUZ["buzzer.c (NC)"]
        end

        SD["sdcard.c (SPI)"]
    end

    MAIN --> RESTORE
    RESTORE --> BACKUP
    RESTORE --> OTADATA
    MAIN --> Display
    MAIN --> InputSS
    MAIN --> SD
    MAIN --> MENU
    MENU --> FLASH_FW
    MENU --> FLASH_RES
    MENU --> BOOT
    FLASH_FW --> SD
    FLASH_FW --> APP0
    FLASH_RES --> SD
    FLASH_RES --> UIRES
    BOOT --> APP0
    BOOT --> APP1
    GFX --> ST7796
    GFX --> SNAP
```

### Startsequenz

```mermaid
sequenceDiagram
    participant BL as Bootloader
    participant FA as app_main ab Werk
    participant OTAB as otadata-Backup-Sektor
    participant DISP as ST7796-Display
    participant IN as Touch (GT911)
    participant SD as SD-Karte

    BL->>FA: Werkpartition starten
    FA->>OTAB: restore_otadata_from_backup()
    Note over FA,OTAB: Stellt den OTA-Zeiger der Haupt-Firmware wieder her,<br/>damit nach dem Ausschalten die richtige Partition geladen wird

    FA->>DISP: st7796_init() + Hintergrundbeleuchtung EIN
    FA->>FA: gfx_init() / buttons_init() / encoder_init()
    FA->>IN: touch_init() - GT911 über I2C
    FA->>SD: probe_sd_files() - esp3dfw.bin / ui_resources.bin erkennen
    FA->>FA: Menüpunkte erstellen (app0 / app1 / SD→app0 / SD→res)
    FA->>DISP: draw_menu()

    loop Haupt-Ereignisschleife
        FA->>IN: touch_read()
        FA->>FA: touch_hint_hit_test() → BTN_1/2/3
        FA->>FA: encoder_read() - No-op auf diesem Board
        FA->>FA: button_wait_press() - No-op auf diesem Board
        FA->>FA: dispatch_button() → execute_selected_action()
    end
```

---

## Dateistruktur

```
boards/esp32s3_bzm_tft35_gt911/Factory/
├── main/
│   ├── main.c            ← Recovery menu, OTA flash, boot switching, snapshot
│   ├── factory_log.h     ← Compile-time log gate (FACTORY_LOGD macro)
│   ├── gfx.c / gfx.h     ← Software graphics layer + snapshot capture
│   ├── st7796.c / st7796.h ← Standalone SPI ST7796 display driver
│   ├── buttons.c / .h    ← GPIO button driver (all NC on this board)
│   ├── encoder.c / .h    ← PCNT rotary encoder driver (NC on this board)
│   ├── touch.c / touch.h ← GT911 capacitive touch — primary input
│   ├── buzzer.c / .h     ← Bit-bang buzzer (NC on this board)
│   └── sdcard.c / .h     ← SPI SD card mount / unmount
└── tools/
    ├── flash_all.py           ← Full-board flash helper (esptool wrapper)
    ├── flash_factory.py       ← Factory-partition-only flash helper
    ├── generate_font/
    │   └── generate_font.py   ← Bitmap font C-source generator (Pillow)
    └── raw2png/
        └── snap2png.py        ← Raw RGB565 snapshot → PNG converter
```

---

## Beschreibungen der Sub-Module

### Hauptanwendungslogik
*→ [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md)*

Der Kern der Factory-App. Enthält:

- **`app_main`** — Einstiegspunkt: stellt den OTA-Zustand wieder her, initialisiert alle Peripheriegeräte, baut das Menü auf und führt die Hauptschleife für Ereignisse aus.
- **OTA-Zustandsverwaltung** — `restore_otadata_from_backup()` liest das otadata-Backup aus einem reservierten Flash-Sektor (geschrieben von `esp444.cpp` der Haupt-Firmware vor dem Wechsel zur Factory) und schreibt es zurück. Dadurch wird sichergestellt, dass die richtige App-Partition wiederhergestellt wird, selbst wenn der Benutzer das Gerät während der Wiederherstellung ausschaltet.
- **Wiederherstellungsmenü** — `menu_item_t`-Liste mit Auswahl über eine Highlight-Box, `menu_move()`, `menu_select()`, gerendert von `draw_menu()` und der Familie seiner `draw_*`-Helfer (Kopfzeile, Fußzeile, SD-Anzeigen, Tastenhinweise, Fortschrittsbalken, Ergebnis).
- **Virtuelle Tastenleiste** — Da keine physischen Tasten vorhanden sind, werden drei Touch-Ziele (▲ ▼ ✓) am unteren Rand des Bildschirms gezeichnet. `touch_hint_hit_test()` ordnet eine Tap-Koordinate `BTN_1`/`BTN_2`/`BTN_3` zu. `dispatch_button()` übersetzt das in Menünavigation oder Ausführung einer Aktion.
- **SD-Firmware-Flashen** (`action_sd_update`) — chunkweises Schreiben über die OTA-API mit Fortschrittsbalken und automatischer Umbenennung zu `.ok` / `.bad` bei Abschluss.
- **SD-Ressourcen-Flashen** (`action_sd_update_res`) — rohes `esp_partition_write` in die `ui_resources`-Partition mit Fortschrittsverfolgung und Protokollierung der Build-Header-Variante.
- **Snapshot-Subsystem** (bedingte Aktivierung über `ENABLE_SNAPSHOT`) — GPIO0 / BOOT-Taste löst eine Vollbild-Aufnahme in eine `.raw`-Datei auf der SD-Karte aus; `snapshot_check()` wird in der gesamten Ereignisschleife und während der Flash-Vorgänge aufgerufen.
- **`factory_log.h`** — stellt `FACTORY_LOGD` (zur Compile-Zeit stummgeschaltet, wenn `ENABLE_FACTORY_DEBUG_LOG` deaktiviert ist) und `factory_log_silence_sd_stack()` (schaltet die SD-/FAT-Treiber-Tags zur Laufzeit stumm, um Log-Rauschen in Debug-Builds zu vermeiden) bereit.

---

### Anzeigesubsystem
*→ [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md)*

Zweischichtiger Display-Stack unter den Grafikaufrufen der Factory-App, ohne LVGL- oder BSP-Abhängigkeit:

**`st7796.c`** — eigenständiger SPI-Displaytreiber für den ST7796-Controller, direkt über den `spi_master`-Treiber von ESP-IDF neu implementiert (gleicher Ansatz wie `ili9341.c` in `pibot_pendant_v1_0`). Er behandelt den Hardware-Reset, die Init-Kommandosequenz (Sleep-Out, MADCTL-Rotation, Pixelformat, Gamma-Tabellen) und die chunkweise Pixelübertragung.

**`gfx.c`** — leichte 2D-Grafikbibliothek ohne Framebuffer auf Basis von `st7796_flush`:

| Funktion | Zweck |
|---|---|
| `gfx_init()` | Platzhalter-Initialisierung |
| `gfx_clear(color)` | füllt den gesamten Bildschirm zeilenweise mit einem statischen Zeilenpuffer |
| `gfx_draw_char(x,y,c,fg,bg)` | rendert ein Zeichen aus der eingebetteten Bitmap `font11x21` |
| `gfx_draw_string(x,y,str,fg,bg)` | rendert einen nullterminierten String über `gfx_draw_char` |
| `gfx_hline / gfx_vline` | horizontale / vertikale Linien |
| `gfx_rect / gfx_fill_rect` | Umriss / gefülltes Rechteck |
| `gfx_flush(x0,y0,x1,y1,data,n)` | intern — sendet Pixel an `st7796_flush` und optional an die Snapshot-Datei |

**Snapshot-Engine** (bedingte Aktivierung über `ENABLE_SNAPSHOT`): Wenn `gfx_snapshot_begin(filepath)` aufgerufen wird, schreibt jedes folgende `gfx_flush` seine Pixel gleichzeitig mit dem richtigen Byte-Offset in die geöffnete `.raw`-Datei. Ein vollständiges Neuzeichnen des Bildschirms füllt die Datei komplett; `gfx_snapshot_end()` schließt sie. Format: 8-Byte-Header (Breite + Höhe als `uint32_t LE`) gefolgt von rohen RGB565-Pixeln, native Endianness (der Byte-Swap vom SPI-Big-Endian wird rückgängig gemacht).

---

### Eingabesubsystem
*→ [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)*

Vier Hardware-Eingabetreiber, alle mit `GPIO_IS_VALID_GPIO`-Prüfungen, sodass sie zu No-Ops werden, wenn die Pins `GPIO_NUM_NC` sind:

| Treiber | Chip / Verfahren | Status auf diesem Board |
|---|---|---|
| `buttons.c` | GPIO active-low, 50 ms Entprellung | alle NC — No-op |
| `encoder.c` | ESP-IDF PCNT, Quadratur, 4 Impulse pro Rastung | NC — No-op |
| `touch.c` | GT911 I2C über die gemeinsame Komponente `touch_gt911` | **aktiv — primäre Eingabe** |
| `buzzer.c` | Bit-Bang-Rechtecksignal mit 2700 Hz, 40 ms | NC — No-op |

Anders als der Touch-Treiber des Boards 8048s070c skaliert der `touch_read()` dieses Boards die Koordinaten **nicht** neu — der GT911 erkennt seine native Panelauflösung automatisch und meldet kalibrierte Pixelkoordinaten direkt (konfiguriert über `x_max = 0` / `y_max = 0` in `touch_gt911_config_t`). Orientierungs-Transformationen (swap_xy, invert_x/y) werden über Flags in `hw_config.h` konfiguriert, die an den Treiber übergeben werden.

---

### Speichersubsystem
*→ [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md)*

Ein minimaler SPI-SD-Karten-Treiber mit `esp_vfs_fat_sdspi_mount` für den Zugriff auf das FAT-Dateisystem. Stellt `sdcard_mount()` und `sdcard_unmount()` bereit. Der SPI-Bus wird einmal beim ersten Mount initialisiert und bei den folgenden Mount-/Unmount-Zyklen wiederverwendet, um Störungen mit dem TFT-Display (das einen separaten SPI-Host verwendet) zu vermeiden. Mount-Punkt: `/sdcard`.

---

### Entwicklerwerkzeuge
*→ [esp32s3_bzm_tft35_gt911_factory_app_tools.md](esp32s3_bzm_tft35_gt911_factory_app_tools.md)*

Vier Python-Hilfsskripte für Bereitstellung und Entwicklung:

| Skript | Zweck |
|---|---|
| `flash_all.py` | `esptool`-Wrapper — flashen von Bootloader + Partitionen + Factory ± Firmware; Modi: `--recovery`, `--full`, `--fw` |
| `flash_factory.py` | flasht nur die Factory-Partition; erkennt den Offset automatisch aus der CSV-Partitionstabelle |
| `generate_font/generate_font.py` | rendert eine TTF-Schriftart in ein Bitmap-Paar `font_WxH.c/.h` zur Einbindung in die Factory-App (verwendet Pillow) |
| `raw2png/snap2png.py` | wandelt `.raw`-RGB565-Snapshot-Dateien in PNG-Bilder um (verwendet Pillow) |

---

## Wichtige Datenflüsse

### SD-Firmware-Flashen

```mermaid
flowchart TD
    A([Benutzer tippt auf das Häkchen auf SD für app0]) --> B[sdcard_mount]
    B --> C{esp3dfw.bin vorhanden?}
    C -- Nein --> D[show_status: Keine esp3dfw.bin auf SD]
    C -- Ja --> E[esp_ota_begin auf der Zielpartition]
    E --> F[draw_flashing_screen]
    F --> G[Chunkweises fread in die esp_ota_write-Schleife\nmit draw_progress-Updates]
    G --> H{Schreiben OK?}
    H -- Nein --> I[esp_ota_abort\nrename .bin zu .bad\ndraw_result FEHLGESCHLAGEN\nvTaskDelay 3s für draw_menu]
    H -- Ja --> J[esp_ota_end\nesp_ota_set_boot_partition]
    J --> K[rename .bin to .ok\nsdcard_unmount]
    K --> L[draw_result Success\nvTaskDelay 2s\nesp_restart]
```

### Wiederherstellung des OTA-Backups

```mermaid
flowchart TD
    A([app_main startet]) --> B[esp_flash_read bei OTADATA_BACKUP_OFFSET + 0x40]
    B --> C{magic == 0xAA55AA55?}
    C -- Nein --> D[Wiederherstellung übersprungen - kein Backup vorhanden]
    C -- Ja --> E[Zwei 32 Byte große OTA-Einträge aus dem Backup-Sektor lesen]
    E --> F{Sind beide Einträge vollständig 0xFF?}
    F -- Ja --> G[Schreiben übersprungen - weiter zum Löschen des Backups]
    F -- Nein --> H[esp_flash_erase_region: zwei otadata-Sektoren]
    H --> I[esp_flash_write schreibt gültige Einträge zurück in otadata]
    I --> G
    G --> J[esp_flash_erase_region backup sector\nprevent double-restore on next boot]
```

## Wichtige Konstanten und Adressen

| Konstante | Wert | Zweck |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Start der OTA-Datenpartition von ESP32 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Reservierter Backup-Sektor (unterhalb der Partitionstabelle) |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel zur Erkennung eines gültigen Backups |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Quelle der Firmware-Binärdatei auf der SD-Karte |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Quelle der Ressourcen-Binärdatei auf der SD-Karte |
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Hintergrundfarbe des Auswahlrahmens |
| `BTN_HINT_CX1/2/3` | `W/2−100`, `W/2`, `W/2+100` | X-Mitten der virtuellen Tasten |
| `BTN_CIRCLE_R` | `27` | Kreisradius der virtuellen Taste (px) |
| `FONT_WIDTH / FONT_HEIGHT` | `11 / 21` | Zellgröße der eingebetteten Bitmap-Schriftart |
| `PULSES_PER_DETENT` | `4` | Quadraturenten des Encoders pro Rastenklick |
| `BEEP_FREQ_HZ` | `2700` | Frequenz der Rechteckwelle des Buzzer |
| `BEEP_DURATION_MS` | `40` | Dauer des Buzzer-Tons |

> **⚠ Konfigurationsanforderung**: Die `sdkconfig` der Factory-Version muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen, weil `esp_flash_erase_region` Adressen unterhalb der ersten deklarierten Partition anspricht (der otadata-Backup-Sektor bei `0xB000`). Das ist absichtlich so — die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug.

> **⚠ Hinweis zum Portieren**: `OTADATA_BACKUP_OFFSET` (0xB000) und die genauen OTA-Eintrags-Offsets müssen **exakt** mit `esp444.cpp` in der Haupt-Firmware übereinstimmen. Beim Portieren auf ein Board mit einer anderen Bootloader-Größe oder einem anderen Offset der Partitionstabelle beide Dateien gemeinsam neu berechnen und aktualisieren.

---

## Beziehung zu anderen Modulen

- **[esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md)** — Das BSP wird nur von der **Haupt-Firmware** verwendet. Die Factory-App steuert das Display direkt über ihren eigenen eigenständigen `st7796.c`-Treiber ohne LVGL und ohne die BSP-Abstraktionsschicht, verwendet aber die gemeinsamen Hardware-Treiberkomponenten `touch_gt911` und `bus_i2c` wieder.
- **[Hardware_Peripheral_Drivers / touch_drivers](touch_drivers.md)** — Die Factory-App verwendet die gemeinsamen Treiber `touch_gt911` und `bus_i2c` aus der Hardware-Treiberbibliothek wieder und vermeidet damit eine neuerliche Implementierung des GT911-I2C-Protokolls. Anders als beim Display, das eigenständig neu implementiert wird.
- **[esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)** — Die boardbezogenen `build_scripts/` (`build_one.py`, `common.py`, `variants.py`) steuern die Kompilierung der Factory-Binärdatei über die Firmware-Varianten hinweg.
- **Verwandte Factory-Apps** — Architektonisch identisch mit [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) und [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md). Wichtige Unterschiede zu pibot_pendant_v1_0: ST7796-SPI-Display (gegenüber ILI9341 SPI), GT911 kapazitive Touch über I2C (gegenüber XPT2046 SPI, resistiv), keine physischen Tasten, kein eigener Bootloader, größeres 320×480-Panel mit 11×21-Schriftart. Wichtige Unterschiede zum 8048s070c: SPI-Display (gegenüber RGB-parallel EK9716), 320×480 im Hochformat (gegenüber 800×480), keine Koordinatenskalierung für GT911 nötig.


## Verwandte Dokumente (Detailanalyse)

- [esp32s3_bzm_tft35_gt911_factory_app_flash_tools](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md)
- [esp32s3_bzm_tft35_gt911_factory_app_recovery](esp32s3_bzm_tft35_gt911_factory_app_recovery.md)


## Design-Dokumente (Repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
