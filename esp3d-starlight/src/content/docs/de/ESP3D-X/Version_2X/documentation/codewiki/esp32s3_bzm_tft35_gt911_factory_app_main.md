---
title: "esp32s3_bzm_tft35_gt911_factory_app_main"
---

# esp32s3_bzm_tft35_gt911_factory_app_main

## Übersicht

Das Modul `esp32s3_bzm_tft35_gt911_factory_app_main` ist der **Kern der Anwendungslogik** der Factory-/Recovery-Firmware für das **ESP32S3-BZM-TFT35-GT911**-Board. Es läuft von der dedizierten `factory`-Flash-Partition und stellt ein per Touch bedienbares Recovery-Menü bereit, das Field-Operators und Entwicklern Folgende ermöglicht:

- Eine bestimmte OTA-Anwendungspartition zu starten (`app0` oder `app1`)
- Ein neues Firmware-Image von einer SD-Karte zu flashen (`esp3dfw.bin` → `app0` oder `app1`)
- Ein UI-Ressourcen-Image von einer SD-Karte zu flashen (`ui_resources.bin` → Partition `ui_resources`)
- Das OTA-Metadaten-Backup wiederherzustellen, das von der Haupt-Firmware vor dem Wechsel ins Recovery geschrieben wurde

Anders als bei den meisten anderen Boards der BSP-Familie **verfügt das ESP32S3-BZM-TFT35-GT911 über keine physischen Tasten, keinen Drehgeber und keinen Summer** (alle sind `GPIO_NUM_NC`). Die Navigation erfolgt ausschließlich über den **GT911-Kapazitäts-Touchscreen** über virtuelle Tasten, die am unteren Rand des Displays gerendert werden. Alle Hardware-No-Op-Pfade sind auf Treiberebene abgesichert, sodass der Code identisch zum Referenzdesign `pibot_pendant_v1_0` bleibt und automatisch funktioniert, falls die physischen Bedienelemente einmal bestückt werden.

> **Einstiegspfad**: Die Factory-Partition wird nur über den Softwarebefehl `[ESP444]FACTORY` aus der Haupt-Firmware erreicht. Es gibt keinen eigenen Bootloader-Hook, da dieses Board keine physische BOOT-Taste zum Gedrückthalten beim Reset besitzt. Siehe [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) für das Board-BSP, das von der Haupt-Firmware verwendet wird.

---

## Modulstruktur

Dieses Modul ist ein Kind von [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) und enthält zwei Quelldateien:

| Datei | Zweck |
|------|---------|
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | Einstiegspunkt der Anwendung, Menülogik, OTA-Vorgänge, UI-Rendering |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` | Debug-Log-Gate zur Compile-Zeit und Stummschaltung des SD-Stacks |

### Geschwistermodule (gleiches Elternmodul)

| Modul | Verantwortung |
|--------|----------------|
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | Framebuffer-GFX-API + ST7796-SPI-Display-Treiber |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Tasten (No-op), Drehgeber (No-op), GT911-Touch, Summer (No-op) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Einhängen/Aushängen der SD-Karte |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Hostseitige Skripte zum Flashen und zur Schriftgenerierung |

---

## Architektur

### Beziehungen zwischen den Komponenten auf hoher Ebene

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_bzm_tft35_gt911_factory_app_main (dieses Modul)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM[draw_menu / UI-Renderfunktionen]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST[snapshot_take / snapshot_check]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD[st7796_init / st7796_flush / st7796_backlight]
    end

    subgraph input["factory_app_input"]
        TOUCH[touch_init / touch_read - GT911]
        BTN[buttons_init / button_wait_press - keine Funktion]
        ENC[encoder_init / encoder_read - keine Funktion]
        BUZ[buzzer_init / buzzer_beep_short - keine Funktion]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA[esp_ota_begin / write / end / set_boot_partition]
        PART[esp_partition_write / erase_range]
        EFLASH[esp_flash_read / write / erase_region]
    end

    AM --> ROB
    AM --> LCD
    AM --> GFX
    AM --> TOUCH
    AM --> BTN
    AM --> ENC
    AM --> BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD
    ASU --> OTA
    ASUR --> SD
    ASUR --> PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX
    ST --> SD
```

---

## Boot- und Einstiegsablauf

Die Factory-Partition wird durch den Befehl `ESP444` der Hauptfirmware aktiviert (`esp444.cpp`). Bevor die Boot-Partition gewechselt wird, führt die Hauptfirmware Folgendes aus:

1. Liest die aktuellen OTA-Datensektoren aus dem Flash-Offset `0x10000`
2. Schreibt sie in einen Sicherungssektor bei `0xB000`
3. Versieht die Sicherung mit dem Magic-Wert `0xAA55AA55` am Sicherungs-Offset `0x40`
4. Setzt die Boot-Partition auf `factory` und startet neu

Beim allernexten `app_main`-Aufruf erkennt `restore_otadata_from_backup()` diese Sicherung und stellt sie wieder her, **bevor eine andere Initialisierung ausgeführt wird**, sodass bei einem Spannungsverlust während der Wiederherstellung beim nächsten Booten dennoch die richtige OTA-Partition wiederhergestellt wird.

```mermaid
sequenceDiagram
    participant Main as Haupt-Firmware (esp444.cpp)
    participant Boot as ESP-IDF-Bootloader
    participant Factory as Factory-app_main

    Main->>Main: otadata-Backup → 0xB000 + Magic-Stempel
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Start der Factory-Partition
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Magic bei 0xB000 + 0x40 erkennen
    Factory->>Factory: 0x10000 löschen, OTA-Einträge zurückschreiben
    Factory->>Factory: Backup-Sektor löschen (0xB000)
    Factory->>Factory: st7796_init() + gfx_init()
    Factory->>Factory: Initialisierung von Buttons / Encoder / Touch / Buzzer
    Factory->>Factory: Menüpunkte erstellen, probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Ereignisschleife starten
```

---

## OTA-Backup / Restore-Architektur

```mermaid
graph LR
    subgraph flash_map["Flash-Map (relevante Bereiche)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Backup-Sektor (4 KB)"]
        PT["0xC000  Partitionstabelle"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 × 4 KB)"]
    end

    OTADATA -- "Sicherung durch die Haupt-Firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "Wiederherstellung durch die Factory-App app_main\nbeim Start" --> OTADATA
```

### Einschränkungen

| Einschränkung | Wert | Begründung |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Nach dem Ende des Bootloaders, vor der Partitionstabelle (`0xC000`), an 4 KB ausgerichtet |
| `OTADATA_OFFSET` | `0x10000` | Feste ESP-IDF-otadata-Position |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | Ein ESP-IDF-OTA-Statuseintrag |
| `BACKUP_MAGIC` | `0xAA55AA55` bei `+0x40` | Prüfung auf Vorhandensein vor dem Restore |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Muss `y` sein | `esp_flash_erase_region` zielt auf eine Adresse unterhalb der ersten Partition |

> ⚠️ **Hinweis zum Portieren**: Wenn diese Factory-App an ein Board mit einem anderen Flash-Layout angepasst wird, `OTADATA_BACKUP_OFFSET` neu berechnen und **beide** Stellen – diese Datei und die `esp444.cpp` der Haupt-Firmware – mit demselben Wert aktualisieren.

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

Die Menüpunkte werden beim Start dynamisch anhand der erkannten Partitionen und des Inhalts der SD-Karte aufgebaut:

| Beschriftung | Aktion | Wird angezeigt, wenn |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Immer |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `app1`-Partition erkannt |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Immer |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `app1`-Partition erkannt |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Immer |

### Bildschirm-Layout (320 × 480 Hochformat)

```
┌────────────────────────────────┐  ← Y=0
│   Recovery vX.Y.Z  (title)    │  Y=13   CYAN
│ ─────────────────────────────  │  Y=40   separator
│   Active: <partition>          │  Y=53   YELLOW
│   SD: FW  RES                  │  Y=81   SD indicators
│ ─────────────────────────────  │  Y=104  separator
│                                │
│  [ Boot app0              ]    │  Y=111  (MENU_START_Y)
│  [ SD -> app0             ]    │  Y=151  each item H=40
│  [ SD -> app1             ]    │  Y=191
│  [ SD -> resources        ]    │  Y=231
│                                │
│ ─────────────────────────────  │  STATUS_Y − 7  separator
│   <status / "Power off">       │  STATUS_Y  footer zone
│ ─────────────────────────────  │  BTN_HINT_BASE_Y  separator
│   (↑)       (↓)       (✓)     │  BTN_HINT_CY  virtual buttons
└────────────────────────────────┘  ← Y=479
```

### Touch-Bereiche virtueller Tasten

Die physischen Tasten sind nicht bestückt (`GPIO_NUM_NC`). Drei virtuelle Tasten werden als Symbole mit Kreisumriss am unteren Rand des Bildschirms gezeichnet. Die **Touch-Trefferzonen umfassen jeweils ein Drittel der vollständigen Bildschirmbreite** — viel größer als die gezeichneten Kreise — für einfaches Antippen.

```
Screen width: 320 px
│     col 0–106      │    col 107–213    │    col 214–320    │
│  BTN_1 (↑ Up)      │  BTN_2 (↓ Down)  │  BTN_3 (✓  OK)   │
│  CX1 = 60          │  CX2 = 160        │  CX3 = 260        │
│  BLUE              │  BLUE             │  GREEN            │
```

`touch_hint_hit_test(x, y)` gibt `BTN_NONE` für jedes `y < BTN_HINT_BASE_Y` zurück, sodass Antippen von Menüpunkten nie als Tastendruck fehlinterpretiert wird.

---

## Verarbeitung von Eingabeereignissen

```mermaid
flowchart TD
    LOOP([Hauptschleife]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- ja --> SC[snapshot_check GPIO0]
    SNAP -- nein --> ENC_RD
    SC --> ENC_RD[encoder_read - keine Operation auf diesem Board]
    ENC_RD -->|Klicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|Klicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD[button_wait_press 100ms - keine Operation]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|gedrückt UND nicht war_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|sonst| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms Verzögerung\ndraw_button_hints]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Schleifen-Timing**: `button_wait_press(100)` blockiert bei jedem Durchlauf für bis zu 100 ms. Auf diesem Board läuft die Schleife, da physische Tasten sofort `BTN_NONE` zurückgeben, mit etwa 100 ms Takt, was ein reaktionsschnelles Abfragen des Touchs ermöglicht.

---

## Abläufe der Aktionen

### Aktion zum Starten einer Partition

```mermaid
sequenceDiagram
    participant UI as Menü-Benutzeroberfläche
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Starte <label>...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: Partition-Handle oder NULL
    alt Partition gefunden
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else nicht gefunden
        UI->>UI: show_status("<label> nicht gefunden!", RED)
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
    UI->>UI: fseek → Dateigröße abrufen
    UI->>UI: Größe ≤ Partitionsgöße überprüfen
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop 1-KB-Blöcke bis EOF lesen
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    UI->>SD: esp3dfw.bin → esp3dfw.ok umbenennen
    UI->>SD: sdcard_unmount()
    UI->>UI: draw_result(success, "Success! Rebooting...")
    alt Erfolg
        UI->>UI: esp_restart()
    else Fehler
        UI->>SD: esp3dfw.bin → esp3dfw.bad umbenennen
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Flash-Aktion für SD-Ressourcen (`action_sd_update_res`)

Folgt dem gleichen Muster wie das Flashen der Firmware, zielt aber auf die DATA-Partition `ui_resources` und verwendet `esp_partition_erase_range()` + `esp_partition_write()` direkt (kein OTA-Handle). Der binäre Header (`ESP3`-Magie + Varianten-String mit 12 Zeichen) wird vor dem Flashen gelesen und protokolliert, damit Abweichungen bei der Variante früh erkannt werden (falscher Firmware-Typ oder falscher Übertragungsweg).

---

## Funktionen zur Bildschirmdarstellung

Alle Zeichenaufrufe laufen über die GFX-API, die in [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) definiert ist.

### Layout-Konstanten

| Konstante | Wert | Beschreibung |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 320 | Bildschirmbreite im Hochformat (Pixel) |
| `SCREEN_HEIGHT` | 480 | Bildschirmhöhe im Hochformat (Pixel) |
| `FONT_WIDTH` | 11 | Pixel pro Zeichenspalte |
| `FONT_HEIGHT` | 21 | Pixel pro Zeichenzeile |
| `MENU_START_Y` | 111 | Y-Koordinate des ersten Menüpunkts |
| `MENU_ITEM_H` | 40 | Höhe jeder Menüpunkt-Zeile |
| `MENU_PAD_X` | 20 | Horizontaler Innenabstand für Menüpunkte |
| `BTN_CIRCLE_R` | 27 | Radius des virtuellen Button-Kreises |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Y-Koordinate der Fußzeilenmeldung |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Oberkante der Button-Hinweisleiste |

> Die Layout-Konstanten sind gegenüber der Referenz 240×320 (`pibot_pendant_v1_0`) um den Faktor ×4/3 skaliert, damit sie zum 320×480-Bildschirm und der im gleichen Verhältnis größeren Schrift 11×21 passen.

### Referenz der UI-Funktionen

| Funktion | Beschreibung |
|----------|-------------|
| `draw_header()` | Löscht den Bildschirm, doppelter Rahmen, Titel, Trennlinie |
| `draw_menu()` | Vollständiges Neuzeichnen des Menüs: Kopfzeile + aktive Partition + SD-Anzeigen + alle Einträge + Fußzeile + Button-Hinweise |
| `draw_menu_item(index)` | Zeichnet einen einzelnen Menüpunkt mit oder ohne Auswahlhervorhebung neu |
| `draw_sd_indicators()` | Zeigt `FW` (grün) und/oder `RES` (cyan) an, wenn auf der SD-Karte Dateien erkannt wurden |
| `draw_footer_zone()` | Statusmeldung oder "Ausschalten zum Abbrechen", wenn keine Meldung ansteht |
| `draw_flashing_screen()` | Vollbild-Overlay für laufendes Flashen mit der Warnung "Nicht ausschalten!" |
| `draw_progress(percent)` | Umrandeter Fortschrittsbalken + Prozenttext |
| `draw_result(success, msg)` | Grüne Erfolgsmeldung oder rote Fehlermeldung |
| `draw_button_hints()` | Horizontale Trennlinie + drei Kreis-Icons mit ↑ ↓ ✓ |
| `draw_button_hint_pressed(btn)` | Zeichnet einen Button in Violett neu, als visuelle Rückmeldung bei Touch-Betätigung |
| `draw_circle(cx,cy,r,color)` | Midpoint-Kreisalgorithmus, nur Kontur |
| `draw_up_arrow(cx,cy,color)` | Pfeil nach oben, zentriert bei (cx, cy), passt innerhalb r=27 |
| `draw_down_arrow(cx,cy,color)` | Pfeil nach unten, zentriert bei (cx, cy), passt innerhalb r=27 |
| `draw_check_mark(cx,cy,color)` | Häkchen-Icon, zentriert bei (cx, cy), Striche mit 4 px Dicke |

### Farpalette

| Konstante | RGB565-Wert | Verwendung für |
|----------|-------------|---------|
| `MENU_HIGHLIGHT` | Dunkelblau | Box zur Auswahlhervorhebung |
| `MENU_HIGHLIGHT_TXT` | Hellblau | Text des ausgewählten Eintrags |
| `BTN_NAV_COLOR` | Blau | Icons für die Buttons Hoch/Runter |
| `BTN_OK_COLOR` | Grün | Icon des OK/Auswählen-Buttons |
| `BTN_PRESSED_COLOR` | Violett | Rückmeldung bei Touch-Betätigung |

---

## Snapshot-System (optional)

Wenn mit `-DENABLE_SNAPSHOT` kompiliert wird, löst das Drücken von **GPIO0** (BOOT-Taste auf Evaluierungs-Boards) eine vollständige Bildschirmaufnahme aus, die auf der SD-Karte als Roh-Pixeldatei gespeichert wird.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW in snapshot_check erkannt"]
    DEBOUNCE["Erneute Prüfung nach 50 ms Debounce"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n→ erste freie snap###.raw"]
    BEGIN["gfx_snapshot_begin('/sdcard/snap###.raw')"]
    HEADER["Breiten- und Höhen-Header schreiben\n(2 × uint32 LE = 8 Bytes)"]
    PREFILL["Pixelbereich mit Nullen vorfüllen"]
    REDRAW{Flashen\nläuft?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(falls vorhanden)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    RELEASE["Warten auf GPIO0 HIGH + 50 ms Debounce"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN
    BEGIN --> HEADER --> PREFILL --> REDRAW
    REDRAW -- ja --> FLASH --> END
    REDRAW -- nein --> MENU --> END
    END --> INCR --> RELEASE
```

Snapshot-Dateien sind von `snap000.raw` bis `snap999.raw` benannt. `snap_find_next_number()` durchsucht die vorhandenen Dateien auf der SD-Karte nach dem ersten unbenutzten Index. Das Rohformat (Breite + Höhe als `uint32`-Header in Little-Endian, gefolgt von RGB565-Pixeldaten, zeilenweise) kann mit dem Host-Tool in [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) in PNG konvertiert werden.

---

## Protokollierung (`factory_log.h`)

Das Modul verwendet ein zweistufiges Protokollierungsschema, das vollständig unabhängig vom `esp3d_log`-System der Haupt-Firmware ist (siehe [`factory_logging`](factory_logging.md)):

```mermaid
graph LR
    FLAG{ENABLE_FACTORY_DEBUG_LOG\nin CMakeLists.txt}
    FLAG -- OFF --> PROD["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD → no-op\nsdkconfig.prod_log angewendet\n(schaltet die Boot-Meldungen von ESP-IDF stumm)"]
    FLAG -- ON  --> DEV["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD → ESP_LOGI\nnur Basis-sdkconfig"]
    BOTH["factory_log_silence_sd_stack()\nwird am Anfang von app_main aufgerufen\n→ schaltet sdmmc / fatfs / sdspi\nTags zur Laufzeit stumm (beide Modi)"]
    PROD --> BOTH
    DEV  --> BOTH
```

| Makro / Funktion | Verhalten |
|-----------------|----------|
| `FACTORY_LOGD(tag, fmt, ...)` | → `ESP_LOGI`, wenn `FACTORY_LOG_LEVEL=1`, sonst No-op |
| `ESP_LOGW` / `ESP_LOGE` | Immer aktiv, unabhängig von der Protokollierungsstufe |
| `factory_log_silence_sd_stack()` | Ruft zur Laufzeit `esp_log_level_set(ESP_LOG_NONE)` für 8 SD/FAT-Treiber-Tags auf |

Die Stummschaltung des SD-Stacks wird als erste Anweisung in `app_main` aufgerufen, um zu verhindern, dass internes Rauschen des SD-Treibers den seriellen Monitor auch in Debug-Builds verunreinigt.

---

## Zusammenfassung der Hardware-Konfiguration

| Peripheriegerät | Schnittstelle | Anmerkungen |
|------------|-----------|-------|
| ST7796-Display | SPI (`TFT_HOST`) | 320×480 im Hochformat, RGB565, SPI-DMA-Übertragungen in Chunks |
| Display-DC | GPIO `TFT_DC` | Auswahl Daten/Kommando |
| Display-RST | GPIO `TFT_RST` | Active Low, 10-ms-Impuls, danach 120 ms Ruhezustand |
| Display-CS | GPIO `TFT_CS` | SPI-Chip-Auswahl |
| Display-Hintergrundbeleuchtung | GPIO `TFT_LED` | Active High; aus während `st7796_init`, ein nach `gfx_init` |
| GT911-Touch | I2C (`TOUCH_I2C_PORT_IDX`) | SDA = `TOUCH_I2C_SDA_PIN`, SCL = `TOUCH_I2C_SCL_PIN` |
| GT911-RST | GPIO `TOUCH_RST_PIN` | Reset des Touch-Controllers |
| GT911-INT | GPIO `TOUCH_IRQ_PIN` | Interrupt-Leitung (in der Factory-App abgefragt, kein ISR) |
| Physische Tasten | `GPIO_NUM_NC` | Nicht bestückt — `buttons_init` überspringt die GPIO-Konfiguration, `button_wait_press` gibt `BTN_NONE` zurück |
| Drehgeber | `GPIO_NUM_NC` | Nicht bestückt — `encoder_init` kehrt früh zurück, `encoder_read` gibt `0` zurück |
| Summer | `GPIO_NUM_NC` | Nicht bestückt — `buzzer_beep_short` ist ein No-op |
| Snapshot-Trigger | GPIO0 | Nur, wenn `ENABLE_SNAPSHOT` einkompiliert ist |
| SD-Karte | SPI oder SDIO | Über `sdcard_mount()` / `sdcard_unmount()` |

---

## Konventionen für Dateien auf der SD-Karte

| Pfad | Zweck | Nach Erfolg | Nach Fehler |
|------|---------|---------------|---------------|
| `/sdcard/esp3dfw.bin` | Firmware-Image zum Flashen | Umbenannt → `esp3dfw.ok` | Umbenannt → `esp3dfw.bad` |
| `/sdcard/esp3dfw.ok` | Aufzeichnung des letzten erfolgreichen Firmware-Flashens | — | — |
| `/sdcard/esp3dfw.bad` | Aufzeichnung des letzten fehlgeschlagenen Firmware-Flashens | — | — |
| `/sdcard/ui_resources.bin` | UI-Ressourcen-Image zum Flashen | Umbenannt → `ui_resources.ok` | Umbenannt → `ui_resources.bad` |
| `/sdcard/ui_resources.ok` | Aufzeichnung des letzten erfolgreichen Flashens der Ressourcen | — | — |
| `/sdcard/ui_resources.bad` | Aufzeichnung des letzten fehlgeschlagenen Flashens der Ressourcen | — | — |
| `/sdcard/snap###.raw` | Bildschirm-Snapshots (optional, `ENABLE_SNAPSHOT`) | — | — |

`probe_sd_files()` bindet die SD-Karte ein, prüft, ob `esp3dfw.bin` und `ui_resources.bin` vorhanden sind, und bindet sie danach wieder aus. Es wird beim Start und erneut nach jedem fehlgeschlagenen Flashen aufgerufen, um die Anzeige-Badges `FW`/`RES` im Menükopf zu aktualisieren.

---

## Vergleich mit Factory-Apps anderer Boards

Dieses Modul ist architektonisch identisch mit der Referenz [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md). Board-spezifische Unterschiede beschränken sich auf:

| Aspekt | ESP32S3-BZM-TFT35-GT911 | pibot_pendant_v1_0 |
|--------|-------------------------|---------------------|
| Display-Treiber | ST7796 SPI | ILI9341 SPI |
| Bildschirmauflösung | 320 × 480 | 240 × 320 |
| Touch-Controller | GT911 (I2C, kapazitiv) | XPT2046 (SPI, resistiv) |
| Physische Tasten | Keine (`GPIO_NUM_NC`) | 3× GPIO (bestückt) |
| Drehgeber | Keine (`GPIO_NUM_NC`) | PCNT-Quadratur-Encoder (bestückt) |
| Summer | Keine (`GPIO_NUM_NC`) | GPIO-PWM-Summer (bestückt) |
| Bootloader-Hook | Nicht verwendet (nur Softwareeinstieg) | `is_button_pressed` beim Booten |
| Schriftmaße | 11 × 21 px (×4/3-Skalierung) | 8 × 16 px (Referenz) |
| UI-Layout-Skalierung | ×4/3 gegenüber der Referenz | Referenz |
| Benutzerdefinierter Bootloader | Nicht vorhanden | [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) |

---

## Verwandte Dokumentation

- [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) — übergeordnetes Modul: vollständige Factory-App, alle Geschwistermodule, Build-Skripte
- [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) — GFX-API und ST7796-SPI-Treiber
- [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) — GT911-Touch, Tasten (No-op), Encoder (No-op), Summer (No-op)
- [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Ein- und Aushängen der SD-Karte
- [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) — Host-Flash-Tools und Raw→PNG-Konverter
- [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) — Board Support Package, das von der Haupt-Firmware verwendet wird
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Referenzimplementierung, von der dieses Modul abgeleitet ist
- [`factory_logging`](factory_logging.md) — Gemeinsame Protokollierungskonventionen der Factory-Apps
- [`factory_update_actions_otadata`](factory_update_actions_otadata.md) — Über Boards hinweg gemeinsames Design zur OTA-Datensicherung/-Wiederherstellung
- [`factory_update_actions_sd_flash`](factory_update_actions_sd_flash.md) — SD-basierte Muster zum Flashen von Firmware und Ressourcen
