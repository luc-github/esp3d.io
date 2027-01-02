---
title: "esp32_3248s035c — Factory-Recovery-Anwendung"
---

# esp32_3248s035c — Factory-Recovery-Anwendung

## Einführung

Das Modul `esp32_3248s035c_factory` ist die **autarke Recovery-Firmware** für das Board ESP32-3248S035C — ein kapazitives TFT-Panel mit Touch und 320×480 Pixel. Es befindet sich vollständig in `boards/esp32_3248s035c/Factory/` und wird als separates ESP-IDF-Projekt kompiliert, völlig unabhängig von der Firmware des Haupt-Handbediengeräts.

Anders als Boards mit physischen Recovery-Tasten (z. B. `pibot_pendant_v1_0`) hat der ESP32-3248S035C **keine physischen Tasten, die auf GPIO-Ebene verdrahtet sind** (`BUTTON_n_PIN = GPIO_NUM_NC`). Die Recovery wird ausschließlich über den **Softwarebefehl `[ESP444]FACTORY`** der Hauptfirmware aufgerufen, der die OTA-Daten sichert und die Boot-Partition wechselt. Die Factory-Anwendung stellt diese Sicherung beim Start wieder her, bevor sie die per Touch navigierbare Menüanzeige anzeigt.

**Wichtige Aufgaben:**
- Wiederherstellen der OTA-Partitionsdaten, die von der Hauptfirmware vor dem Aufruf geschrieben wurden
- Anzeigen eines per Touch navigierbaren Recovery-Menüs auf dem ST7796-Display
- Flashen von Firmware-Updates von der SD-Karte (`esp3dfw.bin` → `app0` / `app1`)
- Flashen von UI-Ressourcen-Updates von der SD-Karte (`ui_resources.bin` → `ui_resources`)
- Neustart in die ausgewählte OTA-Partition auf Anforderung

---

## Hardwareprofil

| Merkmal | Detail |
|---|---|
| SoC | ESP32 (Singlecore-PCNT, kein PSRAM) |
| Display | ST7796 SPI-TFT — 320 × 480 px, Hochformat |
| Touch | GT911 kapazitiv (I2C) — Koordinaten vom IC vorkalibriert |
| Physische Tasten | **Nicht vorhanden** — `BUTTON_1/2/3_PIN = GPIO_NUM_NC` |
| Drehgeber | **Nicht vorhanden** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Summer | **Nicht vorhanden** — `BUZZER_PIN = GPIO_NUM_NC` |
| SD-Karte | SPI (eigener Host, getrennt vom Display-SPI) |
| Schrift | Bitmap 11 × 21 px (`font11x21`) |
| Eigener Bootloader | **Nein** — Boot-Zugang nur softwareseitig über `[ESP444]` |

> **Stub-Muster für Peripherie:** Die Treiber für Tasten, Drehgeber und Summer werden in `app_main` genau so initialisiert und abgefragt wie auf Boards, die diese Bauteile _tatsächlich_ haben. Jeder Treiber prüft auf `GPIO_NUM_NC` und bleibt dann ein sicherer No-op. Dadurch bleibt der Factory-Quellbaum über alle Board-Varianten hinweg identisch, mit minimalem `#ifdef`-Aufwand.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Factory["Factory App - boards/esp32_3248s035c/Factory/"]
        MAIN["main.c\napp_main · Menüsystem\nOTA-Aktionen · UI-Zeichnung"]
        GFX["gfx.c\nPixeldarstellung\nSnapshot-Aufnahme"]
        ST7796["st7796.c\nSPI-Display-Treiber"]
        TOUCH["touch.c\nGT911-Polling-Wrapper"]
        SDCARD["sdcard.c\nSPI-SD-VFS-Einbindung"]
        BUTTONS["buttons.c\nGPIO-Stubs (NC)"]
        ENCODER["encoder.c\nPCNT-Stubs (NC)"]
        BUZZER["buzzer.c\nGPIO-Stubs (NC)"]
        FACTLOG["factory_log.h\nDebug-Log-Schalter"]
    end

    subgraph Shared["Gemeinsame Hardware-Treiber"]
        GT911["touch_gt911\nhardware/common/drivers"]
        I2C["bus_i2c\nhardware/common/drivers"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        OTA["esp_ota_ops"]
        FLASH["esp_flash / esp_partition"]
        SPI["SPI-Master-Treiber"]
        VFS["esp_vfs_fat / sdspi"]
        PCNT["pulse_cnt"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> FACTLOG
    MAIN --> OTA
    MAIN --> FLASH

    GFX --> ST7796
    ST7796 --> SPI

    TOUCH --> GT911
    GT911 --> I2C

    SDCARD --> VFS
    ENCODER --> PCNT
```

---

## Komponentenbeziehungen

```mermaid
graph LR
    subgraph "Rendering-Pipeline"
        MAIN_DRAW["draw_menu()\ndraw_progress()\ndraw_result()"]
        GFX_API["gfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_string"]
        LINEBUF["Statisches line_buf[320]\n(vermeidet Heap-Allokierung)"]
        GFX_FLUSH["gfx_flush()\n(intern)"]
        ST7796_FLUSH["st7796_flush()\nSPI-Chunk-Schreiben"]
        SNAP_WRITE["snap_write()\nDatei-Pixel-Spiegelung"]
    end

    MAIN_DRAW --> GFX_API
    GFX_API --> LINEBUF
    GFX_API --> GFX_FLUSH
    GFX_FLUSH --> ST7796_FLUSH
    GFX_FLUSH -.->|"ENABLE_SNAPSHOT"| SNAP_WRITE

    subgraph Eingabe-Pipeline
        LOOP["Hauptschleife"]
        ENC["encoder_read()"]
        BTN["button_wait_press()"]
        TCH["touch_read()"]
        HIT["touch_hint_hit_test()"]
        DISPATCH["dispatch_button()"]
    end

    LOOP --> ENC
    LOOP --> BTN
    LOOP --> TCH
    TCH --> HIT
    HIT --> DISPATCH
    ENC --> DISPATCH
    BTN --> DISPATCH
```

---

## Start- und Initialisierungsablauf

Die Funktion `app_main` folgt einer strikten Reihenfolge. OTA-Daten müssen **vor** jeder Initialisierung des Displays oder der Peripherie wiederhergestellt werden, um einen korrekten Partitionszustand zu gewährleisten, selbst wenn das Gerät während der Recovery-Sitzung stromlos gemacht und wieder eingeschaltet wird.

```mermaid
sequenceDiagram
    participant FW as Haupt-Firmware<br/>(esp444.cpp)
    participant BL as Bootloader
    participant APP as app_main

    FW->>FW: Backup der otadata → 0xB000
    FW->>BL: esp_ota_set_boot_partition("factory")
    FW->>FW: esp_restart()
    BL->>APP: factory-Partition booten

    APP->>APP: factory_log_silence_sd_stack()
    APP->>APP: restore_otadata_from_backup()
    note over APP: Magic lesen @ 0xB040<br/>Wiederherstellen → 0x10000<br/>Backup-Sektor löschen

    APP->>APP: st7796_init() + Hintergrundbeleuchtung EIN
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init()
    APP->>APP: touch_init() [GT911 über I2C]
    APP->>APP: buzzer_init()

    APP->>APP: app0/app1-Partitionen erkennen
    APP->>APP: probe_sd_files()
    note over APP: SD einbinden, prüfen<br/>esp3dfw.bin & ui_resources.bin<br/>SD aushängen

    APP->>APP: menu_items[] erstellen
    APP->>APP: draw_menu()
    APP->>APP: Haupt-Event-Schleife starten
```

---

## OTA-Backup-/Wiederherstellungsmechanismus

Dieser Mechanismus stellt sicher, dass das Board auch nach einem Stromausfall während der Recovery zur korrekten OTA-Anwendung zurückkehren kann. Die Haupt-Firmware schreibt das Backup; die Factory-App liest es und stellt es wieder her.

```mermaid
flowchart TD
    A["Hauptfirmware empfängt\n[ESP444]FACTORY"] --> B["esp444.cpp:\notadata lesen → 0x10000\nBackup schreiben → 0xB000\nMagic 0xAA55AA55 @ 0xB040 schreiben"]
    B --> C["esp_ota_set_boot_partition('factory')\nesp_restart()"]
    C --> D["Factory app_main():\nrestore_otadata_from_backup()"]
    D --> E{Magic @ 0xB040\n== 0xAA55AA55?}
    E -- Nein --> F["Wiederherstellung überspringen\n(kein Backup vorhanden)"]
    E -- Ja --> G["Einträge von 0xB000 lesen"]
    G --> H{Beide Einträge\nalle 0xFF?}
    H -- Ja --> I["Schreiben überspringen\n(Backup war leer)"]
    H -- Nein --> J["0x10000 löschen (2 Sektoren)\nEinträge zurückschreiben"]
    J --> K["Backup-Sektor 0xB000 löschen\n(doppeltes Wiederherstellen verhindern)"]
    I --> K
    F --> L["Initialisierung fortsetzen"]
    K --> L
```

> **Einschränkungen der Flash-Adressen (nicht ohne Neuberechnung ändern):**
>
> | Symbol | Wert | Rolle |
> |---|---|---|
> | `OTADATA_BACKUP_OFFSET` | `0xB000` | Speicherort des Backups |
> | `OTADATA_OFFSET` | `0x10000` | Tatsächlicher Speicherort der OTA-Daten |
> | `BACKUP_MAGIC_OFFSET` | `0x40` | Offset des Magic Words innerhalb des Backup-Sektors |
> | `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel zur Erkennung eines gültigen Backups |
>
> Der Backup-Sektor liegt zwischen dem Ende des Bootloaders und der Partitionstabelle (`0xC000`). Die `sdkconfig` der Factory-Version muss `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen, weil das Löschen unterhalb der ersten Partition von ESP-IDF normalerweise blockiert wird. Diese Werte müssen exakt mit `esp444.cpp` in der Haupt-Firmware übereinstimmen.

---

## Menüsystem

### Struktur

Das Menü ist eine einfache indizierte Liste von `menu_item_t`-Einträgen, die beim Start dynamisch anhand der erkannten Partitionen und des SD-Inhalts erstellt wird.

```c
typedef struct {
    const char *label;     // display text
    menu_action_t action;  // enum: BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | ...
    uint16_t color;        // RGB565 text color (when not selected)
} menu_item_t;
```

### Zur Laufzeit erstellte Elemente

| Bedingung | Hinzugefügtes Element |
|---|---|
| Immer | `Boot app0` |
| Partition `app1` vorhanden | `Boot app1` |
| Immer | `SD -> app0` |
| Partition `app1` vorhanden | `SD -> app1` |
| Immer | `SD -> resources` |

### Bildschirm-Layout (320 × 480 px)

```
┌──────────────────────────────┐  ← y=0
│  Recovery v1.x.x             │  y=13  (title, cyan)
│──────────────────────────────│  y=40  (separator)
│  Active: app0                │  y=53  (yellow)
│  SD: FW RES                  │  y=81  (SD indicators)
│──────────────────────────────│  y=104 (separator)
│ ▶ Boot app0                  │  y=111 (menu item 0, highlighted)
│   Boot app1                  │  y=151 (menu item 1)
│   SD -> app0                 │  y=191 (menu item 2)
│   SD -> app1                 │  y=231 (menu item 3)
│   SD -> resources            │  y=271 (menu item 4)
│                              │
│──────────────────────────────│  y=377 (separator before status)
│  Power off to cancel         │  y=384 (status / footer zone)
│──────────────────────────────│  y=417 (button bar separator)
│   [↑]      [↓]      [✓]    │  y=449 (circle icon centers)
└──────────────────────────────┘  ← y=480
```

### Touch-Navigation

Da dieses Board keine physischen Tasten hat, erstrecken sich drei virtuelle Tastenzonen über die gesamte untere Leiste (`y ≥ 417`). Die antippbaren Spalten sind deutlich breiter als die gezeichneten Kreise, um eine zuverlässige Touch-Erfassung zu gewährleisten.

```mermaid
flowchart LR
    subgraph "Untere Leiste (y ≥ 417)"
        Z1["Spalte 0..106\nBTN_1 = UP ↑"]
        Z2["Spalte 107..213\nBTN_2 = DOWN ↓"]
        Z3["Spalte 214..320\nBTN_3 = OK ✓"]
    end

    touch_read --> touch_hint_hit_test
    touch_hint_hit_test --> Z1 & Z2 & Z3
    Z1 & Z2 & Z3 --> dispatch_button
    dispatch_button --> menu_move & execute_selected_action
```

**Ablauf der Rückmeldung bei Touch-Betätigung:**
1. Gedrückten Kreis in `BTN_PRESSED_COLOR` (Violett) neu zeichnen
2. `buzzer_beep_short()` aufrufen — auf diesem Board stumm (Buzzer NC)
3. 80 ms Verzögerung für wahrnehmbare Bestätigung
4. Hinweisleiste auf die normalen Farben zurücksetzen
5. `dispatch_button(vbtn)` aufrufen

---

## Flash-Vorgänge auf der SD-Karte

Beide Vorgänge folgen dem gleichen Muster: einbinden → prüfen → in 1-KB-Chunks flashen → Ergebnisdatei umbenennen → Neustart.

```mermaid
flowchart TD
    subgraph "Firmware-Flash - action_sd_update(Beschriftung)"
        A1["sdcard_mount()"] --> B1{esp3dfw.bin\nvorhanden?}
        B1 -- Nein --> ERR1["show_status: Keine esp3dfw.bin"]
        B1 -- Ja --> C1["Größe ≤ Partitionsgröße prüfen"]
        C1 --> D1["draw_flashing_screen()"]
        D1 --> E1["esp_ota_begin()"]
        E1 --> F1["Schleife: fread 1 KB\n→ esp_ota_write()\n→ draw_progress()"]
        F1 --> G1["esp_ota_end()"]
        G1 --> H1["esp_ota_set_boot_partition(label)"]
        H1 --> I1["umbenennen → esp3dfw.ok\nesp_restart()"]
        G1 -- Fehler --> J1["esp_ota_abort()\numbenennen → esp3dfw.bad\ndraw_menu()"]
    end

    subgraph "Ressourcen-Flash - action_sd_update_res()"
        A2["sdcard_mount()"] --> B2{ui_resources.bin\nvorhanden?}
        B2 -- Nein --> ERR2["show_status: Keine ui_resources.bin"]
        B2 -- Ja --> B2H["16-Byte-Build-Header\nlesen und protokollieren\n('ESP3' + Variantenzeichenkette)"]
        B2H --> C2["Größe ≤ Partitionsgröße prüfen"]
        C2 --> D2["draw_flashing_screen()"]
        D2 --> E2["esp_partition_erase_range()\n(gesamte ui_resources-Partition)"]
        E2 --> F2["Schleife: fread 1 KB\n→ esp_partition_write()\n→ draw_progress()"]
        F2 --> I2["umbenennen → ui_resources.ok\nesp_restart()"]
        F2 -- Fehler --> J2["umbenennen → ui_resources.bad\ndraw_menu()"]
    end
```

**Lebenszyklus der SD-Datei:**

| SD-Datei | Bei Erfolg | Bei Fehler |
|---|---|---|
| `esp3dfw.bin` | Umbenannt → `esp3dfw.ok` | Umbenannt → `esp3dfw.bad` |
| `ui_resources.bin` | Umbenannt → `ui_resources.ok` | Umbenannt → `ui_resources.bad` |

Das Muster des Umbenennens nach dem Ergebnis verhindert ein versehentliches erneutes Flashen in der nächsten Recovery-Sitzung und hält gleichzeitig die Binärdatei für die Nachprüfung bereit.

**Build-Header von `ui_resources.bin`:** Die Ressource-Flash-Aktion liest die ersten 16 Bytes der Datei, bevor sie geflasht wird. Beginnt die Datei mit `ESP3`, werden die nächsten 12 Bytes als String der Variante protokolliert (`FACTORY_LOGD`). So kann eine Binärdatei der falschen Variante (falscher CNC-Firmware-Typ oder falscher Transport) früh erkannt werden, ohne dass das Flashen abgebrochen wird – dies ist derzeit lediglich eine Warnung im Log.

---

## Grafik-Subsystem

### Rendermodell

Alle Zeichnung erfolgt über einen einzelnen statischen Puffer `line_buf[320]` — keine dynamische Speicherallokierung. Jedes Zeichenprimitiv füllt den Puffer und ruft `gfx_flush()` auf, das die Daten über SPI an den ST7796 serialisiert und optional in die Snapshot-Datei spiegelt.

```mermaid
flowchart LR
    Primitive["gfx_hline / gfx_fill_rect\ngfx_draw_char / gfx_rect"] --> LineBuf["line_buf[320]\nBig-Endian RGB565"]
    LineBuf --> gfx_flush["gfx_flush(x0,y0,x1,y1,data,count)"]
    gfx_flush --> SPI["st7796_flush()\nSPI-DMA chunkweise"]
    gfx_flush -.->|"s_snap_file != NULL"| snap_write["snap_write()\nfseek + fwrite\nUn-Swap pro Pixel"]
```

**Hinweis zum Byte-Swap:** RGB565-Pixel werden für die SPI-Leitung big-endian gespeichert (`(color >> 8) | (color << 8)`). `snap_write` kehrt diesen Swap um, bevor in die Datei geschrieben wird, damit die rohe Capture-Datei native little-endian RGB565-Pixel enthält.

### Snapshot-System (`ENABLE_SNAPSHOT`)

Die Snapshot-Funktion ist eine Build-Option nur für Debug-Zwecke. Wenn sie aktiviert ist, löst das Drücken von **GPIO0** (die physische BOOT-Taste, getrennt von den virtuellen Tasten auf dem Bildschirm) eine Bildschirmaufnahme des gesamten Bildschirms auf die SD-Karte aus.

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0 (BOOT-Taste)
    participant snap as snapshot_check()
    participant gfx as gfx_snapshot_begin/end
    participant draw as Vollständiges Neuzeichnen
    participant SD as SD-Karten-Datei

    GPIO0->>snap: Pegel LOW erkannt
    snap->>snap: 50ms-Entprellung
    snap->>SD: sdcard_mount()
    snap->>snap: snap_find_next_number()
    snap->>gfx: gfx_snapshot_begin("/sdcard/snap001.raw")
    gfx->>SD: Header schreiben: [width:u32][height:u32]
    gfx->>SD: SCREEN_W×SCREEN_H×2 Bytes mit 0x00 vorfüllen
    snap->>draw: draw_menu() ODER draw_flashing_screen()+draw_progress()
    draw-->>gfx: Alle gfx_flush()-Aufrufe rufen auch snap_write() auf
    snap->>gfx: gfx_snapshot_end()
    gfx->>SD: fclose()
    snap->>GPIO0: Auf Loslassen warten + 50ms-Entprellung
```

**Format der Rohdatei:**

```
Offset   Size      Content
0        4 bytes   width  (uint32_t, little-endian) = 320
4        4 bytes   height (uint32_t, little-endian) = 480
8        307200 B  Raw RGB565 pixels, native endian, row-major
                   Total: 8 + 320×480×2 = 307,208 bytes
```

> Dateien können mit dem Tool `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` in PNG konvertiert werden (für alle Boards gemeinsam genutzt).

Während eines Flash-Vorgangs verfolgen `s_snap_in_flash = true` und `s_flash_last_percent` den aktuellen Zustand, sodass eine Aufnahme während des Flashens eine aussagekräftige Fortschrittsansicht anstelle eines veralteten Menüausschnitts erfasst.

---

## ST7796-Display-Treiber

Der Treiber in `st7796.c` ist eigenständig neu implementiert — ohne Abhängigkeit von `esp_lcd` oder `esp3d_log` — für einen minimalen Flächenbedarf der Factory-App. Die Init-Sequenz entspricht der gemeinsamen Komponente `hardware/common/drivers/disp_st7796`, die von der Haupt-Firmware verwendet wird. Siehe [display_spi_drivers](display_spi_drivers.md) für das Äquivalent in der Haupt-Firmware.

```mermaid
sequenceDiagram
    participant APP as st7796_init()
    participant SPI as ESP-IDF SPI-Master
    participant LCD as ST7796-Panel

    APP->>SPI: spi_bus_free() [früheren Zustand der Haupt-Firmware zurücksetzen]
    APP->>SPI: spi_bus_initialize(TFT_HOST)
    APP->>SPI: spi_bus_add_device(freq=TFT_SPI_FREQ_HZ)

    alt TFT_RST ist ein gültiger GPIO
        APP->>LCD: RST LOW 10ms → HIGH 120ms
    else TFT_RST == GPIO_NUM_NC
        APP->>LCD: CMD 0x01 (Software-Reset) + 150ms
    end

    APP->>LCD: CMD 0x11 (sleep out) + 120ms
    APP->>LCD: CMD 0x36 MADCTL = 0x48 (Hochformat, BGR)
    APP->>LCD: CMD 0x3A Pixelformat = 0x55 (RGB565)
    APP->>LCD: CMD 0xF0 / 0xE0 / 0xE1 (Gamma-Abstimmung)
    APP->>LCD: CMD 0x29 (Display EIN) + 50ms
```

**Pixel-Write (st7796_flush):**
- Legt den Spaltenadressbereich (0x2A) und den Zeilenadressbereich (0x2B) fest
- Sendet den Speicher-Schreibbefehl (0x2C)
- Überträgt die Pixeldaten in SPI-Polling-Chunks von ≤4096 Bytes

**Reset-Behandlung:** Bei dieser Board-Variante kann `TFT_RST` auf `GPIO_NUM_NC` gesetzt sein. Der Treiber erkennt dies zur Laufzeit über `GPIO_IS_VALID_GPIO()` und greift auf den ST7796-Software-Reset-Befehl (0x01) zurück, was dem Verhalten des gemeinsamen Treibers der Haupt-Firmware entspricht.

---

## GT911-Touch-Treiber

`touch.c` ist ein dünner Polling-Wrapper über der gemeinsamen Komponente `hardware/common/drivers/touch_gt911`. Anders als der resistive Zwilling (`esp32_3248s035r`), der eine Kalibrierung zur Laufzeit über `calibrate()` und rohe `read_reg12()`-Lesevorgänge erfordert, meldet der GT911 direkt vorkalibrierte, pixelgenaue Koordinaten. Die vollständige Treiber-API finden Sie unter [touch_drivers](touch_drivers.md).

```mermaid
flowchart LR
    touch_init --> bus_i2c_init
    touch_init --> touch_gt911_configure
    touch_read --> touch_gt911_read
    touch_gt911_read --> pt["touch_point_t\n{pressed, x, y}"]
```

Das `touch_gt911_config_t` gibt `TOUCH_SWAP_XY_FLAG`, `TOUCH_MIRROR_X_FLAG` und `TOUCH_MIRROR_Y_FLAG` aus `hw_config.h` direkt an den gemeinsamen Treiber weiter — ein Koordinaten-Remapping auf Ebene der Factory-App ist nicht erforderlich.

---

## Peripherie-Stubs

Der ESP32-3248S035C wird ohne physische Tasten, Encoder oder Summer ausgeliefert. Alle drei Treiber schützen gegen `GPIO_NUM_NC` mit demselben `pin_bit()`-Guard-Muster, das in der gesamten Codebasis verwendet wird:

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Dies verhindert eine Compile-Warnung wegen einer negativen Shift-Verschiebung bei `GPIO_NUM_NC` (= -1), wenn der Wert in Ausdrücken wie `1ULL << pin` verwendet wird. Die Treiber bleiben voll funktionsfähig, falls die Pins je bestückt werden.

| Verhalten | `buttons_init()` | `encoder_init()` | `buzzer_init()` |
|---|---|---|---|
| Pin-Maske = 0 | Frühzeitige Rückkehr, kein `gpio_config` | Frühzeitige Rückkehr (`!GPIO_IS_VALID_GPIO`) | Frühzeitige Rückkehr |
| Leseaufruf | `button_wait_press()` → `BTN_NONE` nach Timeout | `encoder_read()` → `0` | `buzzer_beep_short()` → sofortige Rückkehr |

---

## Factory-Log-System

`factory_log.h` bietet ein Compile-time-Debug-Gate, das unabhängig von den `sdkconfig`-Log-Leveln ist und über die CMake-Option `ENABLE_FACTORY_DEBUG_LOG` gesteuert wird.

| Build-Modus | `FACTORY_LOG_LEVEL` | Verhalten von `FACTORY_LOGD` |
|---|---|---|
| Produktion (`OFF`) | `0` | Wird nicht kompiliert (kein Overhead) |
| Debug (`ON`) | `1` | Erweitert sich zu `ESP_LOGI` |

`factory_log_silence_sd_stack()` ist der allererste Aufruf in `app_main`. Es stummelt die redseligen ESP-IDF-SD-Subsystem-Tags zur Laufzeit, damit diese die UART-Ausgabe nicht verschmutzen, selbst wenn `FACTORY_LOG_LEVEL=1` das sdkconfig-Log-Limit global auf INFO anhebt.

| Stummgeschalteter Tag | Subsystem |
|---|---|
| `sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common` | SD-Host-Treiber |
| `sdspi`, `sd_diskio` | SPI-SD-Schnittstelle |
| `vfs_fat_sdmmc`, `fatfs` | FAT-VFS-Schicht |

---

## Haupt-Ereignisschleife

```mermaid
flowchart TD
    START["Hauptschleife betreten"]
    SNAP{"ENABLE_SNAPSHOT:\nGPIO0 gedrückt?"}
    ENC["encoder_read()\ngibt ±1 Klick zurück"]
    BTN["button_wait_press(100ms)\ngibt auf diesem Board BTN_NONE zurück"]
    TCH["touch_read() - nicht blockierend"]
    HIT["touch_hint_hit_test(x, y)"]
    FEEDBACK["gedrückten Kreis zeichnen\nbuzzer_beep_short()\n80ms Verzögerung\nHinweise wiederherstellen"]
    DISPATCH["dispatch_button(btn)"]
    MENU_UP["menu_move(-1)"]
    MENU_DN["menu_move(+1)"]
    ACTION["execute_selected_action()"]

    START --> SNAP
    SNAP -- Ja --> snapshot_take --> ENC
    SNAP -- Nein --> ENC
    ENC -- enc gt 0 --> MENU_UP --> BTN
    ENC -- enc lt 0 --> MENU_DN --> BTN
    ENC -- enc eq 0 --> BTN
    BTN -- BTN_NONE --> TCH
    BTN -- BTN_1 oder BTN_2 oder BTN_3 --> DISPATCH
    TCH -- gedrückt und erneutes Drücken --> HIT
    HIT -- BTN_NONE --> START
    HIT -- BTN_1 oder BTN_2 oder BTN_3 --> FEEDBACK --> DISPATCH
    TCH -- nicht gedrückt oder gehalten --> START
    DISPATCH -- BTN_1 --> MENU_UP --> START
    DISPATCH -- BTN_2 --> MENU_DN --> START
    DISPATCH -- BTN_3 --> ACTION --> START
```

Das 100-ms-Timeout von `button_wait_press` auf einem Board ohne physische Tasten ist beabsichtigt — es stellt ein nicht blockierendes Abfrageintervall bereit, das den Encoder reaktionsfähig hält, während der Tasten-Treiber bei jedem Aufruf sofort `BTN_NONE` zurückgibt.

---

## Vergleich mit ähnlichen Boards

| Merkmal | `esp32_3248s035c` (dieses) | `esp32_3248s035r` | `pibot_pendant_v1_0` |
|---|---|---|---|
| Display | ST7796 SPI 320×480 | ST7796 SPI 320×480 | ILI9341 SPI 240×320 |
| Touch | GT911 kapazitiv (keine Kalibrierung) | XPT2046 resistiv + `calibrate()` | FT5x06 kapazitiv |
| Physische Tasten | Keine (NC) | Keine (NC) | Physischer GPIO |
| Drehgeber | Keine (NC) | Keine (NC) | Physischer PCNT |
| Buzzer | Keine (NC) | Keine (NC) | Physischer GPIO |
| Benutzerdefinierter Bootloader | **Nein** | **Nein** | **Ja** |
| Wiederherstellungszugang | `[ESP444]` nur softwareseitig | `[ESP444]` nur softwareseitig | Taste beim Booten gedrückt halten ODER `[ESP444]` |
| Schriftgröße | 11 × 21 px | 11 × 21 px | 8 × 16 px (Referenzskala) |
| Snapshot-Auslöser | GPIO0 (BOOT-Taste) | GPIO0 (BOOT-Taste) | GPIO0 (BOOT-Taste) |

---

## Dateireferenz

| Datei | Zweck |
|---|---|
| `Factory/main/main.c` | Einstiegspunkt, Menüsystem, OTA-Aktionen, gesamte UI-Zeichnung |
| `Factory/main/gfx.c` | Grafikprimitive, Rendern von Schriften, Snapshot-Aufnahme |
| `Factory/main/st7796.c` | Unabhängiger ST7796-SPI-Treiber (Init, Flush, Hintergrundbeleuchtung) |
| `Factory/main/touch.c` | GT911-I2C-Polling-Wrapper |
| `Factory/main/touch.h` | Typdefinition von `touch_point_t` |
| `Factory/main/sdcard.c` | SPI-Einhängen/Aushängen der SD-Karte über VFS FAT |
| `Factory/main/buttons.c` | GPIO-Tasten-Treiber (No-Op-Stub auf diesem Board) |
| `Factory/main/buzzer.c` | Buzzer-Treiber mit Bit-Banging (No-Op-Stub auf diesem Board) |
| `Factory/main/encoder.c` | PCNT-Quadraturdecoder (No-Op-Stub auf diesem Board) |
| `Factory/main/factory_log.h` | Debug-Gate zur Compile-Zeit + Dämpfer für den SD-Stack |
| `Factory/main/hw_config.h` | Board-spezifische GPIO/SPI/I2C-Pin-Definitionen |
| `Factory/main/version.h` | Firmware-Versionsstring |

---

## Verwandte Dokumentation

- [esp32_3248s035c_bsp](esp32_3248s035c_bsp.md) — BSP für die Haupt-Firmware des Handbediengeräts auf diesem Board (LVGL, GT911-Touch, Steuerungsereignisse)
- [esp32_3248s035c_build_scripts](esp32_3248s035c_build_scripts.md) — Build-Varianten-Skripte für dieses Board
- [esp32_3248s035r_factory](esp32_3248s035r_factory.md) — Ähnliches Board mit resistivem Touch und XPT2046-Kalibrierung
- [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) — Referenzimplementierung mit benutzerdefiniertem Bootloader, ILI9341 und physischen Tasten
- [display_spi_drivers](display_spi_drivers.md) — Gemeinsame ST7796-/ILI9341-Treiber, die von der Haupt-Firmware verwendet werden
- [touch_drivers](touch_drivers.md) — Gemeinsame GT911-/XPT2046-Treiberkomponenten
- `docs/Factory/` — Designhinweise für Factory-App und Bootloader
- `docs/guides/board_build_guidelines.md` — Verfahren zum Bauen und Flashen von Boards
- `docs/guides/ui_resources_guide.md` — Wie man `ui_resources.bin` baut und flasht
