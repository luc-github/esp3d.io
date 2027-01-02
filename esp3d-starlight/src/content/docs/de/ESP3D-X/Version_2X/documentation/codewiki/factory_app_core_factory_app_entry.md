---
title: "Factory App Core — Einstiegspunkt (`factory_app_core_factory_app_entry`)"
---

# Factory App Core — Einstiegspunkt (`factory_app_core_factory_app_entry`)

## Einführung

Dieses Modul ist der **Einstiegspunkt der ESP-IDF-Anwendung** für die Factory-Wiederherstellungs-Firmware. Es implementiert das einzige von ESP-IDF erforderliche exportierte Symbol — `app_main` — in allen fünf aktiv unterstützten Board-Varianten der Gruppe `factory_app_core`. Seine Aufgaben sind:

1. Wiederherstellen der Verwaltung der OTA-Partitionen aus einem Flash-Backup (vor jeder anderen Arbeit).
2. Hochfahren der Anzeige- und Eingabehardware in der richtigen boardspezifischen Reihenfolge.
3. Erkennen der verfügbaren Flash-Partitionen und der Nutzdateien auf der SD-Karte.
4. Aufbauen und Darstellen des Wiederherstellungsmenüs.
5. Ausführen einer Endlosschleife für Ereignisse, die Eingaben von physischen Tasten, einem Drehgeber und dem Touchscreen entgegennimmt.

Das Modul besteht aus fünf nahezu identischen Quelldateien pro Board, die zu unabhängigen Binärdateien kompiliert werden. Die Unterschiede beschränken sich auf den Aufruf des LCD-Treibers, die Konstanten der Bildschirmgeometrie und — bei zwei Boards — zusätzliche Init-Schritte für Bus/Expander, die durch Einschränkungen bei der Hardwarefreigabe erforderlich sind.

| Board-Quelldatei | Display-Treiber | Factory-Einstiegsmethode |
|---|---|---|
| `boards/esp32s3_8048s070c/Factory/main/main.c` | EK9716 (RGB parallel, 800 × 480) | Software-Befehl `[ESP444]FACTORY` |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | ST7796 (SPI, 320 × 480) | Software-Befehl `[ESP444]FACTORY` |
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | RM68120 (i80 parallel) | Software-Befehl `[ESP444]FACTORY` |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | ST7796 (i80 parallel) | Software-Befehl `[ESP444]FACTORY` |
| `boards/pibot_pendant_v1_0/Factory/main/main.c` | ILI9341 (SPI, 240 × 320) | Individueller Bootloader-Hook (Taste beim Einschalten gedrückt gehalten) **oder** Software-Befehl |

---

## Modul im Kontext

`factory_app_core_factory_app_entry` ist ein Blatt des Teilbaums `factory_core`. Der gesamte übergeordnete Kontext befindet sich in [factory_core.md](factory_core.md) und [factory_app.md](factory_app.md). Die untergeordneten Schwestermodule, an die `app_main` zur Laufzeit delegiert, sind:

| Dokumentation des Schwestermoduls | Aufgabe |
|---|---|
| [factory_menu_system.md](factory_menu_system.md) | Datensmodell des Menüs, Navigation, Darstellung |
| [factory_update_actions.md](factory_update_actions.md) | Flashen der Firmware/Ressourcen, Auswahl der OTA-Partition |
| [factory_visual_feedback.md](factory_visual_feedback.md) | Fortschrittsbalken, Flash-Ansicht, Ergebnisanzeige |
| [factory_snapshot.md](factory_snapshot.md) | Debug-Bildschirmaufnahme auf SD-Karte |
| [factory_input_dispatch.md](factory_input_dispatch.md) | Einheitliche Weiterleitung von Tasten/Touch/Encoder |
| [factory_hardware_drivers.md](factory_app.md) | Treiber für Board-LCD, Touch, Tasten, Encoder und Summer |
| [factory_graphics.md](factory_graphics.md) | Pixelzeichnung auf niedriger Ebene (`gfx_*`) |
| [factory_sdcard.md](factory_sdcard.md) | SD-Einhängen / Aushängen / Prüfen auf vorhandene Dateien |
| [factory_logging.md](factory_logging.md) | Hilfsprogramme zum Stummschalten des Logs |

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "factory_app_core_factory_app_entry - app_main"
        A[app_main] --> B[restore_otadata_from_backup]
        A --> C[Hardware-Initialisierung]
        A --> D[Partitionserkennung]
        A --> E[Menüaufbau]
        A --> F[Haupt-Event-Schleife]
    end

    subgraph "Hardware-Initialisierung - geordnete Reihenfolge"
        C --> C1[factory_log_silence_sd_stack]
        C --> C2["I2C-Bus + TCA9554 IO-Expander\nnur hmi43v3"]
        C --> C3[Initialisierung des Display-Treibers]
        C --> C4[Aktivierung der Hintergrundbeleuchtung]
        C --> C5[gfx_init]
        C --> C6[buttons_init]
        C --> C7[encoder_init]
        C --> C8[touch_init]
        C --> C9[buzzer_init]
    end

    subgraph "Main Event Loop"
        F --> F1["snapshot_check()\nif ENABLE_SNAPSHOT"]
        F --> F2[encoder_read]
        F --> F3["button_wait_press(100 ms)"]
        F --> F4[touch_read]
        F2 --> G[menu_move]
        F3 --> H[dispatch_button]
        F4 --> I[touch_hint_hit_test]
        I --> H
    end

    subgraph "Geschwister-Module"
        H --> J[factory_input_dispatch]
        J --> K[factory_menu_system]
        J --> L[factory_update_actions]
    end
```

---

## Einstiegspfade in die Factory-Partition

Wie das Gerät in der Factory-Partition `app_main` erreicht, unterscheidet sich zwischen dem pibot-Board und allen anderen:

```mermaid
flowchart LR
    subgraph "pibot_pendant_v1_0"
        PB1["Power on\n+ button held"] --> PB2["Custom bootloader hook\nbootloader_before_init in hooks.c"]
        PB2 --> PB3["backup_and_erase_otadata()\nat offset 0xB000"]
        PB3 --> PB4["Boot → Factory-Partition setzen"]
        PB4 --> PB5["esp_restart()"]
        PB5 --> PB6["app_main - Factory-Partition"]
    end

    subgraph "Alle anderen Boards"
        OB1["Haupt-Firmware läuft"] --> OB2["User sends\n[ESP444]FACTORY command"]
        OB2 --> OB3["esp444.cpp:\n1. Back up otadata → 0xB000\n2. Erase otadata\n3. Set boot → factory\n4. esp_restart()"]
        OB3 --> OB4["app_main - Factory-Partition"]
    end
```

> **Wichtige Invariante:** In beiden Pfaden sichert der Aufrufer die aktuelle `otadata` auf dem Flash-Offset `0xB000`, *bevor* der Boot-Pointer auf Factory umgeschaltet wird. `restore_otadata_from_backup()` innerhalb von `app_main` ist beiden Pfaden symmetrisch.

---

## Wiederherstellung der OTA-Daten

Die erste Aktion von `app_main` — vor dem Aufbau der Anzeige, vor jeder Benutzerinteraktion — ist `restore_otadata_from_backup()`. Dies stellt den OTA-Slot-Selektor von ESP-IDF wieder her, sodass ein Neustart durch Aus- und Einschalten aus dem Recovery-Modus heraus zur korrekt zuvor aktiven Anwendungspartition zurückkehrt und nicht zur Factory-Partition.

### Flash-Layout (Backup-Bereich)

```
0x00000  Bootloader
         ...
0x0B000  ◄── OTADATA_BACKUP_OFFSET (4 KB sector, below partition table)
         [0x00 – 0x1F]  OTA Entry 1     (32 bytes)
         [0x20 – 0x3F]  OTA Entry 2     (32 bytes)
         [0x40 – 0x43]  BACKUP_MAGIC    = 0xAA55AA55
         ...
0x0C000  Partition table
0x0D000  NVS
         ...
0x10000  ◄── OTADATA_OFFSET (active otadata — two 4 KB sectors)
0x11000
```

> **⚠ `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` erforderlich.** Der Offset `0xB000` liegt unterhalb der ersten normalen Partition. ESP-IDF bricht Schreibvorgänge dort standardmäßig ab. Die Factory-App ist ein absichtlich privilegiertes Wiederherstellungswerkzeug.

### Ablaufdiagramm der Wiederherstellungsentscheidung

```mermaid
flowchart TD
    A[app_main startet] --> B["esp_flash_read magic\nat 0xB040"]
    B --> C{magic ==\n0xAA55AA55?}
    C -- Nein --> D[Kein gültiges Backup - Wiederherstellung überspringen]
    C -- Ja --> E["Read 32-byte Entry1 from 0xB000\nRead 32-byte Entry2 from 0xB020"]
    E --> F{Both entries\nall 0xFF?}
    F -- Ja --> G[Schreiben überspringen - Flash bereits gelöscht]
    F -- Nein --> H["Erase 0x10000 sector\nErase 0x11000 sector"]
    H --> I["Write Entry1 → 0x10000 if not empty\nWrite Entry2 → 0x11000 if not empty"]
    I --> J[Otadata wiederhergestellt]
    J --> K["Erase backup sector 0xB000\nprevent retrigger"]
    G --> K
    D --> L[Hardware-Initialisierung fortsetzen]
    K --> L
```

### OTA-Konstanten (identisch über alle fünf Boards)

| Konstante | Wert | Zweck |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | Aktive Flash-Adresse der otadata |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Sektorgröße 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | Bytes pro OTA-Slot-Beschreiber |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Adresse des Sicherungssektors |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Offset des Magischen Worts innerhalb des Sicherungssektors |
| `BACKUP_MAGIC` | `0xAA55AA55` | Sentinel, der das Vorhandensein eines gültigen Backups bestätigt |

> Diese Konstanten **müssen exakt** den Werten entsprechen, die in `esp444.cpp` der Haupt-Firmware (alle Boards außer pibot) oder in `hooks.c` (pibot) verwendet werden.

---

## Sequenz der Hardware-Initialisierung

`app_main` initialisiert die Hardware in strikter Reihenfolge. Eine Abweichung von dieser Reihenfolge verursacht unsichtbare Fehler (leerer Bildschirm, Touch reagiert nicht).

### Gemeinsame Sequenz (alle Boards)

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant AM as app_main
    participant LOG as factory_log
    participant FL as esp_flash / OTA API
    participant DISP as Board-Anzeigetreiber
    participant GFX as gfx-Ebene
    participant HW as Tasten / Encoder / Touch / Summer

    RTOS->>AM: app_main() wird aufgerufen
    AM->>LOG: factory_log_silence_sd_stack()
    AM->>FL: restore_otadata_from_backup()
    FL-->>AM: erledigt (Backup gefunden oder nicht vorhanden - beides unkritisch)
    Note over AM,DISP: Board-spezifische Extras können hier ausgeführt werden - siehe nächster Abschnitt
    AM->>DISP: <board>_init()
    DISP-->>AM: ESP_OK oder abort()
    AM->>DISP: <board>_backlight(true)
    AM->>GFX: gfx_init()
    AM->>HW: buttons_init()
    AM->>HW: encoder_init()
    AM->>HW: touch_init()
    AM->>HW: buzzer_init()
    AM->>AM: Partitionserkennung + Menüaufbau + draw_menu()
    AM->>AM: Endlosschleife für Ereignisse starten
```

### Boardspezifische Reihenfolgebedingungen

Zwei Boards erzwingen aufgrund gemeinsamer Hardware zusätzliche Reihenfolgebedingungen:

```mermaid
graph LR
    subgraph "esp32s3_hmi43v3"
        H1["bus_i2c_init()\nGemeinsamer I2C-Bus"] --> H2["io_tca9554_configure()\nTCA9554 steuert:\n• Backlight-Bit des LCD\n• Reset-Bit des Touch-Controllers"]
        H2 --> H3["rm68120_init()\nDisplay-Initialisierung"]
        H3 --> H4["touch_init()\nI2C-Bus bereits aktiv"]
    end

    subgraph "esp32s3_zx3d50ce02s_usrc_4832"
        Z1["st7796_i80_init()\nPanel-Reset-Impuls wird hier ausgegeben"] --> Z2["GPIO TFT_LED high\nBacklight über einfachen GPIO"]
        Z2 --> Z3["touch_init()\nMUSS dem Display folgen:\ngemeinsames TFT_RST_PIN"]
    end

    subgraph "Alle anderen Boards"
        O1["<board>_init()\nDisplay-Initialisierung"] --> O2["<board>_backlight(true)"]
        O2 --> O3["touch_init()"]
    end
```

**Begründung für hmi43v3:** Der IO-Expander TCA9554 steuert sowohl das Enable-Bit der LCD-Hintergrundbeleuchtung als auch die Hardware-Reset-Leitung des Touch-Controllers. Der Expander muss vor der Display-Initialisierung konfiguriert werden (sonst bleibt das Display unsichtbar) und vor `touch_init()` (sonst bleibt der Touch-IC im Reset-Zustand).

**Begründung für zx3d50ce02s_usrc_4832:** Das Display-Panel und der FT6336U Touch-Controller teilen sich eine einzige physische Leitung `TFT_RST_PIN`. Die Routine `st7796_i80_init()` erzeugt einen Reset-Impuls, der den Touch-IC gleichzeitig aus dem Reset-Zustand entlässt. Ein Aufruf von `touch_init()` vor der Display-Initialisierung würde diesem Reset-Ablauf widersprechen.

---

## Startablauf

```mermaid
flowchart TD
    Start([ESP-IDF ruft app_main auf]) --> SilenceLog[factory_log_silence_sd_stack]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> BoardInit["Board-Display-Init\nBoard-Hintergrundbeleuchtung an"]
    BoardInit --> Abort{Init-Ergebnis\nESP_OK?}
    Abort -- Nein --> Die["esp3d_log_e Fehler\nvTaskDelay 200 ms\nabort()"]
    Abort -- Ja --> GFX[gfx_init]
    GFX --> Input["buttons_init\nencoder_init\ntouch_init"]
    Input --> Buzzer[buzzer_init]
    Buzzer --> Parts["esp_partition_find_first app1\n→ has_app1-Flag"]
    Parts --> BuildMenu[menu_items-Array erstellen]
    BuildMenu --> ProbeSD["probe_sd_files()\n→ sd_has_fw / sd_has_res"]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config GPIO_NUM_0\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([Haupt-Ereignisschleife])
```

---

## Partitionserkennung und Menüaufbau

Nach der Hardware-Initialisierung erkennt `app_main` das Flash-Layout und baut das Menü entsprechend auf:

```mermaid
flowchart TD
    A[Start: Menüaufbau] --> B["Hinzufügen: Boot app0 - immer"]
    B --> C{app1-Partition\nvorhanden?}
    C -- Ja --> D["Hinzufügen: Boot app1"]
    C -- Nein --> E
    D --> E["Hinzufügen: Firmware SD → app0 flashen - immer"]
    E --> F{app1 vorhanden?}
    F -- Ja --> G["Hinzufügen: Firmware SD → app1 flashen"]
    F -- Nein --> H
    G --> H["Hinzufügen: UI-Ressourcen SD flashen - immer"]
    H --> I["probe_sd_files()\nSD einbinden, prüfen, ob esp3dfw.bin\nund ui_resources.bin vorhanden sind, wieder aushängen"]
    I --> J[draw_menu\nFW-/RES-Anzeigen in der Kopfzeile anzeigen]
```

`probe_sd_files()` bindet die SD-Karte ein, prüft, ob die Dateien vorhanden sind, und wirft sie anschließend sofort wieder aus. Die Ergebnisse (`sd_has_fw`, `sd_has_res`) steuern die visuellen Anzeigen "FW" und "RES" in der Menü-Header-Zeile. Die Namenskonventionen für SD-Dateien sind in [factory_sdcard.md](factory_sdcard.md) dokumentiert.

---

## Haupt-Ereignisschleife

Nach der Initialisierung geht `app_main` in eine endlose Abfrageschleife über. Es werden keine zusätzlichen RTOS-Tasks erstellt; die gesamte Factory-App läuft innerhalb des einzelnen `app_main`-Tasks.

```mermaid
flowchart TD
    LOOP["while (1)"] --> SNAP{"ENABLE_SNAPSHOT\ndefined?"}
    SNAP -- Ja --> SC["snapshot_check()\nEntprellung der GPIO0 / BOOT-Taste\n+ Aufnahme auf SD"]
    SNAP -- Nein --> ENC
    SC --> ENC

    ENC["encoder_read()\nnicht blockierend"] --> ENC_UP{enc > 0?}
    ENC_UP -- Ja --> MU["menu_move(-1)  nach oben scrollen"]
    ENC_UP -- Nein --> ENC_DN{enc < 0?}
    ENC_DN -- Ja --> MD["menu_move(+1)  nach unten scrollen"]
    ENC_DN -- Nein --> BTN
    MU --> BTN
    MD --> BTN

    BTN["button_wait_press(100 ms)\nblockierend mit Timeout"] --> DB["dispatch_button(btn)"]
    DB --> TCH

    TCH["touch_read()\nnicht blockierend"] --> TP{"pressed &&\n!touch_was_pressed?"}
    TP -- Nein --> TWP
    TP -- Ja --> HT["touch_hint_hit_test(x, y)"]
    HT --> VB{vbtn != BTN_NONE?}
    VB -- Nein --> TWP
    VB -- Ja --> VFDB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay 80 ms\ndraw_button_hints()"]
    VFDB --> DB2["dispatch_button(vbtn)"]
    DB2 --> TWP
    TWP["touch_was_pressed = touch.pressed"] --> LOOP
```

### Von `dispatch_button` vereinheitlichte Eingabequellen

Alle drei Eingabequellen laufen auf `dispatch_button(button_id_t)` zusammen:

| Eingabequelle | Bedingung | Führt zu |
|---|---|---|
| Physisches `BTN_1` | Drücken | `menu_move(-1)` — nach oben scrollen |
| Physisches `BTN_2` | Drücken | `menu_move(+1)` — nach unten scrollen |
| Physisches `BTN_3` | Drücken | `execute_selected_action()` — bestätigen |
| Encoder-Schritt im Uhrzeigersinn | `encoder_read() > 0` | `menu_move(-1)` |
| Encoder-Schritt gegen den Uhrzeigersinn | `encoder_read() < 0` | `menu_move(+1)` |
| Touch-BTN_1-Zone | Tippen | `menu_move(-1)` |
| Touch-BTN_2-Zone | Tippen | `menu_move(+1)` |
| Touch-BTN_3-Zone | Tippen | `execute_selected_action()` |

Auf ESP32-S3-Boards ohne physische Hardware sind `BUTTON_n_PIN` und `ENCODER_n_PIN` auf `GPIO_NUM_NC` gesetzt. Die entsprechenden Init- und Leseaufrufe bleiben dann still wirkungslos; Touch ist die einzige funktionierende Eingabe.

Details zur Implementierung des Dispatchs finden Sie in [factory_input_dispatch.md](factory_input_dispatch.md).

### Touch-Entprellung

Ein Flankendetektor für die steigende Flanke verhindert ein wiederholtes Auslösen, solange ein Finger aufgelegt bleibt:

```c
touch_point_t touch = touch_read();
if (touch.pressed && !touch_was_pressed) {
    /* rising edge only — handle once per press */
    button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
    if (vbtn != BTN_NONE) {
        draw_button_hint_pressed(vbtn);
        buzzer_beep_short();
        vTaskDelay(pdMS_TO_TICKS(80));
        draw_button_hints();
        dispatch_button(vbtn);
    }
}
touch_was_pressed = touch.pressed;
```

Die 80 ms Pause zwischen `draw_button_hint_pressed` und `dispatch_button` liefert eine sichtbare Rückmeldung beim Drücken, bevor die Aktion ausgeführt wird.

### Strategie für den Touch-Hit-Test

Die drei virtuellen Button-Zonen bedecken den unteren Bereich des Bildschirms. Die Trefferprüfung verwendet je nach Canvas-Breite unterschiedliche Strategien für die Spaltengrenzen:

| Canvas-Breite | Strategie |
|---|---|
| ≤ 320 px (Hochformat) | Einfache Drittel: `x < W/3` → BTN_1, `x < 2W/3` → BTN_2, sonst BTN_3 |
| ≥ 480 px (Querformat / groß) | Mittelpunkt-Grenzen zwischen den tatsächlich gerenderten X-Koordinaten der Kreiszentren — verhindert eine falsche Zuordnung der Zonen auf breiten Bildschirmen, auf denen eine einfache Drittel-Teilung nicht mit den gerenderten Symbolen übereinstimmt |

---

## Optionales Snapshot-Subsystem

Wenn `ENABLE_SNAPSHOT` definiert ist, konfiguriert `app_main` `GPIO_NUM_0` (BOOT-Taste) als zusätzlichen Eingang. Ein Druck darauf zu einem beliebigen Zeitpunkt erfasst den gesamten Bildschirm in eine nummerierte `.raw`-Datei auf der SD-Karte. Dies ist eine QA-/Debug-Funktion; Produktions-Builds lassen `ENABLE_SNAPSHOT` undefiniert.

```mermaid
flowchart LR
    GPIO0["GPIO_NUM_0 gedrückt"] --> SC["snapshot_check()"]
    SC --> ST["snapshot_take()"]
    ST --> MNT["sdcard_mount()"]
    MNT --> FN["snap_find_next_number()\nsnap000.raw … snap999.raw durchsuchen"]
    FN --> GB["gfx_snapshot_begin(filepath)"]
    GB --> RD{"Wird gerade\ngeflasht?"}
    RD -- Ja --> RF["draw_flashing_screen()\ndraw_progress(last %)"]
    RD -- Nein --> RM["draw_menu()"]
    RF --> GE["gfx_snapshot_end()\nDatei schließen, aushängen"]
    RM --> GE
```

Für vollständige Details siehe [factory_snapshot.md](factory_snapshot.md).

---

## Namenskonvention für SD-Dateien

| Pfad | Bedeutung |
|---|---|
| `/sdcard/esp3dfw.bin` | Zu flashendes Firmware-Image |
| `/sdcard/esp3dfw.ok` | Nach erfolgreichem Flashen aus `.bin` umbenannt |
| `/sdcard/esp3dfw.bad` | Nach fehlgeschlagenem Flashen aus `.bin` umbenannt |
| `/sdcard/ui_resources.bin` | Image der UI-Ressourcen-Partition |
| `/sdcard/ui_resources.ok` | Nach erfolgreichem Flashen umbenannt |
| `/sdcard/ui_resources.bad` | Nach fehlgeschlagenem Flashen umbenannt |
| `/sdcard/snap000.raw` … | Debug-Snapshots des Bildschirms (nur `ENABLE_SNAPSHOT`-Builds) |

---

## Portierung auf ein neues Board

Wenn ein neues Board hinzugefügt wird:

1. **Kopieren** Sie die am nächsten liegende vorhandene `main.c` (Abgleich nach Display-Bustyp: SPI, i80 oder RGB).
2. **Ersetzen** Sie den Display-Include und den Init-Aufruf (`<board>_init()`, `<board>_backlight()`).
3. **Gemeinsame Nutzung des Resets prüfen:** Wenn Display und Touch denselben Reset-Pin teilen, **muss** `touch_init()` nach der Display-Init folgen (siehe `zx3d50ce02s_usrc_4832`).
4. **IO-Expander prüfen:** Wenn ein Expander die Hintergrundbeleuchtung oder den Touch-Reset schaltet, Bus- und Expander-Init vor der Display-Init einfügen (siehe `hmi43v3`).
5. **`OTADATA_BACKUP_OFFSET` synchron halten** mit dem Wert in `esp444.cpp` der Haupt-Firmware (oder `hooks.c` bei Boards mit Bootloader). Neu berechnen, wenn der Bootloader des neuen Boards über `0xB000` hinausgeht.
6. **Sicherstellen**, dass die `sdkconfig` der Factory-App `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` setzt.
7. **Layout-Konstanten skalieren** (`MENU_START_Y`, `MENU_ITEM_H`, `FONT_WIDTH`, `BTN_CIRCLE_R`, Grenzen der Touch-Spalten) auf die Zielauflösung. Kommentare im Quellcode der vorhandenen Dateien dokumentieren die verwendeten Skalierungsverhältnisse.

---

## Abhängigkeitsgraph der Komponenten

```mermaid
graph TD
    AM["factory_app_core_factory_app_entry\napp_main()"]

    AM --> ESPAPI["ESP-IDF\nesp_flash · esp_ota_ops\nesp_partition · esp_system"]
    AM --> FLOG["factory_logging\nfactory_log_silence_sd_stack"]
    AM --> DISP["Board-Anzeigetreiber\nfactory_hardware_drivers"]
    AM --> GFX["factory_graphics\ngfx_init"]
    AM --> BTN["factory_buttons\nbuttons_init / button_wait_press"]
    AM --> ENC["factory_encoder\nencoder_init / encoder_read"]
    AM --> TCH["factory_touch\ntouch_init / touch_read"]
    AM --> BUZ["factory_buzzer\nbuzzer_init / buzzer_beep_short"]

    AM --> MENU["factory_menu_system\ndraw_menu / menu_move"]
    AM --> UPD["factory_update_actions\nexecute_selected_action"]
    AM --> VIS["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    AM --> SNAP["factory_snapshot\nsnapshot_check"]
    AM --> INP["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    MENU --> GFX
    UPD --> ESPAPI
    SNAP --> GFX
    INP --> MENU
    INP --> UPD

    subgraph "nur hmi43v3"
        AM --> I2C["esp_lcd I2C bus\nbus_i2c_init"]
        AM --> EXPR["TCA9554 IO expander\nio_tca9554_configure"]
    end
```
