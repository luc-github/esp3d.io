---
title: "BSP-Board-Initialisierung — Display-Flush-Pipeline"
---

# BSP-Board-Initialisierung — Display-Flush-Pipeline

## Einführung

Das Sub-Modul `bsp_board_initialization_display` implementiert die **Display-Flush-Pipeline von LVGL zur Hardware** für jedes unterstützte Board. Es ist die schmale Schnittstelle zwischen der Render-Engine von LVGL und dem darunterliegenden Panel-Controller-Treiber und ist verantwortlich für:

- Übertragen abgeschlossener LVGL-Zeichenpuffer auf das physische Display-Panel
- Melden an LVGL, wenn die Hardware-Übertragung abgeschlossen ist (damit LVGL den Puffer wieder verwenden kann)
- Erfassen von Roh-Pixeldaten für die optionale Screenshot-/Snapshot-Funktion
- Behandeln der busspezifischen Synchronisierung (VSYNC-Semaphore für RGB, ISR-Callbacks für SPI/I80)
- Vorübergehendes Verringern des RGB-Pixeltakts während des Zugriffs auf die SD-Karte oder das Flash-Dateisystem (`bsp_accessFs` / `bsp_releaseFs`)

Dieses Modul übernimmt **nicht** die LVGL-Initialisierung, die Pufferzuweisung oder die Touch-Eingabe — diese gehören zu den Geschwistermodulen [bsp_board_initialization_lvgl](bsp_board_initialization_lvgl.md) und [bsp_board_initialization_touch](bsp_board_initialization_touch.md).

---

## Position in der BSP-Hierarchie

```mermaid
graph TD
    HAL["Hardware-Abstraktionsschicht (BSP)"]
    BI["bsp_board_initialization"]
    BID["bsp_board_initialization_display\n(current module)"]
    BIL["bsp_board_initialization_lvgl"]
    BIT["bsp_board_initialization_touch"]
    BII["bsp_board_initialization_inputs"]
    DSP_SPI["bsp_display_drivers_spi"]
    DSP_I80["bsp_display_drivers_i80"]
    DSP_RGB["bsp_display_drivers_rgb"]

    HAL --> BI
    BI --> BID
    BI --> BIL
    BI --> BIT
    BI --> BII
    BID --> DSP_SPI
    BID --> DSP_I80
    BID --> DSP_RGB
```

Siehe [bsp_board_initialization.md](bsp_board_initialization.md) für die vollständige Board-Initialisierungssequenz, die in dieses Modul aufruft.

---

## Unterstützte Boards und Display-Schnittstellen

Jedes Board in diesem Bereich verwendet einen anderen physischen Bus, um seinen Panel-Controller anzusteuern. Der Bus-Typ bestimmt, welcher Mechanismus zur Meldung von "Flush bereit" verwendet wird.

| Board | Panel-Controller | Bustyp | Flush-Ready-Signal |
|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB Parallel | `disp_on_vsync_event` (VSYNC-ISR-Semaphore) |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 (I80) | `i80_flush_ready_cb` (Treiber-Callback) |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 (I80) | `i80_flush_ready_cb` (Treiber-Callback) |
| `pibot_pendant_v1_0` | ILI9341 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |

Hardwarenahe Treiberdetails (Panel-Initialisierungskommandos, SPI-Takt, RGB-Timing) finden Sie unter:
- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)

---

## Architektur: Drei Flush-Pipeline-Varianten

Alle fünf Boards nutzen eine einzige logische Flush-Pipeline — sie unterscheiden sich nur darin, wie die Hardware "Übertragung abgeschlossen" an LVGL zurückmeldet.

```mermaid
graph LR
    subgraph LVGL["LVGL (Core 1)"]
        RENDER["Render-Engine\nlv_refr_task"]
        FLUSH_CB["lvgl_flush_cb()"]
    end

    subgraph SPI_PATH["SPI-Pfad\n(ILI9341 / ST7796 SPI)"]
        SPI_DRV["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\nISR von on_color_trans_done"]
    end

    subgraph I80_PATH["i80-Pfad\n(RM68120 / ST7796 i80)"]
        I80_DRV["esp_lcd_panel_draw_bitmap()"]
        I80_DONE["i80_flush_ready_cb()\nFlush-Callback des Treibers"]
    end

    subgraph RGB_PATH["RGB-Pfad\n(EK9716)"]
        RGB_SEM["sem_gui_ready /\nsem_vsync_end"]
        RGB_DRV["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\nVSYNC-ISR"]
    end

    RENDER -->|"draw buffer ready"| FLUSH_CB
    FLUSH_CB -->|"SPI board"| SPI_DRV --> SPI_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"I80-Board"| I80_DRV --> I80_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"RGB-Board"| RGB_SEM -->|"auf VSYNC warten"| RGB_DRV --> RGB_VSYNC -->|"lv_display_flush_ready()"| RENDER
```

---

## Referenz der Kernfunktionen

### `lvgl_flush_cb` — auf allen Boards vorhanden

**Signatur** (alle Boards):
```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

Dies ist die einzige Funktion, die über `lv_display_set_flush_cb()` bei LVGL registriert wird. LVGL ruft sie aus seinem Render-Task auf, sobald ein teilweiser Zeichenpuffer an das Display gesendet werden kann.

**Aufgaben in der Reihenfolge**:

1. **Snapshot-Aufnahme** (abhängig von `ESP3D_SNAPSHOT_FEATURE`): Wenn eine Screenshot-Aufnahme läuft, werden die Pixeldaten aus dem aktuellen Flush-Bereich vor dem Senden an das Panel in Blöcken von 120 Bytes in eine Datei geschrieben.
2. **Byte-Swap der Farben** (`DISPLAY_SWAP_COLOR_FLAG`): Tauscht optional die Byte-Reihenfolge von RGB565 direkt im Speicher mit `lv_draw_sw_rgb565_swap()`, wenn der Panel-Controller eine andere Endianness erwartet als das interne Format von LVGL.
3. **Synchronisierung des Bustyps** (nur RGB): Setzt `sem_gui_ready` und wartet auf `sem_vsync_end`, um die Bitmap-Übertragung am VSYNC-Impuls des Displays auszurichten (siehe [Abschnitt zu RGB](#disp_on_vsync_event--nur-rgb-board)).
4. **DMA-Übertragung**: Ruft `esp_lcd_panel_draw_bitmap()` auf, um den Pixel-Puffer über den physischen Bus an den Panel-Controller zu senden.
5. **Signalisierung von Flush-ready**: Bei SPI- und I80-Boards wird der Aufruf von `lv_display_flush_ready()` hier **nicht** ausgeführt — er wird an einen ISR-Callback (`notify_lvgl_flush_ready` oder `i80_flush_ready_cb`) übergeben, der ausgelöst wird, wenn die DMA-Übertragung abgeschlossen ist. Beim RGB-Board wird `lv_display_flush_ready()` direkt am Ende von `lvgl_flush_cb` aufgerufen (nach der durch VSYNC gesteuerten Übertragung).

> ⚠️ **LVGL-Thread-Regel**: `lvgl_flush_cb` läuft auf Core 1 innerhalb des LVGL-Tasks. Der Schreibpfad für Snapshots verwendet ein FreeRTOS-Mutex (`g_snapshot.mutex`) mit einem nicht blockierenden `xSemaphoreTake(..., 0)`, um ein Blockieren des LVGL-Tasks zu vermeiden, wenn das Snapshot-System nicht verfügbar ist.

---

### `notify_lvgl_flush_ready` — nur SPI-Boards

**Boards**: `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

**Signatur**:
```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

Als `on_color_trans_done`-Callback auf dem `esp_lcd_panel_io`-Handle registriert. Der ESP-IDF-SPI-LCD-Treiber löst dies aus seinem ISR aus, wenn die DMA-Übertragung einer Bitmap abgeschlossen ist. `user_ctx` enthält den `lv_display_t *`-Zeiger, der während `init_lvgl()` gesetzt wurde.

```c
lv_display_flush_ready((lv_display_t *)user_ctx);
return false;  // no high-priority task woken
```

Dieser Aufruf entblockt den Render-Scheduler von LVGL, damit er den nächsten Frame oder den partiellen Flush sofort starten kann.

---

### `i80_flush_ready_cb` — nur für I80-Boards

**Boards**: `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`

**Signatur**:
```c
static void i80_flush_ready_cb(void);
```

Wird beim Konfigurieren als Funktionszeiger an den board-spezifischen I80-Anzeigetreiber übergeben (z. B. `disp_rm68120_configure(&cfg, i80_flush_ready_cb)`). Der I80-Treiber ruft ihn aus seinem ISR für den Abschluss der Übertragung auf. Da der I80-Treiberverkapselung den Callback-Typ abstrahiert, nimmt diese Funktion keine Parameter entgegen und verwendet den modulstatischen `lvgl_display`-Zeiger direkt:

```c
lv_display_flush_ready(lvgl_display);
```

Dies unterscheidet sich vom SPI-Pfad, bei dem der Display-Zeiger über `user_ctx` übergeben wird. Beide Mechanismen erreichen denselben Effekt: Die LVGL-Render-Task wird nach Abschluss des DMA wieder freigegeben.

---

### `disp_on_vsync_event` — nur RGB-Board

**Board**: `esp32s3_8048s070c`

**Signatur**:
```c
static bool disp_on_vsync_event(esp_lcd_panel_handle_t panel,
                                const esp_lcd_rgb_panel_event_data_t *event_data,
                                void *user_data);
```

Registriert als `.on_vsync`-Event-Callback am RGB-Panel über `esp_lcd_rgb_panel_register_event_callbacks()`. Anders als SPI-/I80-Panels streamen RGB-Panels die Pixeldaten kontinuierlich aus einem einzigen Frame-Buffer. Das bedeutet, dass ein Aufruf von `esp_lcd_panel_draw_bitmap()` in den aktiven Scanout-Buffer schreibt; ohne Synchronisierung kann die DMA-Scanout-Engine einen teilweise aktualisierten Buffer lesen, was zu sichtbarem Tearing führt.

Der VSYNC-Callback implementiert einen Handshake mit zwei Semaphoren:

| Schritt | LVGL-Task | VSYNC-ISR |
|---|---|---|
| 1 | Rendern abgeschlossen, `lvgl_flush_cb` aufgerufen | — |
| 2 | `xSemaphoreGive(sem_gui_ready)` | — |
| 3 | `xSemaphoreTake(sem_vsync_end, MAX_DELAY)` — **blockiert** | — |
| 4 | — | `xSemaphoreTakeFromISR(sem_gui_ready)` — nicht blockierend |
| 5 | — | `xSemaphoreGiveFromISR(sem_vsync_end)` — hebt die Blockierung von LVGL auf |
| 6 | `esp_lcd_panel_draw_bitmap()` — sicher: der Scanout hat gerade einen neuen Frame begonnen | — |
| 7 | `lv_display_flush_ready()` | — |

Der Rückgabewert `BaseType_t high_task_awoken` ermöglicht es FreeRTOS, aus dem ISR-Kontext sofort einen Kontextwechsel zurück zur LVGL-Task durchzuführen, wenn das Freigeben von `sem_vsync_end` eine Task mit höherer Priorität aufgeweckt hat.

---

### `bsp_accessFs` / `bsp_releaseFs` — nur RGB-Board

**Board**: `esp32s3_8048s070c`
**Bedingung**: `ESP3D_PATCH_FS_ACCESS_RELEASE`

```c
esp_err_t bsp_accessFs(void);
esp_err_t bsp_releaseFs(void);
```

Auf dem RGB-Board teilen sich der Pixel-Takt (`DISPLAY_PCLK_FREQ_HZ`) und der SD/Flash-SPI-Takt das GPIO-Routing bzw. die Busbandbreite. Bei voller Pixel-Taktfrequenz führt gleichzeitiger SPI-Zugriff auf das Dateisystem zu Datenbeschädigung oder DMA-Stillständen. Diese beiden Funktionen werden von `ESP3DFlash::accessFS()` und `ESP3DSd::accessFS()` (deklariert in `board_init.h`) aufgerufen, um den Pixel-Takt vor einem Dateisystemvorgang zu drosseln und ihn danach wiederherzustellen.

```c
esp_err_t bsp_accessFs(void) {
    // Reduce pixel clock to DISPLAY_PATCH_FS_FREQ_HZ
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PATCH_FS_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));  // let clock settle
    return ESP_OK;
}

esp_err_t bsp_releaseFs(void) {
    // Restore normal pixel clock
    esp_lcd_rgb_panel_set_pclk(disp_panel, DISPLAY_PCLK_FREQ_HZ);
    vTaskDelay(pdMS_TO_TICKS(DISPLAY_PATCH_FS_DELAY_MS));
    return ESP_OK;
}
```

Beide Funktionen schützen gegen einen `NULL`-Handle von `disp_panel` (sie geben stillschweigend `ESP_OK` zurück, wenn das Panel nie initialisiert wurde). Das `vTaskDelay` nach der Taktänderung lässt die Display-PLL stabilisieren, bevor der Dateisystemzugriff beginnt oder das Rendern wieder aufgenommen wird.

---

## Datenflussdiagramme

### SPI Pipeline (`pibot_pendant_v1_0`, `esp32s3_bzm_tft35_gt911`)

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Render-Task (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Snapshot-Writer (optional)
    participant SPI as esp_lcd SPI-Treiber (DMA)
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FCB: Aufruf mit Zeichenpuffer + Bereich
    FCB->>SNAP: Pixel in Datei schreiben (falls eine Aufnahme erfolgt)
    FCB->>FCB: rgb565_swap (falls DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SPI: esp_lcd_panel_draw_bitmap()
    Note over SPI: DMA-Übertragung läuft
    SPI-->>ISR: on_color_trans_done-Callback
    ISR->>LVGL: lv_display_flush_ready()
    Note over LVGL: nächster Frame / teilweiser Flush geplant
```

### Intel-8080-Pipeline (`esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`)

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Render-Task (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Snapshot-Writer (optional)
    participant I80 as esp_lcd-I80-Treiber (DMA)
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FCB: Aufruf mit Zeichenpuffer + Bereich
    FCB->>SNAP: Pixel in Datei schreiben (bei Aufzeichnung)
    FCB->>FCB: rgb565_swap (wenn DISPLAY_SWAP_COLOR_FLAG)
    FCB->>I80: esp_lcd_panel_draw_bitmap()
    Note over I80: I80 parallele DMA-Übertragung
    I80-->>ISR: Callback für abgeschlossene Übertragung
    ISR->>LVGL: lv_display_flush_ready()
```

### RGB-Parallel-Pipeline (`esp32s3_8048s070c`)

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Render-Task (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Snapshot-Writer (optional)
    participant SEM as Semaphore-Paar
    participant RGB as DMA-Scanout des RGB-Panels
    participant VSYNC as disp_on_vsync_event() [ISR]

    LVGL->>FCB: Aufruf mit Zeichenpuffer + Bereich
    FCB->>SNAP: Pixel in Datei schreiben (falls eine Aufnahme erfolgt)
    FCB->>FCB: rgb565_swap (falls DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SEM: xSemaphoreGive(sem_gui_ready)
    FCB->>SEM: xSemaphoreTake(sem_vsync_end, MAX_DELAY)
    Note over FCB,SEM: BLOCKIERT - wartet auf VSYNC-Impuls
    RGB-->>VSYNC: VSYNC-ISR wird ausgelöst
    VSYNC->>SEM: TakeFromISR(sem_gui_ready)
    VSYNC->>SEM: GiveFromISR(sem_vsync_end)
    SEM-->>FCB: nicht mehr blockiert
    FCB->>RGB: esp_lcd_panel_draw_bitmap()
    FCB->>LVGL: lv_display_flush_ready()
```

> **Warum die VSYNC-Synchronisierung wichtig ist**: Die RGB-DMA-Engine liest den Frame-Puffer kontinuierlich aus. Ohne das Semaphor-Gate könnte LVGL neue Pixel in denselben Puffer schreiben, aus dem die DMA gerade liest, was zu horizontalem Tearing führt. Das Semaphoren-Paar stellt sicher, dass der Bitmap-Write unmittelbar nach einer VSYNC-Flanke erfolgt — am sichersten Punkt der Frame-Periode.

---

## Integration der Snapshot-Funktion

Wenn `ESP3D_SNAPSHOT_FEATURE` zur Build-Zeit aktiviert ist, enthält jede Implementierung von `lvgl_flush_cb` einen eingebetteten Pixel-Capture-Pfad. LVGL rendert im partiellen Modus (Bereich für Bereich), daher sammelt der Snapshot über mehrere Flush-Aufrufe hinweg Daten, bis `captured_pixels >= expected_pixels` erreicht ist.

```mermaid
flowchart TD
    START["lvgl_flush_cb() aufgerufen"]
    SNAP_CHECK{g_snapshot.ongoing?}
    MUTEX_TRY{"xSemaphoreTake\n(mutex, 0)"}
    WRITE["fwrite() in Blöcken zu 120 Bytes"]
    WRITE_ERR{Schreibfehler?}
    COMPLETE{"captured_pixels\n≥ expected_pixels?"}
    DONE_SNAP["g_snapshot.ongoing = false\ng_snapshot.error = true/false"]
    CONTINUE["Farbtausch + Busübertragung\n(normaler Flush-Pfad)"]

    START --> SNAP_CHECK
    SNAP_CHECK -->|Nein| CONTINUE
    SNAP_CHECK -->|Ja| MUTEX_TRY
    MUTEX_TRY -->|Fehlgeschlagen - überspringen| CONTINUE
    MUTEX_TRY -->|Erfasst| WRITE
    WRITE --> WRITE_ERR
    WRITE_ERR -->|Ja - Fehler setzen + abbrechen| DONE_SNAP
    WRITE_ERR -->|Nein| COMPLETE
    COMPLETE -->|Ja - Erfassung abgeschlossen| DONE_SNAP
    COMPLETE -->|Nein - weitere Bereiche ausstehend| CONTINUE
    DONE_SNAP --> CONTINUE
```

**Wichtige Einschränkungen**:
- Das Mutex wird **nicht blockierend** (`timeout = 0`) angeeignet, um sicherzustellen, dass der LVGL-Task nie wartend auf den Snapshot-Status blockiert wird.
- Datei-Schreibvorgänge verwenden feste Chunks mit 120 Bytes, um innerhalb der sicheren Stack- und Heap-Allokationsmuster des ESP32 zu bleiben (siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).
- Bei einem Fehler werden sowohl `g_snapshot.error` als auch `g_snapshot.ongoing` gesetzt, um die Aufnahme ohne Absturz zu beenden.
- Die Pixelgröße wird zur Laufzeit aus `sizeof(lv_color_t)` ermittelt (2 Bytes für RGB565, 4 Bytes für ARGB8888).

---

## Ablauf des RGB-FS-Access-Patches

Dieser Ablauf gilt nur für Boards mit RGB-Parallelschnittstelle (`esp32s3_8048s070c`), wenn `ESP3D_PATCH_FS_ACCESS_RELEASE` definiert ist.

```mermaid
sequenceDiagram
    participant FS as ESP3DFlash / ESP3DSd
    participant BSP as bsp_accessFs / bsp_releaseFs
    participant RGB as RGB-Panel-Treiber (EK9716)

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay - Stabilisierung des Takts
    BSP-->>FS: ESP_OK
    FS->>FS: SD-Karte / Flash lesen oder schreiben
    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay - Stabilisierung des Takts
    BSP-->>FS: ESP_OK
```

---

## Zusammenspiel der Komponenten

```mermaid
graph LR
    subgraph BSP["Board BSP - board_init.c"]
        LFC["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()"]
        NLFR["notify_lvgl_flush_ready()"]
        I80CB["i80_flush_ready_cb()"]
        AFS["bsp_accessFs()\nbsp_releaseFs()"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LDISP["lv_display_t"]
        LFR["lv_display_flush_ready()"]
    end

    subgraph DRIVERS["Panel-Treiber"]
        SPI_DRV["disp_ili9341_spi\ndisp_st7796_spi"]
        I80_DRV["disp_rm68120\ndisp_st7796_i80"]
        RGB_DRV["disp_ek9716"]
    end

    subgraph FS_LAYER["Dateisystem-Ebene"]
        ESP3DFLASH["ESP3DFlash\nESP3DSd"]
    end

    LDISP -->|flush-Callback| LFC
    LFC -->|SPI-Boards| SPI_DRV
    LFC -->|I80-Boards| I80_DRV
    LFC -->|RGB-Board nach dem VSYNC-Gate| RGB_DRV

    SPI_DRV -->|on_color_trans_done-ISR| NLFR --> LFR
    I80_DRV -->|Callback für abgeschlossenen Transfer| I80CB --> LFR
    RGB_DRV -->|VSYNC-ISR| VSYNC
    VSYNC -->|gibt sem_vsync_end frei| LFC
    LFC -->|nur RGB-Board| LFR

    ESP3DFLASH -->|vor der FS-Operation| AFS
    AFS -->|set_pclk drosseln / wiederherstellen| RGB_DRV
```

---

## Bedingte Kompilierung von Funktionen zur Build-Zeit

| Guard-Makro | Wirkung auf dieses Modul |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Die gesamte Flush-Pipeline wird nur kompiliert, wenn der Wert `1` ist. Bei `0` geben die Accessor-Funktionen `NULL` zurück. |
| `ESP3D_SNAPSHOT_FEATURE` | Der Block zur Pixel-Aufnahme innerhalb von `lvgl_flush_cb` wird nur bedingt kompiliert. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | `bsp_accessFs()` / `bsp_releaseFs()` werden nur kompiliert, wenn der Wert `1` ist (RGB-Boards). |
| `DISPLAY_SWAP_COLOR_FLAG` | Board-spezifische Konfigurationskonstante; `0` überspringt den Aufruf von `lv_draw_sw_rgb565_swap()` vollständig. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Steuert die Anzahl der Puffer in `init_lvgl()` (Geschwistermodul); der Flush-Pfad ist für einen einzelnen und für doppelte Puffer identisch. |

---

## Wichtige Design-Vorgaben

1. **Single-Thread-Regel von LVGL**: `lvgl_flush_cb` darf den LVGL-Task niemals für eine unbestimmte Zeit blockieren. Das Snapshot-Mutex verwendet `xSemaphoreTake(..., 0)` (nicht blockierend). Auf RGB-Boards ist `xSemaphoreTake(sem_vsync_end, portMAX_DELAY)` durch die Display-Aktualisierungsperiode begrenzt (typischerweise 60 Hz → ≤ 17 ms).

2. **ISR-Sicherheit**: `disp_on_vsync_event` und `notify_lvgl_flush_ready` laufen im ISR-Kontext. Sie verwenden ausschließlich `FromISR`-Primitiven von FreeRTOS. `disp_on_vsync_event` gibt `high_task_awoken` zurück, um einen sofortigen Kontextwechsel zum nicht mehr blockierten LVGL-Task zu ermöglichen.

3. **Flush-ready muss genau einmal pro Flush aufgerufen werden**: Der partielle Render-Modus von LVGL ruft `lvgl_flush_cb` mehrfach auf. Jeder Aufruf muss in genau einem `lv_display_flush_ready()` enden — nicht mehr, nicht weniger. Fehlt dieser Aufruf, entsteht ein Deadlock in LVGL; ein doppelter Aufruf beschädigt den Render-Zustand.

4. **Null-Prüfung für `disp_panel` in `bsp_accessFs`**: Beide Funktionen für den FS-Zugriff prüfen `if (!disp_panel) return ESP_OK`, um Aufrufe während des frühen Bootvorgangs, bevor das Panel initialisiert wurde, sicher zu behandeln.

5. **Keine dynamische Speicherallokierung im Flush-Pfad**: Die Zeichenpuffer werden einmalig in `init_lvgl()` alloziert (siehe [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)). Auf RGB-Boards wird `MALLOC_CAP_SPIRAM` verwendet (externer PSRAM erforderlich). Auf SPI-/I80-Boards wird `MALLOC_CAP_DMA` verwendet (interner, DMA-fähiger SRAM). Der Flush-Pfad selbst führt keine dynamischen Allokierungen durch.

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Übergeordnetes Modul: vollständige Board-Initialisierungssequenz und Einstiegspunkt `board_init()` |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Geschwistermodul: LVGL-Initialisierung, Zuweisung der Zeichenpuffer, Einrichtung des Tick-Timers |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Geschwistermodul: Initialisierung des Touch-Controllers und Registrierung von `touch_read_cb` bei demselben `lv_display_t` |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | SPI-Panel-Treiber (ILI9341, ST7796 SPI) — werden aus `board_init()` vor `init_lvgl()` aufgerufen |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Intel-8080-Panel-Treiber (RM68120, ST7796 i80) |
| [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) | RGB-Parallel-Panel-Treiber (EK9716) |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architektur-Referenz: Treiberarchitektur SPI vs. RGB, Orientierungs- und Rotationsmathematik, physische vs. logische Auflösung |
| [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Regeln zur Speicherallokierung, die für die Puffergröße und Chunk-Write-Muster relevant sind |
