---
title: "esp32s3_8048s070c_factory_app_main"
---

# esp32s3_8048s070c_factory_app_main

## Übersicht

Das Modul `esp32s3_8048s070c_factory_app_main` ist der **Einstiegspunkt der Wiederherstellungsanwendung** für das Board ESP32-S3 8048S070C. Es läuft von der dedizierten `factory`-OTA-Partition und stellt ein per Touch bedienbares Menü bereit, mit dem Bediener:

- eine bestimmte OTA-Anwendungspartition starten können (`app0` oder `app1`)
- neue Hauptfirmware von einer SD-Karte flashen können (`esp3dfw.bin`)
- neue UI-Ressourcendaten von einer SD-Karte flashen können (`ui_resources.bin`)
- (optional, nur für die Fehlersuche) Roh-Snapshots des Bildschirms im RGB565-Format über GPIO0 auf die SD-Karte schreiben können

Das Modul ist das direkte Gegenstück zu [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — es teilt dieselbe Menüarchitektur, denselben OTA-Wiederherstellungsmechanismus und dieselbe Menge an Aktionen, richtet sich aber an ein **reines Touch-Board**: Der 8048S070C hat **keine physischen Tasten und keinen Haken für einen eigenen Bootloader**. Die gesamte Navigation erfolgt über drei virtuelle Tasten, die am unteren Rand des Bildschirms dargestellt und über den kapazitiven GT911-Touchscreen berührt werden. Ein Drehgeber und physische Tasten werden architektonisch unterstützt, sind auf dem ausgelieferten Board jedoch nicht bestückt (`GPIO_NUM_NC`); ihre Codepfade sind abgesichert und laufen zur Laufzeit als No-ops.

---

## Hardware-Kontext des Boards

| Eigenschaft | Wert |
|---|---|
| MCU | ESP32-S3 |
| Bildschirm | 800 × 480, RGB parallel (Controller EK9716) |
| Ausrichtung des physischen Glases | Querformat |
| Gehäusehalterung des Handbediengeräts | um 90° gedreht |
| Logische Zeichenfläche | 480 breit × 272 hoch (Hochformat) |
| Touch-Controller | GT911 kapazitiv, I2C |
| Physische Tasten | Keine — `BUTTON_n_PIN = GPIO_NUM_NC` |
| Encoder | Keiner — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Summer | Keiner — `BUZZER_PIN = GPIO_NUM_NC` |
| SD-Karte | SPI (FATFS, eingebunden unter `/sdcard`) |
| Snapshot-Trigger | GPIO0 (BOOT-Taste) — nur wenn `ENABLE_SNAPSHOT` definiert ist |

Da dieses Board keine physische Boot-Taste hat, gibt es für die Factory-App **keinen eigenen Bootloader**. Der Einstieg in die Factory-Partition erfolgt ausschließlich über den Softwarebefehl `[ESP444]FACTORY`, den die Hauptfirmware sendet (siehe `esp444.cpp`).

---

## Architektur

### Modulstruktur

```
boards/esp32s3_8048s070c/Factory/main/
├── main.c              ← This module: app entry, menu, OTA actions
├── factory_log.h       ← Compile-time log gate (FACTORY_LOGD macro)
├── gfx.c / gfx.h       ← Pixel drawing layer, snapshot capture
├── buttons.c           ← GPIO button polling (no-op on this board)
├── encoder.c           ← PCNT quadrature decoder (no-op on this board)
├── touch.c / touch.h   ← GT911 I2C capacitive touch driver
├── buzzer.c            ← GPIO square-wave buzzer (no-op on this board)
└── sdcard.c            ← SPI FATFS SD mount / unmount
```

### Position im Modulbaum

```
esp32s3_8048s070c_factory_app
├── esp32s3_8048s070c_factory_app_main      ← THIS MODULE
├── esp32s3_8048s070c_factory_app_display   (gfx.c)
├── esp32s3_8048s070c_factory_app_input     (buttons, encoder, touch, buzzer)
├── esp32s3_8048s070c_factory_app_storage   (sdcard.c)
└── esp32s3_8048s070c_factory_app_tools     (flash scripts)
```

Das BSP (`esp32s3_8048s070c_bsp`) wird von der Factory-App **nicht verwendet**. Die Factory-App steuert die Hardware direkt über ihre eigenen leichtgewichtigen Treiber anstelle der LVGL-integrierten BSP-Schicht, die von der Haupt-Firmware verwendet wird.

---

## Komponentenarchitektur

```mermaid
graph TD
    subgraph Factory["Factory-App - esp32s3_8048s070c"]
        MAIN["main.c\n─────────────\napp_main()\nrestore_otadata_from_backup()\nboot_partition()\nMenü-Zustandsmaschine\nOTA-Flash-Aktionen\nSnapshot-Koordinator"]

        GFX["gfx.c\n─────────────\ngfx_init / gfx_clear\ngfx_draw_string / gfx_hline\ngfx_fill_rect / gfx_rect\ngfx_flush\ngfx_snapshot_begin/end"]

        TOUCH["touch.c\n─────────────\ntouch_init() - GT911 I2C\ntouch_read() → touch_point_t"]

        BTN["buttons.c\n─────────────\nbuttons_init()\nbutton_wait_press()\n[keine Aktion: GPIO_NUM_NC]"]

        ENC["encoder.c\n─────────────\nencoder_init()\nencoder_read()\n[keine Aktion: GPIO_NUM_NC]"]

        BUZ["buzzer.c\n─────────────\nbuzzer_init()\nbuzzer_beep_short()\n[keine Aktion: GPIO_NUM_NC]"]

        SD["sdcard.c\n─────────────\nsdcard_mount()\nsdcard_unmount()"]

        LOG["factory_log.h\n─────────────\nMakro FACTORY_LOGD\nfactory_log_silence_sd_stack()"]
    end

    subgraph HW["Hardware / ESP-IDF"]
        FLASH["esp_ota_ops\nesp_flash\nesp_partition"]
        GT911["GT911-Touch\nI2C"]
        EK9716_HW["EK9716-Treiber\nRGB parallel"]
        SDSPI["SPI FATFS\n/sdcard"]
        GPIO0["GPIO0\nSnapshot-Trigger"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> FLASH

    GFX --> EK9716_HW
    TOUCH --> GT911
    SD --> SDSPI
```

---

## Wichtige Datenstrukturen

### `menu_item_t`

Beschreibt einen einzelnen Eintrag im Recovery-Menü.

```c
typedef struct {
    const char *label;       // Display string
    menu_action_t action;    // Enum identifying the action to execute
    uint16_t color;          // RGB565 foreground color when not selected
} menu_item_t;
```

**Menüaktionen (`menu_action_t`):**

| Enum-Wert | Wirkung |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Setzt die Boot-Partition auf `app0` und startet neu |
| `MENU_ACTION_BOOT_APP1` | Setzt die Boot-Partition auf `app1` und startet neu |
| `MENU_ACTION_SD_UPDATE_APP0` | Flasht `esp3dfw.bin` von der SD nach `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Flasht `esp3dfw.bin` von der SD nach `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | Flasht `ui_resources.bin` von der SD in die Partition `ui_resources` |

### `touch_point_t`

Wird von `touch_read()` zurückgegeben, nachdem die rohen GT911-Koordinaten auf logische Bildschirmkoordinaten skaliert wurden.

```c
typedef struct {
    bool    pressed;   // True when a touch contact exists
    int16_t x;         // Scaled X in [0, SCREEN_WIDTH)
    int16_t y;         // Scaled Y in [0, SCREEN_HEIGHT)
} touch_point_t;
```

---

## Flash-Adresszuordnung (OTA-Wiederherstellung)

Die Haupt-Firmware (über `esp444.cpp`) schreibt eine Sicherung des OTA-Datenbereichs in einen reservierten Bereich, bevor die Boot-Partition auf factory umgeschaltet wird. Beim Start liest dieses Modul die Sicherung und stellt die ursprüngliche OTA-Konfiguration wieder her, anschließend wird der Sicherungsbereich gelöscht, damit der Vorgang sich nicht wiederholt.

```
Flash address map (relevant region)
────────────────────────────────────────
0x00000  Bootloader
   ...
0x0B000  OTADATA_BACKUP_OFFSET   ← 4 KB backup sector (written by main firmware)
           [entry1 — 32 bytes]
           [entry2 — 32 bytes]
           [zeros until...]
   0x40:  BACKUP_MAGIC (0xAA55AA55)
0x0C000  Partition table
0x0D000  NVS partition
   ...
0x10000  OTADATA_OFFSET          ← Live OTA data (2 × 4 KB sectors)
0x11000
   ...
[app partitions]
```

> **Hinweis zur Portierung:** `OTADATA_BACKUP_OFFSET` (0xB000) muss nach dem Ende des Bootloaders und vor der Partitionstabelle (0xC000) liegen und muss 4-KB-ausgerichtet sein. Beim Portieren auf ein anderes Board diesen Wert neu berechnen und in beiden `factory/main/main.c` und der `esp444.cpp` der Haupt-Firmware identisch halten.

> **Build-Anforderung:** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` ist in der `sdkconfig` des Factory-Bereichs erforderlich, da der Sicherungs-Offset unter die erste Partitionsgrenze fällt. Dies ist absichtlich — die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug, das direkt auf den Flash-Speicher zugreift.

---

## Startsequenz

```mermaid
sequenceDiagram
    participant POR as Einschalten / Reset
    participant BL as Bootloader
    participant FM as Haupt-Firmware (app0/app1)
    participant FA as Factory-App (app_main)
    participant Flash as SPI-Flash

    POR->>BL: Boot
    BL->>BL: otadata lesen, aktive Partition auswählen
    BL->>FM: Haupt-Firmware starten

    note over FM: [ESP444]FACTORY-Befehl empfangen
    FM->>Flash: otadata-Backup nach 0xB000 schreiben
    FM->>Flash: esp_ota_set_boot_partition("factory")
    FM->>FM: esp_restart()

    BL->>FA: Factory-App starten

    FA->>Flash: restore_otadata_from_backup()
    note over FA: Liest Magic-Byte bei 0xB040,<br/>stellt Einträge bei 0x10000 wieder her,<br/>löscht den Backup-Sektor

    FA->>FA: factory_log_silence_sd_stack()
    FA->>FA: ek9716_init() + gfx_init()
    FA->>FA: buttons_init() [no-op]
    FA->>FA: encoder_init() [no-op]
    FA->>FA: touch_init() [GT911 über I2C]
    FA->>FA: buzzer_init() [no-op]
    FA->>FA: Vorhandensein der app1-Partition prüfen
    FA->>FA: probe_sd_files()
    FA->>FA: draw_menu()
    FA->>FA: Hauptschleife für die Eingabe starten
```

---

## Hauptschleife — Eingabeverteilung

Alle drei Eingabequellen (physische Tasten, Encoder und Touch) werden über eine einzige `dispatch_button()`-Funktion zusammengefasst. Da auf diesem Board weder physische Tasten noch ein Encoder bestückt sind, ist der Touch-Pfad **der einzige aktive Eingabemechanismus zur Laufzeit**.

```mermaid
flowchart TD
    LOOP([Tick der Hauptschleife])

    LOOP --> SNAP{{"ifdef ENABLE_SNAPSHOT\nsnapshot_check()"}}
    SNAP --> ENC_READ["encoder_read()\ngibt 0 zurück - kein Encoder"]
    ENC_READ --> ENC_ACT{enc != 0?}
    ENC_ACT -- "CW: positiv" --> UP["menu_move(-1)\nnach oben scrollen"]
    ENC_ACT -- "CCW: negativ" --> DOWN["menu_move(+1)\nnach unten scrollen"]
    ENC_ACT -- "0" --> BTN_WAIT["button_wait_press(100 ms)\ngibt BTN_NONE zurück"]
    UP --> BTN_WAIT
    DOWN --> BTN_WAIT
    BTN_WAIT --> DISPATCH1["dispatch_button(BTN_NONE)\nkeine Aktion"]
    DISPATCH1 --> TOUCH_READ["touch_read() - GT911 aktiv"]
    TOUCH_READ --> TOUCH_PRESS{"gedrückt UND\nzuvor nicht\ngedrückt?"}
    TOUCH_PRESS -- Ja --> HIT["touch_hint_hit_test(x, y)"]
    HIT --> VBTN{vbtn != BTN_NONE?}
    VBTN -- Ja --> FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - no-op\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FEEDBACK --> DISPATCH2["dispatch_button(vbtn)"]
    DISPATCH2 --> ACTION{Taste}
    ACTION -- BTN_1 --> MU["menu_move(-1)"]
    ACTION -- BTN_2 --> MD["menu_move(+1)"]
    ACTION -- BTN_3 --> EXE["execute_selected_action()"]
    VBTN -- Nein --> LOOP
    TOUCH_PRESS -- Nein --> LOOP
    MU --> LOOP
    MD --> LOOP
    EXE --> LOOP
```

---

## Bildschirm-Layout

Die logische Zeichenfläche ist 480 px breit × 272 px hoch (Hochformat im Gehäuse). Alle Y-Koordinaten-Konstanten sind ×0.85 skaliert relativ zu den 320 px breiten Referenz-Boards im Hochformat (z. B. `esp32_3248s035r`).

```
┌─────────────────────────────────────────────────────────────────────────┐  y=0
│  ╔═══════════════════════════════════════════════════════════════════╗   │
│  ║         Recovery v1.2.3              (title, cyan)               ║   │  y=13
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=40
│  ║  Active: app0                        (yellow)                    ║   │  y=45
│  ║  SD: FW RES             (gray label / green FW / cyan RES)       ║   │  y=68
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=88
│  ║                                                                  ║   │
│  ║  ██████████████████  Boot app0  (selected — blue highlight box)  ║   │  y=94
│  ║                       SD → app0                (green)           ║   │  y=128
│  ║                       SD → resources           (cyan)            ║   │  y=162
│  ║                                                                  ║   │
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║       Power off to cancel   (or transient status message)        ║   │  STATUS_Y
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║                                                                  ║   │
│  ║    ◎ Up         ◎ Down       ✓ OK                               ║   │  BTN_HINT_CY
│  ╚═══════════════════════════════════════════════════════════════════╝   │  y=271
└─────────────────────────────────────────────────────────────────────────┘
```

### Geometrie der virtuellen Tastenleiste

Drei runde Touch-Ziele werden am unteren Rand des Bildschirms gezeichnet. Das Hit-Testing teilt den Bildschirm an den **Mittelpunkten zwischen den Symbolzentren** und nicht in Drittel der Bildschirmbreite, weil sich die Symbole auf dieser breiten Zeichenfläche um die Bildschirmmitte gruppieren.

| Virtuelle Taste | Konstante für Mittelpunkt X | Symbol | Aktion |
|---|---|---|---|
| BTN_1 (Hoch) | `SCREEN_WIDTH/2 − 100` | ↑ Pfeil | `menu_move(-1)` |
| BTN_2 (Runter) | `SCREEN_WIDTH/2` | ↓ Pfeil | `menu_move(+1)` |
| BTN_3 (OK) | `SCREEN_WIDTH/2 + 100` | ✓ Häkchen | `execute_selected_action()` |

---

## Funktionsreferenz

### `app_main()`

Einstiegspunkt der ESP-IDF-Anwendung. Steuert die komplette Startsequenz und führt die Hauptschleife für die Eingaben unbegrenzt aus. Kehrt nie zurück.

### `restore_otadata_from_backup()`

```c
static bool restore_otadata_from_backup(void);
```

Wird als erster Schritt in `app_main()` aufgerufen, vor jeder Hardware-Initialisierung. Liest den 4 Byte langen Magic-Wert bei `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET`. Entspricht der Magic-Wert `0xAA55AA55`:

1. Liest beide 32 Byte großen OTA-Dateneinträge aus dem Sicherungssektor.
2. Löscht den aktiven OTA-Datenbereich (zwei 4-KB-Sektoren bei `OTADATA_OFFSET`).
3. Schreibt alle nicht leeren Einträge zurück.
4. Löscht den Sicherungssektor, damit die Wiederherstellung beim nächsten Neustart nicht erneut ausgeführt wird.

Gibt `true` zurück, wenn eine Sicherung gefunden und verarbeitet wurde.

### `boot_partition(const char *label)`

Sucht die benannte Anwendungspartition, ruft `esp_ota_set_boot_partition()` auf und ruft `esp_restart()` auf. Protokolliert einen Fehler und kehrt ohne Neustart zurück, wenn die Partition nicht gefunden wird oder der OTA-Aufruf fehlschlägt.

### `probe_sd_files()`

Bindet die SD-Karte ein, sucht nach `esp3dfw.bin` und `ui_resources.bin` und hängt sie anschließend wieder aus. Setzt die Flags auf Modulebene `sd_has_fw` und `sd_has_res`, die von `draw_sd_indicators()` verwendet werden, um Hinweise zum SD-Inhalt im Menükopf anzuzeigen.

### `touch_hint_hit_test(int x, int y)`

Gibt den virtuellen `button_id_t` (`BTN_1` / `BTN_2` / `BTN_3` / `BTN_NONE`) für eine Touch-Koordinate zurück. Wird nur ausgelöst, wenn `y >= BTN_HINT_BASE_Y`. Die Spaltengrenzen werden als Mittelpunkte zwischen `BTN_HINT_CX1`, `BTN_HINT_CX2` und `BTN_HINT_CX3` berechnet.

### `dispatch_button(button_id_t btn)`

Einheitlicher Handler für alle Eingabequellen. Bildet `BTN_1` → `menu_move(-1)`, `BTN_2` → `menu_move(+1)`, `BTN_3` → `execute_selected_action()` ab. Ignoriert `BTN_NONE`.

### `execute_selected_action()`

Liest `menu_items[menu_selected].action` und ruft die passende Aktionsfunktion auf (`action_boot_partition`, `action_sd_update` oder `action_sd_update_res`).

---

## Aktionen für das SD-Karten-Update

### `action_sd_update(const char *target_label)`

Überträgt `esp3dfw.bin` von der SD-Karte in die benannte OTA-Anwendungspartition mithilfe der ESP-IDF-OTA-API (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Liest und schreibt in 1-KB-Blöcken; ruft `draw_progress()` bei jeder Prozentänderung auf. Bei Erfolg:

- Legt die Boot-Partition auf das aktualisierte Ziel fest.
- Benennt `esp3dfw.bin` → `esp3dfw.ok` um.
- Startet nach 2 Sekunden neu.

Bei Fehler:
- Benennt `esp3dfw.bin` → `esp3dfw.bad` um.
- Kehrt nach 3 Sekunden zum Wiederherstellungsmenü zurück.
- Sucht erneut nach den SD-Dateien, um die Anzeigen in der Kopfzeile zu aktualisieren.

### `action_sd_update_res()`

Überträgt `ui_resources.bin` von der SD-Karte direkt in die Datenpartition `ui_resources` mithilfe von `esp_partition_erase_range` + `esp_partition_write`. Liest den 16 Byte langen Build-Kopf (`"ESP3"` + 12-Zeichen-Variantenzeichenfolge) und protokolliert ihn, um abweichende Varianten vor dem Flashen zu erkennen. Bei Erfolg:

- Benennt `ui_resources.bin` → `ui_resources.ok` um.
- Startet nach 2 Sekunden neu.

Bei Fehler:
- Benennt `ui_resources.bin` → `ui_resources.bad` um.
- Kehrt zum Wiederherstellungsmenü zurück.

---

## Namenskonvention für SD-Dateien

| Pfad | Zweck |
|---|---|
| `/sdcard/esp3dfw.bin` | Haupt-Firmware-Image zum Flashen |
| `/sdcard/esp3dfw.ok` | Nach erfolgreichem Flashen aus `.bin` umbenannt |
| `/sdcard/esp3dfw.bad` | Nach fehlgeschlagenem Flashen aus `.bin` umbenannt |
| `/sdcard/ui_resources.bin` | Image der UI-Ressourcen-Partition |
| `/sdcard/ui_resources.ok` | Nach erfolgreichem Flashen umbenannt |
| `/sdcard/ui_resources.bad` | Nach fehlgeschlagenem Flashen umbenannt |
| `/sdcard/snap%03d.raw` | Debug-Snapshots (wenn `ENABLE_SNAPSHOT` definiert ist) |

---

## SD-Firmware-Flashen — Sequenzdiagramm

```mermaid
sequenceDiagram
    participant User as Benutzer (Touch)
    participant MAIN as main.c
    participant GFX as gfx.c
    participant SD as sdcard.c
    participant OTA as esp_ota_ops

    User->>MAIN: OK antippen (BTN_3), wenn "SD to app0" ausgewählt ist
    MAIN->>GFX: draw_flashing_screen()
    MAIN->>SD: sdcard_mount()
    SD-->>MAIN: ESP_OK
    MAIN->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>MAIN: FILE*
    MAIN->>OTA: esp_ota_begin(app0_part, fw_size, &handle)
    OTA-->>MAIN: ESP_OK

    loop Jeder 1-KB-Block
        MAIN->>SD: fread(buf, 1, 1024, file)
        MAIN->>OTA: esp_ota_write(handle, buf, read_len)
        MAIN->>GFX: draw_progress(percent)
    end

    MAIN->>OTA: esp_ota_end(handle)
    MAIN->>OTA: esp_ota_set_boot_partition(app0_part)
    MAIN->>GFX: draw_result(true, "Success! Rebooting...")
    MAIN->>SD: esp3dfw.bin in esp3dfw.ok umbenennen
    MAIN->>SD: sdcard_unmount()
    MAIN->>MAIN: vTaskDelay(2000 ms) + esp_restart()
```

---

## Snapshot-Subsystem (Optional — `ENABLE_SNAPSHOT`)

Wird mit `ENABLE_SNAPSHOT` kompiliert, löst das Drücken von GPIO0 (die BOOT-Taste auf ESP32-S3-Modulen) eine Bildschirmaufnahme des gesamten Bildschirms auf die SD-Karte aus.

```mermaid
flowchart LR
    GPIO0["GPIO0 BOOT-Taste\ngedrückt"] --> SC["snapshot_check()\n50 ms Entprellzeit"]
    SC --> SN["snap_find_next_number()\nfindet nächste freie\nsnap###.raw auf der SD-Karte"]
    SN --> MT["sdcard_mount()"]
    MT --> BEG["gfx_snapshot_begin(path)\nöffnet .raw-Datei\nschreibt Header: Breite+Höhe als u32 LE\nfüllt den Frame vorab mit Schwarz"]
    BEG --> RD["Vollständiges Neuzeichnen:\ndraw_menu() ODER\ndraw_flashing_screen() + draw_progress()"]
    RD --> SW["snap_write() wird von jedem gfx-Primitive\nwährend des Neuzeichnens aufgerufen - Pixel\nwerden in .raw am richtigen Zeilen-/Spalten-Offset geschrieben"]
    SW --> END["gfx_snapshot_end()\nschließt die Datei, erhöht den Zähler"]
    END --> WAIT["Warten auf Loslassen von GPIO0\n+ 50 ms Entprellzeit"]
```

**Format der Rohdatei:** `[width: u32 LE][height: u32 LE][RGB565 pixels, row-major, native byte order]`

Konvertieren Sie `.raw`-Dateien in PNG mithilfe von `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`.

Die Zustandsvariablen `s_snap_in_flash` und `s_flash_last_percent` stellen sicher, dass der Snapshot die richtige Ansicht neu zeichnet (Flashen läuft oder Idle-Menü), auch wenn er mitten in einer Aktualisierung ausgelöst wird.

---

## Logging-System

### Makro `FACTORY_LOGD` (`factory_log.h`)

Ein **Log-Gate zur Kompilierzeit**, unabhängig vom Haupt-Log-Level der `sdkconfig`:

```c
#if FACTORY_LOG_LEVEL          // Controlled by ENABLE_FACTORY_DEBUG_LOG in CMakeLists.txt
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`ESP_LOGW` und `ESP_LOGE` sind immer aktiv, unabhängig von `FACTORY_LOG_LEVEL`.

### `factory_log_silence_sd_stack()`

Wird als erste Anweisung in `app_main()` aufgerufen. Unterdrückt zur Laufzeit die ausführlichen internen ESP-IDF-SD/FATFS-Log-Tags, damit die vielen Meldungen des SD-Stacks die Logik der Factory-App in Debug-Builds nicht verdecken:

```
sdmmc  vfs_fat_sdmmc  sdmmc_periph  sdmmc_req
sdmmc_common  fatfs  sdspi  sd_diskio
```

---

## Vergleich mit den Modulen vergleichbarer Boards

Dieses Modul ist architektonisch identisch mit den Hauptmodulen der Factory-App auf vergleichbaren Boards. Die wichtigsten Unterschiede gegenüber der Referenzimplementierung:

| Funktion | pibot_pendant_v1_0 | esp32s3_8048s070c |
|---|---|---|
| Display-Treiber | ILI9341 (SPI) | EK9716 (RGB parallel) |
| Touch-Controller | resistiv / keiner | GT911 kapazitiv (I2C) |
| Physische Tasten | Ja (GPIO) | Nein — `GPIO_NUM_NC` |
| Encoder | Ja (PCNT) | Nein — `GPIO_NUM_NC` |
| Summer | Ja (GPIO) | Nein — `GPIO_NUM_NC` |
| Benutzerdefinierter Bootloader | Ja (physische Taste gedrückt halten) | Nein — nur Software-Trigger |
| Virtuelle Tastenleiste | Ja (Touch-Fallback) | Ja (primäre und einzige Eingabe) |
| Logische Bildschirmauflösung | 320 × 480 Hochformat | 480 × 272 Hochformat (gedreht) |
| Y-Skalierung des Layouts | 1,0× (Referenz) | ~0,85× der Referenz |

Boards mit einem ähnlichen Profil (RGB-Panel, nur Touch, kein Bootloader-Hook) sind `esp32s3_8048s043c`, `esp32s3_8048s050c` und `esp32s3_8048_touch_lcd_7`. Ihre Hauptmodulen der Factory-App folgen dem gleichen Muster.

---

## Build-Konfiguration

### Feature-Flags (CMakeLists.txt)

| Flag | Wirkung |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | Setzt `FACTORY_LOG_LEVEL=1`; aktiviert die `FACTORY_LOGD`-Ausgabe |
| `ENABLE_SNAPSHOT` | Aktiviert die GPIO0-Snapshot-Aufnahme; fügt `snapshot_check()`-Aufrufe in der gesamten Hauptschleife und bei den Flash-Aktionen hinzu |
| `ENABLE_CUSTOM_BOOT_LOADER` | Für dieses Board **nicht gesetzt** — der Einstieg in die Factory-App erfolgt nur per Software-Trigger |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | In der Factory-sdkconfig **erforderlich**, um direkte Flash-Schreibvorgänge in den Bereich vor der Partition zu ermöglichen, den die OTA-Backup-Wiederherstellung verwendet |

### Wichtige Compile-Time-Konstanten (`main.c`)

| Konstante | Wert | Beschreibung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Adresse der aktiven OTA-Daten im Flash-Speicher |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB pro Sektor |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse des Sicherungssektors, geschrieben von der Haupt-Firmware |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Versatz des Magic Words innerhalb des Sicherungssektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel, der das Vorhandensein eines gültigen Backups bestätigt |
| `MENU_START_Y` | `94` | Y-Pixel des ersten Menüpunkts |
| `MENU_ITEM_H` | `34` | Höhe jedes Menüpunkts in Pixel |
| `BTN_CIRCLE_R` | `30` | Radius der virtuellen Tastenkreise |
| `BTN_HINT_CX1/2/3` | `SW/2−100`, `SW/2`, `SW/2+100` | X-Mitten der drei virtuellen Tasten |

---

## Verwandte Dokumentation

- [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) — GFX-Zeichenebene und Snapshot-Dateischreiber (`gfx.c`)
- [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) — Treiber für Touch (GT911), Tasten, Encoder und Summer
- [`esp32s3_8048s070c_factory_app_storage`](esp32s3_8048s070c_factory_app_storage.md) — SPI-FATFS-Einhängen/Aushängen der SD-Karte (`sdcard.c`)
- [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) — Flash-Hilfsskripte und Snapshot-Konverter
- [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) — Board Support Package (wird nur von der Haupt-Firmware verwendet, nicht von dieser Factory-App)
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Referenzimplementierung (physische Tasten, ILI9341-SPI-Display)
- `docs/Factory/` — Design-Dokumentation der Factory-App und des Bootloaders
- `docs/architecture/display_drivers.md` — EK9716-RGB-Panel-Treiber, Ausrichtung und Rotationssemantik
