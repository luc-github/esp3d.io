---
title: "esp32s3_8048s070c Factory App"
---

# esp32s3_8048s070c Factory App

## Einführung

`esp32s3_8048s070c_factory_app` ist die Anwendung für die Recovery-Partition des Boards **ESP32-S3 8048S070C** — ein 800×480 RGB-Panel-Display für ein Handbediengerät mit kapazitivem Touch (GT911). Es läuft von einer dedizierten `factory`-Flash-Partition und stellt ein per Touch navigierbares Recovery-Menü bereit für:

- Auswählen, in welche OTA-Partition (`app0` / `app1`) gebootet werden soll
- Flashen aktualisierter Firmware (`esp3dfw.bin`) von der SD-Karte auf `app0` oder `app1`
- Flashen aktualisierter UI-Ressourcen (`ui_resources.bin`) von der SD-Karte auf die Partition `ui_resources`
- Wiederherstellen der OTA-Boot-Auswahl-Metadaten (otadata), die die Haupt-Firmware vor dem Wechsel in den Recovery-Modus gesichert hat

Dieses Modul folgt derselben Quellcode-Architektur wie alle anderen Factory-Apps in diesem Repository (z. B. [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md), [`factory_app`](factory_app.md)), hat aber mehrere board-spezifische Anpassungen:

- **Navigation nur per Touch**: Alle Pins für physische Tasten, Encoder und Summer sind `GPIO_NUM_NC` — ihre Treiber sind eingebunden und null-sicher, führen zur Laufzeit aber zu keiner Aktion.
- **EK9716 RGB-Paralleldisplay-Treiber** (nicht SPI wie `st7796` oder `ili9341`, die auf anderen Boards verwendet werden).
- **GT911 kapazitiver Touchscreen über I2C** (nicht der resistive XPT2046, der auf einigen anderen Boards verwendet wird).
- **Kein Hook für einen benutzerdefinierten Bootloader**: `ENABLE_CUSTOM_BOOT_LOADER` ist OFF. Der Recovery-Modus wird ausschließlich über den Befehl `[ESP444]FACTORY` in der Haupt-Firmware ausgelöst, der das OTA-Backup schreibt und die Boot-Partition programmatisch wechselt, bevor neu gestartet wird.

---

## Architekturübersicht

```mermaid
graph TD
    MAIN["app_main()"]
    RESTORE["restore_otadata_from_backup()"]
    DISP["EK9716-Display-Initialisierung\nek9716_init() + ek9716_backlight()"]
    GFX["gfx.c\nSoftware-Grafikbibliothek"]
    MENU["Wiederherstellungsmenü\nZeichnen & Event-Schleife"]
    INPUT["Eingabeschicht"]
    TOUCH["touch.c\nGT911 / I2C (aktiv)"]
    BTN["buttons.c\nGPIO_NUM_NC-Absicherungen - keine Aktion"]
    ENC["encoder.c\nGPIO_NUM_NC-Absicherungen - keine Aktion"]
    BUZZ["buzzer.c\nGPIO_NUM_NC-Absicherung - keine Aktion"]
    SDCARD["sdcard.c\nSPI-SD-Mount / Unmount"]
    ACTIONS["Menüaktionen"]
    BOOT["action_boot_partition()\nesp_ota_set_boot_partition()"]
    FW["action_sd_update()\nOTA-Flashen von der SD-Karte"]
    RES["action_sd_update_res()\nPartition aus SD schreiben"]
    OTA["ESP-OTA-API\nesp_ota_begin / write / end"]
    PART["esp_partition-API\nerase_range / write"]

    MAIN --> RESTORE
    MAIN --> DISP
    DISP --> GFX
    GFX --> MENU
    MAIN --> INPUT
    INPUT --> TOUCH
    INPUT --> BTN
    INPUT --> ENC
    MENU --> ACTIONS
    ACTIONS --> BOOT
    ACTIONS --> FW
    ACTIONS --> RES
    FW --> SDCARD
    RES --> SDCARD
    FW --> OTA
    RES --> PART
    TOUCH -.->|"virtueller Button\nTrefferprüfung"| MENU
    BTN -.->|"keine Funktion - NC-Pins"| MENU
    ENC -.->|"keine Funktion - NC-Pins"| MENU
    BUZZ -.->|"Piepton bei Touchdruck\n(keine Funktion - NC-Pin)"| MENU
```

---

## Modulstruktur

```
boards/esp32s3_8048s070c/Factory/
├── main/
│   ├── main.c              — Recovery menu, OTA logic, input dispatch, main loop
│   ├── gfx.c / gfx.h       — Lightweight software graphics primitives
│   ├── touch.c / touch.h   — GT911 capacitive touch polling driver
│   ├── buttons.c / buttons.h  — GPIO button driver (null-safe for NC pins)
│   ├── buzzer.c / buzzer.h    — Bit-bang buzzer driver (null-safe for NC pin)
│   ├── encoder.c / encoder.h  — PCNT rotary encoder driver (null-safe for NC pins)
│   ├── sdcard.c / sdcard.h    — SPI SD card mount / unmount (FAT over VFS)
│   └── factory_log.h       — Compile-time-gated debug logging macros
└── tools/
    ├── flash_all.py        — Complete board flash (bootloader + partitions + factory ± firmware)
    └── flash_factory.py    — Flash factory partition only
```

---

## Komponenten-Details

### `main.c` — Einstiegspunkt der Recovery-Anwendung

`app_main()` ist der Einstiegspunkt der FreeRTOS-Anwendung. Seine Startsequenz initialisiert die Hardware und das Recovery-Menü und führt danach die Hauptschleife für Eingaben und Dispatching aus.

#### Startsequenz

```mermaid
sequenceDiagram
    participant PM as Einschalten / Neustart
    participant FA as app_main()
    participant OTA as OTA-Wiederherstellung
    participant HW as Hardware-Initialisierung
    participant UI as Menüschleife

    PM->>FA: FreeRTOS plant app_main ein
    FA->>OTA: restore_otadata_from_backup()
    Note over OTA: Liest den Magic-Wert bei 0xB000+0x40<br/>Stellt otadata-Einträge wieder her, wenn gültig<br/>Löscht den Sicherungssektor, wenn fertig
    FA->>HW: ek9716_init() + ek9716_backlight(true)
    FA->>HW: gfx_init()
    FA->>HW: buttons_init()  [vorzeitiger Abbruch, alle NC]
    FA->>HW: encoder_init()  [vorzeitiger Abbruch, alle NC]
    FA->>HW: touch_init()    [GT911 über I2C - aktiv]
    FA->>HW: buzzer_init()   [vorzeitiger Abbruch, NC]
    FA->>UI: SD-Partitionen prüfen + probe_sd_files()
    FA->>UI: draw_menu()
    loop Hauptschleife der Ereignisse
        UI->>UI: snapshot_check() [wenn ENABLE_SNAPSHOT]
        UI->>UI: encoder_read()   [gibt 0 - NC zurück]
        UI->>UI: button_wait_press(100ms) [BTN_NONE - NC]
        UI->>UI: touch_read()
        UI->>UI: touch_hint_hit_test(x, y)
        UI->>UI: dispatch_button(vbtn)
    end
```

#### Menüsystem

Das Recovery-Menü wird beim Start dynamisch aufgebaut, indem die verfügbaren Flash-Partitionen und die Inhalte der SD-Karte untersucht werden:

| Menüpunkt | Aktion | Anzeigebedingung |
|-----------|--------|----------------|
| `Boot app0` | `esp_ota_set_boot_partition` + Neustart | Immer |
| `Boot app1` | `esp_ota_set_boot_partition` + Neustart | Nur, wenn `app1` im Flash vorhanden ist |
| `SD -> app0` | `esp3dfw.bin` über die OTA-API auf `app0` flashen | Immer |
| `SD -> app1` | `esp3dfw.bin` über die OTA-API auf `app1` flashen | Nur, wenn `app1` vorhanden ist |
| `SD -> resources` | `ui_resources.bin` auf die Partition `ui_resources` flashen | Immer |

Der ausgewählte Punkt wird durch einen blauen Rahmen und hellblaue Schrift hervorgehoben. Die Navigation erfolgt über drei virtuelle Schaltflächensymbole, die in einer Leiste am unteren Rand des Bildschirms gezeichnet werden.

#### Bildschirm-Layout

```
┌────────────────────────────────────────────────────────────────────┐ y=0
│             Recovery vX.Y.Z                (header)                │ y=13
│ ───────────────────────────────────────────────────────────────── │ y=40
│             Active: app0                   (OTA status)            │ y=45
│  SD: FW  RES                               (SD indicators)         │ y=68
│ ───────────────────────────────────────────────────────────────── │ y=88
│  ┌──────────────────────────────────────┐  MENU_START_Y=94          │
│  │  Boot app0                           │  MENU_ITEM_H=34           │
│  ├──────────────────────────────────────┤                           │
│  │▓▓  SD -> app0  (selected)  ▓▓▓▓▓▓▓▓│  blue highlight            │
│  ├──────────────────────────────────────┤                           │
│  │  SD -> resources                     │                           │
│  └──────────────────────────────────────┘                           │
│ ───────────────────────────────────────────────────────────────── │ STATUS_Y-7
│             Power off to cancel            (footer / status)       │ STATUS_Y
│ ───────────────────────────────────────────────────────────────── │ BTN_HINT_BASE_Y
│      ↑ (BTN_1)     ↓ (BTN_2)     ✓ (BTN_3)   (virtual buttons)   │
└────────────────────────────────────────────────────────────────────┘ y=479
 x=0                   x=400                  x=799
```

> **Hinweis zur Ausrichtung**: Das physische Panel ist 800×480 im Querformat, aber das Gehäuse des Handbediengeräts hält es um 90° gedreht. Die logische Zeichenfläche von gfx/LVGL wird daher intern im Hochformat behandelt (entsprechend dem Referenzdesign, das für andere Boards mit 480 Breite verwendet wird). Die Layout-Konstanten werden gegenüber diesen Referenz-Boards mit ×0,85 skaliert, um zur breiteren physischen Zeichenfläche dieses Boards zu passen.

---

### `gfx.c` — Grafikbibliothek

Ein leichtgewichtiger Software-Renderer, der direkt in das EK9716-Display über `ek9716_flush()` schreibt. Es wird kein vollständiger Framebuffer im Arbeitsspeicher gehalten; jeder Zeichenaufruf schiebt die Pixel unmittelbar auf das Panel. Ein einziger statischer `line_buf[SCREEN_WIDTH]` stellt einen zeilenweisen Zwischenspeicher bereit, um horizontale Abschnitte zu bündeln.

```mermaid
graph LR
    APP["main.c\nZeichenaufrufe"]
    GFX["gfx.c\nPrimitive\ngfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_char / gfx_draw_string"]
    FLUSH["gfx_flush() - interner Wrapper"]
    EK["ek9716_flush()\nRGB565 Big-Endian zu RGB-Panel"]
    SNAP["snap_write()\nRGB565 native Endian zu SD-Datei"]

    APP --> GFX
    GFX --> FLUSH
    FLUSH --> EK
    FLUSH -.->|"if ENABLE_SNAPSHOT\nand s_snap_file != NULL"| SNAP
```

Alle Pixeldaten werden vor dem Senden an `ek9716_flush()` (das Übertragungsformat des Panels) vom nativen in Big-Endian-RGB565 byte-getauscht. `snap_write()` tauscht für das Dateiformat wieder in native Byte-Reihenfolge zurück.

#### Snapshot-Funktion (`ENABLE_SNAPSHOT`)

Wenn mit `ENABLE_SNAPSHOT` kompiliert wird, schreibt jeder Aufruf von `gfx_flush()` zusätzlich in eine offene Snapshot-Datei auf der SD-Karte:

- `gfx_snapshot_begin(filepath)` — öffnet die Datei, schreibt einen 8 Byte langen Header (`uint32_t width LE` + `uint32_t height LE`) und füllt anschließend den Pixelbereich mit Nullen vor.
- Jeder anschließende Aufruf von `gfx_flush()` springt zum richtigen Datei-Offset und schreibt diesen Bereich.
- `gfx_snapshot_end()` — schließt und finalisiert die Datei.
- `gfx_snapshot_is_capturing()` — gibt `true` zurück, solange eine Aufnahme läuft.
- In der Hauptschleife prüft `snapshot_check()` GPIO0 (die BOOT-Taste) mit Debouncing und ruft beim Drücken `snapshot_take()` auf. `snapshot_take()` löst ein vollständiges Neuzeichnen des Bildschirms aus, damit die Aufnahmedatei einen kompletten Frame enthält.
- Die Dateien werden `snap000.raw`, `snap001.raw`, … benannt, wobei der Zähler über mehrere Druckvorgänge innerhalb eines Starts hinweg beibehalten wird.

**Dateiformat der Snapshots**:
```
Offset  Size    Content
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   RGB565 pixels, native endian, row-major
```

---

### `touch.c` / `touch.h` — Touch-Treiber

Ein dünner Polling-Wrapper über der gemeinsamen [`touch_drivers`](touch_drivers.md)-Komponente `touch_gt911`, der dieselben Hardware-Pfade wie die `board_init.c` der Haupt-Firmware verwendet.

```c
typedef struct {
    bool    pressed;
    int16_t x;   // calibrated screen coordinates (0 … SCREEN_WIDTH-1)
    int16_t y;   // calibrated screen coordinates (0 … SCREEN_HEIGHT-1)
} touch_point_t;
```

**Koordinatenskalierung**: Die aus den Geräteregistern zurückgelesenen Werte `x_max` / `y_max` des GT911 stimmen nicht mit der physischen Panelauflösung von 800×480 auf dieser Hardware überein. Die Rohkoordinaten werden in `touch_read()` neu skaliert:

```c
pt.x = data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### Trefferprüfung virtueller Buttons

`touch_hint_hit_test(x, y)` ordnet eine Touch-Koordinate einem von drei virtuellen Navigationsbuttons zu. Die Spaltengrenzen sind die Mittelpunkte zwischen den tatsächlichen Icon-Mittelpunkten (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`) und nicht Drittel der Bildschirmbreite — die Icons sind um die horizontale Mitte der breiten Querformat-Fläche gruppiert, daher würden gleich breite Drittel die Trefferziele falsch positionieren.

```mermaid
graph LR
    T["touch_read()\nx, y, pressed"]
    HIT["touch_hint_hit_test(x, y)"]
    NONE["BTN_NONE\ny liegt über BTN_HINT_BASE_Y"]
    B1["BTN_1  Aufwärts-Pfeil\nx liegt links von boundary_1_2"]
    B2["BTN_2  Abwärts-Pfeil\nzwischen boundary_1_2 und boundary_2_3"]
    B3["BTN_3  Häkchen\nx liegt rechts von boundary_2_3"]

    T --> HIT
    HIT --> NONE
    HIT --> B1
    HIT --> B2
    HIT --> B3
```

Bei einem bestätigten Touch in der Hinweisleiste:
1. `draw_button_hint_pressed(vbtn)` zeichnet das Symbol in `BTN_PRESSED_COLOR` (Violett) neu.
2. `buzzer_beep_short()` wird aufgerufen (auf diesem Board ohne Funktion).
3. 80 ms Verzögerung für visuelles Feedback.
4. `draw_button_hints()` zeichnet die Leiste in ihren normalen Farben neu.
5. `dispatch_button(vbtn)` führt die zugeordnete Aktion aus.

---

### `buttons.c` — Tastentreiber

Standard-Eingabetreiber für GPIO mit aktivem Low-Pegel, 50 ms softwareseitiger Entprellung und Loslass-Erkennung. Der Helper `pin_bit()` gibt `0ULL` für jeden `GPIO_NUM_NC`-Pin zurück und verhindert so das Erstellen ungültiger Bitmasken. `buttons_init()` endet sofort, wenn die kombinierte Pin-Maske null ist (alle drei Tasten sind auf diesem Board NC), daher wird kein GPIO falsch konfiguriert.

`button_wait_press(timeout_ms)`:
- Pollt in 20-ms-Schritten bis `timeout_ms`.
- Bei einem Druck wartet es zusätzlich 50 ms Entprellzeit, prüft erneut und wartet dann auf das Loslassen + 50 ms Entprellzeit beim Loslassen.
- Wird in der Hauptschleife mit `timeout_ms = 100` aufgerufen, damit der Encoder weiterhin reagiert, ohne blockierend zu wirken.

---

### `encoder.c` — Treiber für Drehgeber

Verwendet die ESP32-PCNT-Peripherie (Pulse Counter) für die Dekodierung im Vollquadraturverfahren. `ENCODER_A_PIN` und `ENCODER_B_PIN` sind auf diesem Board beide `GPIO_NUM_NC`; `encoder_init()` überspringt die PCNT-Einrichtung und `encoder_read()` gibt bedingungslos `0` zurück.

Wenn die Pins auf anderen Boards bestückt sind:
- Obere und untere PCNT-Grenzen von ±1000 verhindern einen Überlauf des Zählers.
- Ein Glitch-Filter von 1000 ns entspricht der Einstellung der Haupt-Firmware.
- Quadraturdekodierung: Flanken von Kanal A auf Pin A, Pegel auf Pin B; Flanken von Kanal B auf Pin B, Pegel auf Pin A.
- 4 Pulse pro Rasterposition (`PULSES_PER_DETENT`).
- Der Zähler wird nach jeder Lesung ungleich null gelöscht; ein Rest unterhalb einer Rasterposition wird verworfen (bei Abfrageintervallen von ~100 ms akzeptabel).
- CW-Drehung → `menu_move(-1)` (nach oben); CCW → `menu_move(+1)` (nach unten).

---

### `buzzer.c` — Buzzer-Treiber

Per Bit-Banging erzeugte Rechteckwellenausgabe mit 2700 Hz für 40 ms mithilfe von `esp_rom_delay_us()`. `BUZZER_PIN` ist auf diesem Board `GPIO_NUM_NC`; sowohl `buzzer_init()` als auch `buzzer_beep_short()` beenden sich früh, ohne den GPIO zu berühren. Wenn er auf anderen Boards bestückt ist, liefert der Buzzer eine akustische Bestätigung beim Antippen virtueller Tasten.

---

### `sdcard.c` — SD-Karten-Treiber

SD-Karte auf SPI-Basis unter Verwendung von `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` aus ESP-IDF. Ein statisches Flag `spi_bus_inited` stellt sicher, dass der SPI-Bus nur einmal initialisiert wird – auch bei wiederholten Mount-/Unmount-Zyklen. Der SPI-Bus wird absichtlich auch nach `sdcard_unmount()` initialisiert belassen, um nicht den SPI-Bus des TFT-Displays zu beeinträchtigen.

Highlights der Mount-Konfiguration:
- `format_if_mount_failed = false` — eine nicht erkannte Karte wird niemals formatiert.
- `max_files = 4` — ausreichend für Lese- und Umbenennungsvorgänge bei der Firmware.
- `disk_status_check_enable = true` — Erkennen der Kartenentfernung.

---

### `factory_log.h` — Gate für Debug-Logging

```mermaid
graph LR
    CFG["CMakeLists.txt\nENABLE_FACTORY_DEBUG_LOG"]
    ON["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD entspricht ESP_LOGI(...)"]
    OFF["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD wird zu nichts kompiliert"]
    SIL["factory_log_silence_sd_stack()\nesp_log_level_set pro Tag auf NONE\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common\nfatfs / sdspi / sd_diskio"]

    CFG -->|ON| ON
    CFG -->|OFF| OFF
    ON -.->|"wird unabhängig davon in app_main aufgerufen"| SIL
    OFF -.->|"wird unabhängig davon in app_main aufgerufen"| SIL
```

`ESP_LOGW` / `ESP_LOGE` sind immer aktiv, unabhängig von `FACTORY_LOG_LEVEL`. Interne Startprotokolle von ESP-IDF (die vor `app_main()` ausgegeben werden) werden durch ein separates `sdkconfig.prod_log`-Overlay zum Stillgang gebracht, das beim Build angewendet wird, wenn `ENABLE_FACTORY_DEBUG_LOG` auf OFF steht. `factory_log_silence_sd_stack()` stummt die Tags des SD-/FAT-Treibers zur Laufzeit; in Debug-Builds (`FACTORY_LOG_LEVEL=1`) wird die sdkconfig-Obergrenze für alles auf INFO angehoben, was andernfalls die Ausgabe mit Internas des SD-Stacks überfluten würde.

---

## OTA-Backup-/Restore-Mechanismus

Dieses Board verwendet keinen eigenen Bootloader-Hook. Die Wiederherstellung wird gestartet, wenn die Haupt-Firmware den Befehl `[ESP444]FACTORY` ausführt (`esp444.cpp`), was bewirkt, dass:

1. die beiden 32 Byte großen otadata-Einträge nach `OTADATA_BACKUP_OFFSET` (0xB000) gesichert werden.
2. das Zauberwort `0xAA55AA55` bei `OTADATA_BACKUP_OFFSET + 0x40` geschrieben wird.
3. `esp_ota_set_boot_partition(factory)` aufgerufen wird und das System neu startet.

Bei jedem Start prüft die Factory-App dieses Backup und verarbeitet es, bevor sie das Display anspricht:

```mermaid
sequenceDiagram
    participant F as factory app_main
    participant BK as Flash bei 0xB000 (Backup-Sektor)
    participant OD as Flash bei 0x10000 (otadata)

    F->>BK: esp_flash_read(magic at offset +0x40, 4 bytes)
    alt magic == 0xAA55AA55
        BK-->>F: gültiges Backup vorhanden
        F->>BK: entry1 lesen (32 Bytes bei +0x00)
        F->>BK: entry2 lesen (32 Bytes bei +0x20)
        alt beide Einträge nicht leer (nicht alle 0xFF)
            F->>OD: esp_flash_erase_region(0x10000, 4 KB)
            F->>OD: esp_flash_erase_region(0x11000, 4 KB)
            F->>OD: esp_flash_write(entry1 to 0x10000)
            F->>OD: esp_flash_write(entry2 to 0x11000)
        else Einträge sind leer
            Note over F: Schreiben übersprungen - otadata bleibt gelöscht
        end
        F->>BK: esp_flash_erase_region(0xB000, 4 KB) zum Löschen von magic
        F-->>F: gibt true zurück
    else kein gültiges Magic
        F-->>F: Wiederherstellung übersprungen, gibt false zurück
    end
```

> ⚠️ **Kritische Einschränkungen für `OTADATA_BACKUP_OFFSET` (0xB000)**:
> - Muss nach dem Ende des Bootloaders liegen.
> - Muss vor der Partitionstabelle liegen (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`).
> - Muss an 4 KB ausgerichtet sein.
> - Darf keine Partition überschneiden.
>
> Die `sdkconfig` der Factory-App **muss** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen, weil `esp_flash_erase_region(NULL, 0xB000, …)` eine Adresse unterhalb der ersten Datenpartition anspricht, was ESP-IDF standardmäßig ablehnt. Das ist beabsichtigt: Die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug.
>
> Bei der Portierung auf ein neues Board muss `OTADATA_BACKUP_OFFSET` neu berechnet und **sowohl** in dieser Datei als auch in `main/core/commands/esp444.cpp` derselbe Wert eingetragen werden.

---

## Flash-Ablauf für SD-Karten-Firmware / Ressourcen

```mermaid
flowchart TD
    START["execute_selected_action()"]
    MOUNT["sdcard_mount()"]
    FOPEN["fopen esp3dfw.bin oder ui_resources.bin"]
    SIZE_CHECK["Validieren: 0 < size <= Partitionsgröße"]
    SCREEN["draw_flashing_screen()\nNicht ausschalten!"]
    BEGIN["esp_ota_begin() für Firmware\noder esp_partition_erase_range() für Ressourcen"]
    LOOP["1024-B-Blöcke lesen\nfread, dann esp_ota_write oder esp_partition_write\ndraw_progress(percent)"]
    FINISH["esp_ota_end() + esp_ota_set_boot_partition()\nnur Firmware-Pfad"]
    RESULT_OK["draw_result success\nin .ok umbenennen\nvTaskDelay 2s\nesp_restart()"]
    RESULT_FAIL["draw_result failure\nin .bad umbenennen\nvTaskDelay 3s\nprobe_sd_files() + draw_menu()"]
    ABORT["esp_ota_abort(ota_handle)"]

    START --> MOUNT
    MOUNT -->|Fehler| RESULT_FAIL
    MOUNT -->|OK| FOPEN
    FOPEN -->|Fehler| RESULT_FAIL
    FOPEN -->|OK| SIZE_CHECK
    SIZE_CHECK -->|ungültig| RESULT_FAIL
    SIZE_CHECK -->|gültig| SCREEN
    SCREEN --> BEGIN
    BEGIN -->|Fehler| RESULT_FAIL
    BEGIN -->|OK| LOOP
    LOOP -->|Fehler beim Lesen oder Schreiben| ABORT
    ABORT --> RESULT_FAIL
    LOOP -->|Alle Bytes geschrieben| FINISH
    FINISH -->|Fehler| RESULT_FAIL
    FINISH -->|OK| RESULT_OK
```

**SD-Prüfung**: `probe_sd_files()` hängt die SD-Karte ein, prüft auf `esp3dfw.bin` und `ui_resources.bin`, setzt die Flags `sd_has_fw` / `sd_has_res` und hängt die Karte danach wieder aus. Diese Flags steuern die Zeile mit den SD-Anzeigen (`draw_sd_indicators()`), **nicht** aber, ob SD-Menüpunkte angezeigt werden — diese sind unabhängig vom Inhalt der Karte immer vorhanden.

**Prüfung der Ressourcen-Variante**: Beim Flashen von `ui_resources.bin` werden die ersten 16 Bytes auf das `ESP3`-Magic geprüft. Ist es vorhanden, wird die eingebettete 12 Byte lange Variantenzeichenkette protokolliert, damit Abweichungen zwischen Firmware und Ressourcen erkannt werden können, bevor das Flashen abgeschlossen ist.

---

## Ablauf der Eingabeweiterleitung

```mermaid
flowchart TD
    LOOP["Hauptschleifen-Durchlauf"]
    SNAP["snapshot_check()\nAbfrage der GPIO0-Entprellung - nur ENABLE_SNAPSHOT"]
    ENC["encoder_read()\ngibt auf diesem Board 0 zurück - NC-Pins"]
    BTN["button_wait_press(100ms)\ngibt auf diesem Board BTN_NONE zurück - NC-Pins"]
    TOUCH["touch_read()\nGT911-Abfrage - auf diesem Board aktiv"]
    HITTEST["touch_hint_hit_test(x, y)\nZuordnung der virtuellen Button-Spalte"]
    FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short() ohne Funktion\nvTaskDelay 80ms\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn_id)"]
    UP["menu_move(-1)\nBTN_1 oder CW-Encoder"]
    DOWN["menu_move(+1)\nBTN_2 oder CCW-Encoder"]
    SELECT["execute_selected_action()\nBTN_3"]

    LOOP --> SNAP
    SNAP --> ENC
    ENC -->|enc größer als 0| UP
    ENC -->|enc kleiner als 0| DOWN
    ENC -->|enc gleich 0| BTN
    BTN --> TOUCH
    TOUCH -->|nicht gedrückt oder außerhalb der Hinweisleiste| LOOP
    TOUCH -->|in der Hinweisleiste gedrückt| HITTEST
    HITTEST --> FEEDBACK
    FEEDBACK --> DISPATCH
    DISPATCH --> UP
    DISPATCH --> DOWN
    DISPATCH --> SELECT
    UP --> LOOP
    DOWN --> LOOP
    SELECT --> LOOP
```

---

## Buildsystem

Die Factory-App ist ein eigenständiges ESP-IDF-Projekt mit dem Wurzelverzeichnis `boards/esp32s3_8048s070c/Factory/`. Es teilt die Infrastruktur der Build-Skripte mit den Haupt-Firmware-Zielen auf diesem Board; siehe [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) für die vollständige Liste der Varianten und die Build-Pipeline.

### Buildbefehle

```bash
# From the repository root — using the board's build script:
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --clean

# Check-only (CMake configure without building):
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --check

# Directly with idf.py (from the factory app directory):
cd boards/esp32s3_8048s070c/Factory
idf.py -B build/factory build
idf.py -B build/factory flash monitor
```

### Wichtige CMake-Build-Flags

| Flag | Wirkung |
|------|--------|
| `ENABLE_FACTORY_DEBUG_LOG` | Setzt `FACTORY_LOG_LEVEL=1`; aktiviert die Ausgabe von `FACTORY_LOGD` → `ESP_LOGI` |
| `ENABLE_SNAPSHOT` | Ergänzt die Snapshot-Aufnahme über GPIO0; erfordert eine während der Nutzung zugängliche SD-Karte |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Immer OFF** auf diesem Board — kein Bootloader-Hook erforderlich |

---

## Flash-Tools

### `tools/flash_all.py` — Vollständiges Board-Flashen

Steuert ein vollständiges oder teilweises Flashen mit `esptool` über `subprocess`. Drei sich gegenseitig ausschließende Modi:

| Modus | Befehl | Geflashte Dateien |
|------|---------|---------------|
| `--recovery` | Ersteinrichtung / Ersetzen | `bootloader.bin` + `partitions.bin` + `factory.bin` |
| `--full --fw <bin>` | Vollständiges Image inklusive Firmware | Alles aus `--recovery` + Firmware bei `app0` |
| `--fw <bin>` | Entwicklungsiteration: nur Firmware | `esp3dfw.bin` bei `0x20000` |

Feste Flash-Adresszuordnung:

| Offset | Inhalt |
|--------|---------|
| `0x1000` | `bootloader.bin` |
| `0xC000` | `partitions.bin` (44-KB-Bootloader-Bereich — größer als der Standardwert `0x8000` von ESP-IDF) |
| `0x20000` | Firmware von `app0` |
| automatisch erkannt | `factory.bin` (aus `partitions*.csv` gelesen; Standard ist `0x7A0000` für 8-MB-Layouts) |

Der Port wird automatisch erkannt, indem nach CP210x-, CH340-, CH910- und FTDI-USB-UART-Beschreibungen gesucht wird; `--port` überschreibt dies.

### `tools/flash_factory.py` — Nur Factory-Partition

Nützlich, um die Recovery-App zu aktualisieren, ohne die Hauptfirmware zu stören. Liest den Offset der Factory-Partition automatisch aus der CSV-Datei der Partitionstabelle.

```bash
python flash_factory.py                           # auto-detect port and offset
python flash_factory.py --port /dev/ttyUSB0      # specify port
python flash_factory.py --port COM3 --offset 0x7A0000   # manual offset
python flash_factory.py --bin custom_factory.bin          # custom binary
```

---

## Beziehung zu anderen Modulen

| Modul | Beziehung |
|--------|-------------|
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Teilt dieselbe physische Hardware (EK9716-Panel, GT911-Touch, Pin-Definitionen in `hw_config.h`), aber die Factory-App steuert die Peripheriegeräte ohne LVGL direkt |
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Primäres Referenzdesign — identische Menüarchitektur und OTA-Backup-Mechanismus; unterscheidet sich durch ILI9341-SPI-Display, widerstandsfähigen XPT2046-Touchscreen sowie physische Tasten / Encoder / Summer |
| [`factory_app`](factory_app.md) | Dokumentation boardübergreifender Muster — behandelt die gemeinsame Quellstruktur aller Factory-Apps |
| [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) | Build-Skripte, die von dieser Factory-App und allen Haupt-Firmware-Varianten für dieses Board verwendet werden |
| [`touch_drivers`](touch_drivers.md) | Komponente `touch_gt911`, unverändert aus `hardware/common/drivers/touch_gt911` übernommen |
| [`display_drivers_rgb`](display_drivers_rgb.md) | EK9716-Treiber für das RGB-Parallelpanel, referenziert von `gfx.c` über `ek9716_flush()` |

## Referenz zu Schlüsselkonstanten

| Konstante | Wert | Beschreibung |
|----------|-------|-------------|
| `OTADATA_OFFSET` | `0x10000` | Flash-Adresse der OTA-Datenpartition |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Größe jedes otadata-Sektors (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Größe eines otadata-Eintrags in Bytes |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse des Sicherungssektors (zwischen Bootloader und Partitionstabelle) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset innerhalb des Sicherungssektors für das Magic-Word |
| `BACKUP_MAGIC` | `0xAA55AA55` | Magic-Wert, der bestätigt, dass eine gültige Sicherung vorhanden ist |
| `SCREEN_WIDTH` | `800` | Logische Bildschirmbreite in Pixel |
| `SCREEN_HEIGHT` | `480` | Logische Bildschirmhöhe in Pixel |
| `FONT_WIDTH` | `12` | Breite der Glyphen in Pixel (font12x24) |
| `FONT_HEIGHT` | `24` | Höhe der Glyphen in Pixel (font12x24) |
| `MENU_START_Y` | `94` | Y-Koordinate des ersten Menüeintrags |
| `MENU_ITEM_H` | `34` | Höhe jeder Menüeintragszeile in Pixel |
| `BTN_CIRCLE_R` | `30` | Radius der kreisförmigen Icons virtueller Tasten |
| `BEEP_FREQ_HZ` | `2700` | Frequenz des Buzzer-Ausgangssignals |
| `BEEP_DURATION_MS` | `40` | Dauer des Buzzer-Tons |
| `DEBOUNCE_MS` | `50` | Entprellperiode für Tastendruck / Loslassen |
| `PULSES_PER_DETENT` | `4` | PCNT-Rohimpulse pro Encoder-Rastung |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Firmware-Binärdatei, die auf der SD-Karte erwartet wird |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | UI-Ressourcen-Binärdatei, die auf der SD-Karte erwartet wird |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Firmware-Binärdatei, in die nach erfolgreichem Flashen umbenannt wird |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Firmware-Binärdatei, in die nach fehlgeschlagenem Flashen umbenannt wird |


## Designdokumente (Repository)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
