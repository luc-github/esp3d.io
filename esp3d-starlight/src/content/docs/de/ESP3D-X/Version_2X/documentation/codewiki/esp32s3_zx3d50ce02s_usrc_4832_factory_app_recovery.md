---
title: "ESP32S3-ZX3D50CE02S-USRC-4832 Factory-Wiederherstellungsmodul"
---

# ESP32S3-ZX3D50CE02S-USRC-4832 Factory-Wiederherstellungsmodul

## Übersicht

Das Modul `esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery` ist die **Wiederherstellungsanwendungslogik**, die in der Factory-Partition des Boards ESP32S3-ZX3D50CE02S-USRC-4832 eingebettet ist. Es stellt ein minimales, per Touch navigierbares Menü bereit, das unabhängig von der Haupt-Firmware läuft und die Wiederherstellung des Geräts vor Ort ermöglicht – über Firmware- und Ressourcen-Updates auf Basis der SD-Karte sowie über die manuelle Auswahl von Boot-Partitionen.

Dieses Modul ist das Wiederherstellungs-Submodul des übergeordneten [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md). Es ist in zwei Dateien implementiert:

| Datei | Zweck |
|---|---|
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | Wiederherstellungsanwendung: Menü, OTA-Wiederherstellung, SD-Flashen, UI-Darstellung |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` | Debug-Log-Steuerung zur Compile-Zeit und SD-Stack-Stummschaltung |

---

## Board-spezifische Einschränkungen

Dieses Board hat **keine physischen Tasten, keinen Drehgeber und keinen Buzzer** – alle entsprechenden GPIO-Pins sind `GPIO_NUM_NC`. Die Navigation erfolgt ausschließlich **per Touch** über drei virtuelle Tasten am unteren Rand des Bildschirms.

| Hardware | Vorhanden | Details |
|---|---|---|
| Display | ✅ | ST7796, 480×320, Intel 8080 (I80) paralleler Bus |
| Touch | ✅ | FT5x06, I2C |
| Physische Tasten | ❌ | Alle `GPIO_NUM_NC` |
| Drehgeber | ❌ | Alle `GPIO_NUM_NC` |
| Buzzer | ❌ | `GPIO_NUM_NC` |
| SD-Karte | ✅ | SPI-Bus, FAT-Dateisystem, eingebunden unter `/sdcard` |
| Snapshot (GPIO0) | Optional | Compile-Flag `ENABLE_SNAPSHOT` |

> **Gemeinsame Reset-Leitung**: `TFT_RST_PIN` setzt sowohl das ST7796-Display als auch den FT5x06-Touch-Controller gleichzeitig zurück. `st7796_i80_init()` muss immer **vor** `touch_init()` ausgeführt werden. Treiberdetails finden Sie im [Display-Submodul](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md).

Der Treibercode für Tasten/Drehgeber/Buzzer ist **identisch mit anderen Boards** (z. B. `pibot_pendant_v1_0`) und führt einfach keine Aktion aus, wenn der GPIO `GPIO_NUM_NC` ist, sodass derselbe Firmware-Quelltext sauber für alle Varianten baut.

---

## Modularchitektur

```mermaid
graph TD
    subgraph Recovery["Wiederherstellungsmodul (main.c + factory_log.h)"]
        APP["app_main()"]
        OTA["restore_otadata_from_backup()"]
        MENU["Menüsystem\ndraw_menu / draw_menu_item\nmenu_move / menu_select"]
        DISPATCH["dispatch_button()"]
        ACTIONS["Aktionen\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        TOUCH_HIT["touch_hint_hit_test()"]
        STATUS["show_status() / clear_status()"]
        PROGRESS["draw_progress() / draw_result()"]
        SNAP["Snapshot-System\nsnapshot_take() / snapshot_check()\nsnap_find_next_number()"]
        LOG["factory_log_silence_sd_stack()"]
    end

    subgraph Display["Anzeige-Submodul"]
        GFX["gfx.c\ngfx_clear / fill_rect / draw_string\ngfx_hline / vline / rect\ngfx_snapshot_begin / end"]
        ST7796["st7796_i80.c\nst7796_i80_init()\nst7796_i80_flush()"]
    end

    subgraph Input["Eingabe-Submodul"]
        BTN["buttons.c\nbuttons_init()\nbutton_wait_press()"]
        ENC["encoder.c\nencoder_init()\nencoder_read()"]
        TCH["touch.c\ntouch_init()\ntouch_read()"]
        BUZ["buzzer.c\nbuzzer_init()\nbuzzer_beep_short()"]
    end

    subgraph Storage["Speicher"]
        SD["sdcard.c\nsdcard_mount()\nsdcard_unmount()"]
        FLASH["ESP-IDF-Flashen\nesp_ota_begin/write/end\nesp_partition_write\nesp_flash_read/write"]
    end

    APP --> LOG
    APP --> OTA
    APP --> ST7796
    APP --> GFX
    APP --> BTN
    APP --> ENC
    APP --> TCH
    APP --> BUZ
    APP --> MENU
    APP --> DISPATCH

    MENU --> GFX
    MENU --> STATUS
    MENU --> PROGRESS

    DISPATCH --> MENU
    DISPATCH --> ACTIONS

    TOUCH_HIT --> DISPATCH

    ACTIONS --> SD
    ACTIONS --> FLASH
    ACTIONS --> GFX

    OTA --> FLASH
    SNAP --> SD
    SNAP --> GFX
```

---

## Startsequenz

`app_main()` führt eine strikte Initialisierungssequenz aus. Die Reihenfolge ist kritisch, da die Reset-Leitung zwischen Display und Touch gemeinsam genutzt wird.

```mermaid
sequenceDiagram
    participant OS as FreeRTOS / ESP-IDF
    participant APP as app_main()
    participant LOG as factory_log.h
    participant OTA as OTA-Wiederherstellung
    participant DISP as ST7796 I80
    participant GFX as gfx.c
    participant IN as Tasten / Encoder / Touch / Summer
    participant SD as sdcard.c

    OS->>APP: app_main() aufgerufen
    APP->>LOG: factory_log_silence_sd_stack()
    Note over LOG: Stummschaltet die Tags sdmmc / vfs_fat / sdspi zur Laufzeit
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: Liest den Magic-Wert bei 0xB040<br/>Stellt otadata bei 0x10000 wieder her<br/>Löscht den Sicherungssektor
    APP->>DISP: st7796_i80_init()
    Note over DISP: Setzt sowohl das Display ALS AUCH den Touch-Controller zurück<br/>(gemeinsamer TFT_RST_PIN)
    APP->>APP: gpio_config(TFT_LED) + gpio_set_level HIGH
    APP->>GFX: gfx_init()
    APP->>IN: buttons_init() - No-Operation (GPIO_NUM_NC)
    APP->>IN: encoder_init() - No-Operation (GPIO_NUM_NC)
    APP->>IN: touch_init()
    Note over IN: FT5x06 über I2C<br/>Muss nach st7796_i80_init() ausgeführt werden
    APP->>IN: buzzer_init() - keine Aktion (GPIO_NUM_NC)
    APP->>APP: Partitionen erkennen (app1 vorhanden?)
    APP->>APP: menu_items[] erstellen
    APP->>SD: probe_sd_files()
    Note over SD: Prüft /sdcard/esp3dfw.bin<br/>und /sdcard/ui_resources.bin
    APP->>GFX: draw_menu()
    APP->>APP: Haupt-Event-Schleife betreten
```

---

## OTA-Daten: Sicherung und Wiederherstellung

Dies ist der erste kritische Vorgang, der beim Start ausgeführt wird. Die Haupt-Firmware (`esp444.cpp`) sichert die Einträge der OTA-Partitionstabelle in einem reservierten Flash-Bereich, bevor zur Factory-Partition gewechselt wird. Die Recovery-App stellt diese Sicherung beim Start wieder her, damit das Gerät nach einem Power-Cycle aus dem Recovery-Modus immer in den korrekten Firmware-Slot zurückkehrt.

```mermaid
flowchart TD
    START([app_main startet])
    READ_MAGIC["4 Bytes bei 0xB000 + 0x40\nOTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET lesen"]
    CHECK_MAGIC{magic == 0xAA55AA55?}
    NO_BACKUP["Log: Kein Backup gefunden\nfalse zurückgeben"]
    READ_ENTRIES["entry1[32] von 0xB000 lesen\nentry2[32] von 0xB020 lesen"]
    CHECK_EMPTY{Beide Einträge\nmit 0xFF gefüllt?}
    SKIP["Wiederherstellung überspringen → goto clear_backup"]
    ERASE_OTA["Otadata-Sektor 1 bei 0x10000 löschen\nOtadata-Sektor 2 bei 0x11000 löschen"]
    WRITE_OTA["entry1 nach 0x10000 schreiben\nentry2 nach 0x11000 schreiben\n(wenn nicht leer)"]
    CLEAR_BACKUP["Backup-Sektor bei 0xB000 löschen"]
    DONE([Start fortsetzen])

    START --> READ_MAGIC --> CHECK_MAGIC
    CHECK_MAGIC -- Nein --> NO_BACKUP --> DONE
    CHECK_MAGIC -- Ja --> READ_ENTRIES --> CHECK_EMPTY
    CHECK_EMPTY -- Ja --> SKIP --> CLEAR_BACKUP
    CHECK_EMPTY -- Nein --> ERASE_OTA --> WRITE_OTA --> CLEAR_BACKUP
    CLEAR_BACKUP --> DONE
```

**Konstanten des Flash-Layouts** — müssen exakt mit `esp444.cpp` in der Haupt-Firmware übereinstimmen:

| Konstante | Wert | Beschreibung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Start des Live-OTA-Datenbereichs |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB pro OTA-Eintrag-Sektor |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes pro OTA-Eintrag |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sicherungsbereich (Platz vor der Partition, unterhalb `0xC000`) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Byte-Offset des Magic-Word innerhalb des Sicherungssektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel-Wert für das Vorhandensein |

> ⚠️ **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` ist erforderlich** in der Factory-sdkconfig. Das Löschen von `0xB000` (unterhalb der ersten Partition bei `0xD000`) wird standardmäßig abgebrochen. Die Factory-App ist ein privilegiertes Recovery-Werkzeug, das den Flash-Speicher direkt verwaltet, daher ist dieses Opt-in beabsichtigt.

---

## Recovery-Menüsystem

Das Menü ist eine einfache indizierte Liste mit Auswahl-Highlight, die direkt über die GFX-Schicht gerendert wird — kein LVGL, keine Abhängigkeit vom FreeRTOS-Scheduler außer `vTaskDelay`. Der gesamte Menüstatus wird in globalen Variablen auf Modulebene gespeichert.

### Datenmodell des Menüs

```c
typedef struct {
    const char   *label;    // Display text
    menu_action_t action;   // Action identifier (enum)
    uint16_t      color;    // Text color when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Max 8 items
static int menu_count    = 0;
static int menu_selected = 0;
```

### Dynamisch erzeugte Menüeinträge

| Beschriftung des Menüeintrags | Bedingung | Aktions-Enum |
|---|---|---|
| `Boot app0` | Immer | `MENU_ACTION_BOOT_APP0` |
| `Boot app1` | Nur wenn die Partition `app1` gefunden wird | `MENU_ACTION_BOOT_APP1` |
| `SD -> app0` | Immer | `MENU_ACTION_SD_UPDATE_APP0` |
| `SD -> app1` | Nur wenn die Partition `app1` gefunden wird | `MENU_ACTION_SD_UPDATE_APP1` |
| `SD -> resources` | Immer | `MENU_ACTION_SD_UPDATE_RES` |

> Dieses Board wird nur mit `app0` ausgeliefert. Die Einträge `app1` werden nur angezeigt, wenn die Partitionstabelle sie enthält.

### Aufbau des Bildschirms

```
┌──────────────────────────────────────────────────────────────┐  y=0
│              Recovery vX.Y.Z                                  │
│                                                               │  y=40
├───────────────────────────────────────────────────────────────┤
│              Active: app0                                     │  y=45
│ SD: FW RES                                                    │  y=68
├───────────────────────────────────────────────────────────────┤  y=88
│ ▌ Boot app0           (selected - highlight box)             │  y=94
│   Boot app1                                                   │  y=128
│   SD -> app0                                                  │  y=162
│   SD -> app1                                                  │  y=196
│   SD -> resources                                             │  y=230
├───────────────────────────────────────────────────────────────┤  STATUS_Y-7
│              Power off to cancel                              │  STATUS_Y
├───────────────────────────────────────────────────────────────┤  BTN_HINT_BASE_Y
│           (▲)          (▼)          (✓)                      │
└──────────────────────────────────────────────────────────────┘  y=320
```

**Layout-Konstanten** (480×320-Leinwand, Schrift 8×16):

| Konstante | Wert | Beschreibung |
|---|---|---|
| `SCREEN_WIDTH` | 480 | Aus `hw_config.h` |
| `SCREEN_HEIGHT` | 320 | Aus `hw_config.h` |
| `MENU_START_Y` | 94 | Y-Koordinate des ersten Menüeintrags |
| `MENU_ITEM_H` | 34 | Pixel pro Menüeintrag-Zeile |
| `MENU_PAD_X` | 20 | Abstand links/rechts |
| `FONT_WIDTH` | 8 | Zeichenbreite in Pixel |
| `FONT_HEIGHT` | 16 | Zeichenhöhe in Pixel |
| `BTN_CIRCLE_R` | 22 | Radius des virtuellen Button-Kreises |
| `BTN_HINT_H` | `2*R+9` | Gesamthöhe der Button-Hinweisleiste |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Y der Fußzeile / des Statustexts |
| `MENU_HIGHLIGHT` | `RGB565(0,80,160)` | Füllung des dunkelblauen Auswahlkastens |
| `MENU_HIGHLIGHT_TXT` | `RGB565(80,160,255)` | Hellblaue Beschriftung des markierten Eintrags |

---

## Eingabebehandlung & Event-Loop

Die Hauptschleife fragt drei Eingabequellen gleichzeitig ab: Encoder, physische Tasten und Touchscreen. Alle drei laufen mit einem `button_id_t` in `dispatch_button()` zusammen, wodurch die Aktionslogik unabhängig von der Eingabequelle vereinheitlicht bleibt.

```mermaid
flowchart TD
    LOOP([Durchlauf der Hauptschleife])
    SNAP_CHK["snapshot_check()\n#ifdef ENABLE_SNAPSHOT"]
    ENC["encoder_read()"]
    ENC_UP{enc > 0?}
    ENC_DN{enc < 0?}
    BTN["button_wait_press(100ms)"]
    TCH["touch_read()"]
    TCH_PRESS{pressed &&\nnot prev pressed?}
    HIT["touch_hint_hit_test(x, y)"]
    HIT_VALID{vbtn != BTN_NONE?}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - no-op\nvTaskDelay(80ms)\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn / vbtn)"]
    MENU_UP["menu_move(-1) → Hoch"]
    MENU_DN["menu_move(+1) → Runter"]
    EXEC["execute_selected_action()"]

    LOOP --> SNAP_CHK --> ENC
    ENC --> ENC_UP
    ENC_UP -- Ja --> MENU_UP --> BTN
    ENC_UP -- Nein --> ENC_DN
    ENC_DN -- Ja --> MENU_DN --> BTN
    ENC_DN -- Nein --> BTN
    BTN -->|BTN_1| DISPATCH
    BTN -->|BTN_2| DISPATCH
    BTN -->|BTN_3| DISPATCH
    BTN -->|BTN_NONE| TCH
    TCH --> TCH_PRESS
    TCH_PRESS -- Nein --> LOOP
    TCH_PRESS -- Ja --> HIT --> HIT_VALID
    HIT_VALID -- Nein --> LOOP
    HIT_VALID -- Ja --> FEEDBACK --> DISPATCH
    DISPATCH -->|BTN_1| MENU_UP
    DISPATCH -->|BTN_2| MENU_DN
    DISPATCH -->|BTN_3| EXEC
    EXEC --> LOOP
    MENU_UP --> LOOP
    MENU_DN --> LOOP
```

### Hit-Test für virtuelle Touch-Schaltflächen

Die drei virtuellen Schaltflächen (up / down / ok) sind horizontal auf dem Bildschirm zentriert. Der Hit-Test teilt den Bildschirm anhand der **Mittelpunkte zwischen den Symbolzentren** und nicht in Drittel der Bildschirmbreite, um den ungleichmäßigen Abstand der Symbole korrekt zu berücksichtigen.

```
Screen width: 480 px

  BTN_HINT_CX1 = 240 - 100 = 140   (▲ up)
  BTN_HINT_CX2 = 240             = 240   (▼ down)
  BTN_HINT_CX3 = 240 + 100 = 340   (✓ ok)

  boundary_1_2 = (140 + 240) / 2 = 190
  boundary_2_3 = (240 + 340) / 2 = 290

  Touch zones (y >= BTN_HINT_BASE_Y only):
    x < 190         -> BTN_1 (up)
    190 <= x < 290  -> BTN_2 (down)
    x >= 290        -> BTN_3 (ok)
```

---

## Flash-Ablauf der Firmware von der SD-Karte

`action_sd_update(target_label)` flashet `/sdcard/esp3dfw.bin` in die benannte OTA-Anwendungspartition mithilfe der ESP-IDF-OTA-API.

```mermaid
sequenceDiagram
    participant U as Benutzer (BTN_3)
    participant M as main.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA API
    participant FLASH as SPI-Flash

    U->>M: execute_selected_action() -> action_sd_update("app0")
    M->>M: esp_partition_find_first(TYPE_APP, ANY, "app0")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/esp3dfw.bin", "rb")
    M->>M: Größe prüfen: > 0 und <= Partitionsgröße
    M->>M: draw_flashing_screen()
    M->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop 1-KB-Chunks
        M->>M: fread(buf, 1, 1024, file)
        M->>OTA: esp_ota_write(handle, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>OTA: esp_ota_end(handle)
    M->>OTA: esp_ota_set_boot_partition(update_part)
    M->>M: esp3dfw.bin in esp3dfw.ok umbenennen  (bei Fehler in .bad)
    M->>SD: sdcard_unmount()
    alt Erfolg
        M->>M: draw_result(true, "Success! Rebooting...")
        M->>FLASH: esp_restart()
    else Fehler
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

**Namenskonventionen für SD-Dateien:**

| Datei | Rolle |
|---|---|
| `/sdcard/esp3dfw.bin` | Eingabe — zu flashende Firmware-Binärdatei |
| `/sdcard/esp3dfw.ok` | Ausgabe — bei Erfolg aus `.bin` umbenannt |
| `/sdcard/esp3dfw.bad` | Ausgabe — bei Fehlschlag aus `.bin` umbenannt |
| `/sdcard/ui_resources.bin` | Eingabe — zu flashende Binärdatei der UI-Ressourcen |
| `/sdcard/ui_resources.ok` | Ausgabe — bei Erfolg aus `.bin` umbenannt |
| `/sdcard/ui_resources.bad` | Ausgabe — bei Fehlschlag aus `.bin` umbenannt |

---

## Flash-Ablauf der Ressourcen von der SD-Karte

`action_sd_update_res()` flashet `/sdcard/ui_resources.bin` in die Datenpartition `ui_resources` mittels direktem Löschen und Schreiben der Partition (nicht über die OTA-API, da es sich um eine Datenpartition handelt).

```mermaid
sequenceDiagram
    participant M as main.c
    participant SD as sdcard.c
    participant PART as ESP-IDF Partition API

    M->>PART: esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/ui_resources.bin", "rb")
    M->>M: 16-Byte-Build-Header lesen
    Note over M: Bytes 0-3: Magie 'ESP3'<br/>Bytes 4-15: Variantenzeichenfolge mit 12 Zeichen<br/>Variante protokollieren oder warnen, falls kein Header vorhanden ist
    M->>M: Dateigröße prüfen: > 0 und <= Partitionsgröße
    M->>M: draw_flashing_screen()
    M->>PART: esp_partition_erase_range(res_part, 0, res_part->size)
    loop 1-KB-Chunks
        M->>M: fread(buf, 1, 1024, file)
        M->>PART: esp_partition_write(res_part, offset, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>M: ui_resources.bin in .ok oder .bad umbenennen
    M->>SD: sdcard_unmount()
    alt Erfolg
        M->>M: draw_result(true, "Done! Rebooting...")
        M->>M: esp_restart()
    else Fehler
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

> **Build-Header**: Die von `generate_resources.py` erzeugten `ui_resources.bin`-Dateien tragen ein 16 Byte langes Präfix: Die Bytes 0–3 sind `"ESP3"`, die Bytes 4–15 sind eine 12 Zeichen lange, mit Nullen aufgefüllte Variant-Zeichenkette, die den Firmware-Typ und den Transport identifiziert. So können Binärdateien mit falscher Variante früh erkannt werden. Veraltete Binärdateien ohne den Header werden mit einer Log-Warnung akzeptiert.

---

## Ablauf der Boot-Partitionsauswahl

`action_boot_partition(label)` verwendet `esp_ota_set_boot_partition()`, um den nächsten Boot umzuleiten, und startet anschließend sofort neu.

```mermaid
flowchart LR
    A["Benutzer wählt\nBoot app0 oder Boot app1"] --> B["show_status('Booting appX...')"]
    B --> C["vTaskDelay(500 ms)"]
    C --> D["esp_partition_find_first(label)"]
    D -- Gefunden --> E["esp_ota_set_boot_partition()"]
    E -- OK --> F["esp_restart()"]
    D -- Nicht gefunden --> G["show_status('appX not found!', RED)"]
    E -- Fehlschläge --> G
    G --> H[Zurück zum Menü]
```

---

## SD-Prüfung und Statusanzeigen

Bevor das initiale Menü gerendert wird, bindet `probe_sd_files()` die SD-Karte ein, prüft sowohl die Firmware- als auch die Ressourcen-Binärdateien und hängt sie danach wieder aus. Zwei globale Flags speichern das Ergebnis:

```c
static bool sd_has_fw  = false;   // /sdcard/esp3dfw.bin exists
static bool sd_has_res = false;   // /sdcard/ui_resources.bin exists
```

`draw_sd_indicators()` zeigt eine einzeilige Statusanzeige bei y=68 — `FW` in Grün, wenn Firmware vorhanden ist, `RES` in Cyan, wenn Ressourcen vorhanden sind — und gibt dem Benutzer so eine sofortige visuelle Bestätigung, bevor er eine Update-Aktion auswählt.

---

## Snapshot-System (optional)

Wenn mit `ENABLE_SNAPSHOT` kompiliert wird, speichert das Drücken der physischen BOOT-Taste (GPIO0) einen rohen Screenshot auf der SD-Karte. Das ist ein Hilfsmittel für Entwicklung und Diagnose — es funktioniert sowohl während der Menüanzeige als auch auf den Fortschrittsbildschirmen des Flashvorgangs.

```mermaid
flowchart TD
    CHK["snapshot_check()\nwird bei jedem Schleifendurchlauf aufgerufen"]
    GPIO{GPIO0 niedrig?}
    DEB1["vTaskDelay(50 ms) Entprellung"]
    STILL{Immer noch niedrig?}
    TAKE["snapshot_take()"]
    WAIT["Auf Freigabe von GPIO0 warten\n+ 50 ms Entprellung"]
    SKIP([Zurück])

    CHK --> GPIO
    GPIO -- Nein --> SKIP
    GPIO -- Ja --> DEB1 --> STILL
    STILL -- Nein --> SKIP
    STILL -- Ja --> TAKE --> WAIT --> SKIP

    subgraph TAKE_DETAIL["Inneres von snapshot_take()"]
        SD_MOUNT["sdcard_mount()"]
        FIND_N["snap_find_next_number()\nDurchsucht snap000.raw bis snap999.raw"]
        GFX_BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\nSchreibt den Header: Breite(u32-LE) + Höhe(u32-LE)\nFüllt die verbleibenden Bytes vorab mit Nullen auf"]
        REDRAW["Vollständiges Neuzeichnen des Bildschirms\ndraw_menu() oder draw_flashing_screen()\ndraw_progress() während des Flashens\nAlle gfx_*-Aufrufe schreiben auch über snap_write()"]
        GFX_END["gfx_snapshot_end() - Datei schließen"]
    end

    TAKE --> SD_MOUNT --> FIND_N --> GFX_BEGIN --> REDRAW --> GFX_END
```

**Rohes Dateiformat**: 4 Byte LE Breite + 4 Byte LE Höhe + `width × height × 2` Byte RGB565-Pixeldaten in Zeilenreihenfolge (keine Komprimierung; 480×320 = 300 KB pro Datei).

---

## Debug-Logging-System

`factory_log.h` stellt ein zweistufiges Logging-System mit unabhängigen Steuerungen für Kompilierzeit und Laufzeit bereit.

```mermaid
flowchart LR
    COMPILE{"ENABLE_FACTORY_DEBUG_LOG\nset in CMakeLists.txt"}
    LEVEL1["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD maps to ESP_LOGI\nsdkconfig ceiling raised to INFO"]
    LEVEL0["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD is a no-op\nsdkconfig.prod_log suppresses\nIDF startup banners"]
    RUNTIME["factory_log_silence_sd_stack() at runtime\nesp_log_level_set to NONE for:\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common / fatfs\nsdspi / sd_diskio"]

    COMPILE -- EIN --> LEVEL1 --> RUNTIME
    COMPILE -- AUS --> LEVEL0 --> RUNTIME
```

> `ESP_LOGW` und `ESP_LOGE` sind **immer aktiv**, unabhängig von `FACTORY_LOG_LEVEL`. Nur routinemäßige Info-/Fortschritts-Logs (`FACTORY_LOGD`) werden gefiltert. Der SD-Stack-Silencer wird immer aufgerufen, weil Debug-Builds das sdkconfig-Limit global anheben — wodurch IDF-interne SD-Meldungen wieder sichtbar werden — während die Factory-App nur ihre eigene Logik betrifft.

---

## Zusammenhänge zwischen den Komponenten

```mermaid
graph LR
    THIS["esp32s3_zx3d50ce02s_usrc_4832\n_factory_app_recovery\nmain.c + factory_log.h"]

    DISPLAY["Display-Submodul\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display\nst7796_i80.c + gfx.c"]

    INPUT["Eingabe-Submodul\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_input\nbuttons.c + encoder.c\ntouch.c + buzzer.c"]

    FLASH_TOOLS["Flash-Tools-Submodul\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_flash_tools\nflash_all.py + flash_factory.py"]

    PARENT["Übergeordnetes Modul\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app\nsdcard.c + alle Submodule"]

    ESPIDF["ESP-IDF-APIs\nesp_ota_ops\nesp_partition\nesp_flash\nesp_vfs_fat / sdmmc"]

    THIS -->|"rendert über"| DISPLAY
    THIS -->|"liest Eingabe über"| INPUT
    THIS -->|"liest / schreibt SD"| ESPIDF
    THIS -->|"verwaltet Partitionen"| ESPIDF
    THIS -.->|"bereitgestellt von"| FLASH_TOOLS
    THIS -->|"Teil von"| PARENT
```

Siehe auch:
- [Anzeige-Submodul](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — ST7796-I80-Treiber und GFX-Zeichenprimitive
- [Eingabe-Submodul](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — Treiber für Tasten, Encoder, Touch und Buzzer
- [Flash-Tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — Python-Skripte zum Flashen der Factory-Partition auf das Gerät

---

## Referenz der wichtigsten Funktionen

| Funktion | Datei | Beschreibung |
|---|---|---|
| `app_main()` | `main.c` | Einstiegspunkt der Wiederherstellung; vollständige Hardware-Initialisierung + Event-Loop |
| `restore_otadata_from_backup()` | `main.c` | Stellt die OTA-Tabelle aus dem Flash-Backup wieder her; erster Aufruf in `app_main` |
| `boot_partition(label)` | `main.c` | Legt das OTA-Boot-Ziel anhand des Labels fest und löst `esp_restart()` aus |
| `action_boot_partition(label)` | `main.c` | UI-Wrapper: zeigt eine Statusmeldung an, ruft `boot_partition()` auf |
| `action_sd_update(label)` | `main.c` | Vollständiger SD-→-OTA-Flash-Ablauf für Anwendungspartitionen |
| `action_sd_update_res()` | `main.c` | Vollständiger SD-→-Direkt-Schreib-Flash-Ablauf für die Datenpartition `ui_resources` |
| `probe_sd_files()` | `main.c` | Hängt die SD ein, prüft auf `esp3dfw.bin` / `ui_resources.bin`, hängt sie wieder aus |
| `draw_menu()` | `main.c` | Vollständiges Neuzeichnen des Bildschirms: Kopfzeile + Partitionsinformationen + Einträge + Fußzeile + Tastenleiste |
| `draw_menu_item(index)` | `main.c` | Zeichnet eine Menüzeile mit optionaler Auswahlhervorhebung |
| `draw_header()` | `main.c` | Löscht den Bildschirm, zeichnet doppelten Rahmen, Titelzeile und Trennlinie |
| `draw_footer_zone()` | `main.c` | Zeichnet die Statusmeldung oder den Standardtext "Power off to cancel" |
| `draw_sd_indicators()` | `main.c` | Zeichnet die Beschriftungen `FW` (grün) / `RES` (cyan) entsprechend dem SD-Prüfzustand |
| `draw_button_hints()` | `main.c` | Zeichnet 3 virtuelle Tastkreise mit Symbolen und Trennlinie |
| `draw_button_hint_at(cx,cy,btn,color)` | `main.c` | Zeichnet einen Tastkreis + Symbol an den angegebenen Mittelpunktkoordinaten |
| `draw_button_hint_pressed(btn)` | `main.c` | Färbt einen virtuellen Taster kurz farbig um, als Rückmeldung für einen Druck |
| `draw_progress(percent)` | `main.c` | Aktualisiert die Fortschrittsleiste während der Flash-Vorgänge |
| `draw_result(ok, msg)` | `main.c` | Zeigt nach einem Flash-Vorgang das Ergebnis bei Erfolg oder Misserfolg an |
| `draw_flashing_screen()` | `main.c` | Zeigt die Vollbild-Warnung "Flashing... Do NOT power off!" |
| `menu_move(direction)` | `main.c` | Verschiebt die Auswahl um ±1 mit Umbruch; löscht den Status |
| `menu_select(index)` | `main.c` | Legt den Auswahlindex fest, löscht den Status, zeichnet die betroffenen Zeilen neu |
| `dispatch_button(btn)` | `main.c` | Ordnet BTN_1→hoch, BTN_2→runter, BTN_3→ausführen zu; einzelner Dispatch-Punkt |
| `execute_selected_action()` | `main.c` | Ruft die Aktion des aktuell markierten Menüeintrags auf |
| `touch_hint_hit_test(x, y)` | `main.c` | Ordnet Touch-Koordinaten den virtuellen Tasten BTN_1/2/3 oder BTN_NONE zu |
| `show_status(msg, color)` | `main.c` | Speichert eine Statusmeldung und zeichnet sie in der Fußzeilenzone an |
| `clear_status()` | `main.c` | Löscht die Statusmeldung; die Fußzeile zeigt wieder "Power off to cancel" |
| `snapshot_take()` | `main.c` | Speichert einen rohen RGB565-Screenshot auf der SD (`#ifdef ENABLE_SNAPSHOT`) |
| `snapshot_check()` | `main.c` | Nicht blockierende GPIO0-Abfrage; löst bei Druck `snapshot_take()` aus |
| `snap_find_next_number()` | `main.c` | Sucht auf der SD nach dem nächsten verfügbaren Dateinamen `snapNNN.raw` |
| `factory_log_silence_sd_stack()` | `factory_log.h` | Blendet die ESP-IDF SD/FAT-Log-Tags zur Lauftime über `esp_log_level_set` stumm |

## Auslöser des Einstiegspunkts

Anders als Boards mit einer physischen Boot-Hold-Taste (z. B. `pibot_pendant_v1_0` mit seinem eigenen Bootloader-Hook) hat dieses Board **keinen eigenen Bootloader**. Der Einstieg in die Recovery-Partition wird ausschließlich durch den **`[ESP444]FACTORY`-Befehl der Haupt-Firmware** (`esp444.cpp`) ausgelöst, der:

1. Die aktuellen Einträge der OTA-Partitionstabelle im Flash-Speicher bei `0xB000` sichert
2. `esp_ota_set_boot_partition()` mit Ziel der Factory-Partition aufruft
3. Das Gerät neu startet

Beim nächsten Start lädt der ESP-IDF-Bootloader die Factory-App, und `app_main()` stellt das Backup der OTA-Tabelle wieder her, bevor das Recovery-Menü angezeigt wird. Das Ausschalten und Wiedereinschalten aus dem Recovery heraus versetzt das Gerät daher ohne weitere Benutzeraktion zurück in seinen ursprünglichen Firmware-Slot.
