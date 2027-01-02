---
title: "esp32s3_hmi43v3_factory_app_main"
---

# esp32s3_hmi43v3_factory_app_main

## Übersicht

Das Modul `esp32s3_hmi43v3_factory_app_main` ist der **Kern der Anwendungslogik** der Factory-/Recovery-Firmware für das Board **ESP32S3-HMI43V3**. Es läuft von der dedizierten Flash-Partition `factory` und stellt ein per Touch navigierbares Recovery-Menü bereit, mit dem Entwickler und Anwender vor Ort Folgendes tun können:

- Eine bestimmte OTA-Anwendungspartition booten (`app0` oder `app1`)
- Ein neues Firmware-Image von einer SD-Karte flashen (`esp3dfw.bin` → `app0` oder `app1`)
- Ein Image der UI-Ressourcen von einer SD-Karte flashen (`ui_resources.bin` → Partition `ui_resources`)
- Das Backup der OTA-Metadaten wiederherstellen, das die Haupt-Firmware vor dem Wechsel in den Recovery-Modus geschrieben hat

**Board-spezifische Eigenschaften:**

- **Keine physischen Tasten, kein Encoder, kein Summer** — alle sind auf diesem Board `GPIO_NUM_NC`. Die Navigation erfolgt ausschließlich über den **kapazitiven GT911-Touchscreen** über drei virtuelle Tastensymbole, die am unteren Rand des Displays gerendert werden.
- **RM68120-Display**, angesteuert über den **parallelen Intel-8080-Bus (i80)**, anders als die meisten anderen Boards der BSP-Familie, die SPI verwenden.
- **TCA9554 IO-Expander** (I²C) steuert das Enable-Bit der LCD-Hintergrundbeleuchtung und das Reset-Bit des GT911-Touchs — er muss **vor** dem Display-Treiber und dem Touch-Controller initialisiert werden.
- **Nur softwarebasierter Factory-Zugang**: Die Partition wird nur über den Softwarebefehl `[ESP444]FACTORY` aus der Haupt-Firmware betreten. Es gibt keinen Hook für einen benutzerdefinierten Bootloader (`ENABLE_CUSTOM_BOOT_LOADER = OFF`), da es beim Reset keine physische BOOT-Taste gibt, die gedrückt werden könnte.
- **Logische Zeichenfläche**: Das Glas ist physisch 480 × 272 (Querformat), aber das Gehäuse des CNC-Handbediengeräts montiert es um 90° gedreht, sodass die logische `gfx`-Zeichenfläche **272 × 480 im Hochformat** ist — dieselbe Topologie wie bei `esp32_3248s035r` und `esp32s3_bzm_tft35_gt911`. Die Layout-Konstanten werden ×0.85 von der 320 × 480-Hochformat-Referenz skaliert.

> Siehe [`esp32s3_hmi43v3_bsp`](esp32s3_hmi43v3_bsp.md) für das Board-BSP, das von der Haupt-Firmware verwendet wird. Siehe [`display_i80_drivers`](display_i80_drivers.md) für den RM68120-Panel-Treiber.

---

## Modulstruktur

Dieses Modul ist ein untergeordnetes Modul von [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) und enthält zwei Quelldateien:

| Datei | Zweck |
|------|---------|
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | Einstiegspunkt der Anwendung, Menülogik, OTA-Vorgänge, UI-Rendering |
| `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` | Debug-Log-Gate zur Compile-Zeit und Dämpfer für den SD-Stack |

### Geschwistermodule (gleiches Parent-Modul)

| Modul | Verantwortung |
|--------|----------------|
| [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) | Framebuffer-GFX-API (`gfx.c`) + RM68120-Flush-Ready-Callback (`rm68120.c`) |
| [`esp32s3_hmi43v3_factory_app_input`](esp32s3_hmi43v3_factory_app_input.md) | Tasten (No-op), Encoder (No-op), GT911-Touch, Summer (No-op) |
| [`esp32s3_hmi43v3_factory_app_storage`](esp32s3_hmi43v3_factory_app_storage.md) | Ein- und Aushängen der SD-Karte |
| [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) | Flash-Skripte auf der Host-Seite, Font-Generator, Snapshot-Konverter |

---

## Architektur

### Komponentenbeziehungen auf hoher Ebene

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_hmi43v3_factory_app_main (dieses Modul)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM["draw_menu / UI-Renderfunktionen"]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST["snapshot_take / snapshot_check (optional)"]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD["rm68120_init / rm68120_flush_ready_cb"]
    end

    subgraph input["factory_app_input"]
        TOUCH["touch_init / touch_read - GT911"]
        BTN["buttons_init / button_wait_press - keine Funktion"]
        ENC["encoder_init / encoder_read - keine Funktion"]
        BUZ["buzzer_init / buzzer_beep_short - keine Funktion"]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph hw["Board-Hardware (I2C-Kette)"]
        I2C[bus_i2c_init]
        TCA[io_tca9554_configure]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA["esp_ota_begin / write / end / set_boot_partition"]
        PART["esp_partition_write / erase_range"]
        EFLASH["esp_flash_read / write / erase_region"]
    end

    AM --> ROB
    AM --> I2C --> TCA --> LCD
    AM --> GFX
    AM --> TOUCH & BTN & ENC & BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD & OTA
    ASUR --> SD & PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX & SD
```

---

## Boot- und Einstiegsablauf

Die Factory-Partition wird durch den Befehl `ESP444` der Hauptfirmware aktiviert (`esp444.cpp`). Vor dem Wechsel der Boot-Partition führt die Hauptfirmware Folgendes aus:

1. Liest die aktuellen OTA-Datensektoren aus dem Flash-Offset `0x10000`
2. Schreibt sie in einen Sicherungssektor bei `0xB000`
3. Versieht die Sicherung am Sicherungs-Offset `0x40` mit dem Magic-Wert `0xAA55AA55`
4. Setzt die Boot-Partition auf `factory` und startet neu

Beim allerersten `app_main`-Aufruf erkennt `restore_otadata_from_backup()` diese Sicherung und stellt sie wieder her, **bevor eine andere Initialisierung ausgeführt wird**. Dadurch wird sichergestellt, dass ein Stromausfall während der Wiederherstellung beim nächsten Boot zur korrekten OTA-Partition zurückführt.

```mermaid
sequenceDiagram
    participant Main as Haupt-Firmware (esp444.cpp)
    participant Boot as ESP-IDF-Bootloader
    participant Factory as Factory-app_main

    Main->>Main: Backup der otadata nach 0xB000 + Magic-Stempel
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Start der Factory-Partition
    Factory->>Factory: factory_log_silence_sd_stack()
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Magic bei 0xB040 erkennen
    Factory->>Factory: 0x10000 löschen, OTA-Einträge zurückschreiben
    Factory->>Factory: Backup-Sektor löschen (0xB000)
    Factory->>Factory: bus_i2c_init() - gemeinsamer I2C-Bus
    Factory->>Factory: io_tca9554_configure() - Hintergrundbeleuchtung EIN + Touch-Reset freigegeben
    Factory->>Factory: rm68120_init() + gfx_init()
    Factory->>Factory: Buttons / Encoder / Touch / Buzzer-Init
    Factory->>Factory: Partitionen erkennen, Menüpunkte erstellen
    Factory->>Factory: probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Hauptschleife der Ereignisse betreten
```

> **Die Reihenfolge der I2C-Initialisierung ist auf diesem Board kritisch**: Der TCA9554 IO-Expander steuert das Enable-Bit der LCD-Hintergrundbeleuchtung und das Reset-Bit des GT911 Touch. Wird er vor `rm68120_init()` initialisiert, ist die Hintergrundbeleuchtung eingeschaltet, wenn der erste Frame gezeichnet wird, und der Touch-IC wurde vor `touch_init()` aus dem Reset entlassen.

---

## Architektur für OTA-Backup / Restore

```mermaid
graph LR
    subgraph flash_map["Flash-Map (relevante Bereiche)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Backup-Sektor (4 KB)"]
        PT["0xC000  Partitionstabelle"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 x 4 KB)"]
    end

    OTADATA -- "backed up by main firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restored by factory app_main\non startup" --> OTADATA
```

### Einschränkungen

| Einschränkung | Wert | Begründung |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Nach dem Ende des Bootloaders, vor der Partitionstabelle (`0xC000`), an 4 KB ausgerichtet |
| `OTADATA_OFFSET` | `0x10000` | Feste ESP-IDF-otadata-Position |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | Ein OTA-Statusdatensatz von ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` bei `+0x40` | Prüfung auf Vorhandensein vor der Wiederherstellung |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Muss `y` sein | `esp_flash_erase_region` zielt auf eine Adresse unterhalb der ersten Partition |

> **Hinweis zum Portieren**: Wenn diese Factory-App auf ein Board mit einem anderen Flash-Layout angepasst wird, `OTADATA_BACKUP_OFFSET` neu berechnen und **sowohl** diese Datei als auch die `esp444.cpp` der Haupt-Firmware mit demselben Wert aktualisieren.

---

## Menüsystem

### Datenmodell

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

Die Menüeinträge werden beim Start dynamisch anhand der erkannten Partitionen erstellt:

| Bezeichnung | Aktion | Wird angezeigt, wenn |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Immer |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `app1`-Partition erkannt |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Immer |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `app1`-Partition erkannt |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Immer |

### Bildschirm-Layout (logische Leinwand 272 x 480 im Hochformat)

Die Layout-Konstanten werden x0.85 vom Referenz-Layout 320 x 480 im Hochformat skaliert (`esp32_3248s035r` / `esp32s3_bzm_tft35_gt911`). Literale für Rahmen- und Umrissdicken (Einrückungen von 1-2 px) bleiben unskaliert.

```
+------------------------------+  <- Y=0
|   Recovery vX.Y.Z  (title)  |  Y=13   CYAN
| ---------------------------  |  Y=40   separator
|   Active: <partition>        |  Y=45   YELLOW
|   SD: FW  RES                |  Y=68   SD indicators
| ---------------------------  |  Y=88   separator
|                              |
|  [ Boot app0              ]  |  Y=94   (MENU_START_Y)
|  [ Boot app1              ]  |  Y=128  each item H=34
|  [ SD -> app0             ]  |  Y=162
|  [ SD -> app1             ]  |  Y=196
|  [ SD -> resources        ]  |  Y=230
|                              |
| ---------------------------  |  STATUS_Y-7  separator
|   <status / "Power off">    |  STATUS_Y  footer zone
| ---------------------------  |  BTN_HINT_BASE_Y  separator
|   (UP)    (DOWN)    (OK)    |  BTN_HINT_CY  virtual buttons
+------------------------------+  <- Y=479
```

### Touchzonen virtueller Buttons

Physische Buttons sind nicht bestückt (`GPIO_NUM_NC`). Drei virtuelle Buttons werden als Icons mit doppeltem Kreis (Radius 30 px) mit zentrierten Pfeil-/Häkchen-Icons am unteren Rand des Bildschirms gezeichnet.

Die Touch-Trefferzonen verwenden **die Mittelpunkte zwischen den Icon-Mittelpunkten** als Spaltengrenzen — nicht Drittel der Bildschirmbreite. Das ist notwendig, weil die drei Icons (bei `W/2-100`, `W/2`, `W/2+100` = x=36, x=136, x=236) auf einer 272 px breiten Zeichenfläche in der Mitte gedrängt liegen. Drittel der Bildschirmbreite würden BTN_1 und BTN_3 den falschen Spalten zuordnen:

```
Screen width: 272 px
|  x < 86   |  86 <= x < 186  |  x >= 186  |
|  BTN_1 UP |   BTN_2 DOWN    |  BTN_3 OK  |
|  CX1=36   |    CX2=136      |  CX3=236   |
|   BLUE    |     BLUE        |   GREEN    |
```

`touch_hint_hit_test(x, y)` gibt `BTN_NONE` für jedes `y < BTN_HINT_BASE_Y` zurück, sodass Tippen auf Menüeinträgen nie als Buttondruck fehlinterpretiert wird.

---

## Verarbeitung von Eingabeereignissen

```mermaid
flowchart TD
    LOOP([Hauptschleife]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- ja --> SC[snapshot_check GPIO0]
    SNAP -- nein --> ENC_RD
    SC --> ENC_RD["encoder_read - keine Aktion auf diesem Board"]
    ENC_RD -->|Klicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|Klicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD["button_wait_press 100ms - keine Aktion"]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|pressed AND not was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|sonst| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB["draw_button_hint_pressed\nbuzzer_beep_short\n80ms Verzögerung\ndraw_button_hints"]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Schleifen-Timing**: `button_wait_press(100)` blockiert für bis zu 100 ms. Auf diesem Board liefern physische Buttons sofort `BTN_NONE`, sodass die Schleife im Takt von etwa 100 ms läuft — für die Touch-Abfrage ausreichend reaktionsschnell. Der Touch-Handler verwendet Flankenerkennung an der steigenden Flanke (`pressed && !touch_was_pressed`), um genau einmal pro Tippen auszulösen.

---

## Aktionsabläufe

### Aktion für die Boot-Partition

```mermaid
sequenceDiagram
    participant UI as Menü-Benutzeroberfläche
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting label...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: Partition-Handle oder NULL
    alt Partition gefunden
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else nicht gefunden
        UI->>UI: show_status("label not found!", RED)
        UI->>UI: Menü neu zeichnen
    end
```

### Aktion zum Flashen der Firmware von der SD-Karte (`action_sd_update`)

```mermaid
sequenceDiagram
    participant UI as Menü-Benutzeroberfläche
    participant SD as SD-Karte
    participant OTA as ESP-IDF OTA API

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: fseek verwenden, um die Dateigröße zu ermitteln, <= Partitionsgröße prüfen
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop 1-KB-Chunks bis EOF lesen
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    alt Erfolg
        UI->>SD: esp3dfw.bin in esp3dfw.ok umbenennen
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(true, "Success! Rebooting...")
        UI->>UI: esp_restart()
    else Fehler
        UI->>SD: esp3dfw.bin in esp3dfw.bad umbenennen
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(false, ...)
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Aktion zum Flashen der Ressourcen von der SD-Karte (`action_sd_update_res`)

Folgt dem gleichen Muster SD einbinden → öffnen → prüfen → löschen → schreiben → umbenennen, zielt aber direkt auf die DATA-Partition `ui_resources` und verwendet dabei direkt `esp_partition_erase_range()` + `esp_partition_write()` (kein OTA-Handle erforderlich).

Ein zusätzlicher Schritt: Ein **Build-Header mit 16 Bytes** wird vom Anfang von `ui_resources.bin` gelesen und vor dem Flashen protokolliert. Das Header-Format ist `"ESP3"` (4 Bytes) + eine Variantenzeichenkette mit 12 Zeichen. So können Abweichungen bei der Variante früh erkannt werden (falscher Firmware-Typ oder falsche Displayauflösung). Alte Binärdateien ohne Header geben eine Warnung aus und fahren fort.

---

## Funktionen zur Darstellung auf dem Display

Alle Zeichenaufrufe laufen über die GFX-API, die in [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) definiert ist.

### Layout-Konstanten

| Konstante | Wert | Beschreibung |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 272 | Logische Breite im Hochformat (Pixel) |
| `SCREEN_HEIGHT` | 480 | Logische Höhe im Hochformat (Pixel) |
| `FONT_WIDTH` | 12 | Pixel pro Zeichenspalte |
| `FONT_HEIGHT` | 24 | Pixel pro Zeichenzeile |
| `MENU_START_Y` | 94 | Y-Koordinate des ersten Menüpunkts |
| `MENU_ITEM_H` | 34 | Höhe jeder Menüzeile |
| `MENU_PAD_X` | 20 | Horizontaler Innenabstand für Menüpunkte |
| `BTN_CIRCLE_R` | 30 | Radius des virtuellen Button-Kreises |
| `BTN_HINT_H` | 69 | Gesamthöhe der Button-Hinweisleiste |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Obere Kante der Button-Hinweisleiste |
| `BTN_HINT_CX1/2/3` | `W/2-100`, `W/2`, `W/2+100` | X-Positionen der Mitte der Button-Symbole |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y-Koordinate der Fußzeilenmeldung |

### Referenz der UI-Funktionen

| Funktion | Beschreibung |
|----------|-------------|
| `draw_header()` | Löscht den Bildschirm, doppelter Rahmen, Versionstitel (CYAN), horizontaler Trenner |
| `draw_menu()` | Vollständiges Neuzeichnen des Menüs: Kopfzeile + aktive Partition (YELLOW) + SD-Anzeigen + alle Punkte + Fußzeile + Button-Hinweise |
| `draw_menu_item(index)` | Zeichnet einen Menüpunkt mit oder ohne dunkelblaue Auswahlmarkierung und hellblauem Text neu |
| `draw_sd_indicators()` | Zeigt die Badges `FW` (grün) und/oder `RES` (cyan), wenn auf der SD-Karte Dateien erkannt wurden |
| `draw_footer_zone()` | Zeichnet die aktive Statusmeldung oder, falls keine vorhanden ist, `"Power off to cancel"` (dunkelgrau) |
| `draw_flashing_screen()` | Overlay über den ganzen Bildschirm während des Flashens: Titel (YELLOW) + `"Do NOT power off!"` (RED) |
| `draw_progress(percent)` | Weiße, umrandete Fortschrittsleiste, grün gefüllt, plus Prozenttext darunter |
| `draw_result(success, msg)` | Grüne Erfolgsmeldung oder rote Ergebniszile `"FAILED! Power cycle."` |
| `draw_button_hints()` | Horizontaler Trenner + drei Doppelkreis-Symbole mit Hoch-/Runter-/Häkchen-Symbolen |
| `draw_button_hint_pressed(btn)` | Zeichnet einen Button für die visuelle Rückmeldung bei Touch-Betätigung in Violett neu |
| `draw_circle(cx, cy, r, color)` | Midpoint-Circle-Algorithmus, nur Umriss |
| `draw_up_arrow(cx, cy, color)` | Nach oben zeigender Pfeil, zentriert bei (cx, cy), skaliert für r=30 |
| `draw_down_arrow(cx, cy, color)` | Nach unten zeigender Pfeil, zentriert bei (cx, cy), skaliert für r=30 |
| `draw_check_mark(cx, cy, color)` | Häkchen, Striche mit 4 px Dicke, skaliert für r=30 |

### Farbpalette

| Konstante | RGB | Verwendung für |
|----------|-----|---------|
| `MENU_HIGHLIGHT` | Dunkelblau (0, 80, 160) | Hintergrund der Auswahlmarkierung |
| `MENU_HIGHLIGHT_TXT` | Hellblau (80, 160, 255) | Text des ausgewählten Menüpunkts |
| `BTN_NAV_COLOR` | Blau (100, 160, 255) | Symbole der Hoch-/Runter-Buttons im Ruhezustand |
| `BTN_OK_COLOR` | Grün (100, 220, 100) | Symbol des OK-/Auswählen-Buttons im Ruhezustand |
| `BTN_PRESSED_COLOR` | Violett (180, 80, 220) | Jeder Button während der Rückmeldung bei Druck |

---

## Snapshot-System (optional)

Wenn mit `ENABLE_SNAPSHOT` kompiliert wird, löst das Drücken von **GPIO0** (BOOT-Taste auf Evaluierungs-Boards) eine vollständige Bildschirmaufnahme aus, die auf der SD-Karte als Roh-Pixeldatei gespeichert wird. Wird während der Entwicklung und QA verwendet, um Factory-UI-Zustände ohne USB-Verbindung aufzunehmen.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW in snapshot_check erkannt"]
    DEBOUNCE["50ms debounce re-check"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\nsnap000.raw bis snap999.raw durchsuchen\nersten fehlenden Index zurückgeben"]
    BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')"]
    REDRAW{Flash in\nprogress?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(if any)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    WAIT["Auf Freigabe von GPIO0 warten + 50ms-Debounce"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN --> REDRAW
    REDRAW -- ja --> FLASH --> END
    REDRAW -- nein --> MENU --> END
    END --> INCR --> WAIT
```

Rohdateien können mit `snap2png.py` in [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) in PNG konvertiert werden.

---

## Logging-Gate (`factory_log.h`)

### Makro `FACTORY_LOGD`

Gesteuert durch `FACTORY_LOG_LEVEL` (gesetzt über `ENABLE_FACTORY_DEBUG_LOG` in `CMakeLists.txt`), unabhängig von der sdkconfig-Log-Grenze:

| `FACTORY_LOG_LEVEL` | Verhalten von `FACTORY_LOGD` |
|---------------------|------------------------|
| `0` (Standard / Produktion) | Erweitert zu einer No-op; nur `ESP_LOGW` / `ESP_LOGE` bleiben aktiv |
| `1` (Debug-Build) | Erweitert zu `ESP_LOGI`; alle Log-Level aktiv |

Interne ESP-IDF-Logs (Startbanner, spi_flash, sdmmc, ...) werden in der Produktion durch ein separates `sdkconfig.prod_log`-Overlay stummgeschaltet, das beim Build angewendet wird — diese werden vor `app_main()` ausgelöst und können nicht zur Laufzeit gesteuert werden.

### `factory_log_silence_sd_stack()`

Wird zuerst in `app_main()` aufgerufen. Schaltet die Log-Tags der SD/FAT-Treiber zur Laufzeit stumm, indem `esp_log_level_set(..., ESP_LOG_NONE)` für `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio` verwendet wird. Dies verhindert, dass der SD-Stack in Debug-Builds, in denen `FACTORY_LOG_LEVEL=1` die sdkconfig-Grenze für alles auf INFO anhebt, zu ausführlich wird.

---

## Wichtigste Unterschiede zum Referenz-Board (`pibot_pendant_v1_0`)

| Aspekt | `pibot_pendant_v1_0` | `esp32s3_hmi43v3` (dieses Modul) |
|--------|---------------------|----------------------------------|
| Display-Bus | SPI (ILI9341) | Intel-8080-parallel (RM68120) |
| IO-Expander | Keiner | TCA9554 (Hintergrundbeleuchtung + Touch-Reset) |
| I2C-Initialisierung | Nur in `touch_init()` | Explizites `bus_i2c_init()` vor dem Display |
| Physische Tasten | Ja (bestückt) | Nein (`GPIO_NUM_NC`) |
| Custom-Bootloader | Ja | Nein |
| Factory-Zugang | BOOT-Taste gedrückt halten oder ESP444 | Nur Softwarebefehl ESP444 |
| Canvas-Größe | 240 x 320 Hochformat | 272 x 480 Hochformat (um 90 Grad gedreht) |
| Layout-Skalierung | Referenz (x1.0) | x0.85 horizontal von der 320-px-Referenz |
| Touch-Trefferzonen | Spaltendrittel | Mittelpunkte der Icon-Zentren |
| Snapshot-GPIO | GPIO0 | GPIO0 (gleich) |

Für Boards mit demselben Factory-Logik-Muster siehe auch [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) und [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).
