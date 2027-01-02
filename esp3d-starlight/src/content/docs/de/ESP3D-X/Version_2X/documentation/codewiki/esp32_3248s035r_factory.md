---
title: "esp32_3248s035r_factory"
---

# esp32_3248s035r_factory

## Übersicht

Das Modul `esp32_3248s035r_factory` ist die **Factory-/Recovery-Partitions-Anwendung** für das Board ESP32-3248S035R — ein 3,5″-Anzeigeboard mit 320×480 und **resistivem XPT2046-Touchscreen** (die Endung `-r` unterscheidet es von der kapazitiven Variante `-c`). Es läuft als eigenständige, unabhängige ESP-IDF-C-Anwendung ohne LVGL-Abhängigkeit, belegt den OTA-Slot `factory` im Flash-Speicher und stellt ein per Touch bedienbares Recovery-Menü bereit.

Die Recovery-Anwendung wird ausschließlich über einen **softwarebasierten Trigger** der Haupt-Firmware aufgerufen (`[ESP444]FACTORY`-Befehl). Anders als beim Board [pibot_pendant_v1_0](pibot_pendant_v1_0_factory_app.md) hält der ESP32-3248S035R beim Booten **keine physische Taste** gedrückt, daher gibt es keinen eigenen Bootloader-Hook. Die Haupt-Firmware sichert `otadata`, bevor sie die Partitionen wechselt, und die Factory-Anwendung stellt es beim Start wieder her.

Seine vier Kernaufgaben sind:

1. **Wiederherstellen des OTA-Pointers** beim Start, damit ein Power-Cycle aus dem Recovery-Modus immer zur richtigen Anwendungspartition zurückkehrt.
2. **Flashen der Firmware** (`esp3dfw.bin`) von der SD-Karte nach `app0` oder `app1`.
3. **Flashen der UI-Ressourcen** (`ui_resources.bin`) von der SD-Karte in die Partition `ui_resources`.
4. **Auswahl der Boot-Partition** — manuelles Umschalten zwischen `app0` und `app1`.

---

## Architektur

```mermaid
graph TD
    subgraph "ESP32-Flash-Layout"
        BL["Bootloader\n0x1000"]
        PT["Partition Table\n0xC000"]
        BACKUP["OTA Backup Sector\n0xB000"]
        OTA["otadata\n0x10000"]
        FACTORY["factory partition\n(this app)"]
        APP0["app0"]
        APP1["app1 (optional)"]
        UIRES["ui_resources"]
    end

    subgraph "esp32_3248s035r_factory-Anwendung"
        MAIN["main.c\napp_main()"]
        GFX["gfx.c\nMinimal Graphics"]
        ST7796["st7796.c\nSPI-TFT-Treiber"]
        TOUCH["touch.c\nXPT2046-Treiber"]
        BTN["buttons.c\nGPIO-Tasten"]
        ENC["encoder.c\nPCNT-Encoder"]
        BUZ["buzzer.c\nBit-Bang-Buzzer"]
        SD["sdcard.c\nSPI-SD-Einbindung"]
        LOG["factory_log.h\nDebug-Steuerung"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> ST7796

    MAIN -->|"otadata wiederherstellen"| BACKUP
    MAIN -->|"Firmware schreiben"| APP0
    MAIN -->|"Firmware schreiben"| APP1
    MAIN -->|"Ressourcen schreiben"| UIRES
    MAIN -->|"Boot-Partition festlegen"| OTA
```

### Wichtige architektonische Entscheidungen

| Entscheidung | Begründung |
|---|---|
| Keine LVGL-Abhängigkeit | Das Recovery muss booten, auch wenn die Haupt-Firmware oder die Partition `ui_resources` beschädigt ist. Vollständige Unabhängigkeit ist zwingend erforderlich. |
| Gemeinsamer SPI-Bus (Display + Touch) | Der XPT2046 ist auf diesem Board an denselben Hardware-SPI-Bus angeschlossen wie der ST7796 und verwendet einen eigenen CS-Pin. Der Factory-Treiber spiegelt die Verdrahtung der Haupt-Firmware exakt. |
| Alle Peripherie-Pins haben standardmäßig `GPIO_NUM_NC` | Die Codepfade für Tasten, Encoder und Summer sind identisch mit pibot_pendant_v1_0. Absicherungen über `GPIO_IS_VALID_GPIO()` machen diese Teilsysteme zu stillen No-Ops, ohne `#ifdef`-Unordnung. |
| OTA-Daten-Backup-Sektor bei `0xB000` | Unterhalb der Partitionstabelle (0xC000), 4-KB-ausgerichtet, keine Überschneidung mit Partitionen. Erfordert `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`, da ESP-IDF Schreibvorgänge unterhalb der Partitionstabelle standardmäßig ablehnt. |
| Navigation nur per Touch | Die virtuellen Tasten Up/Down/OK werden am unteren Rand des Bildschirms gezeichnet; `touch_hint_hit_test()` ordnet vollbreite Tipp-Spalten den Button-IDs zu, sodass sie auf dem kleinen Display leicht zu treffen sind. |

---

## Abhängigkeitsgraph der Komponenten

```mermaid
graph LR
    subgraph "Anwendungsschicht"
        MAIN["main.c"]
    end

    subgraph "UI-Schicht"
        GFX["gfx.c\nZeichenprimitive\nSnapshot"]
        ST7796["st7796.c\nST7796-SPI-Treiber\nHintergrundbeleuchtung"]
        FONT["font11x21\n(eingebettete Bitmap)"]
    end

    subgraph "Eingabeschicht"
        TOUCH["touch.c\nXPT2046-Abfrage\n(gemeinsames SPI)"]
        BTN["buttons.c\nGPIO + Entprellung\n(NC auf diesem Board)"]
        ENC["encoder.c\nPCNT-Quadraturauswertung\n(NC auf diesem Board)"]
    end

    subgraph "Peripherieschicht"
        BUZ["buzzer.c\nQuadratwelle per Bit-Bang\n(NC auf diesem Board)"]
        SD["sdcard.c\nVFS FAT / SPI"]
    end

    subgraph "Support"
        LOG["factory_log.h\nLog-Gate zur Compile-Zeit"]
        HW["hw_config.h\nPin- und Kalibrierungskonstanten"]
    end

    subgraph "ESP-IDF-Dienste"
        OTA_API["esp_ota_ops\nesp_partition\nesp_flash"]
        SPI["spi_master-Treiber"]
        GPIO["gpio-Treiber"]
        PCNT["pulse_cnt-Treiber"]
        VFS["esp_vfs_fat / sdmmc"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> OTA_API

    GFX --> ST7796
    GFX --> FONT

    ST7796 --> SPI
    ST7796 --> GPIO
    ST7796 --> HW

    TOUCH --> SPI
    TOUCH --> HW

    BTN --> GPIO
    BTN --> HW

    ENC --> PCNT
    ENC --> GPIO
    ENC --> HW

    BUZ --> GPIO
    BUZ --> HW

    SD --> VFS
    SD --> SPI
    SD --> HW
```

---

## Dateistruktur

```
boards/esp32_3248s035r/Factory/main/
├── main.c            ← Recovery menu, OTA logic, input dispatch
├── st7796.c          ← ST7796 SPI display driver (standalone, no esp_lcd)
├── gfx.c             ← Minimal graphics: fill, lines, text, snapshot
├── touch.c           ← XPT2046 resistive touch (shared SPI bus)
├── touch.h           ← touch_point_t struct, API declarations
├── buttons.c         ← GPIO button driver with debounce
├── encoder.c         ← PCNT-based rotary encoder
├── buzzer.c          ← Bit-bang buzzer (short feedback beep)
├── sdcard.c          ← SPI SD card VFS FAT mount/unmount
└── factory_log.h     ← Compile-time debug log gate (FACTORY_LOGD)
```

---

## Modulelemente

### `main.c` — Wiederherstellungsanwendung

Die Anwendung auf oberster Ebene. Sie steuert die Boot-Sequenz, baut das Menü, treibt die Hauptschleife für die Eingaben an und implementiert alle Flash-Vorgänge.

#### Boot-Sequenz

```mermaid
flowchart TD
    START(["app_main()"])
    SIL["factory_log_silence_sd_stack()\nMute SD/FAT log tags at runtime"]
    RESTORE["restore_otadata_from_backup()\nCheck magic at 0xB000+0x40"]
    DISP["st7796_init()\nst7796_backlight(true)"]
    INPUTS["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PROBE_PART["Probe partition table\n(has_app1 flag)"]
    PROBE_SD["probe_sd_files()\nMount SD, check esp3dfw.bin\nand ui_resources.bin"]
    BUILD_MENU["Build menu_items[]\nDraw initial menu"]
    SNAP_GPIO["ENABLE_SNAPSHOT only:\nConfigure GPIO0 as snapshot trigger"]
    LOOP(["Hauptschleife für Eingaben"])

    START --> SIL --> RESTORE --> DISP --> INPUTS --> PROBE_PART --> PROBE_SD --> BUILD_MENU --> SNAP_GPIO --> LOOP
```

**OTA-Datenwiederherstellung** (`restore_otadata_from_backup`): Liest das Magische Wort `0xAA55AA55` aus dem Offset `+0x40` im Sicherungssektor bei `0xB000`. Wenn es gefunden wird, werden die beiden 32 Byte großen `otadata`-Einträge zurück nach `0x10000` kopiert (diese Sektoren werden zuerst gelöscht), danach wird der Sicherungssektor gelöscht. Dies läuft vor der Initialisierung des Displays — selbst ein Display-Ausfall nach der Wiederherstellung lässt den Flash-Speicher in einem konsistenten Zustand.

#### Menüsystem

Das Menü ist ein statisches Array aus `menu_item_t`-Strukturen, das beim Booten erstellt wird. Die Einträge werden abhängig von der Partitionstabelle und den beim Start erkannten Inhalten der SD-Karte nur unter bestimmten Bedingungen hinzugefügt:

| Menüpunkt | Bedingung | Aktion |
|---|---|---|
| Boot app0 | immer | `MENU_ACTION_BOOT_APP0` |
| Boot app1 | `app1`-Partition im Flash-Speicher vorhanden | `MENU_ACTION_BOOT_APP1` |
| SD → app0 | immer | `MENU_ACTION_SD_UPDATE_APP0` |
| SD → app1 | `app1`-Partition im Flash-Speicher vorhanden | `MENU_ACTION_SD_UPDATE_APP1` |
| SD → resources | immer | `MENU_ACTION_SD_UPDATE_RES` |

Die Navigation ruft `menu_move(±1)` auf, das an den Grenzen der Liste umschaltet. Der ausgewählte Eintrag wird mit einem blauen Kasten (`MENU_HIGHLIGHT`) und hellem blauem Text (`MENU_HIGHLIGHT_TXT`) hervorgehoben. SD-Dateiindikatoren (`FW` / `RES`) erscheinen im Kopfbereich.

#### Eingabeweiterleitung

Alle drei Eingabequellen laufen in einem einzigen Aufruf von `dispatch_button()` zusammen:

```mermaid
flowchart LR
    BUTTONS["button_wait_press(100ms)\n(keine Wirkung: Pins NC)"] --> DISPATCH
    ENCODER["encoder_read()\n(keine Wirkung: Pins NC)"] -->|"enc>0 → BTN_1\nenc<0 → BTN_2"| DISPATCH
    TOUCH["touch_read()\n+ touch_hint_hit_test()"] --> DISPATCH

    DISPATCH["dispatch_button(btn_id)"]
    DISPATCH -->|"BTN_1"| UP["menu_move(-1)\nHoch"]
    DISPATCH -->|"BTN_2"| DOWN["menu_move(+1)\nRunter"]
    DISPATCH -->|"BTN_3"| EXEC["execute_selected_action()"]
```

**Touch-Feedback**: Bei einem Tippen färbt `draw_button_hint_pressed(vbtn)` den Kreis violett ein, `buzzer_beep_short()` erzeugt ein akustisches Feedback (hier ein No-op), eine Verzögerung von 80 ms sorgt für eine sichtbare Verweildauer, danach zeichnet `draw_button_hints()` die Leiste in den normalen Farben neu, bevor `dispatch_button()` die Aktion ausführt.

#### Zustandsmaschine zum Flashen der Firmware

```mermaid
stateDiagram-v2
    [*] --> Mount: action_sd_update(label)
    Mount --> OpenFile: sdcard_mount() OK
    Mount --> ErrorSD: Einhängen fehlgeschlagen
    OpenFile --> ValidateSize: fopen /sdcard/esp3dfw.bin
    OpenFile --> ErrorNoFile: Datei nicht gefunden
    ValidateSize --> DrawFlashing: 0 < size ≤ partition.size
    ValidateSize --> ErrorSize: Ungültige Größe
    DrawFlashing --> OtaBegin: draw_flashing_screen()
    OtaBegin --> WriteLoop: esp_ota_begin()
    OtaBegin --> ErrorOta: begin fehlgeschlagen
    WriteLoop --> WriteLoop: fread(1024B) → esp_ota_write\ndraw_progress(%)
    WriteLoop --> OtaEnd: written == fw_size
    WriteLoop --> ErrorWrite: E/A-Fehler
    OtaEnd --> SetBoot: esp_ota_end()
    SetBoot --> Rename: set_boot_partition()\nrename → esp3dfw.ok
    Rename --> Reboot: vTaskDelay(2s)\nesp_restart()
    ErrorSD --> [*]: show_status rot
    ErrorNoFile --> [*]: show_status rot
    ErrorSize --> [*]: show_status rot
    ErrorOta --> [*]: show_status rot
    ErrorWrite --> AbortOta: esp_ota_abort()\numbenennen → esp3dfw.bad
    AbortOta --> [*]: draw_menu()
```

Das Flashen der Ressourcen (`action_sd_update_res`) folgt dem gleichen Muster und verwendet `esp_partition_erase_range` + `esp_partition_write` anstelle der OTA-API, wobei die Datenpartition `ui_resources` per Name angesprochen wird. Beide Vorgänge benennen die Quelldatei auf der SD-Karte nach dem Abschluss um: `.bin` → `.ok` (Erfolg) oder `.bin` → `.bad` (Fehler).

#### Bildschirmaufbau (320×480 im Hochformat)

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════╗    │
│  ║    Recovery vX.Y.Z          ║    │  title at y=13
│  ╚══════════════════════════════╝    │
│  ─────────────────────────────────  │  y=40
│  Active: app0                        │  y=53
│  SD: FW  RES                         │  y=81
│  ─────────────────────────────────  │  y=104
│                                      │
│  ┌──────────────────────────────┐   │  MENU_START_Y=111
│  │ ▶  Boot app0                 │   │  item height=40px
│  └──────────────────────────────┘   │
│     SD -> app0                       │
│     SD -> resources                  │
│  ─────────────────────────────────  │  STATUS_Y-7
│        Power off to cancel           │  STATUS_Y (or status msg)
│  ─────────────────────────────────  │  BTN_HINT_BASE_Y
│   ⬆ (Up)    ⬇ (Down)    ✓ (OK)    │  virtual touch buttons
└──────────────────────────────────────┘  y=480
```

Schriftart: eingebettetes Bitmap 11×21 px (`font11x21`). Die virtuellen Schaltkreise haben einen Radius von 27 px, aber die Tippzonen erstrecken sich über die **gesamte Breite in drei gleichen Spalten** (~107 px jeweils), für ein einfaches Zielen per Touch.

#### Snapshot-Funktion (`ENABLE_SNAPSHOT`)

Wenn mit `ENABLE_SNAPSHOT` kompiliert wird, löst das Drücken der BOOT-Taste (GPIO0) eine rohe Bildschirmaufnahme auf die SD-Karte aus. `gfx_snapshot_begin(filepath)` öffnet die Datei und schreibt einen 8 Byte langen Header (Breite + Höhe als LE uint32), der mit Schwarz vorbefüllt ist. Alle folgenden Aufrufe von `gfx_flush()` schreiben zusätzlich zur Anzeige die Pixeldaten (byte-getauscht zurück in natives RGB565) in die Datei. `gfx_snapshot_end()` schließt die Datei. Die Dateien heißen `snap000.raw`, `snap001.raw` usw. und können mit `tools/images_converter/raw2png.py` in PNG konvertiert werden.

---

### `st7796.c` — ST7796-SPI-Anzeigetreiber

Ein eigenständiger, minimaler SPI-Master-Treiber für den ST7796-TFT-Controller. Er verwendet **nicht** `esp_lcd` und kein ESP3D-Logging — absichtlich eigenständig, damit die Factory-App keine Abhängigkeit von Komponenten der Haupt-Firmware hat.

| Funktion | Beschreibung |
|---|---|
| `st7796_init()` | SPI-Bus freigeben + neu initialisieren (TFT_HOST), Gerät anbinden, Hardware-Reset über RST-Pin, Init-Sequenz senden: Sleep-Out, MADCTL, Pixelformat 0x55, Gamma-Tuning |
| `st7796_backlight(bool on)` | `TFT_LED`-GPIO auf High (ein) oder Low (aus) stellen |
| `st7796_flush(x0,y0,x1,y1,data,len)` | Fenster für Spaltenadresse (0x2A) + Zeilenadresse (0x2B) setzen, 0x2C-Pixeldaten in DMA-Chunks zu 4096 Byte senden |
| `lcd_cmd(uint8_t cmd)` | DC auf Low ziehen, 1-Byte-Kommando per SPI-Polling übertragen |
| `lcd_data(uint8_t *data, int len)` | DC auf High ziehen, N Bytes per SPI-Polling übertragen |
| `lcd_data_byte(uint8_t val)` | Bequemer Wrapper für ein einzelnes Byte für `lcd_data` |

**MADCTL-Orientierungszuordnung**: Das Board benötigt MADCTL `0x88` (Hochformat, nur Spiegelung an Y). Die Init-Sequenz wählt aus einer `rotation_map[]` mit 4 Einträgen aus, indexiert nach `SCREEN_ROTATION` aus `hw_config.h`. Dies entspricht der Korrektur der Haupt-BSP: `esp_lcd_panel_mirror(handle, false, true)` wird nach `st7796_spi_configure()` angewendet.

**SPI-Bus-Bereinigung bei erneutem Aufruf**: `spi_bus_free(TFT_HOST)` wird vor `spi_bus_initialize()` aufgerufen, um den vom vorherigen Firmware-Image hinterlassenen Zustand zu verwerfen. Dies ist unkritisch, wenn der Bus nie initialisiert wurde.

> **Siehe auch:** [`display_spi_drivers.md`](display_spi_drivers.md) für den gemeinsamen Vendor-Treiber `disp_st7796`, der von der Hauptfirmware verwendet wird. Die Init-Sequenz des Factory-Treibers ist aus dieser Quelle abgeleitet, aber ohne die `esp_lcd`-Panel-Abstraktion neu implementiert.

---

### `gfx.c` — Minimale Grafikbibliothek

Eine zeilenorientierte Grafikbibliothek ohne Framebuffer. Alle Zeichenoperationen senden die Pixeldaten direkt Zeile für Zeile an `st7796_flush()` und verwenden einen einzelnen statischen `line_buf[SCREEN_WIDTH]` — keine Heap-Allokierung.

#### Zeichen-API

| Funktion | Beschreibung |
|---|---|
| `gfx_init()` | No-op (Design ohne Framebuffer; Snapshot wird bei Bedarf erstellt) |
| `gfx_clear(color)` | Gesamten 320×480-Bildschirm mit einer Farbe füllen, Zeile für Zeile |
| `gfx_fill_rect(x,y,w,h,color)` | Gefülltes Rechteck mit Clipping an den Bildschirmrändern |
| `gfx_rect(x,y,w,h,color)` | Umrissrechteck über 4 `hline`/`vline`-Aufrufe |
| `gfx_hline(x,y,w,color)` | Horizontale Linie mit `line_buf` |
| `gfx_vline(x,y,h,color)` | Vertikale Linie, ein `flush`-Aufruf pro Pixel |
| `gfx_draw_char(x,y,c,fg,bg)` | Ein 11×21-Zeichen aus der eingebetteten Bitmap-Schriftart rendern |
| `gfx_draw_string(x,y,str,fg,bg)` | Null-terminierten String rendern, stoppt am Bildschirmrand |
| `gfx_snapshot_begin(path)` | SD-Datei öffnen, 8-Byte-Header schreiben, mit Schwarz vorfüllen |
| `gfx_snapshot_end()` | Snapshot-Datei schließen |
| `gfx_snapshot_is_capturing()` | Gibt `true` zurück, solange eine Snapshot-Datei offen ist |

**Farbcodierung**: Farben werden als natives RGB565 in Host-Endian-Übertragung übergeben. Die Bibliothek vertauscht die Bytes intern (`swapped = (c >> 8) | (c << 8)`), bevor sie an SPI gesendet werden. Das Makro `GFX_RGB565(r,g,b)` packt 5/6/5 Bits.

**Pixelschreibpfad des Snapshots** (`snap_write`): Empfängt byte-getauschte Pixeldaten (so, wie sie an SPI gesendet werden), tauscht jedes Pixel zurück zu nativem RGB565, führt dann ein `fseek` auf die richtige Dateiposition (`8 + row × SCREEN_WIDTH × 2 + col × 2`) aus und schreibt. So kann aufgezeichnet werden, während der Bildschirm gleichzeitig angesteuert wird.

---

### `touch.c` / `touch.h` — Treiber für XPT2046 resistiven Touch

Anders als bei [`esp32_2432s028r`](esp32_2432s028r.md), das eine dedizierte bit-manipulierte SPI-Bus für den XPT2046 verwendet, führt der ESP32-3248S035R den XPT2046 an **denselben Hardware-SPI-Bus** wie der ST7796 an, mit eigener CS-Pin (`TOUCH_SPI_CS_PIN`). Das Touch-Gerät wird als zweiter SPI-Slave über `spi_bus_add_device()` hinzugefügt, nachdem `st7796_init()` den Bus initialisiert hat.

#### Datentypen

```c
typedef struct {
    bool    pressed;   // true if touch detected above pressure threshold
    int16_t x;         // calibrated screen X coordinate [0, SCREEN_WIDTH)
    int16_t y;         // calibrated screen Y coordinate [0, SCREEN_HEIGHT)
} touch_point_t;
```

#### Datenfluss beim Lesen des Touch

```mermaid
sequenceDiagram
    participant Main as main.c-Schleife
    participant Touch as touch.c
    participant SPI as SPI-Master (TFT_HOST)
    participant XPT as XPT2046-IC

    Main->>Touch: touch_read()
    Touch->>SPI: read_reg12(0xB0) Z1
    SPI->>XPT: [0xB0, 0x00, 0x00] (TOUCH_CS aktiv)
    XPT-->>SPI: rx[1:2] → z1 = (rx[1]<<8 | rx[2]) >> 3
    Touch->>SPI: read_reg12(0xC0) Z2
    XPT-->>SPI: z2
    Touch->>Touch: z = z1 + 4095 - z2\nz < 300 → nicht gedrückt, return
    Touch->>SPI: read_reg12(0xD0) X
    XPT-->>SPI: raw_x (12-Bit-ADC)
    Touch->>SPI: read_reg12(0x90) Y
    XPT-->>SPI: raw_y (12-Bit-ADC)
    Touch->>Touch: SWAP_XY-/MIRROR-Flags anwenden\ncalibrate() → Pixelkoordinaten
    Touch-->>Main: touch_point_t {pressed=true, x, y}
```

**Druckerfassung**: Verwendet die Formel `z = Z1 + 4095 − Z2`. Ein Schwellwert von 300 unterscheidet echte Berührungen von Rauschen.

**Kalibrierung** (`calibrate()`): Lineare Abbildung vom rohen 12-Bit-ADC-Bereich `[TOUCH_CALIBRATION_X_MIN, TOUCH_CALIBRATION_X_MAX]` auf Bildschirm-Pixel `[0, SCREEN_WIDTH]`. Konstanten und Swap-/Spiegel-Flags sind in `hw_config.h` definiert.

**`read_reg12(cmd)`**: Eine Full-Duplex-24-Bit-Transaktion — ein Befehlsbyte, gefolgt von zwei Dummy-Bytes — taktet die 16-Bit-Antwort ein, danach extrahiert `>> 3` den 12-Bit-ADC-Wert. Das entspricht der Konvention, die im Haupt-BSP in `touch_xpt2046_def.h::touch_xpt2046_spi_read_reg12` verwendet wird.

> **Resistiv vs kapazitiv**: Die `-r`-Variante benötigt Kalibrierungskonstanten und Druckerfassung. Die kapazitive `-c`-Variante ([esp32_3248s035c_factory.md](esp32_3248s035c_factory.md)) meldet Pixelkoordinaten direkt und benötigt keine Kalibrierung.

---

### `buttons.c` — GPIO-Button-Treiber

Unterstützt bis zu drei Buttons (`BTN_1`, `BTN_2`, `BTN_3`), die über `hw_config.h` auf GPIO-Pins gemappt sind. Auf dem ESP32-3248S035R sind alle Button-Pins `GPIO_NUM_NC`.

| Funktion | Beschreibung |
|---|---|
| `buttons_init()` | `pin_mask` berechnen; GPIO-Konfiguration komplett überspringen, wenn die Maske 0 ist |
| `button_is_pressed(btn)` | Gibt `true` zurück, wenn der GPIO-Pegel LOW ist (active-low); schützt vor ungültigen Pins |
| `button_wait_press(timeout_ms)` | Abfrage im 20-ms-Intervall; Debounce 50 ms; auf Loslassen warten; gibt ID oder `BTN_NONE` zurück. `timeout_ms=0` bedeutet unbegrenzt. |
| `pin_bit(gpio_num)` | Gibt `1ULL << pin` zurück, wenn gültig, sonst `0ULL` — vermeidet undefiniertes Verhalten durch negative Shifts bei `GPIO_NUM_NC` |

Der 100-ms-Timeout in der Hauptschleife hält Encoder- und Touch-Abfrage reaktionsfähig, auch wenn kein Button gedrückt ist.

---

### `encoder.c` — Drehgeber-Treiber

Verwendet die **PCNT**-Peripherie (Pulszähler) von ESP-IDF zur Quadratur-Dekodierung. Zwei Kanäle werden konfiguriert:
- **Kanal A**: Flanken an `ENCODER_A_PIN`, Pegel von `ENCODER_B_PIN`
- **Kanal B**: Flanken an `ENCODER_B_PIN`, Pegel von `ENCODER_A_PIN`

Quadratur-Dekodierung: Kanal A erhöht sich bei steigender Flanke, wenn B niedrig ist, und verringert sich bei fallender Flanke; Kanal B kehrt das um. Ein Glitch-Filter von 1000 ns entspricht der PCNT-Konfiguration der Haupt-Firmware.

`encoder_read()` gibt die seit dem letzten Aufruf angesammelten **Rasterclicks** (`raw_count / PULSES_PER_DETENT`, Standard 4) zurück und löscht danach den Zähler. In der Hauptschleife wird eine Drehung im Uhrzeigersinn zu `menu_move(-1)` (nach oben) und eine Drehung gegen den Uhrzeigersinn zu `menu_move(+1)` (nach unten).

Auf dem ESP32-3248S035R sind beide Encoder-Pins `GPIO_NUM_NC`: `encoder_init()` gibt sofort `ESP_OK` zurück und `encoder_read()` gibt immer 0 zurück.

---

### `buzzer.c` — Bit-Bang-Buzzer

Erzeugt einen kurzen Piepton als Rechtecksignal durch direktes Umschalten des GPIO (kein PWM/LEDC). Parameter: 2700 Hz, 40 ms Dauer (~108 Halbperioden). `buzzer_beep_short()` verwendet `esp_rom_delay_us()` — ein **blockierender Aufruf (~40 ms)**, der nur für die Rückmeldung bei Touch-Betätigung verwendet wird, wo ein kurzer Stillstand akzeptabel ist.

Auf dem ESP32-3248S035R ist `BUZZER_PIN` `GPIO_NUM_NC` — beide Funktionen sind durch `GPIO_IS_VALID_GPIO()` geschützt und werden zu lautlosen No-Ops.

---

### `sdcard.c` — SPI-SD-Karten-Treiber

Mountet ein FAT-Dateisystem auf der SD-Karte über `sdspi_host`. Der SPI-Bus wird einmal initialisiert (Flag `spi_bus_inited`) und über Mount-/Unmount-Zyklen hinweg wiederverwendet. Der SD-SPI-Host (`SD_SPI_HOST`) ist vom Display-Host (`TFT_HOST`) getrennt.

| Funktion | Beschreibung |
|---|---|
| `sdcard_mount()` | SPI-Bus initialisieren (einmalig), Geräte-CS und Frequenz konfigurieren, `esp_vfs_fat_sdspi_mount()` unter `/sdcard` aufrufen |
| `sdcard_unmount()` | `esp_vfs_fat_sdcard_unmount()` aufrufen, `card = NULL` setzen; der SPI-Bus bleibt initialisiert, um nicht in den TFT-SPI einzugreifen |

Nach einem erfolgreichen Mount funktioniert die Standard-POSIX-Datei-Ein-/Ausgabe unter `/sdcard/`. Auf diese Weise wird auf alle Firmware- und Ressourcendateien zugegriffen.

---

### `factory_log.h` — Debug-Log-Gate

Ein Log-Gate zur Compile-Zeit, das unabhängig von den `sdkconfig`-Log-Leveln über die CMake-Option `ENABLE_FACTORY_DEBUG_LOG` gesteuert wird.

```c
// Enabled only when ENABLE_FACTORY_DEBUG_LOG=ON
#if FACTORY_LOG_LEVEL
    #define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
    #define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`factory_log_silence_sd_stack()` stummt zur Laufzeit 8 SD/FAT/SDMMC-Log-Tags über `esp_log_level_set(..., ESP_LOG_NONE)` stumm. Dies ist in Debug-Builds erforderlich (`FACTORY_LOG_LEVEL=1` hebt die Log-Obergrenze der sdkconfig an), um zu verhindern, dass die interne Protokollierungstiefe des SD-Stacks die eigenen Logs der Factory-App verdeckt. Wird als allererste Operation in `app_main()` aufgerufen.

---

## Mechanismus für OTA-Daten-Backup und -Wiederherstellung

Das kritischste Invarianz des Wiederherstellungssystems. Das Zusammenspiel zwischen der Haupt-Firmware und der Factory-App muss perfekt symmetrisch sein.

```mermaid
sequenceDiagram
    participant Main as Haupt-Firmware\n(esp444.cpp)
    participant Flash as SPI-Flash
    participant Factory as Factory-App\n(restore_otadata_from_backup)

    Note over Main: Benutzer löst [ESP444]FACTORY aus
    Main->>Flash: Aktuelle otadata-Einträge lesen (0x10000, 64B)
    Main->>Flash: Eintrag 1 in Sicherungssektor schreiben (0xB000, 32B)
    Main->>Flash: Eintrag 2 in Sicherungssektor schreiben (0xB000+32, 32B)
    Main->>Flash: Magic-Wert 0xAA55AA55 bei (0xB000+0x40) schreiben
    Main->>Flash: esp_ota_set_boot_partition("factory")
    Main->>Main: esp_restart()

    Note over Factory: app_main() - erste Operation
    Factory->>Flash: Magic-Wert bei (0xB000+0x40) lesen
    Flash-->>Factory: 0xAA55AA55 → Sicherung vorhanden
    Factory->>Flash: Eintrag 1 lesen (0xB000, 32B)
    Factory->>Flash: entry2 lesen (0xB000+32, 32B)
    Factory->>Flash: otadata-Sektor 0 löschen (0x10000, 4KB)
    Factory->>Flash: otadata-Sektor 1 löschen (0x11000, 4KB)
    Factory->>Flash: entry1 schreiben → 0x10000
    Factory->>Flash: entry2 schreiben → 0x11000
    Factory->>Flash: Backup-Sektor löschen (0xB000, 4KB)
    Note over Factory: otadata vollständig wiederhergestellt - sicher bei Stromausfall
```

**Checkliste der Einschränkungen für `OTADATA_BACKUP_OFFSET` (`0xB000`)**:
- Nach dem Ende des Bootloaders ✓
- Vor der Partitionstabelle (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`) ✓
- Keine Überschneidung mit Partitionen (erste Partition = NVS bei 0xD000) ✓
- 4-KB-ausgerichtet ✓

**`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`** muss in der `sdkconfig` der Factory-App gesetzt sein. `esp_flash_erase_region(NULL, 0xB000, ...)` zielt auf eine Adresse unterhalb der ersten Partition — ESP-IDF bricht dies standardmäßig ab.

> **Hinweis zum Portieren:** Wenn diese Factory-App an ein neues Board angepasst wird, muss `OTADATA_BACKUP_OFFSET` für das Flash-Layout dieses Boards neu berechnet werden, und **derselbe Wert** muss sowohl in dieser Datei als auch in `esp444.cpp` der Haupt-Firmware stehen.

---

## Unterschiede zur kapazitiven Variante (`esp32_3248s035c`)

| Aspekt | `esp32_3248s035r` (dieses Modul) | `esp32_3248s035c` |
|---|---|---|
| Touch-Controller | XPT2046 (resistiv, SPI) | Kapazitiv (I²C oder dediziertes SPI) |
| Touch-SPI-Bus | **Geteilt** mit dem Display (TFT_HOST, zweiter CS-Pin) | Eigene Schnittstelle |
| Touch-Kalibrierung | `calibrate()` lineares Umskalieren anhand der ADC-Konstanten aus `hw_config.h` | Nicht erforderlich |
| Druckerkennung | `z = Z1 + 4095 − Z2`, Schwellwert 300 | Nicht anwendbar |
| `touch_init()` | `spi_bus_add_device()` auf TFT_HOST | Andere Initialisierung |
| Display-Treiber (`st7796.c`) | MADCTL `0x88`, Y-Spiegelung über `rotation_map[]` | Gleiche Ausrichtungslogik |
| Eigener Bootloader | Keiner | Keiner |
| `main.c`, `gfx.c`, `buttons.c`, `encoder.c`, `buzzer.c`, `sdcard.c` | Identisch mit `esp32_3248s035c` | Identisch mit `esp32_3248s035r` |

> **Siehe auch:** [`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)

## Integration in das Build-System

> **Siehe auch:** [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) für das vollständige Build-System der Variante.

Die Factory-Anwendung wird aus `boards/esp32_3248s035r/Factory/` als separates ESP-IDF-Projekt über `build_scripts/build_one.py` erstellt. Wichtige CMake-Optionen:

| CMake-Option | Standard | Wirkung |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON: setzt `FACTORY_LOG_LEVEL=1`, aktiviert `FACTORY_LOGD`, erhöht die Obergrenze der Log-Ausgabe in sdkconfig |
| `ENABLE_SNAPSHOT` | OFF | ON: aktiviert den GPIO0-Snapshot-Trigger und alle `gfx_snapshot_*`-Funktionen; erfordert eine SD-Karte |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Muss OFF bleiben — dieses Board hat keine physische Taste, die beim Booten gedrückt werden kann |

`build_variant()` in `common.py` führt CMake aus, generiert die UI-Ressourcen, kopiert die Factory-Artefakte in das Installationsverzeichnis, packt das `ui_resources_kit` und protokolliert die Größen der Binärdateien.

---

## Beziehung zu anderen Modulen

```mermaid
graph TD
    FACTORY["esp32_3248s035r_factory\n(dieses Modul)"]

    BSP["esp32_3248s035r_bsp\nBSP der Haupt-Firmware:\nboard_init, LVGL, Steuerungsereignisse"]
    BUILD["esp32_3248s035r_build_scripts\nVarianten-Builder"]
    SIBLING_C["esp32_3248s035c_factory\nVariante mit kapazitivem Touch\n(gleiche Menü-/Gfx-Logik)"]
    PIBOT["pibot_pendant_v1_0_factory_app\nReferenzimplementierung\n(physische Tasten/Encoder/Buzzer)"]
    DISP_DRV["display_spi_drivers\nGemeinsamer disp_st7796-Herbertreiber\n(nur Haupt-Firmware)"]
    TOUCH_DRV["touch_drivers\ntouch_xpt2046-Herbertreiber\n(nur Haupt-Firmware)"]
    DOCS_FACTORY["docs/Factory/\nDokumentation zur Factory-App und zum Bootloader"]

    FACTORY -->|"spiegelt Pin-/Kalibrierungskonfiguration"| BSP
    FACTORY -->|"erstellt von"| BUILD
    FACTORY -->|"identisches Menü/Gfx,\nanderer Touch-Treiber"| SIBLING_C
    FACTORY -->|"abgeleitet von\n(ergänzt Touch-Navigation)"| PIBOT
    FACTORY -.->|"Eigenständige Neuimplementierung von"| DISP_DRV
    FACTORY -.->|"Eigenständige Neuimplementierung von"| TOUCH_DRV
    FACTORY -->|"Referenz"| DOCS_FACTORY
```

- **[`esp32_3248s035r_bsp.md`](esp32_3248s035r_bsp.md)**: BSP der Haupt-Firmware für dieselbe Hardware — enthält LVGL, `board_init()`, `touch_calibrate()` und `control_events_init()`. Die Factory-App vermeidet diese Abhängigkeit bewusst.
- **[`esp32_3248s035c_factory.md`](esp32_3248s035c_factory.md)**: Die Factory-App des Schwester-Boards mit kapazitivem Touch. Nur `touch.c` (und geringfügige Details zur Ausrichtung) unterscheiden sich.
- **[`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md)**: Die Referenzimplementierung, die das gemeinsame Recovery-Muster etabliert hat. Physische Tasten, Encoder und Summer sind auf diesem Board vorhanden; die Version für den 3248S035R behält diese Codepfade über `GPIO_IS_VALID_GPIO()`-Abfragen als stille No-Ops bei.
- **[`display_spi_drivers.md`](display_spi_drivers.md)**: Der gemeinsame `disp_st7796`-ESP-LCD-Vendor-Treiber, der von der Haupt-Firmware verwendet wird. Die `st7796.c` der Factory-Version implementiert dieselbe Initialisierungssequenz ohne dieses Framework neu.
- **[`touch_drivers.md`](touch_drivers.md)**: Der `touch_xpt2046`-Vendor-Treiber, der vom Haupt-BSP verwendet wird. Die `touch.c` der Factory-Version ist eine einfachere Neuimplementierung mit einfachem `spi_master`.
