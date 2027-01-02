---
title: "esp32s3_hmi43v3_factory_app — Factory-/Recovery-Anwendung"
---

# esp32s3_hmi43v3_factory_app — Factory-/Recovery-Anwendung

## Einführung

Die `esp32s3_hmi43v3_factory_app` ist eine eigenständige Recovery-Firmware für das
ESP32-S3 HMI 4.3"-Board. Sie belegt die OTA-Partition `factory` und läuft, wenn die
Haupt-Firmware des Handbediengeräts einen Recovery-Boot über den Softwarebefehl
`[ESP444]FACTORY` auslöst. Die Anwendung stellt ein per Touch navigierbares Menü
bereit, das jeden OTA-Slot booten, neue Firmware von einer SD-Karte flashen und die
UI-Ressourcenpartition aktualisieren kann — alles ohne eine PC-Verbindung zu
benötigen.

Dieses Board hat **keine physischen Tasten, keinen Drehgeber und keinen Buzzer**. Jede
Navigationsaktion erfolgt über drei virtuelle Symbole auf dem Bildschirm, die in einer
festen Hinweisleiste am unteren Rand des Displays dargestellt und vom kapazitiven
Touch-Controller FT5x06 angesteuert werden. Der Hardware-Treibercode für Tasten,
Encoder und Buzzer bleibt unverändert von den Schwester-Boards übernommen (siehe
[pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)) und bleibt
wirkungslos (no-op), wenn alle Pins `GPIO_NUM_NC` sind.

---

## Modulübersicht

| Eigenschaft | Wert |
|---|---|
| Ziel-MCU | ESP32-S3 |
| Display-Controller | RM68120, 16-Bit-i80-Bus (8080 parallel) |
| Ausrichtung des physischen Panels | 480 × 272 Querformat |
| Logische Zeichenfläche (im Gehäuse um 90° gedreht) | 272 × 480 Hochformat |
| Touch-Controller | FT5x06 (I2C) |
| IO-Expander | TCA9554 (I2C) — Hintergrundbeleuchtung aktivieren, Touch-Reset |
| Physische Tasten | **Keine** (alle `GPIO_NUM_NC`) |
| Drehgeber | **Keiner** (alle `GPIO_NUM_NC`) |
| Buzzer | **Keiner** (`GPIO_NUM_NC`) |
| SD-Karten-Schnittstelle | SPI (`SD_SPI_HOST`) |
| Einstieg in die Recovery | Nur Software-Trigger (Befehl `[ESP444]FACTORY` der Haupt-Firmware) |
| Hook für einen eigenen Bootloader | **Keiner** — `ENABLE_CUSTOM_BOOT_LOADER` ist deaktiviert |
| Ersteller des OTA-Backups | Haupt-Firmware (`esp444.cpp`) |
| Snapshot-Debug-Funktion | Optional (`ENABLE_SNAPSHOT`), Trigger über GPIO0 |

---

## Architektur

```mermaid
graph TD
    subgraph "Main Firmware (beliebiges Ziel)"
        ESP444["[ESP444]FACTORY-Befehl\n(esp444.cpp)"]
        BACKUP["otadata-Backup → 0xB000\n(esp_flash_write)"]
        SETBOOT["Boot-Partition festlegen → factory\n(esp_ota_set_boot_partition)"]
    end

    subgraph "Factory-Partition - esp32s3_hmi43v3_factory_app"
        APPMAIN["app_main()"]
        RESTORE["restore_otadata_from_backup()\nLiest 0xB000, schreibt 0x10000 erneut\nLöscht den Backup-Sektor"]
        HW_INIT["Hardware-Initialisierung\n(I2C → TCA9554 → RM68120 → GFX → Touch)"]
        MENU["Wiederherstellungsmenü\ndraw_menu()"]
        INPUT["Eingabeschleife\n(Touch / Encoder / Tasten)"]

        subgraph "Actions"
            BOOT["action_boot_partition(label)\nesp_ota_set_boot_partition + Neustart"]
            FWFLASH["action_sd_update(label)\nSD → OTA-API → Neustart"]
            RESFLASH["action_sd_update_res()\nSD → esp_partition_write → Neustart"]
        end
    end

    ESP444 --> BACKUP --> SETBOOT --> APPMAIN
    APPMAIN --> RESTORE
    RESTORE --> HW_INIT
    HW_INIT --> MENU
    MENU --> INPUT
    INPUT --> BOOT
    INPUT --> FWFLASH
    INPUT --> RESFLASH
```

---

## Komponentenreferenz

```mermaid
graph LR
    subgraph "Quellcode der Factory-App  boards/esp32s3_hmi43v3/Factory/main/"
        MAIN["main.c\nWiederherstellungsmenü, Benutzeroberfläche, Aktionen"]
        GFX["gfx.c\nEinfache Grafikbibliothek"]
        RM68120C["rm68120.c\nRM68120-Treiber-Wrapper"]
        TOUCH["touch.c / touch.h\nFT5x06-Polling-Treiber"]
        BTN["buttons.c\nGPIO-Tastentreiber - NC auf diesem Board"]
        ENC["encoder.c\nPCNT-Encoder-Treiber - NC auf diesem Board"]
        BUZ["buzzer.c\nBit-Bang-Buzzer - NC auf diesem Board"]
        SD["sdcard.c\nSPI-SD-Einhängen/Aushängen"]
        LOG["factory_log.h\nLog-Gate zur Kompilierzeit"]
    end

    subgraph "Gemeinsame Hardware-Treiber"
        RM68120_DRV["disp_rm68120\nsiehe display_drivers_i80.md"]
        FT5X06_DRV["touch_ft5x06\nsee touch_drivers.md"]
        TCA9554_DRV["io_tca9554\nsee io_expander_drivers.md"]
        I2C_BUS["bus_i2c\nsee communication_bus_drivers.md"]
    end

    subgraph "Tools  Factory/tools/"
        FLASH_ALL["flash_all.py\n--recovery / --full / --fw"]
        FLASH_FACT["flash_factory.py\nFactory partition only"]
    end

    MAIN --> GFX
    MAIN --> RM68120C
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> RM68120C
    RM68120C --> RM68120_DRV
    TOUCH --> FT5X06_DRV
    TOUCH --> I2C_BUS
    MAIN --> TCA9554_DRV
    MAIN --> I2C_BUS
```

### `main.c` — Kern der Recovery-Anwendung

Einstiegspunkt und Orchestrator. Aufgaben:

- Ruft `restore_otadata_from_backup()` vor jeder anderen Operation auf.
- Initialisiert die Peripherie in der richtigen Reihenfolge: I2C-Bus → TCA9554 → RM68120 → GFX → Tasten → Encoder → Touch → Summer.
- Sucht auf der SD-Karte nach `esp3dfw.bin` / `ui_resources.bin` und baut das Menü entsprechend auf.
- Führt die Eingabeschleife aus: Encoder-Klicks, physische Tasten (No-ops) und Touch-Ereignisse laufen alle über `dispatch_button()`.
- Führt die gewählte Menüaktion bei BTN_3 aus (virtuelle OK-Taste).

Wichtigste Typen und Funktionen:

| Symbol | Beschreibung |
|---|---|
| `menu_item_t` | `{ label, action, color }` — ein Menüeintrag |
| `restore_otadata_from_backup()` | Liest das Backup bei `0xB000`, schreibt `0x10000` erneut, löscht den Backup-Sektor |
| `boot_partition(label)` | Ruft `esp_ota_set_boot_partition` und danach `esp_restart` auf |
| `probe_sd_files()` | Hängt die SD ein, prüft auf `esp3dfw.bin` und `ui_resources.bin`, hängt sie wieder aus |
| `draw_menu()` | Vollständiges Neuzeichnen des Bildschirms: Kopfzeile, Informationen zur aktiven Partition, SD-Anzeigen, alle Einträge, Fußzeile, Hinweisleiste |
| `draw_menu_item(index)` | Zeichnet einen einzelnen Eintrag neu; zeichnet bei Auswahl einen Hervorhebungsrahmen |
| `menu_move(direction)` | Begrenzt den Auswahlindex und zeichnet die beiden betroffenen Einträge neu |
| `dispatch_button(btn)` | Leitet BTN_1→hoch, BTN_2→runter, BTN_3→ausführen weiter |
| `touch_hint_hit_test(x, y)` | Ordnet einen Touchpunkt BTN_1/2/3 zu anhand der Mittelpunkte zwischen den Symbolzentren (nicht Drittel des Bildschirms) |
| `draw_button_hints()` | Zeichnet die drei runden Symbole in der unteren Hinweisleiste |
| `draw_button_hint_pressed(btn)` | Färbt ein Symbol kurz um, um visuelles Feedback beim Antippen zu geben |
| `show_status(msg, color)` | Schreibt eine Meldung in den Bereich der Fußzeile |
| `clear_status()` | Stellt die Standard-Fußzeile "Power off to cancel" wieder her |
| `draw_progress(percent)` | Zeichnet während des Flashens einen Fortschrittsbalken und eine Prozentanzeige |
| `action_boot_partition(label)` | Bootet die benannte Partition; zeigt einen Fehler, wenn sie nicht gefunden wird |
| `action_sd_update(label)` | Flashet `esp3dfw.bin` in die benannte OTA-Partition |
| `action_sd_update_res()` | Flashet `ui_resources.bin` in die Datenpartition `ui_resources` |
| `snapshot_take()` | Debug: zeichnet den vollständigen Bildschirmaufbau als `.raw`-Datei auf die SD |
| `snapshot_check()` | Fragt GPIO0 ab und ruft bei Druck `snapshot_take()` auf |

---

### `gfx.c` — Grafikbibliothek

Eine minimale, softwaregerenderte Zeichenebene, die jeweils eine **horizontale
Bildzeile** mit einem statischen `line_buf[SCREEN_WIDTH]`-Array verarbeitet. Keine
Heap-Allokation; alle Operationen schreiben in `line_buf` und geben den Inhalt
über `gfx_flush()` aus.

**Pixelkodierung**: Jeder Pixel wird als **Big-Endian-RGB565** gespeichert (SPI
Konvention: `swapped = (color >> 8) | (color << 8)`). Der Wrapper `rm68120.c`
tauscht die Bytes vor dem Senden an den Display-Controller zurück in die native
Byte-Reihenfolge. Diese Konvention gilt für das `gfx.c` jedes Boards; der
Display-Wrapper des jeweiligen Boards ist dafür verantwortlich, den Tausch
rückgängig zu machen.

| Funktion | Beschreibung |
|---|---|
| `gfx_init()` | No-op; hält Erweiterbarkeit frei |
| `gfx_clear(color)` | Füllt den Bildschirm zeilenweise |
| `gfx_hline(x, y, w, color)` | Horizontale Linie; beschneidet auf die Bildschirmgrenzen |
| `gfx_vline(x, y, h, color)` | Vertikale Linie; ein `gfx_flush()`-Aufruf pro Pixel |
| `gfx_rect(x, y, w, h, color)` | Vierseitiger Umriss durch vier Linienaufrufe |
| `gfx_fill_rect(x, y, w, h, color)` | Gefülltes Rechteck, zeilenweise |
| `gfx_draw_char(x, y, c, fg, bg)` | 12×24-Bitmap-Glyphe aus der eingebetteten Tabelle `font12x24` |
| `gfx_draw_string(x, y, str, fg, bg)` | Ruft pro Zeichen `gfx_draw_char` auf; stoppt am Bildschirmrand |
| `gfx_flush(x0,y0,x1,y1,data,count)` | **Intern**: ruft `rm68120_flush` und optional `snap_write` auf |
| `gfx_snapshot_begin(filepath)` | Öffnet die `.raw`-Datei, schreibt einen 8-Byte-Kopf, füllt sie vorher mit Schwarz |
| `gfx_snapshot_end()` | Schließt die `.raw`-Datei |
| `gfx_snapshot_is_capturing()` | Gibt `true` zurück, solange eine Snapshot-Datei offen ist |
| `snap_write(...)` | Tauscht Big-Endian-Pixel in die native Reihenfolge, springt zum Pixel-Offset und schreibt |

---

### `rm68120.c` — Wrapper für den RM68120-Display-Treiber

Kapselt die gemeinsame Komponente `disp_rm68120` (siehe
[display_drivers_i80.md](display_drivers_i80.md)) um die Synchronisationslogik,
die das synchrone Zeichenmodell der Factory-App erfordert.

Der RM68120-i80-Bus verwendet **asynchrone Übertragungen**:
`esp_lcd_panel_draw_bitmap()` reiht die Übertragung ein und kehrt sofort zurück;
der ISR-Callback wird ausgelöst, wenn sie abgeschlossen ist. Die Factory-App darf
den gemeinsamen Puffer `scratch[]` nicht überschreiben, bevor die vorherige
Übertragung beendet ist.

**Synchronisation** verwendet ein vorgegebenes binäres Semaphor:

```
Init:             xSemaphoreGive(s_flush_done_sem)      ← pre-given; first flush proceeds immediately
rm68120_flush():
  1.              xSemaphoreTake(s_flush_done_sem)       ← block until previous done
  2.              byte-swap pixels into scratch[]
  3.              esp_lcd_panel_draw_bitmap(...)          ← queue new transfer
rm68120_flush_ready_cb() [ISR, IRAM_ATTR]:
                  xSemaphoreGiveFromISR(s_flush_done_sem) ← unblock next flush
```

Dies ist das Äquivalent des LVGL-orientierten Musters `i80_flush_ready_cb()` → `lv_display_flush_ready()` aus dem BSP (siehe
[esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)).

Die ISR-Callback-Kette:

```
ESP-LCD i80 transfer done
  → disp_rm68120_notify_flush_ready()   (internal, registered with esp-lcd)
    → rm68120_flush_ready_cb()          (factory app, passed as user_ctx)
      → xSemaphoreGiveFromISR()
```

**Byte-Swap**: `gfx.c` erzeugt Big-Endian-RGB565; das i80-Panel benötigt native Endianness. `rm68120_flush()` tauscht in einen statischen Puffer `scratch[SCREEN_WIDTH]` um (keine Heap-Allokierung), bevor `esp_lcd_panel_draw_bitmap()` aufgerufen wird. Die Pixelanzahl wird als Sicherheitsmaßnahme auf `SCREEN_WIDTH` begrenzt.

| Symbol | Beschreibung |
|---|---|
| `rm68120_init()` | Erstellt Semaphore (wird übergeben), ruft `disp_rm68120_configure()` auf, holt das Panel-Handle ab |
| `rm68120_flush_ready_cb()` (IRAM_ATTR) | ISR: gibt `s_flush_done_sem` mit `portYIELD_FROM_ISR` frei |
| `rm68120_flush(x0,y0,x1,y1,data,len)` | Nimmt das Semaphore an, byte-swappt in `scratch[]`, ruft `esp_lcd_panel_draw_bitmap()` auf |

---

### `touch.c` / `touch.h` — FT5x06-Touch-Treiber

Dünner Wrapper über der gemeinsamen Komponente `touch_ft5x06` (siehe
[touch_drivers.md](touch_drivers.md)).

**Bemerkenswerte Eigenheiten für dieses Board**:

- Die vom FT5x06 automatisch erkannten x/y-Maximalwerte sind **auf dieser Hardware unzuverlässig**.
  Stattdessen werden die hart codierten `TOUCH_X_MAX` und `TOUCH_Y_MAX` aus `hw_config.h` verwendet.
- Der I2C-Bus ist bereits aktiv, wenn `touch_init()` läuft (die TCA9554-Initialisierung in `app_main()` startet ihn zuerst). `bus_i2c_init()` innerhalb von `touch_init()` ist idempotent und gibt `ESP_OK` zurück, ohne ihn neu zu initialisieren.
- Der Reset-Pin des Touchs wird über den IO-Expander TCA9554 geführt. Die `initial_output`-Maske des TCA9554 löst den Reset auf, bevor `touch_init()` aufgerufen wird, sodass der FT5x06 bereits aus dem Reset heraus ist, wenn der Treiber ihn konfiguriert.

```c
typedef struct {
    bool     pressed;
    int16_t  x;   /* screen pixel column  (0 … SCREEN_WIDTH-1)  */
    int16_t  y;   /* screen pixel row     (0 … SCREEN_HEIGHT-1) */
} touch_point_t;
```

In `touch_read()` angewandte Koordinatenzuordnung:

```
x_screen = data.x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
y_screen = data.y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

---

### `buttons.c` — Button-Treiber

Implementiert `buttons_init()`, `button_is_pressed()` und `button_wait_press()`.
Auf diesem Board ist jeder Button-Pin `GPIO_NUM_NC`; `buttons_init()` berechnet eine Pin-Maske aus Nullen und kehrt zurück, ohne die GPIO-Hardware zu berühren.
`button_wait_press(100 ms)` wird bei jedem Durchlauf der Hauptschleife aufgerufen und gibt immer `BTN_NONE` zurück, sodass `dispatch_button` nichts tut. Der Code ist aus Portabilitätsgründen unverändert von den Schwester-Boards übernommen.

Der Helper `pin_bit()` wandelt ein `gpio_num_t` zur Laufzeit mithilfe von
`GPIO_IS_VALID_GPIO()` um, um undefiniertes Verhalten durch eine negative
Shift-Verschiebung bei `GPIO_NUM_NC` (entspricht `-1`) zu vermeiden.

---

### `buzzer.c` — Buzzer-Treiber

Buzzer über Bit-Banging mit Rechtecksignal (2 700 Hz, 40 ms). Gleiche
Technik wie `beep_short()` im benutzerdefinierten Bootloader von
pibot_pendant_v1_0 (siehe
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)). Auf
diesem Board ist `BUZZER_PIN` auf `GPIO_NUM_NC` gesetzt; sowohl
`buzzer_init()` als auch `buzzer_beep_short()` prüfen
`GPIO_IS_VALID_GPIO(BUZZER_PIN)` und kehren sofort zurück.

---

### `encoder.c` — Drehgeber-Treiber

Quadraturdecoder auf Basis von PCNT (100 Rastungen,
`PULSES_PER_DETENT = 4`, Glitchfilter 1 000 ns). Auf diesem Board sind
`ENCODER_A_PIN` und `ENCODER_B_PIN` auf `GPIO_NUM_NC` gesetzt;
`encoder_init()` erkennt das und gibt `ESP_OK` zurück, ohne die PCNT-Peripherie
zu berühren. `encoder_read()` prüft `s_initialized` und gibt immer `0` zurück.
In der Hauptschleife: CW → `menu_move(-1)` (nach oben), CCW →
`menu_move(+1)` (nach unten).

---

### `sdcard.c` — SD-Karten-Treiber

SD-Karte im SPI-Modus über `esp_vfs_fat_sdspi_mount()` aus ESP-IDF.

| Designentscheidung | Detail |
|---|---|
| Idempotentes Mounten | Guard `card != NULL` verhindert ein doppeltes Mounten |
| Lebenszyklus des SPI-Busses | Einmalig initialisiert (Guard `spi_bus_inited`); **niemals freigegeben** beim Unmount — das Freigeben kann den TFT-SPI stören; Wiederverwendung beim erneuten Mounten |
| Mount-Punkt | `/sdcard` |
| Max. offene Dateien | 4 |
| Formatierung bei Fehler | `false` — die Factory-App formatiert niemals eine Karte |

---

### `factory_log.h` — Log-Gate

Log-Level-Gate zur Compile-Zeit, unabhängig von `sdkconfig`:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` wird durch `ENABLE_FACTORY_DEBUG_LOG` in
`Factory/CMakeLists.txt` gesetzt. Warnungen und Fehler (`ESP_LOGW` / `ESP_LOGE`) sind
unabhängig von diesem Gate immer aktiv.

`factory_log_silence_sd_stack()` schaltet acht ESP-IDF SD/FAT-Treiber-Log-Tags
zur Laufzeit stumm (`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`,
`fatfs`, `sdspi`, `sd_diskio`). Dies ist in Debug-Builds erforderlich, in denen die
Log-Grenze der sdkconfig auf `INFO` angehoben ist — ohne dies überschwemmt der SD-Stack die
UART mit internen Meldungen, die für das Debuggen der Factory-App nicht nützlich sind.

---

## Anzeigesystem

```mermaid
flowchart TD
    APP["main.c\ndraw_menu / draw_progress / draw_flashing_screen"]
    GFX["gfx.c\ngfx_hline / gfx_fill_rect / gfx_draw_string\nbig-endian RGB565 in line_buf"]
    RM["rm68120.c  rm68120_flush()\n1. xSemaphoreTake\n2. byte-swap big-endian → native in scratch[]\n3. esp_lcd_panel_draw_bitmap()"]
    ISR["rm68120_flush_ready_cb()  ISR\nxSemaphoreGiveFromISR"]
    DRV["disp_rm68120 component\n(display_drivers_i80)"]
    HW["RM68120 Panel\n16-bit i80 parallel bus\nnative RGB565"]

    APP --> GFX
    GFX -->|"gfx_flush()"| RM
    RM --> DRV
    DRV --> HW
    HW -->|"Interrupt für abgeschlossenen Transfer"| DRV
    DRV -->|"disp_rm68120_notify_flush_ready()"| ISR
    ISR -->|"Semaphore freigeben"| RM
```

### Konvention für die Pixel-Endianheit

```
gfx.c layer     big-endian     (color >> 8) | (color << 8)
rm68120.c        un-swap        (v >> 8) | (v << 8)  into scratch[]
Panel            native RGB565  transmitted on i80 bus
```

### Physische vs. logische Auflösung

Das RM68120-Panel ist physisch 480 × 272 (Querformat). Das Gehäuse des
Handbediengeräts hält es um 90° gedreht, daher ist die logische Zeichenfläche
der Factory-App **272 breit × 480 hoch** (Hochformat). Alle Layout-Konstanten
(`SCREEN_WIDTH`, `SCREEN_HEIGHT`, `MENU_START_Y` usw.) in `hw_config.h`
entsprechen den **logischen** Hochformat-Abmessungen. Der RM68120-Treiber ist
mit `DISP_RM68120_ORIENTATION_LANDSCAPE` konfiguriert, das die physische
Rotation übernimmt.

---

## Eingabesystem

Dieses Board ist **nur über Touch** bedienbar. Die drei virtuellen
Navigationssymbole, die in der Hinweisleiste unten gerendert werden, fungieren
als BTN_1 (▲ hoch), BTN_2 (▼ runter) und BTN_3 (✔ bestätigen).

```mermaid
flowchart LR
    TC["FT5x06\nI2C über gemeinsamen Bus"]
    TR["touch_read()\nUmskalierung → Bildschirm-Pixel"]
    EDGE{"Flanke?\ntouch_was_pressed-Flag"}
    HT["touch_hint_hit_test(x, y)\nBTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    FB["Visuelles Feedback\ndraw_button_hint_pressed(vbtn)\n80 ms Verzögerung\ndraw_button_hints()"]
    DB["dispatch_button(vbtn)\nBTN_1 → menu_move(-1)\nBTN_2 → menu_move(+1)\nBTN_3 → execute_selected_action()"]

    TC --> TR --> EDGE
    EDGE -->|"neuer Tastendruck"| HT --> FB --> DB
    EDGE -->|"gehalten / losgelassen"| TC
```

### Touch-Trefferprüfung

Die drei Icon-Mittelpunkte liegen an festen horizontalen Positionen:

```
BTN_HINT_CX1 = SCREEN_WIDTH/2 - 100    ▲  Up
BTN_HINT_CX2 = SCREEN_WIDTH/2          ▼  Down
BTN_HINT_CX3 = SCREEN_WIDTH/2 + 100    ✔  OK / Select
```

Die Trefferbereiche verwenden **Mittelpunkte zwischen den Icon-Zentren**, nicht Drittel der
Bildschirmbreite. Auf einer 272 px breiten Leinwand erstrecken sich die Icons über etwa die
zentralen 200 px; eine Drittel-Teilung würde BTN_1 und BTN_3 falsche Bereiche zuweisen.

```
x < (CX1+CX2)/2   →  BTN_1
x < (CX2+CX3)/2   →  BTN_2
x ≥ (CX2+CX3)/2   →  BTN_3
```

Ein Flag `touch_was_pressed` verhindert eine wiederholte Auslösung bei gehaltener Berührung;
`dispatch_button` reagiert nur auf die **steigende Flanke** jedes Drückens.

---

## Aufruf der Recovery und OTA-Backup / Restore

### Vergleich der Aufrufpfade

| Boards mit physischen Tasten | esp32s3_hmi43v3 |
|---|---|
| Ein eigener Bootloader (`hooks.c`) sichert die otadata und löscht sie beim Booten, wenn die Taste gedrückt gehalten wird | Kein eigener Bootloader |
| Die Recovery-Partition bootet, wenn die otadata gelöscht wurde | Recovery ausgelöst durch den Befehl `[ESP444]FACTORY` der Hauptfirmware |
| Backup vom Bootloader geschrieben (`esp_rom_spiflash_write`) | Backup von der Hauptfirmware geschrieben (`esp444.cpp`, `esp_flash_write`) |

Details zum Backup auf Bootloader-Seite finden Sie in
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

### Aufbau des Backup-Sektors (Flash-Offset `0xB000`, 4-KB-Sektor)

```
Offset  Size  Content
0x00    32    entry1 — first OTA data record
0x20    32    entry2 — second OTA data record
0x40     4    magic  — 0xAA55AA55 (confirms valid backup)
0x44    …    0xFF padding
```

Der Backup-Sektor liegt zwischen dem Ende des Bootloaders und der Partitionstabelle
(`0xC000`), was auf allen unterstützten Flash-Layouts ein Bereich ohne Partitionen ist.

### Ablauf von `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A["Magic von 0xB040 lesen"]
    B{magic == 0xAA55AA55?}
    C["Kein Backup gefunden\nreturn false"]
    D["entry1 von 0xB000 lesen\nentry2 von 0xB020 lesen"]
    E{"Beide Einträge\nalle 0xFF?"}
    F["Leere otadata - Wiederherstellung überspringen"]
    G["otadata-Sektor 0x10000 löschen\notadata-Sektor 0x11000 löschen"]
    H["entry1 → 0x10000 schreiben\nentry2 → 0x11000 schreiben"]
    I["Backup-Sektor 0xB000 löschen\n(verhindert ein erneutes Wiederherstellen beim nächsten Boot)"]
    J["return true"]

    A --> B
    B -->|Nein| C
    B -->|Ja| D --> E
    E -->|Ja| F --> I
    E -->|Nein| G --> H --> I
    I --> J
```

> **Anforderung an sdkconfig**: Die sdkconfig der Factory-App muss
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen. `esp_flash_erase_region(NULL,
> 0xB000, …)` zielt auf eine Adresse unterhalb der ersten Partition; ESP-IDF bricht
> für solche Adressen standardmäßig ab. Das ist absichtlich — die Factory-App ist ein
> privilegiertes Wiederherstellungswerkzeug, das den Flash-Speicher direkt verwaltet.

---

## Wiederherstellungsmenü

```mermaid
stateDiagram-v2
    [*] --> DrawMenu : app_main() abgeschlossen
    DrawMenu --> Idle : draw_menu() - vollständiges Rendern des Bildschirms

    state Idle {
        [*] --> WaitInput
        WaitInput --> MoveUp   : BTN_1 oder Encoder CW
        WaitInput --> MoveDown : BTN_2 oder Encoder CCW
        WaitInput --> Execute  : BTN_3
        MoveUp   --> WaitInput : menu_move(-1) + zwei Einträge neu zeichnen
        MoveDown --> WaitInput : menu_move(+1) + zwei Einträge neu zeichnen
    }

    Execute --> BootPartition  : "Boot app0/app1" ausgewählt
    Execute --> FlashFirmware  : "SD → app0/app1" ausgewählt
    Execute --> FlashResources : "SD → resources" ausgewählt

    BootPartition  --> [*]      : esp_restart()
    FlashFirmware  --> [*]      : Erfolg → esp_restart() nach 2 s
    FlashFirmware  --> DrawMenu : Fehler → 3 s Verzögerung, neu zeichnen
    FlashResources --> [*]      : Erfolg → esp_restart() nach 2 s
    FlashResources --> DrawMenu : Fehler → 3 s Verzögerung, Neuzeichnen
```

### Menüeinträge

Die Einträge werden beim Start dynamisch anhand der erkannten Partitionen und des
SD-Inhalts erstellt:

| Bezeichnung | Aktions-Enum | Farbe | Bedingung |
|---|---|---|---|
| Boot app0 | `MENU_ACTION_BOOT_APP0` | Weiß | Immer |
| Boot app1 | `MENU_ACTION_BOOT_APP1` | Weiß | Nur wenn die Partition `app1` vorhanden ist |
| SD → app0 | `MENU_ACTION_SD_UPDATE_APP0` | Grün | Immer (SD wird zur Laufzeit erkannt) |
| SD → app1 | `MENU_ACTION_SD_UPDATE_APP1` | Grün | Nur wenn die Partition `app1` vorhanden ist |
| SD → resources | `MENU_ACTION_SD_UPDATE_RES` | Cyan | Immer |

Der ausgewählte Eintrag wird mit einem dunkelblauen Kasten (`MENU_HIGHLIGHT`) und
hellblauem Text (`MENU_HIGHLIGHT_TXT`) hervorgehoben. Alle anderen Einträge verwenden
ihre zugewiesene `color`.

### Layout des Bildschirms (logische Leinwand 272 × 480 im Hochformat)

```
┌──────────────────────────────────────────┐  y=0
│  Recovery vX.Y.Z              (header)   │  y=13
├──────────────────────────────────────────┤  y=40
│  Active: app0 (default)  SD: FW RES      │  y=45–68
├──────────────────────────────────────────┤  y=88
│  ┌──────────────────────────────────┐    │  MENU_START_Y=94
│  │  Boot app0    ← selected, blue  │    │  MENU_ITEM_H=34
│  ├──────────────────────────────────┤    │
│  │  SD → app0                      │    │
│  ├──────────────────────────────────┤    │
│  │  SD → resources                 │    │
│  └──────────────────────────────────┘    │
├──────────────────────────────────────────┤  STATUS_Y
│  Power off to cancel  (or status msg)    │  footer zone
├──────────────────────────────────────────┤  BTN_HINT_BASE_Y
│   (▲ BTN_1)  (▼ BTN_2)  (✔ BTN_3)      │  hint bar (BTN_HINT_H px)
└──────────────────────────────────────────┘  SCREEN_HEIGHT=480
     CX1=36      CX2=136     CX3=236        (SCREEN_WIDTH=272)
```

---

## Flash-Vorgänge

### Firmware-Flash — `action_sd_update(label)`

```mermaid
sequenceDiagram
    participant APP as app_main
    participant SD  as sdcard
    participant OTA as ESP-IDF OTA API
    participant GFX as gfx / rm68120

    APP->>SD:  sdcard_mount()
    SD-->>APP: ESP_OK
    APP->>SD:  fopen("/sdcard/esp3dfw.bin")
    APP->>GFX: draw_flashing_screen()
    APP->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop 1-KB-Chunks bis EOF lesen
        APP->>SD:  fread(buf, 1, 1024, fw_file)
        APP->>OTA: esp_ota_write(handle, buf, read_len)
        APP->>GFX: draw_progress(percent)
    end
    APP->>OTA: esp_ota_end(handle)
    APP->>OTA: esp_ota_set_boot_partition(update_part)
    APP->>SD:  rename("esp3dfw.bin" → "esp3dfw.ok")
    APP->>SD:  sdcard_unmount()
    APP->>GFX: draw_result(true, "Success! Rebooting...")
    APP->>APP: vTaskDelay(2 s) → esp_restart()
```

Bei einem Fehler wird der OTA-Handle über `esp_ota_abort()` abgebrochen, die Datei wird in
`esp3dfw.bad` umbenannt und das Menü nach 3 s Verzögerung neu gezeichnet.

### Ressourcen-Flash — `action_sd_update_res()`

Verwendet `esp_partition_erase_range()` + `esp_partition_write()` anstelle der OTA-API (die
Partition `ui_resources` hat den Typ `DATA`, nicht `APP`).

| Schritt | Detail |
|---|---|
| Partition finden | `esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")` |
| Variantenprüfung | Die ersten 16 Bytes werden gelesen und protokolliert: `ESP3`-Magic + 12-Zeichen-Variantenzeichenfolge |
| Löschen | `esp_partition_erase_range(res_part, 0, res_part->size)` |
| Schreiben | `esp_partition_write(res_part, offset, buf, len)` in 1-KB-Blöcken |
| Umbenennen bei Erfolg | `ui_resources.bin` → `ui_resources.ok` |
| Umbenennen bei Fehler | `ui_resources.bin` → `ui_resources.bad` |

---

## Snapshot-System (Debug, `ENABLE_SNAPSHOT`)

Wenn es einkompiliert ist, dient GPIO0 (die BOOT-Taste auf dem Board) als Snapshot-Trigger.
`snapshot_check()` wird am Anfang jeder Iteration der Hauptschleife und während der
Aktualisierung des Flash-Fortschritts abgefragt.

```mermaid
flowchart TD
    POLL["snapshot_check()\ncalled in main loop + during flash"]
    GPIO{"GPIO0 == 0?"}
    DEB["vTaskDelay(50 ms) + erneute Prüfung"]
    STILL{"weiterhin 0?"}
    MOUNT["sdcard_mount()"]
    NUM["snap_find_next_number()\nscans /sdcard/snap000.raw … snap999.raw"]
    OPEN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nwrite 8-byte header + pre-fill black"]
    REDRAW["Full screen redraw\ndraw_menu()  OR  draw_flashing_screen + draw_progress()"]
    CLOSE["gfx_snapshot_end()\nfclose + increment counter"]
    WAIT["Auf Freigabe von GPIO0 warten + 50 ms Entprellung"]

    POLL --> GPIO
    GPIO -->|Nein| POLL
    GPIO -->|Ja| DEB --> STILL
    STILL -->|Nein| POLL
    STILL -->|Ja| MOUNT --> NUM --> OPEN --> REDRAW --> CLOSE --> WAIT --> POLL
```

### Rohdateiformat

```
Offset   Size      Content
0        4 bytes   uint32_t width  (little-endian) = SCREEN_WIDTH
4        4 bytes   uint32_t height (little-endian) = SCREEN_HEIGHT
8        W×H×2     Native RGB565 pixels, row-major
```

Gesamtgröße für 272 × 480: `8 + 272 × 480 × 2 = 261,128 bytes`.

`snap_write()` konvertiert vor dem Schreiben von Big-Endian (SPI-Konvention, die in `gfx.c`
verwendet wird) zurück in native Endianness, sodass die Datei echtes RGB565 enthält, das ohne
weitere Verarbeitung dekodiert werden kann.

Siehe [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) für die
vollständige Referenz zur Snapshot-Pipeline.

---

## Initialisierungsablauf

```mermaid
flowchart TD
    START["app_main()"]
    SILENCE["factory_log_silence_sd_stack()"]
    RESTORE["restore_otadata_from_backup()"]
    I2C["bus_i2c_init(TOUCH_I2C_PORT_IDX, SDA, SCL, freq)"]
    TCA["io_tca9554_configure()\ndirection_mask + initial_output\n→ Hintergrundbeleuchtung EIN, Touch-RST freigegeben"]
    DISP["rm68120_init()\nSemaphore erstellen → disp_rm68120_configure()\n→ Panel-Handle abrufen"]
    GFX["gfx_init()  (keine Aktion)"]
    BTN["buttons_init()  - keine Aktion (alle Pins NC)"]
    ENC["encoder_init()  - keine Aktion (alle Pins NC)"]
    TOUCH["touch_init()\nbus_i2c_init (idempotent) → touch_ft5x06_configure()"]
    BUZ["buzzer_init()   - keine Aktion (Pin NC)"]
    PART["app1-Partition erkennen\n(esp_partition_find_first)"]
    PROBE["probe_sd_files()\nSD einbinden, esp3dfw.bin + ui_resources.bin prüfen"]
    BUILD["menu_items[] erstellen"]
    MENU["draw_menu()"]
    SNAP["(ENABLE_SNAPSHOT)\ngpio_config(GPIO_NUM_0)"]
    LOOP["Eingabe-Hauptschleife"]

    START --> SILENCE --> RESTORE --> I2C --> TCA --> DISP --> GFX
    GFX --> BTN --> ENC --> TOUCH --> BUZ --> PART --> PROBE --> BUILD --> MENU --> SNAP --> LOOP
```

> **Reihenfolgebedingung**: TCA9554 muss vor `rm68120_init()` initialisiert werden (die
> Aktivierung der Hintergrundbeleuchtung liegt im `initial_output`-Register des Expanders) und vor
> `touch_init()` (der Touch-Reset läuft ebenfalls über den Expander). Der gemeinsame I2C-Bus muss
> daher vor beiden verfügbar sein.

---

## Flash-Tools

### `flash_all.py`

Flash-Tool mit mehreren Modi, das `esptool` über einen Python-Subprozess verwendet.

| Modus | Geflashte Dateien | Anwendungsfall |
|---|---|---|
| `--recovery` | Bootloader + Partitionen + Factory | Erstinitialisierung des Boards |
| `--full --fw <bin>` | Bootloader + Partitionen + Factory + Firmware | Vollständige Factory-Einrichtung |
| `--fw <bin>` | Nur Firmware (app0 bei `0x20000`) | Entwicklungsiterationen |

Alle Modi:
- Automatische Erkennung der seriellen Schnittstelle anhand der Deskriptoren `CP210x`, `CH340`, `CH910`, `FTDI` oder `USB Serial`; Fallback auf den ersten verfügbaren Port.
- Automatische Erkennung des Factory-Partition-Offsets aus `partitions*.csv` (Fallback: `0x7A0000`).
- Die Dateien standardmäßig aus dem Unterverzeichnis `installer/`.
- Feste Offsets: Bootloader `0x1000`, Partitionstabelle `0xC000`, app0 `0x20000`.

### `flash_factory.py`

Tool mit einem einzigen Zweck, um nur die Factory-Partition zu flashen; nützlich, wenn die
Recovery-App iterative getestet wird, ohne Bootloader oder Firmware neu zu flashen.

- Erkennt den Factory-Offset automatisch aus der Partition-CSV (dieselbe CSV-Suchlogik wie `flash_all.py`).
- `--offset` überschreibt die automatische Erkennung.
- Standard: `installer/factory.bin`.
- `--port`, `--baud`, `--bin` überschreiben die Standardwerte der automatischen Erkennung.

---

## Wichtigste Unterschiede zu anderen Factory-Apps

| Funktion | **esp32s3_hmi43v3** | pibot_pendant_v1_0 | esp32_3248s035r |
|---|---|---|---|
| Anzeigebus | 16-Bit-i80-parallel (RM68120) | SPI (ILI9341) | SPI (ST7796) |
| Datei des Display-Treibbers | `rm68120.c` | `ili9341.c` | `st7796.c` |
| Flush-Synchronisation | Binäre Semaphor — asynchroner i80 | Synchrones SPI | Synchrones SPI |
| Touch-Controller | FT5x06 (I2C, kapazitiv) | XPT2046 (SPI, resistiv) | XPT2046 (SPI, resistiv) |
| Touch-x/y-Max | **Fest** (automatische Erkennung liefert unplausible Werte) | Aus dem Chip gelesen | Kalibriert |
| IO-Expander | TCA9554 — Hintergrundbeleuchtung + Touch-RST | Keiner | Keiner |
| Physische Tasten | **Keine** (alle `GPIO_NUM_NC`) | 3 × GPIO | 3 × GPIO |
| Drehgeber | **Keiner** (alle `GPIO_NUM_NC`) | PCNT-Encoder | PCNT-Encoder |
| Summer | **Keiner** (`GPIO_NUM_NC`) | Bit-Bang-GPIO | Bit-Bang-GPIO |
| Benutzerdefinierter Bootloader | **Nein** | Ja — sichert die otadata und löscht sie | Ja |
| Aufruf der Recovery | Nur per Software `[ESP444]FACTORY` | Taste beim Booten gedrückt halten | Taste beim Booten gedrückt halten |
| Wer erstellt das OTA-Backup | Haupt-Firmware (`esp444.cpp`) | Benutzerdefinierter Bootloader (`hooks.c`) | Benutzerdefinierter Bootloader (`hooks.c`) |

---

## Verwandte Dokumentation

| Dokument | Relevanz |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP `board_init.c` — derselbe RM68120- + FT5x06- + TCA9554-Stack, den die Haupt-Firmware verwendet |
| [esp32s3_hmi43v3_build.md](esp32s3_hmi43v3_build_scripts.md) | Build-Skripte für diese Variante dieses Boards |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Schwester-Implementierung mit physischen Tasten, Encoder, Summer und benutzerdefiniertem Bootloader |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook im benutzerdefinierten Bootloader, der das otadata-Backup ausführt, auf das dieses Board verzichtet |
| [display_drivers_i80.md](display_drivers_i80.md) | Gemeinsame Komponente `disp_rm68120`, gekapselt von `rm68120.c` |
| [touch_drivers.md](touch_drivers.md) | Gemeinsame Komponente `touch_ft5x06`, gekapselt von `touch.c` |
| [io_expander_drivers.md](io_expanders.md) | `io_tca9554`-Komponente für das Aktivieren der Hintergrundbeleuchtung und den Touch-Reset |
| [docs/Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | Allgemeines Design der Factory-App; über alle Boards gemeinsame Muster |
| [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Referenz zur Snapshot-Aufnahmepipeline |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Treiberarchitektur SPI vs. RGB/i80-parallel; Rotations- und Ausrichtungslogik |
