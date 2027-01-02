---
title: "factory_snapshot"
---

# factory_snapshot

## Einführung

Das Modul `factory_snapshot` stellt ein **Debug-Werkzeug für Entwickler** bereit, das in die Factory-Recovery-App eingebettet ist. Wenn das Compile-Zeit-Flag `ENABLE_SNAPSHOT` gesetzt ist, erfasst das Drücken der **BOOT-Taste (GPIO0)** zu einem beliebigen Zeitpunkt während der Recovery-Sitzung einen Screenshot in voller Auflösung des aktuellen Bildschirms und speichert ihn als rohe RGB565-Datei auf der SD-Karte.

Der Mechanismus bleibt für den Rest der Factory-App transparent: Er hängt an die vorhandene GFX-Schicht, anstatt den Frame-Buffer direkt zu lesen. Wird eine Aufnahme ausgelöst, führt das Modul ein **komplettes Neuzeichnen des Bildschirms** durch — alle `gfx_*`-Zeichenaufrufe zeichnen gleichzeitig den Bildschirm und schreiben die Pixel in die offene Snapshot-Datei. So wird ein pixelgenaues, lückenloses Bild garantiert, ohne dass ein zweiter Frame-Buffer oder eine DMA-Readback-Fähigkeit erforderlich ist.

Das Modul ist ausschließlich ein Factory-/Entwicklerwerkzeug. Es existiert nicht in der Haupt-Firmware und wird aus den Produktions-Factory-Binaries heraus kompiliert, indem `ENABLE_SNAPSHOT` nicht definiert wird.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph factory_app["Factory-App (main.c - pro Board)"]
        A[app_main] --> B[Hauptschleife]
        B -->|"#ifdef ENABLE_SNAPSHOT"| SC[snapshot_check]
        B --> ACT[execute_selected_action]
        ACT -->|während des Flashens| SC2[snapshot_check\nnach jedem % aufgerufen]
    end

    subgraph snapshot_module["factory_snapshot-Modul"]
        SC --> SC_POLL{GPIO0 niedrig?}
        SC_POLL -->|Nein| SC_RET[sofort zurückkehren]
        SC_POLL -->|Ja - Entprellung 50 ms| ST[snapshot_take]
        ST --> SN[snap_find_next_number\n1st call only]
        SN -->|snap000..999.raw prüfen| SD1[(SD-Karte)]
        ST --> GB[gfx_snapshot_begin\nopen file + write header]
        GB --> RD{s_snap_in_flash?}
        RD -->|Nein| DM[draw_menu]
        RD -->|Ja| DF[draw_flashing_screen\n+ draw_progress]
        DM & DF --> GE[gfx_snapshot_end\nclose file]
        GE --> INC[s_snapshot_count++]
        ST -->|auf Freigabe warten| SC_RET
    end

    subgraph gfx_layer["factory_graphics - gfx.c"]
        GB --> GFX_FILE[(snap_file\nFILE*)]
        GE --> GFX_FILE
        DRAW_PRIM[gfx_hline / gfx_fill_rect\ngfx_draw_string ...] --> SNAP_WRITE[snap_write\nseek + RGB565 schreiben\npro Spanne]
        SNAP_WRITE --> GFX_FILE
    end

    DM & DF --> DRAW_PRIM
    GFX_FILE --> SD1
```

Das Modul liegt vollständig im Haupt-Task der Factory-App (kein separater FreeRTOS-Task). `snapshot_check` ist ein **nicht blockierendes Polling** in der Hauptschleife: wenn GPIO0 nicht aktiv ist, kehrt es nach wenigen Anweisungen zurück. Nur ein tatsächlicher Tastendruck durchläuft den vollständigen Erfassungspfad.

---

## Platzierung des Moduls im Factory-App-Baum

Das Modul `factory_snapshot` ist ein Blattmodul von `factory_core` (ESP32-Boards) und `factory_app_core` (ESP32-S3-Boards). Beide Gruppen sind untergeordnet dem Modul [Factory-App & Bootloader](factory_app_entry.md) auf oberster Ebene.

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA[factory_app\nESP32 boards]
    FAB --> FAC[factory_app_core\nESP32-S3 boards]

    FA --> FC[factory_core]
    FC --> FS["factory_snapshot - dieses Modul"]
    FC --> FMS[factory_menu_system]
    FC --> FUA[factory_update_actions]
    FC --> FVF[factory_visual_feedback]
    FC --> FID[factory_input_dispatch]

    FAC --> FS2["factory_app_core_factory_snapshot - dieses Modul"]
    FAC --> FUA2[factory_app_core_factory_update_actions]
    FAC --> FVF2[factory_app_core_factory_visual_feedback]

    FA --> FSD[factory_sdcard]
    FA --> FL[factory_logging]
```

> Das Modul ist in beiden Bäumen logisch identisch; der einzige Unterschied ist, in der `main.c` welches Boards die Implementierung enthält.

---

## Kernkomponenten

Alle drei Funktionen sind `static` in der boardspezifischen `main.c` definiert und werden **nur kompiliert, wenn `ENABLE_SNAPSHOT` definiert ist**.

### Statische Zustandsvariablen

| Variable | Typ | Startwert | Zweck |
|---|---|---|---|
| `s_snapshot_count` | `int` | `0` | Laufender Datei-Zähler; `0` löst die verzögerte Initialisierung über `snap_find_next_number` aus |
| `s_snap_in_flash` | `bool` | `false` | Wird von Flash-Aktionen auf `true` gesetzt, solange ein Firmware-Schreibvorgang läuft |
| `s_flash_last_percent` | `int` | `0` | Letzter Fortschrittsprozentsatz, der an `draw_progress()` übergeben wird |

---

### `snap_find_next_number()`

```c
static int snap_find_next_number(void)
```

Durchsucht `snap000.raw` bis `snap999.raw` auf der SD-Karte und gibt die erste Nummer zurück, deren Datei **nicht** existiert. Wird genau **einmal** aufgerufen, beim ersten Aufruf von `snapshot_take()` innerhalb einer Sitzung (`s_snapshot_count == 0`), damit wiederholte Snapshots innerhalb derselben Recovery-Sitzung fortlaufend nummeriert werden, ohne die Karte bei jedem Druck erneut zu durchsuchen.

| Verhalten | Detail |
|---|---|
| Maximale Anzahl an Dateien | 999 (`snap000.raw` … `snap998.raw`; stoppt bei 999) |
| SD-Status | SD muss bereits vom Aufrufer eingebunden sein |
| Aufwand | Sequentielles `fopen/fclose` pro Slot, bis eine Lücke gefunden wird |

---

### `snapshot_take()`

```c
static void snapshot_take(void)
```

Steuert eine einzelne Vollbild-Aufnahme. Die Reihenfolge ist:

1. SD-Karte einhängen (`sdcard_mount`). Bei Fehler still abbrechen.
2. Beim ersten Aufruf die startende Dateinummer über `snap_find_next_number()` ermitteln.
3. Den Pfad `"/sdcard/snap%03d.raw"` aufbauen und `gfx_snapshot_begin(path)` aufrufen.
   - Die GFX-Schicht öffnet die Datei, schreibt einen 8 Byte großen Header (`width` + `height` als little-endian `uint32_t`) und füllt den Rest der Datei mit Nullen vor.
4. **Kontextabhängiges Neuzeichnen** mithilfe des Flags `s_snap_in_flash`:
   - `false` → `draw_menu()` aufrufen (und eine aktive Statusmeldung erneut anzeigen).
   - `true`  → `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` aufrufen.

   Beim Neuzeichnen ruft jedes `gfx_*`-Primitive in der GFX-Schicht zusätzlich `snap_write()` auf, das per Byte-Seek an den richtigen Pixelversatz springt und die RGB565-Daten schreibt.
5. `gfx_snapshot_end()` aufrufen, um die Datei zu schließen.
6. `s_snapshot_count` erhöhen.

---

### `snapshot_check()`

```c
static void snapshot_check(void)
```

Leichte, nicht blockierende GPIO-Abfrage. Aufruf durch:
- Die **Hauptschleife** einmal pro Iteration.
- Innerhalb von `action_sd_update()` und `action_sd_update_res()` nach jedem 1 %-Fortschrittsupdate.

```mermaid
flowchart TD
    A[snapshot_check] --> B{gpio_get_level\nGPIO_NUM_0 == 0?}
    B -- Nein --> Z[return]
    B -- Ja --> C[vTaskDelay 50 ms\nEntprellung]
    C --> D{noch niedrig?}
    D -- Nein --> Z
    D -- Ja --> E[snapshot_take]
    E --> F{Warten: gpio_level != 0}
    F -- Abfrage 20 ms --> F
    F --> G[vTaskDelay 50 ms\nEntprellung beim Loslassen]
    G --> Z
```

Die Doppelprüfung nach der ersten Verzögerung von 50 ms verhindert fehlerhafte Erfassungen durch elektrisches Rauschen. Das Warten auf das Loslassen stellt sicher, dass ein einzelner physischer Druck nicht mehrere Erfassungen auslöst.

---

## GFX-Integration — Dual-Write-Rendering

Das Snapshot-System liest den Frame-Buffer **nicht** zurück. Stattdessen nutzt es den Schreibpfad pro Span der originalen GFX-Schicht (`snap_write`), um jedes Pixel abzufangen, während es an das Display gesendet wird. Eine vollständige Dokumentation der GFX-Schicht finden Sie in [factory_graphics](factory_graphics.md).

```mermaid
sequenceDiagram
    participant MT as snapshot_take()
    participant GFX as gfx.c
    participant LCD as LCD-Treiber
    participant SD as SD-Karte

    MT->>GFX: gfx_snapshot_begin("/sdcard/snap002.raw")
    GFX->>SD: fopen, Header 8B schreiben, Datenbereich mit Nullen auffüllen
    Note over GFX: s_snap_file != NULL

    MT->>GFX: draw_menu() oder draw_flashing_screen + draw_progress

    loop Jeder Aufruf von gfx_hline / gfx_fill_rect / gfx_draw_string
        GFX->>LCD: SPI / RGB schreibt Pixel in das Display
        GFX->>GFX: snap_write(x0, y0, x1, y1, data)
        GFX->>SD: fseek auf Pixel-Offset, fwrite RGB565
    end

    MT->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    Note over GFX: s_snap_file = NULL
```

### Details zu `snap_write()`

`snap_write` wird mit einem rechteckigen Bereich `(x0, y0, x1, y1)` und einem Zeiger auf byte-getauschte RGB565-Daten aufgerufen (derselbe Puffer, der an den SPI-Controller gesendet wird). Dabei:

1. wird über jede Zeile des Bereichs iteriert,
2. zu `SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2` gesprungen — ein Schreibvorgang per Direktzugriff,
3. wird jedes Pixel vor dem Schreiben wieder umgetauscht (`native = (sw >> 8) | (sw << 8)`), wodurch in der Datei **little-endian natives RGB565** entsteht.

Das Vorgehen mit dem Direktzugriff per Seek bedeutet, dass teilweises Zeichnen oder Zeichnen in unpassender Reihenfolge (z. B. überzeichneter Text, der nach dem Hintergrund gezeichnet wird) in der Datei ein korrektes zusammengesetztes Bild ergibt, das genau dem entspricht, was zum Zeitpunkt der Aufnahme auf dem Bildschirm zu sehen ist.

---

## Rohdateiformat

```
Offset   Size     Type          Description
-------  -------  ------------  -------------------------------------------
0x0000       4    uint32_t LE   Screen width  in pixels  (e.g. 320)
0x0004       4    uint32_t LE   Screen height in pixels  (e.g. 480)
0x0008   W*H*2    uint16_t[]    RGB565 pixels, row-major, left-to-right,
                                top-to-bottom, native little-endian
```

Gesamtgröße der Datei = `8 + width × height × 2` Bytes.

Die Dateien sind im SD-Wurzelverzeichnis (`/sdcard/`) benannt: `snap000.raw`, `snap001.raw`, … `snap999.raw`.

### Beispiel — 320 × 240 Display

| Feld | Bytes | Wert (hex) |
|---|---|---|
| width  | 4 | `40 01 00 00` (320 LE) |
| height | 4 | `F0 00 00 00` (240 LE) |
| pixel[0,0] | 2 | RGB565, z. B. `00 F8` = reines Rot |
| … | … | … |
| pixel[319,239] | 2 | letztes Pixel |
| **Gesamt** | **153 608 B** | `8 + 320×240×2` |

---

## Snapshots in PNG konvertieren

Das `Factory/tools/raw2png/snap2png.py` jedes Boards konvertiert eine oder mehrere `.raw`-Dateien nach PNG:

```bash
# Convert one file (output: snap000.png in same directory)
python snap2png.py snap000.raw

# Convert multiple files at once
python snap2png.py snap000.raw snap001.raw

# Specify a custom output path
python snap2png.py snap000.raw -o my_capture.png
```

Das Skript liest den 8 Byte langen Header, dekodiert pro Pixel RGB565 → RGB888 und speichert das Ergebnis mit Pillow:

```python
pixel = struct.unpack_from('<H', pixel_data, offset)[0]
r = ((pixel >> 11) & 0x1F) << 3
g = ((pixel >>  5) & 0x3F) << 2
b = ( pixel        & 0x1F) << 3
```

---

## Konfiguration zur Build-Zeit

Das gesamte Modul — einschließlich der GPIO-Konfiguration — ist in `#ifdef ENABLE_SNAPSHOT` eingebettet. Wenn das Flag **nicht** gesetzt ist, bleibt die Factory-Binärdatei unverändert: Es wird kein GPIO konfiguriert, kein SD-Zugriff erfolgt und die Hauptschleife läuft ohne die Snapshot-Abfrage.

```cmake
# Enable in the board's Factory/CMakeLists.txt:
target_compile_definitions(${COMPONENT_TARGET} PRIVATE ENABLE_SNAPSHOT)
```

**GPIO0-Konfiguration** (wird nur angewendet, wenn `ENABLE_SNAPSHOT` aktiv ist, innerhalb von `app_main`):

```c
gpio_config_t snap_btn_cfg = {
    .pin_bit_mask  = (1ULL << GPIO_NUM_0),
    .mode          = GPIO_MODE_INPUT,
    .pull_up_en    = GPIO_PULLUP_ENABLE,
    .pull_down_en  = GPIO_PULLDOWN_DISABLE,
    .intr_type     = GPIO_INTR_DISABLE,
};
gpio_config(&snap_btn_cfg);
```

GPIO0 ist die Standard-BOOT-Taste des ESP32 / ESP32-S3 und auf allen unterstützten Boards verfügbar. Die Taste ist active-low: gedrückt = Pegel 0.

---

## Datenfluss — vollständige Snapshot-Sitzung

```mermaid
sequenceDiagram
    participant User as Entwickler
    participant GPIO as GPIO0
    participant ML as main-loop
    participant SC as snapshot_check
    participant ST as snapshot_take
    participant SN as snap_find_next_number
    participant GFX as gfx-Ebene
    participant SD as SD-Karte

    loop jeder main-loop-Durchlauf
        ML->>SC: snapshot_check()
        SC->>GPIO: gpio_get_level(GPIO_NUM_0)
        GPIO-->>SC: 1 nicht gedrückt
        SC-->>ML: return
    end

    User->>GPIO: BOOT-Taste drücken

    ML->>SC: snapshot_check()
    SC->>GPIO: gpio_get_level gibt 0 zurück
    SC->>SC: vTaskDelay 50 ms Entprellung
    SC->>GPIO: gpio_get_level weiterhin 0, bestätigt
    SC->>ST: snapshot_take()

    alt Erste Aufnahme in dieser Sitzung
        ST->>SD: sdcard_mount()
        ST->>SN: snap_find_next_number()
        SN->>SD: snap000.raw bis snapN.raw prüfen
        SD-->>SN: erste Lücke bei Index N
        SN-->>ST: N e.g. 3
    end

    ST->>GFX: gfx_snapshot_begin /sdcard/snap003.raw
    GFX->>SD: Datei öffnen, 8-Byte-Header schreiben, Inhalt mit Nullen auffüllen

    ST->>GFX: draw_menu() oder draw_flashing_screen + draw_progress
    Note over GFX,SD: Jedes Primitive ruft snap_write für SD auf

    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    ST->>ST: s_snapshot_count++ jetzt 4

    SC->>GPIO: alle 20 ms abfragen, bis losgelassen wird
    SC->>SC: vTaskDelay 50 ms Entprellzeit beim Loslassen
    SC-->>ML: return
```

---

## Zusammenspiel mit Flash-Vorgängen

Während `action_sd_update()` und `action_sd_update_res()` wird `snapshot_check()` nach jedem Fortschrittsupdate von 1 % aufgerufen. Damit der Snapshot den korrekten Zustand auf dem Bildschirm erfasst (den Fortschrittsbalken anstelle des Menüs), koordinieren zwei statische Flags den Render-Kontext:

```mermaid
stateDiagram-v2
    [*] --> MenuContext : Boot / Menü angezeigt
    MenuContext --> FlashContext : action_sd_update beginnt\ns_snap_in_flash = true
    FlashContext --> MenuContext : Flashen abgeschlossen / fehlgeschlagen\ns_snap_in_flash = false
    MenuContext --> Capturing : GPIO0 gedrückt
    FlashContext --> Capturing : GPIO0 gedrückt
    Capturing --> MenuContext : Erfassung abgeschlossen (war Menü)
    Capturing --> FlashContext : Erfassung abgeschlossen (war Flashen)

    state Capturing {
        [*] --> Redraw
        Redraw : draw_menu()\nor draw_flashing_screen()\n+ draw_progress(last_percent)
    }
```

`s_flash_last_percent` wird jedes Mal aktualisiert, wenn `draw_progress()` während eines Flash-Vorgangs aufgerufen wird, sodass ein Snapshot mitten im Flash-Vorgang den zu diesem Zeitpunkt korrekten Fortschrittsprozentsatz anzeigt.

---

## Unterstützungsmatrix der Boards

| Board | Snapshot unterstützt | Display-Treiber | Physische BOOT-Taste |
|---|:---:|---|:---:|
| `esp32_3248s035c` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32_3248s035r` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_4827s043c` | ✓ | ILI9485 RGB | ✓ GPIO0 |
| `esp32s3_8048_touch_lcd_7` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s043c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s050c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s070c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_bzm_tft35_gt911` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_hmi43v3` | ✓ | RM68120 i80 | ✓ GPIO0 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ST7796 i80 | ✓ GPIO0 |
| `pibot_pendant_v1_0` | ✓ | ILI9341 SPI | ✓ GPIO0 |
| `esp32_2432s028r` | ✗ (kein ENABLE_SNAPSHOT) | ILI9341 SPI | ✓ GPIO0 |
| `ESP32_S3_WROOM_CAM` | ✗ | — | — |
| `fysetc_wifi_pro` | ✗ | — | — |

> Alle Boards mit Snapshot-Unterstützung stellen GPIO0 als ESP-Standard-BOOT-Taste mit einem Pull-up-Widerstand auf dem Board bereit.

---

## Snapshot-Zustand des BSP (`esp3d_snapshot.h`)

Das BSP `pibot_pendant_v1_0` definiert zusätzlich `snapshot_state_t` in
`boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`. Diese Struct gehört zur **Haupt-Firmware** (nicht zur Factory-App) und wird von der LVGL-Anzeigepipeline auf diesem Board verwendet:

```c
typedef struct {
    FILE*               file;
    volatile bool       error;
    uint32_t            expected_pixels;
    volatile uint32_t   captured_pixels;   // updated atomically
    SemaphoreHandle_t   mutex;
    volatile bool       initialized;
    volatile bool       ongoing;
} snapshot_state_t;
```

Diese Struct wird vom Factory-Snapshot-Modul **nicht verwendet**. Das Factory-Modul verwendet den einfacheren, single-threaded Ansatz in `gfx.c` (`s_snap_file`).

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|---|---|
| [factory_graphics](factory_graphics.md) | `gfx_snapshot_begin`, `gfx_snapshot_end`, `snap_write` — die Dual-Write-GFX-Schicht |
| [factory_sdcard](factory_sdcard.md) | `sdcard_mount` — SD-Zugriff für das Erstellen von Dateien |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen`, `draw_progress` — werden während der Flash-Aufnahmen neu gezeichnet |
| [factory_menu_system](factory_menu_system.md) | `draw_menu` — wird während der Menü-Aufnahmen neu gezeichnet |
| [factory_logging](factory_logging.md) | `FACTORY_LOGD` — Diagnoseausgabe |
| ESP-IDF `driver/gpio` | `gpio_config`, `gpio_get_level` — Eingang der BOOT-Taste |
| ESP-IDF `freertos/task` | `vTaskDelay` — Zeitabstand für das Entprellen |

---

## Wichtige Einschränkungen

- **Nur ein Task.** `snapshot_check` wird immer aus dem Haupt-Task der Factory-App aufgerufen. Es gibt keinen ISR, keinen DMA-Callback und keine FreeRTOS-Synchronisierung.
- **Freigabe der SD-Karte.** Die SD-Karte wird sowohl von den Flash-Update-Aktionen als auch vom Snapshot-Modul verwendet. Beide rufen `sdcard_mount()` unabhängig voneinander auf; die Factory-App hält die SD-Karte zwischen den Operationen nie geöffnet.
- **Keine LVGL-Abhängigkeit.** Die Factory-App verwendet kein LVGL. Die GFX-Schicht ist eine zweckgebundene, framebuffer-freie Zeichenbibliothek, die direkt über den SPI-/i80-/RGB-Treiber des Boards auf das LCD schreibt.
- **Speichernutzung auf dem Stack.** `snapshot_take` verwendet einen 40 Byte großen Pfad-Puffer auf dem Stack und keine dynamische Speicherallokierung. `snap_find_next_number` verwendet einen 40 Byte großen Dateinamen-Puffer. Beides liegt bei weitem innerhalb des 4-KB-Task-Stacks der Factory-App.
- **Maximal 1000 Snapshots** pro SD-Karte (`snap000.raw` … `snap999.raw`). Wenn `snap_find_next_number` 999 erreicht, stoppt das Scannen und gibt 999 zurück, wodurch `snap999.raw` bei weiteren Aufnahmen überschrieben wird.


## Entwurfsdokumente (Repository)

- [Snapshot-System](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)
