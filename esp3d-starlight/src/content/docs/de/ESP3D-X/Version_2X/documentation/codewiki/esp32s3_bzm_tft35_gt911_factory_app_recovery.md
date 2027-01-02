---
title: "esp32s3_bzm_tft35_gt911_factory_app_recovery"
---

# esp32s3_bzm_tft35_gt911_factory_app_recovery

Anwendung für die Recovery-Partition des **ESP32-S3 BZM TFT35 GT911** Boards — einem 320×480 Panel im Hochformat mit GT911-Touchscreen. Dieses Modul enthält die Kernlogik der Recovery (`main.c`) und das Debug-Logging-Gate zur Compile-Zeit (`factory_log.h`). Es ist eines von vier Untermodulen von [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md).

Die Recovery-Anwendung stellt ein per Touch bedienbares Menü bereit, mit dem ein Bediener:
- direkt in **app0** oder **app1** booten kann
- ein neues Firmware-Image (`esp3dfw.bin`) von der SD-Karte nach **app0** oder **app1** flashen kann
- neue UI-Ressourcen (`ui_resources.bin`) von der SD-Karte in die Partition **ui_resources** flashen kann

Da dieses Board keine physischen Tasten und keinen Encoder besitzt, erfolgt die Navigation ausschließlich über drei große **virtuelle Touch-Zonen**, die in der unteren Leiste des Bildschirms dargestellt werden (↑ / ↓ / ✓).

---

## Inhaltsverzeichnis

1. [Modularchitektur](#1-modularchitektur)
2. [Hardware-Kontext](#2-hardware-kontext)
3. [Einstiegspunkt & Startsequenz](#3-einstiegspunkt-und-startsequenz)
4. [OTA-Backup- und Restore-Mechanismus](#4-ota-backup--und--wiederherstellungsmechanismus)
5. [Menüsystem](#5-menüsystem)
6. [UI-Layout & Rendering](#6-ui-layout--rendering)
7. [Eingabebehandlung](#7-eingabebehandlung)
8. [SD-Karten-Update-Ablauf](#8-update-ablauf-über-die-sd-karte)
9. [Snapshot-Funktion (Debug)](#9-snapshot-funktion-debug)
10. [Logging-System](#10-protokollierungssystem)
11. [Wichtige Konstanten & Konfiguration](#11-wichtige-konstanten-und-konfiguration)
12. [Abhängigkeitsübersicht der Komponenten](#12-abhängigkeitsdiagramm-der-komponenten)

---

## 1. Modularchitektur

Dieses Recovery-Modul ist der Orchestrator auf Anwendungsebene. Es hängt von drei gleichrangigen Schwestermodulen sowie von gemeinsamen ESP-IDF-APIs ab:

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app["esp32s3_bzm_tft35_gt911_factory_app (Elternmodul)"]
        RECOVERY["esp32s3_bzm_tft35_gt911_factory_app_recovery\n(main.c + factory_log.h)\n← DIESES MODUL"]
        DISPLAY["esp32s3_bzm_tft35_gt911_factory_app_display\n(st7796.c + gfx.c)"]
        INPUT["esp32s3_bzm_tft35_gt911_factory_app_input\n(buttons.c + encoder.c\n + touch.c / touch.h)"]
        TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools\n(flash_all.py + flash_factory.py)"]
    end

    RECOVERY -->|"st7796_init/backlight/flush\ngfx_init/draw_*/gfx_snapshot_*"| DISPLAY
    RECOVERY -->|"buttons_init / button_wait_press\nencoder_init / encoder_read\ntouch_init / touch_read"| INPUT
    RECOVERY -->|"sdcard_mount / sdcard_unmount\nesp_ota_* / esp_flash_*\nesp_partition_*"| ESPIDF["ESP-IDF OTA- und Flash-APIs"]
    TOOLS -->|"Flasht das Factory-Image\nüber USB/UART"| RECOVERY
```

### Verantwortung der Untermodule

| Modul | Dateien | Verantwortung |
|---|---|---|
| **recovery** (dieses Modul) | `main.c`, `factory_log.h` | App-Einstiegspunkt, Menülogik, OTA-Backup/-Wiederherstellung, SD-Flashen, virtuelle Touch-Schaltflächen |
| **display** | `st7796.c`, `gfx.c` | ST7796-SPI-Initialisierung, Pixeldarstellung, Snapshot-Aufnahme |
| **input** | `buttons.c`, `encoder.c`, `touch.c`, `touch.h` | Physische Tasten (No-ops), Drehgeber (No-ops), GT911 kapazitive Berührung |
| **flash_tools** | `flash_all.py`, `flash_factory.py` | Skripte auf der PC-Seite zum Flashen der Factory-Partition über USB |

> Siehe [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) und [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) für Details zu den Schwestermodulen.

---

## 2. Hardware-Kontext

| Merkmal | Detail |
|---|---|
| SoC | ESP32-S3 |
| Display | 3,5″-TFT, 320×480 px, Hochformat |
| Display-Controller | ST7796 über SPI |
| Touch-Controller | GT911 kapazitive Multitouch-Erkennung (I2C) |
| Physische Tasten | **Keine** — alle `BUTTON_n_PIN = GPIO_NUM_NC` |
| Drehgeber | **Keiner** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| Buzzer | In der Initialisierung vorhanden; Pin kann NC sein |
| SD-Karte | An SPI angeschlossene microSD über `sdcard.c` |
| Bildschirmkoordinaten | Ursprung oben links; Rotation über das MADCTL-Byte `SCREEN_ROTATION` |

**Wichtige Auswirkung:** Der gesamte Pfad der Benutzerinteraktion läuft über die GT911-Touch-Schicht. `buttons_init()` und `encoder_init()` werden aus Gründen der Boardübergreifenden Codekompatibilität aufgerufen, überspringen aber beide stillschweigend die GPIO-Konfiguration, wenn die Pins `GPIO_NUM_NC` sind.

**Skalierung des Layouts:** Das Layout der Factory-App ist **×4/3** relativ zum Referenz-Board mit 240×320 skaliert (pibot_pendant_v1_0 / esp32_2432s028r). Zum Beispiel:
- Schriftgröße: 8×16 → 11×21 px
- Radius des Schaltflächenkreises: 20 → 27 px
- Höhe eines Menüpunkts: 30 → 40 px

---

## 3. Einstiegspunkt und Startsequenz

Die Recovery-App ist in der **factory**-OTA-Partition abgelegt und wird von der Haupt-Firmware über den Befehl `[ESP444]FACTORY` gestartet (`esp444.cpp`). Anders als bei anderen Boards hat dieses Board **kein eigenes Bootloader-Hook** (keine physische Taste, die beim Einschalten gedrückt gehalten wird). Das Flag `ENABLE_CUSTOM_BOOT_LOADER` ist in seiner `CMakeLists.txt` nicht gesetzt.

```mermaid
sequenceDiagram
    participant MainFW as Haupt-Firmware
    participant ESP444 as esp444.cpp
    participant Boot as ESP-IDF Bootloader
    participant Recovery as app_main()

    MainFW->>ESP444: Befehl [ESP444]FACTORY
    ESP444->>ESP444: otadata-Backup nach 0xB000 schreiben
    ESP444->>Boot: esp_ota_set_boot_partition("factory")
    ESP444->>Boot: esp_restart()
    Boot->>Recovery: Factory-Partition booten
    Recovery->>Recovery: factory_log_silence_sd_stack()
    Recovery->>Recovery: restore_otadata_from_backup()
    Recovery->>Recovery: st7796_init() + st7796_backlight(true)
    Recovery->>Recovery: gfx_init()
    Recovery->>Recovery: buttons_init() [auf diesem Board ohne Funktion]
    Recovery->>Recovery: encoder_init() [auf diesem Board ohne Funktion]
    Recovery->>Recovery: touch_init() [GT911 über I2C]
    Recovery->>Recovery: buzzer_init()
    Recovery->>Recovery: app0-/app1-Partitionen erkennen
    Recovery->>Recovery: probe_sd_files()
    Recovery->>Recovery: draw_menu()
    Recovery->>Recovery: Haupt-Event-Schleife betreten
```

### `app_main()` Schritt für Schritt

1. **SD-Log-Ausgabe zum Schweigen bringen** — ruft `factory_log_silence_sd_stack()` auf, bevor irgendeine SD-Mount-Operation ausgeführt wird.
2. **otadata wiederherstellen** — ruft `restore_otadata_from_backup()` auf, um die Metadaten der ursprünglichen Boot-Partition wiederherzustellen. Dies stellt sicher, dass ein Power-Cycle aus der Recovery-App heraus zum richtigen OTA-Slot zurückkehrt und nicht zur Factory-Partition.
3. **Display-Initialisierung** — `st7796_init()` konfiguriert den SPI-Bus, sendet die Init-Sequenz für MADCTL / Pixelformat / Gamma an den ST7796-Controller, danach aktiviert `st7796_backlight(true)` das Hintergrundlicht. Bei Fehler Abbruch (200 ms Verzögerung vor `abort()`, um die UART-Ausgabe abzuschließen).
4. **GFX-Initialisierung** — `gfx_init()` (leichtgewichtig; der Snapshot des Dateizustands erfolgt bei Bedarf).
5. **Peripherie-Initialisierung** — Tasten, Encoder, Touch, Buzzer — alles sichere No-ops, wenn die Pins `GPIO_NUM_NC` sind.
6. **Partitionserkennung** — `esp_partition_find_first()` prüft auf `app1`; setzt `has_app1`.
7. **Menüaufbau** — Erstellt das Array `menu_items[]`: immer `Boot app0`, `SD→app0`, `SD→resources`; fügt die `app1`-Varianten hinzu, wenn vorhanden.
8. **SD-Prüfung** — `probe_sd_files()` mountet/unmountet die SD, um nach `esp3dfw.bin` und `ui_resources.bin` zu suchen.
9. **Menü zeichnen** — `draw_menu()` rendert den vollständigen Bildschirm.
10. **Hauptschleife** — pollt Encoder, Tasten (über `button_wait_press(100 ms)`) und Touch; leitet an `dispatch_button()` weiter.

---

## 4. OTA-Backup- und -Wiederherstellungsmechanismus

### Hintergrund

Wenn die Hauptfirmware `[ESP444]FACTORY` ausführt, tut sie:
1. Schreibt die beiden aktiven OTA-Dateneinträge (je 32 Bytes) in einen **Backup-Sektor bei Flash-Offset `0xB000`**.
2. Schreibt ein Magic Word `0xAA55AA55` bei `backup_offset + 0x40`.
3. Ruft `esp_ota_set_boot_partition("factory")` auf und startet neu.

Die Recovery-App stellt dieses Backup **beim Start** wieder her, bevor eine Benutzerinteraktion möglich ist, damit:
- Ein **Power-Cycle** während oder nach der Recovery wieder in die ursprüngliche OTA-Partition bootet.
- Ein explizites Booten von app0/app1 über das Recovery-Menü ruft `esp_ota_set_boot_partition()` erneut auf, bevor neu gestartet wird — dies ist ein separater, absichtlicher Vorgang.

### Einschränkungen des Flash-Layouts

```
0x0000  Bootloader
  ...
0xB000  ← OTADATA_BACKUP_OFFSET (must sit in this gap, 4 KB-aligned)
  ...
0xC000  Partition table (CONFIG_PARTITION_TABLE_OFFSET)
0xD000  NVS partition (first app partition)
  ...
0x10000 OTA data (OTADATA_OFFSET) — two consecutive 4 KB sectors
```

> **Warnung:** `esp_flash_erase_region(NULL, OTADATA_BACKUP_OFFSET, ...)` zielt auf eine Adresse unterhalb der ersten Partition. ESP-IDF bricht dies standardmäßig ab (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`). Die `sdkconfig` der Factory-Version **muss** `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzen. Das ist absichtlich — die Factory-App ist ein privilegiertes Wiederherstellungswerkzeug, das direkt auf den Flash zugreift.

> **Hinweis zur Portierung:** Bei der Anpassung an ein anderes Board berechnen Sie `OTADATA_BACKUP_OFFSET` für dessen Partitionslayout neu und aktualisieren **sowohl** diese Datei als auch die `esp444.cpp` der Haupt-Firmware mit demselben Wert.

### Ablauf von `restore_otadata_from_backup()`

```mermaid
flowchart TD
    A([Start restore_otadata_from_backup]) --> B{Read magic word\nat 0xB000 + 0x40}
    B -- "≠ 0xAA55AA55\nor read error" --> C[Return false\nno backup present]
    B -- "== 0xAA55AA55" --> D[Read 2 × 32-byte OTA\nentries from 0xB000]
    D --> E{Both entries\nall 0xFF?}
    E -- Ja --> F[Skip restore\ngoto clear_backup]
    E -- Nein --> G[Erase two otadata sectors\n0x10000 and 0x11000]
    G --> H[Nicht leere Einträge zurückschreiben]
    H --> F
    F --> I[Backup-Sektor 0xB000 löschen]
    I --> J([true zurückgeben])
```

---

## 5. Menüsystem

### Datenstruktur

```c
typedef struct {
    const char *label;      // Display string
    menu_action_t action;   // One of MENU_ACTION_*
    uint16_t color;         // Foreground text color when not selected
} menu_item_t;
```

`menu_action_t`-Werte:

| Konstante | Ausgelöste Aktion |
|---|---|
| `MENU_ACTION_BOOT_APP0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `action_sd_update_res()` |

### Zustand & Navigation

```mermaid
stateDiagram-v2
    [*] --> MenuIdle : draw_menu()

    MenuIdle --> MenuIdle : BTN_1 / Encoder CW\nmenu_move(-1)
    MenuIdle --> MenuIdle : BTN_2 / Encoder CCW\nmenu_move(+1)
    MenuIdle --> ActionRunning : BTN_3 / Touch OK\nexecute_selected_action()

    ActionRunning --> BootAction : BOOT_APP0 / BOOT_APP1
    ActionRunning --> SDUpdate : SD_UPDATE_APP0 / SD_UPDATE_APP1
    ActionRunning --> ResUpdate : SD_UPDATE_RES

    BootAction --> [*] : esp_restart()
    BootAction --> MenuIdle : Partition nicht gefunden\ndraw_menu() + show_status()

    SDUpdate --> [*] : Flashen OK → esp_restart()
    SDUpdate --> MenuIdle : Flashen fehlgeschlagen → draw_menu()

    ResUpdate --> [*] : Flashen OK → esp_restart()
    ResUpdate --> MenuIdle : Flashen fehlgeschlagen → draw_menu()
```

### Navigationsfunktionen

| Funktion | Verhalten |
|---|---|
| `menu_move(direction)` | Ändert `menu_selected` mit Umbruch; löscht jede Statusmeldung; zeichnet alte und neue Elemente neu |
| `menu_select(index)` | Setzt `menu_selected`; löscht den Status, falls gesetzt; zeichnet nur die alten und neuen Elemente neu (partielles Update) |
| `execute_selected_action()` | Leitet über `switch` auf `menu_items[menu_selected].action` an die entsprechende Aktionsfunktion weiter |
| `dispatch_button(btn)` | Bildet BTN_1→hoch, BTN_2→runter, BTN_3→ausführen ab; einheitlicher Einstiegspunkt für physische und Touch-Ereignisse |

---

## 6. UI-Layout & Rendering

### Übersicht der Bildschirmbereiche (320×480)

```
┌────────────────────────────────┐  y=0
│        Double border (2 px)    │
│   "Recovery <version>"         │  y=13
│────────────────────────────────│  y=40  (separator)
│   "Active: <ota_label>"        │  y=53
│   "SD: FW RES"  (indicators)   │  y=81
│────────────────────────────────│  y=104 (separator)
│                                │
│   Menu item 0  (highlighted)   │  y=111
│   Menu item 1                  │  y=151
│   Menu item 2                  │  y=191
│   Menu item 3                  │  y=231
│   Menu item 4                  │  y=271
│                                │
│────────────────────────────────│  STATUS_Y - 7
│   Status / "Power off..."      │  STATUS_Y
│────────────────────────────────│  BTN_HINT_BASE_Y
│  [↑ BTN_1]  [↓ BTN_2]  [✓ BTN_3]│  circle cy = BTN_HINT_CY
└────────────────────────────────┘  y=480
```

`STATUS_Y = SCREEN_HEIGHT - 33 - BTN_HINT_H`

`BTN_HINT_H = 2×27 + 9 = 63 px`

### Renderfunktionen

| Funktion | Zeichnet |
|---|---|
| `draw_header()` | Löscht den Bildschirm, doppelter Rahmen, Titelzeile, Trennlinie bei y=40 |
| `draw_menu()` | Vollbild: Kopfzeile + aktives OTA-Label + SD-Anzeigen + alle Menüpunkte + Fußzeile + Button-Hinweise |
| `draw_menu_item(index)` | Einzelner Eintrag: füllt den Hintergrund, optional Hervorhebungsbox, Label-Text |
| `draw_sd_indicators()` | "SD: FW RES" mit Farben pro Token (FW=grün, RES=cyan) |
| `draw_footer_zone()` | Aktive Statusmeldung oder graues "Power off to cancel", wenn kein Status gesetzt ist |
| `draw_button_hints()` | Graue Trennlinie + drei virtuelle Buttons mit Kreis und Icon |
| `draw_button_hint_at(cx, cy, btn, color)` | Kreis mit doppelter Kontur + Richtungspfeil oder Häkchen-Icon |
| `draw_button_hint_pressed(btn)` | Zeichnet diesen Button-Hinweis zur vorübergehenden Druckrückmeldung in Violett neu |
| `draw_flashing_screen()` | Kopfzeile + Titel "Flashing…" + Warnung "Do NOT power off!" |
| `draw_progress(percent)` | Umrandeter, grün gefüllter Fortschrittsbalken + Prozenttext |
| `draw_result(success, msg)` | "Success! Rebooting…" (grün) oder "FAILED! Power cycle." (rot) |
| `show_status(msg, color)` | Aktualisiert `last_status_msg` / `last_status_color` und zeichnet die Fußzeile neu |
| `clear_status()` | Löscht `last_status_msg` und zeichnet die Fußzeile neu |

### Icon-Zeichnung

Icons werden mit rohen `gfx_hline()`-Aufrufen gezeichnet — es werden keine Schrift- oder Bildressourcen verwendet, wodurch die Factory-App vollständig eigenständig ist und ohne Abhängigkeit von der Partition `ui_resources` auskommt:

| Button | Icon | Aufbau |
|---|---|---|
| BTN_1 (↑) | Aufwärtspfeil | 7 Zeilen breiter werdender Dreieckskopf + 10 Zeilen breiter Schaft mit 7 px |
| BTN_2 (↓) | Abwärtspfeil | 10 Zeilen Schaft + 7 Zeilen sich verjüngender Dreieckskopf |
| BTN_3 (✓) | Häkchen | Kurzer linker Arm bis zum Scheitel + langer rechter Arm, 4 px dick |

Die Kreisumrandung verwendet den ganzzahligen Midpoint-Algorithmus (Bresenham) über `draw_circle()`. Jeder Button zeichnet eine doppelte Umrandung (Radius `r` und `r-1`) für eine stärkere visuelle Wirkung.

### Farben

| Symbol | RGB565-Wert | Verwendung |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | Hintergrundbox des ausgewählten Eintrags |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` | Text des ausgewählten Eintrags |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` | Kreisumrandungen der Auf-/Ab-Tasten |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` | Kreisumrandung der Bestätigungstaste |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` | Vorübergehende Druckrückmeldung (violett) |

---

## 7. Eingabebehandlung

### Zusammenführung der Eingabequellen

Alle drei Eingabequellen laufen in `dispatch_button()` zusammen:

```mermaid
graph LR
    ENC["Drehgeber\nencoder_read()\n[gibt auf diesem Board 0 zurück]"]
    BTN["Physische Tasten\nbutton_wait_press(100ms)\n[gibt BTN_NONE zurück]"]
    TCH["GT911 Touch\ntouch_read()"]

    ENC -- "CW → BTN_1\nCCW → BTN_2" --> DISP["dispatch_button(btn)"]
    BTN -- "BTN_1/2/3\n(oder BTN_NONE nach Timeout))" --> DISP
    TCH -- "touch_hint_hit_test(x,y)\n→ BTN_1 / BTN_2 / BTN_3" --> VISUAL["Optisches + akustisches Feedback\n(80 ms)"]
    VISUAL --> DISP

    DISP -- "BTN_1" --> UP["menu_move(-1) ↑"]
    DISP -- "BTN_2" --> DOWN["menu_move(+1) ↓"]
    DISP -- "BTN_3" --> EXEC["execute_selected_action()"]
```

### Layout der Touch-Zonen

`touch_hint_hit_test(x, y)` teilt die über die volle Breite reichende Hinweisleiste in drei gleich große Tippzonen auf. Die Tippfläche ist bewusst größer als die gezeichneten Kreise, um das Berühren auf dem kleinen Panel zu erleichtern:

```
┌──────────────┬──────────────┬──────────────┐
│   x < 107    │  107 ≤ x < 213│   x ≥ 213   │
│    BTN_1     │    BTN_2     │    BTN_3     │
│      ↑       │      ↓       │      ✓       │
└──────────────┴──────────────┴──────────────┘
    y ≥ BTN_HINT_BASE_Y  (entire hint-bar height)
```

Jede Berührung mit `y < BTN_HINT_BASE_Y` gibt `BTN_NONE` zurück.

### Erkennung der steigenden Flanke

Ein langes Gedrückthalten bei Touch wird verhindert, indem `touch_was_pressed` über die Loop-Iterationen hinweg nachverfolgt wird. Nur der **Übergang von nicht-gedrückt zu gedrückt** löst eine Aktion aus, wodurch wiederholte Auslöser vermieden werden, während ein Finger auf dem Bildschirm liegt.

### Verhalten von physischen Tasten und Encoder auf diesem Board

`buttons_init()` erkennt, dass alle `BUTTON_n_PIN = GPIO_NUM_NC` sind (Pin-Maske == 0), und überspringt die GPIO-Konfiguration vollständig. `button_wait_press(100 ms)` gibt daher nach dem Timeout immer `BTN_NONE` zurück und dient nur als 100-ms-Abtastverzögerung, die die Encoder-Abfrage reaktionsfähig hält.

`encoder_init()` erkennt auf ähnliche Weise ungültige Pins (`!GPIO_IS_VALID_GPIO`) und lässt `s_initialized = false`; `encoder_read()` gibt bedingungslos 0 zurück. Der Encoder-Zweig der Loop hat auf diesem Board keinen Hardware-Overhead.

---

## 8. Update-Ablauf über die SD-Karte

### Dateikonventionen

| SD-Pfad | Zweck | Umbenannt nach dem Flashen |
|---|---|---|
| `/sdcard/esp3dfw.bin` | Zu flashendes Firmware-Image | → `esp3dfw.ok` (Erfolg) oder `esp3dfw.bad` (Fehler) |
| `/sdcard/esp3dfw.ok` | Marker für das letzte erfolgreiche Firmware-Flashen | — |
| `/sdcard/ui_resources.bin` | Zu flashendes UI-Ressourcen-Image | → `ui_resources.ok` oder `ui_resources.bad` |

### `action_sd_update(target_label)` — Firmware-Flashen

Verwendet die ESP-IDF-OTA-API (`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`). Ruft `esp_ota_abort` auf, wenn ein Schritt fehlschlägt.

```mermaid
flowchart TD
    A([action_sd_update]) --> B{Find APP partition\nby label}
    B -- nicht gefunden --> ERR1[show_status: Partition nicht gefunden]
    B -- gefunden --> C{sdcard_mount}
    C -- Fehler --> ERR2[show_status: Keine SD-Karte!]
    C -- OK --> D{fopen esp3dfw.bin}
    D -- Fehler --> ERR3[show_status: Keine esp3dfw.bin!]
    D -- ok --> E[Get file size\nvalidate ≤ partition size]
    E -- ungültig --> ERR4[show_status: Ungültige Firmware-Größe!]
    E -- gültig --> F[draw_flashing_screen]
    F --> G[esp_ota_begin]
    G -- Fehler --> ERR5[show_status: OTA-Start fehlgeschlagen!]
    G -- ok --> H[Read + write loop\n1 KB chunks\ndraw_progress per %]
    H --> I{Alles erfolgreich geschrieben?}
    I -- nein --> J[esp_ota_abort\ndraw_result false]
    I -- ja --> K[esp_ota_end]
    K -- Fehler --> J
    K -- ok --> L[esp_ota_set_boot_partition]
    L -- Fehler --> J
    L -- ok --> M[draw_result true\nrename .bin → .ok\nsdcard_unmount]
    M --> N([esp_restart])
    J --> O[rename .bin → .bad\nsdcard_unmount\ndelay 3 s\nprobe_sd_files\ndraw_menu]
```

### `action_sd_update_res()` — Flashen der Ressourcen

Verwendet `esp_partition_erase_range()` + `esp_partition_write()` direkt anstelle der OTA-API, weil es sich bei der Partition `ui_resources` um eine **Daten**-Partition und nicht um eine App-Partition handelt. Dieselbe Validierung der Dateigröße, die 1-KB-Chunk-Schleife, die Fortschrittsanzeige und das Muster zum Umbenennen bei Erfolg/Fehler gelten ebenfalls.

**Prüfung der Build-Variante:** Die ersten 16 Bytes von `ui_resources.bin` werden vor dem Flashen gelesen. Sind die ersten 4 Bytes `"ESP3"`, enthalten die Bytes 4–15 die Build-Variantenzeichenkette (geschrieben von `generate_resources.py`). Dies wird über `FACTORY_LOGD` protokolliert, um eine frühzeitige Erkennung nicht passender Ressourcen-Archive zu ermöglichen — eine falsche Variante wird ohne Fehler geflasht, kann in der Haupt-Firmware aber fehlerhaft dargestellt werden.

### Fortschrittsmeldung

`draw_progress(percent)` wird nur aufgerufen, wenn sich der ganzzahlige Prozentsatz ändert (`percent != last_percent`), um die SPI-Bus-Last während der Schreibschleife zu minimieren. Die Funktion zeichnet immer die Umrandung der Fortschrittsanzeige neu, um Vollbild-Neuzeichnungen zu unterstützen, die durch die optionale Snapshot-Funktion ausgelöst werden.

---

## 9. Snapshot-Funktion (Debug)

Zur Compile-Zeit über `ENABLE_SNAPSHOT` in `Factory/CMakeLists.txt` gesteuert. Wenn aktiviert, dient GPIO0 (die BOOT-Taste am ESP32-S3-Modul) als Snapshot-Trigger.

### Mechanismus

```mermaid
sequenceDiagram
    participant GPIO as GPIO0 (BOOT-Taste)
    participant SC as snapshot_check()
    participant ST as snapshot_take()
    participant GFX as gfx.c
    participant SD as SD-Karte

    GPIO->>SC: Pegel = 0 (gedrückt)
    SC->>SC: 50 ms Entprellung + erneute Prüfung
    SC->>ST: snapshot_take()
    ST->>SD: sdcard_mount()
    ST->>ST: snap_find_next_number() → N
    ST->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>SD: 8-Byte-Header schreiben (Breite, Höhe)
    GFX->>SD: Mit Nullen vorfüllen (vollständiger Frame)
    ST->>GFX: Vollständiges Neuzeichnen (draw_menu oder draw_flashing_screen + draw_progress)
    Note over GFX,SD: Jeder Aufruf von gfx_hline/fill_rect/draw_string\nschreibt Pixel sowohl auf das Display ALS auch in die offene Datei
    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose()
    SC->>SC: Auf das Loslassen von GPIO0 warten + 50 ms Entprellung
```

### Dateiformat

Rohes Binärformat, ohne Kompression:

| Offset | Größe | Inhalt |
|---|---|---|
| 0 | 4 Bytes | Bildschirmbreite (Little-Endian uint32) |
| 4 | 4 Bytes | Bildschirmhöhe (Little-Endian uint32) |
| 8 | `width × height × 2` Bytes | RGB565-Pixel, Zeilenreihenfolge (row-major) |

Die Dateien heißen `snap000.raw`, `snap001.raw`, … `snap_find_next_number()` sucht zu Beginn des ersten Snapshots nach dem ersten fehlenden Index, um ältere Aufnahmen nicht zu überschreiben.

### Kontextabhängiges Neuzeichnen

| Zustand von `s_snap_in_flash` | Was neu gezeichnet wird |
|---|---|
| `false` (Menü ist sichtbar) | `draw_menu()` + aktive Statusmeldung (falls vorhanden) |
| `true` (SD-Flashen läuft) | `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` |

`snapshot_check()` ist nicht blockierend, wenn GPIO0 high ist, sodass es im Hauptloop und innerhalb der Flash-Schreibschleife frei aufgerufen werden kann, ohne den Durchsatz zu beeinträchtigen, solange die Taste nicht gedrückt wird.

---

## 10. Protokollierungssystem

### `factory_log.h` — Gate zur Kompilierzeit

Zweistufiges Log-Gate, unabhängig vom sdkconfig-Log-Level:

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD(tag, ...)` expandiert zu |
|---|---|
| `0` (Produktion, Standard) | `do {} while (0)` — kein Laufzeit-Overhead |
| `≠ 0` (Debug) | `ESP_LOGI(tag, ...)` |

`FACTORY_LOG_LEVEL` wird durch `-DFACTORY_LOG_LEVEL=1` in `Factory/CMakeLists.txt` injiziert, wenn die Option `ENABLE_FACTORY_DEBUG_LOG` auf `ON` steht.

Aufrufe von `ESP_LOGW` / `ESP_LOGE` in ganz `main.c` sind **immer** aktiv und werden nie ausgeblendet, sodass unerwartete Fehler unabhängig vom Build-Modus immer sichtbar sind.

### `factory_log_silence_sd_stack()`

Wird zuerst in `app_main()` aufgerufen, vor jeder SD-Operation. Blendet die folgenden ESP-IDF-Log-Tags zur Laufzeit über `esp_log_level_set(..., ESP_LOG_NONE)` aus:

`sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`

**Warum dies in Debug-Builds nötig ist:** Das Setzen von `FACTORY_LOG_LEVEL=1` hebt die Log-Obergrenze zur Kompilierzeit im sdkconfig für alle Tags auf `INFO` an. Ohne diese Unterdrückung zur Laufzeit würde jedes Ein- und Aushängen einer SD-Karte die UART mit internen Meldungen des SD-Stacks überschütten, die die eigene Logik der Recovery-App verdecken.

**Ergänzender Mechanismus:** Interne ESP-IDF-Logs, die *vor* `app_main()` ausgegeben werden (SPI-Flash-Scan, Partitionstabelle, Startup-Banner), können nicht zur Laufzeit stummgeschaltet werden. Diese werden in Produktions-Builds separat durch `sdkconfig.prod_log` behandelt, das über `cmake/targets.cmake` angewendet wird.

---

## 11. Wichtige Konstanten und Konfiguration

### Konstanten des Flash-Layouts

| Konstante | Wert | Beschreibung |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Basisadresse der zwei 4-KB-OTA-Datensektoren |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Größe eines OTA-Datensektors (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Größe eines OTA-Dateneintrags in Bytes |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Sektor, der als Backup dient (muss mit `esp444.cpp` übereinstimmen) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Byte-Offset des Magic-Worts innerhalb des Backup-Sektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinelwert, der ein gültiges Backup bestätigt |

> **Wichtig:** `OTADATA_BACKUP_OFFSET` muss **synchron** zur `esp444.cpp` der Haupt-Firmware gehalten werden. Beide Dateien müssen identische Werte verwenden.

### Konstanten des UI-Layouts

| Konstante | Wert | Beschreibung |
|---|---|---|
| `MENU_START_Y` | `111` | Y-Koordinate der Oberkante des ersten Menüeintrags |
| `MENU_ITEM_H` | `40` | Höhe jedes Menüeintrags-Slots in Pixel |
| `MENU_PAD_X` | `20` | Links/rechts Padding für Menüeinträge |
| `FONT_WIDTH` | `11` | Pixel pro Zeichen (8×16-Font skaliert mit ×4/3) |
| `FONT_HEIGHT` | `21` | Pixel pro Zeichenzeile |
| `BTN_CIRCLE_R` | `27` | Radius des virtuellen Button-Kreises in Pixel |
| `BTN_HINT_H` | `63` | Gesamthöhe der virtuellen Button-Leiste (2×27+9) |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - 63` | Obere Y der virtuellen Button-Leiste |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` | X-Mittelpunkt des Kreises von BTN_1 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` | X-Mittelpunkt des Kreises von BTN_2 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` | X-Mittelpunkt des Kreises von BTN_3 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Y des Status-/Fußzeilentexts |

### Konstanten für SD-Dateipfade

| Konstante | Wert |
|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` |

---

## 12. Abhängigkeitsdiagramm der Komponenten

```mermaid
graph TD
    subgraph recovery_module["esp32s3_bzm_tft35_gt911_factory_app_recovery"]
        MAIN["main.c\napp_main\nrestore_otadata_from_backup\naction_boot_partition\naction_sd_update\naction_sd_update_res\nmenu_move / menu_select\ndraw_menu / draw_*\ndispatch_button\ntouch_hint_hit_test\nprobe_sd_files\nsnapshot_* / snap_find_next_number"]
        LOG["factory_log.h\nFACTORY_LOGD-Makro\nfactory_log_silence_sd_stack()"]
        MAIN --> LOG
    end

    subgraph display_module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        ST7796["st7796.c\nst7796_init\nst7796_backlight\nst7796_flush\nlcd_cmd / lcd_data / lcd_data_byte"]
        GFX["gfx.c\ngfx_init / gfx_clear\ngfx_draw_string / gfx_fill_rect\ngfx_hline / gfx_rect / gfx_flush\ngfx_snapshot_begin / end / is_capturing"]
    end

    subgraph input_module["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nbuttons_init\nbutton_wait_press\nbutton_is_pressed"]
        ENCODER["encoder.c\nencoder_init\nencoder_read"]
        TOUCH["touch.c + touch.h\ntouch_init\ntouch_read\ntouch_point_t"]
    end

    subgraph espidf["ESP-IDF-APIs"]
        OTA["esp_ota_ops.h\nesp_ota_begin / write / end\nesp_ota_abort\nesp_ota_set_boot_partition\nesp_ota_get_boot_partition"]
        FLASH["esp_flash.h\nesp_flash_read / write\nesp_flash_erase_region"]
        PART["esp_partition.h\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SD["sdcard.c\nsdcard_mount\nsdcard_unmount"]
        BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
    end

    MAIN -->|"draw_*-Aufrufe"| GFX
    MAIN -->|"Hardware-Initialisierung + Hintergrundbeleuchtung"| ST7796
    GFX -->|"Pixeldaten über SPI"| ST7796
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> TOUCH
    MAIN --> OTA
    MAIN --> FLASH
    MAIN --> PART
    MAIN --> SD
    MAIN --> BUZZER
```

### Datenfluss: Touch-Ereignis → Wiederherstellungsaktion

```mermaid
sequenceDiagram
    participant HW as GT911-Hardware
    participant T as touch.c
    participant M as main.c (Schleife)
    participant D as dispatch_button()
    participant A as Aktion (Boot / Flashen)
    participant G as gfx.c / st7796.c

    HW->>T: I2C-Touchdaten bereit
    T-->>M: touch_read() → {pressed=true, x, y}
    M->>M: Prüfung der steigenden Flanke (touch_was_pressed == false)
    M->>M: touch_hint_hit_test(x, y) → BTN_3
    M->>G: draw_button_hint_pressed(BTN_3) [violett]
    M->>M: buzzer_beep_short() + vTaskDelay(80 ms)
    M->>G: draw_button_hints() [Farben wiederherstellen]
    M->>D: dispatch_button(BTN_3)
    D->>A: execute_selected_action()
    A->>G: draw_flashing_screen()
    A->>G: draw_progress(%) [pro KB geschrieben]
    A-->>M: esp_restart() bei Erfolg\noder draw_menu() bei Fehler
```

---

## Verwandte Dokumentation

| Dokument | Beschreibung |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) | Übergeordnetes Modul — vollständige Übersicht der Factory-App |
| [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796-Treiber + GFX-Rendering-Schicht |
| [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 Touch, Tasten, Encoder-Treiber |
| [esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) | Flash-Skripte auf der PC-Seite |
| [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | Board Support Package (Kontext der Hauptfirmware) |
| [factory_bootloader.md](factory_bootloader.md) | Benutzerdefinierte Bootloader-Hooks (andere Boards — hier nicht anwendbar) |
