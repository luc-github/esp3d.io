---
title: "Inizializzazione della scheda BSP — Pipeline di flush del display"
---

# Inizializzazione della scheda BSP — Pipeline di flush del display

## Introduzione

Il sotto-modulo `bsp_board_initialization_display` implementa la **pipeline di flush del display da LVGL all'hardware** per ogni scheda supportata. Rappresenta l'anello stretto tra il motore di rendering di LVGL e il driver del controller del pannello sottostante, ed è responsabile di:

- Trasferire al pannello display fisico i buffer di disegno LVGL completati
- Segnalare a LVGL quando il trasferimento hardware è completo (così può riutilizzare il buffer)
- Acquisire i dati grezzi dei pixel per la funzione facoltativa di screenshot/istantanea
- Gestire la sincronizzazione specifica del bus (semafori VSYNC per RGB, callback ISR per SPI/I80)
- Ridurre temporaneamente il clock dei pixel RGB durante l'accesso alla scheda SD o al filesystem flash (`bsp_accessFs` / `bsp_releaseFs`)

Questo modulo **non** gestisce l'inizializzazione di LVGL, l'allocazione dei buffer o l'input touch: appartengono ai moduli fratelli [bsp_board_initialization_lvgl](bsp_board_initialization_lvgl.md) e [bsp_board_initialization_touch](bsp_board_initialization_touch.md).

---

## Posizione nella gerarchia BSP

```mermaid
graph TD
    HAL["Livello di astrazione hardware (BSP)"]
    BI["bsp_board_initialization"]
    BID["bsp_board_initialization_display\n(modulo corrente)"]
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

Vedi [bsp_board_initialization.md](bsp_board_initialization.md) per la sequenza completa di inizializzazione della scheda che chiama questo modulo.

---

## Schede e interfacce display supportate

Ogni scheda interessata utilizza un bus fisico diverso per pilotare il proprio controller del pannello. Il tipo di bus determina quale meccanismo di segnalazione del flush pronto viene utilizzato.

| Scheda | Controller del pannello | Tipo di bus | Segnale flush-ready |
|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | Parallelo RGB | `disp_on_vsync_event` (semaforo ISR VSYNC) |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 (I80) | `i80_flush_ready_cb` (callback del driver) |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 (I80) | `i80_flush_ready_cb` (callback del driver) |
| `pibot_pendant_v1_0` | ILI9341 | SPI | `notify_lvgl_flush_ready` (`on_color_trans_done`) |

Per i dettagli a livello hardware dei driver (comandi di inizializzazione del pannello, clock SPI, timing RGB) vedi:
- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)

---

## Architettura: tre varianti della pipeline di flush

Tutte e cinque le schede condividono un'unica pipeline di flush logica: differiscono solo nel modo in cui l'hardware segnala il "trasferimento completato" a LVGL.

```mermaid
graph LR
    subgraph LVGL["LVGL (Core 1)"]
        RENDER["Motore di rendering\nlv_refr_task"]
        FLUSH_CB["lvgl_flush_cb()"]
    end

    subgraph SPI_PATH["Percorso SPI\n(ILI9341 / ST7796 SPI)"]
        SPI_DRV["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\non_color_trans_done ISR"]
    end

    subgraph I80_PATH["Percorso I80\n(RM68120 / ST7796 i80)"]
        I80_DRV["esp_lcd_panel_draw_bitmap()"]
        I80_DONE["i80_flush_ready_cb()\ncallback di flush del driver"]
    end

    subgraph RGB_PATH["Percorso RGB\n(EK9716)"]
        RGB_SEM["sem_gui_ready /\nsem_vsync_end"]
        RGB_DRV["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\nISR VSYNC"]
    end

    RENDER -->|"buffer di disegno pronto"| FLUSH_CB
    FLUSH_CB -->|"scheda SPI"| SPI_DRV --> SPI_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"scheda I80"| I80_DRV --> I80_DONE -->|"lv_display_flush_ready()"| RENDER
    FLUSH_CB -->|"scheda RGB"| RGB_SEM -->|"attendi VSYNC"| RGB_DRV --> RGB_VSYNC -->|"lv_display_flush_ready()"| RENDER
```

---

## Riferimento delle funzioni principali

### `lvgl_flush_cb` — presente su tutte le schede

**Firma** (tutte le schede):
```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

È l'unica funzione registrata con LVGL tramite `lv_display_set_flush_cb()`. LVGL la chiama dal proprio task di rendering ogni volta che un buffer di disegno parziale è pronto per essere inviato al display.

**Responsabilità in ordine**:

1. **Cattura dello snapshot** (condizionale rispetto a `ESP3D_SNAPSHOT_FEATURE`): se è in corso una cattura dello screenshot, i dati dei pixel dell'area di flush corrente vengono scritti su un file in blocchi di 120 byte prima che i dati vengano inviati al pannello.
2. **Byte-swap dei colori** (`DISPLAY_SWAP_COLOR_FLAG`): opzionalmente scambia l'ordine dei byte RGB565 in-place usando `lv_draw_sw_rgb565_swap()` quando il controller del pannello si aspetta un'endianità diversa dal formato interno di LVGL.
3. **Sincronizzazione del tipo di bus** (solo RGB): rilascia `sem_gui_ready` e attende su `sem_vsync_end` per allineare il trasferimento della bitmap con l'impulso VSYNC del display (vedi [sezione specifica RGB](#disp_on_vsync_event--solo-schede-rgb)).
4. **Trasferimento DMA**: chiama `esp_lcd_panel_draw_bitmap()` per inviare il buffer dei pixel al controller del pannello attraverso il bus fisico.
5. **Segnalazione di flush pronto**: per le schede SPI e I80 la chiamata `lv_display_flush_ready()` **non** viene eseguita qui — è rinviata a una callback ISR (`notify_lvgl_flush_ready` o `i80_flush_ready_cb`) che viene attivata al termine del trasferimento DMA. Per la scheda RGB, `lv_display_flush_ready()` viene chiamata direttamente alla fine di `lvgl_flush_cb` (dopo il trasferimento subordinato al VSYNC).

> ⚠️ **Regola sui thread in LVGL**: `lvgl_flush_cb` viene eseguita sul Core 1 all'interno del task LVGL. Il percorso di scrittura dello snapshot usa un mutex FreeRTOS (`g_snapshot.mutex`) con una `xSemaphoreTake(..., 0)` non bloccante per evitare di bloccare il task LVGL quando il sistema di snapshot non è disponibile.

---

### `notify_lvgl_flush_ready` — solo schede SPI

**Schede**: `esp32s3_bzm_tft35_gt911`, `pibot_pendant_v1_0`

**Firma**:
```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

Registrata come callback `on_color_trans_done` sull'handle `esp_lcd_panel_io`. Il driver SPI LCD di ESP-IDF la invoca dalla sua ISR quando il trasferimento DMA di una bitmap è completo. `user_ctx` trasporta il puntatore `lv_display_t *` impostato durante `init_lvgl()`.

```c
lv_display_flush_ready((lv_display_t *)user_ctx);
return false;  // no high-priority task woken
```

Questa chiamata sblocca lo scheduler di rendering di LVGL così che possa avviare immediatamente il frame successivo o il flush parziale.

---

### `i80_flush_ready_cb` — solo schede I80

**Schede**: `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`

**Firma**:
```c
static void i80_flush_ready_cb(void);
```

Passata come puntatore di funzione al driver di display I80 specifico della scheda in fase di configurazione (ad es. `disp_rm68120_configure(&cfg, i80_flush_ready_cb)`). Il driver I80 la invoca dalla sua ISR di completamento del trasferimento. Poiché il wrapper del driver I80 astrae il tipo di callback, questa funzione non accetta parametri e usa direttamente il puntatore `lvgl_display` statico del modulo:

```c
lv_display_flush_ready(lvgl_display);
```

Questo differisce dal percorso SPI in cui il puntatore del display viene passato tramite `user_ctx`. Entrambi i meccanismi ottengono lo stesso effetto: sbloccare il task di rendering LVGL dopo il completamento del DMA.

---

### `disp_on_vsync_event` — solo schede RGB

**Scheda**: `esp32s3_8048s070c`

**Firma**:
```c
static bool disp_on_vsync_event(esp_lcd_panel_handle_t panel,
                                const esp_lcd_rgb_panel_event_data_t *event_data,
                                void *user_data);
```

Registrata come callback dell'evento `.on_vsync` sul pannello RGB tramite `esp_lcd_rgb_panel_register_event_callbacks()`. A differenza dei pannelli SPI/I80, i pannelli RGB trasmettono i dati dei pixel in modo continuo da un singolo frame buffer. Ciò significa che una chiamata a `esp_lcd_panel_draw_bitmap()` scrive nel buffer di scanout attivo; senza sincronizzazione, il motore di scanout DMA potrebbe leggere un buffer aggiornato solo parzialmente, causando tearing visibile.

La callback VSYNC implementa una stretta di mano a due semafori:

| Passaggio | Task LVGL | ISR VSYNC |
|---|---|---|
| 1 | Rendering completato, `lvgl_flush_cb` chiamata | — |
| 2 | `xSemaphoreGive(sem_gui_ready)` | — |
| 3 | `xSemaphoreTake(sem_vsync_end, MAX_DELAY)` — **blocca** | — |
| 4 | — | `xSemaphoreTakeFromISR(sem_gui_ready)` — non bloccante |
| 5 | — | `xSemaphoreGiveFromISR(sem_vsync_end)` — sblocca LVGL |
| 6 | `esp_lcd_panel_draw_bitmap()` — sicuro: lo scanout ha appena iniziato un nuovo frame | — |
| 7 | `lv_display_flush_ready()` | — |

Il valore di ritorno `BaseType_t high_task_awoken` consente a FreeRTOS di eseguire un cambio di contesto immediato verso il task LVGL dal contesto ISR se la consegna di `sem_vsync_end` ha svegliato un task con priorità superiore.

---

### `bsp_accessFs` / `bsp_releaseFs` — solo schede RGB

**Scheda**: `esp32s3_8048s070c`
**Condizionale**: `ESP3D_PATCH_FS_ACCESS_RELEASE`

```c
esp_err_t bsp_accessFs(void);
esp_err_t bsp_releaseFs(void);
```

Sulla scheda RGB il clock dei pixel (`DISPLAY_PCLK_FREQ_HZ`) e il clock SPI di SD/Flash condividono il routing GPIO o la larghezza di banda del bus. Alla massima velocità del clock dei pixel, l'accesso simultaneo al filesystem SPI causa corruzione dei dati o blocchi DMA. Queste due funzioni vengono chiamate da `ESP3DFlash::accessFS()` e `ESP3DSd::accessFS()` (dichiarate in `board_init.h`) per limitare il clock dei pixel prima di un'operazione sul filesystem e ripristinarlo dopo.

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

Entrambe le funzioni proteggono da un handle `disp_panel` `NULL` (restituendo silenziosamente `ESP_OK` se il pannello non è mai stato inizializzato). Il `vTaskDelay` dopo la modifica del clock consente al PLL del display di stabilizzarsi prima che l'accesso al filesystem inizi o che il rendering riprenda.

---

## Diagrammi del flusso di dati

### Pipeline SPI (`pibot_pendant_v1_0`, `esp32s3_bzm_tft35_gt911`)

```mermaid
sequenceDiagram
    participant LVGL as Task di rendering LVGL (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Writer di snapshot (facoltativo)
    participant SPI as Driver SPI esp_lcd (DMA)
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FCB: Chiamata con buffer di disegno + area
    FCB->>SNAP: Scrittura dei pixel su file (se si cattura)
    FCB->>FCB: rgb565_swap (se DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SPI: esp_lcd_panel_draw_bitmap()
    Note over SPI: Trasferimento DMA in corso
    SPI-->>ISR: Callback on_color_trans_done
    ISR->>LVGL: lv_display_flush_ready()
    Note over LVGL: Frame successivo / flush parziale pianificato
```

### Pipeline Intel 8080 (`esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832`)

```mermaid
sequenceDiagram
    participant LVGL as Task di rendering LVGL (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Writer di snapshot (facoltativo)
    participant I80 as driver esp_lcd I80 (DMA)
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FCB: chiamata con buffer di disegno + area
    FCB->>SNAP: scrittura dei pixel su file (se si cattura)
    FCB->>FCB: rgb565_swap (se DISPLAY_SWAP_COLOR_FLAG)
    FCB->>I80: esp_lcd_panel_draw_bitmap()
    Note over I80: trasferimento DMA parallelo I80
    I80-->>ISR: callback di trasferimento completato
    ISR->>LVGL: lv_display_flush_ready()
```

### Pipeline parallela RGB (`esp32s3_8048s070c`)

```mermaid
sequenceDiagram
    participant LVGL as Task di rendering LVGL (Core 1)
    participant FCB as lvgl_flush_cb()
    participant SNAP as Writer di snapshot (facoltativo)
    participant SEM as Coppia di semafori
    participant RGB as Scanout DMA del pannello RGB
    participant VSYNC as disp_on_vsync_event() [ISR]

    LVGL->>FCB: chiamata con buffer di disegno + area
    FCB->>SNAP: scrittura dei pixel su file (se la cattura è attiva)
    FCB->>FCB: rgb565_swap (se DISPLAY_SWAP_COLOR_FLAG)
    FCB->>SEM: xSemaphoreGive(sem_gui_ready)
    FCB->>SEM: xSemaphoreTake(sem_vsync_end, MAX_DELAY)
    Note over FCB,SEM: BLOCCATO - in attesa dell'impulso VSYNC
    RGB-->>VSYNC: ISR VSYNC generata
    VSYNC->>SEM: TakeFromISR(sem_gui_ready)
    VSYNC->>SEM: GiveFromISR(sem_vsync_end)
    SEM-->>FCB: sbloccato
    FCB->>RGB: esp_lcd_panel_draw_bitmap()
    FCB->>LVGL: lv_display_flush_ready()
```

> **Perché la sincronizzazione VSYNC è importante**: Il motore DMA RGB invia il frame buffer in modo continuo. Senza il gate del semaforo, LVGL potrebbe iniziare a scrivere nuovi pixel nello stesso buffer che il DMA sta leggendo in quel momento, producendo uno sfaldamento orizzontale. La coppia di semafori garantisce che la scrittura del bitmap avvenga immediatamente dopo un fronte di VSYNC, nel punto più sicuro del periodo del frame.

---

## Integrazione della funzione Snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato in fase di build, ogni implementazione di `lvgl_flush_cb` include un percorso inline per la cattura dei pixel. LVGL esegue il rendering in modalità parziale (area per area), quindi lo snapshot accumula i dati attraverso più chiamate di flush finché `captured_pixels >= expected_pixels`.

```mermaid
flowchart TD
    START["lvgl_flush_cb() chiamata"]
    SNAP_CHECK{g_snapshot.ongoing?}
    MUTEX_TRY{"xSemaphoreTake\n(mutex, 0)"}
    WRITE["fwrite() in blocchi da 120 byte"]
    WRITE_ERR{Errore di scrittura?}
    COMPLETE{"captured_pixels\n≥ expected_pixels?"}
    DONE_SNAP["g_snapshot.ongoing = false\ng_snapshot.error = true/false"]
    CONTINUE["Scambio colori + trasferimento sul bus\n(percorso di flush normale)"]

    START --> SNAP_CHECK
    SNAP_CHECK -->|No| CONTINUE
    SNAP_CHECK -->|Sì| MUTEX_TRY
    MUTEX_TRY -->|Non riuscito - salta| CONTINUE
    MUTEX_TRY -->|Acquisito| WRITE
    WRITE --> WRITE_ERR
    WRITE_ERR -->|Sì - imposta errore + interrompi| DONE_SNAP
    WRITE_ERR -->|No| COMPLETE
    COMPLETE -->|Sì - cattura completata| DONE_SNAP
    COMPLETE -->|No - altre aree in sospeso| CONTINUE
    DONE_SNAP --> CONTINUE
```

**Vincoli principali**: il mutex viene acquisito in modo **non bloccante** (`timeout = 0`) per garantire che il task LVGL non resti mai in attesa dello stato dello snapshot.
Le scritture su file usano chunk fissi di 120 byte per restare entro i pattern di allocazione sicuri di stack e heap dell'ESP32 (vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)).
In caso di errore, sia `g_snapshot.error` sia `g_snapshot.ongoing` vengono impostati per fermare la cattura senza causare un crash.
La dimensione del pixel viene determinata a runtime da `sizeof(lv_color_t)` (2 byte per RGB565, 4 byte per ARGB8888).

---

## Flusso della patch FS-Access RGB

Questo flusso si applica solo alle schede che usano l'interfaccia parallela RGB (`esp32s3_8048s070c`) quando `ESP3D_PATCH_FS_ACCESS_RELEASE` è definito.

```mermaid
sequenceDiagram
    participant FS as ESP3DFlash / ESP3DSd
    participant BSP as bsp_accessFs / bsp_releaseFs
    participant RGB as Driver del pannello RGB (EK9716)

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay - stabilizzazione del clock
    BSP-->>FS: ESP_OK
    FS->>FS: Lettura o scrittura su scheda SD / flash
    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay - stabilizzazione del clock
    BSP-->>FS: ESP_OK
```

---

## Mappa delle interazioni tra i componenti

```mermaid
graph LR
    subgraph BSP["BSP della scheda - board_init.c"]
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

    subgraph DRIVERS["Driver del pannello"]
        SPI_DRV["disp_ili9341_spi\ndisp_st7796_spi"]
        I80_DRV["disp_rm68120\ndisp_st7796_i80"]
        RGB_DRV["disp_ek9716"]
    end

    subgraph FS_LAYER["Livello del filesystem"]
        ESP3DFLASH["ESP3DFlash\nESP3DSd"]
    end

    LDISP -->|callback di flush| LFC
    LFC -->|Schede SPI| SPI_DRV
    LFC -->|Schede I80| I80_DRV
    LFC -->|Scheda RGB dopo il gate VSYNC| RGB_DRV

    SPI_DRV -->|ISR di on_color_trans_done| NLFR --> LFR
    I80_DRV -->|callback di fine trasferimento| I80CB --> LFR
    RGB_DRV -->|ISR VSYNC| VSYNC
    VSYNC -->|rilascia sem_vsync_end| LFC
    LFC -->|solo scheda RGB| LFR

    ESP3DFLASH -->|prima dell'operazione FS| AFS
    AFS -->|set_pclk limitazione / ripristino| RGB_DRV
```

---

## Guardie delle funzionalità in fase di build

| Macro di guardia | Effetto su questo modulo |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | L'intera pipeline di flush viene compilata solo quando vale `1`. Se vale `0`, le funzioni di accesso restituiscono `NULL`. |
| `ESP3D_SNAPSHOT_FEATURE` | Il blocco di cattura dei pixel all'interno di `lvgl_flush_cb` viene compilato condizionalmente. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | `bsp_accessFs()` / `bsp_releaseFs()` vengono compilate solo quando vale `1` (schede RGB). |
| `DISPLAY_SWAP_COLOR_FLAG` | Costante di configurazione per scheda; `0` salta completamente la chiamata a `lv_draw_sw_rgb565_swap()`. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Controlla il numero di buffer in `init_lvgl()` (modulo fratello); il percorso di flush è identico con buffer singolo e buffer doppio. |

---

## Vincoli di progettazione principali

1. **Regola del single-thread di LVGL**: `lvgl_flush_cb` non deve mai bloccare il task LVGL per un tempo illimitato. Il mutex dello snapshot usa `xSemaphoreTake(..., 0)` (non bloccante). Nelle schede RGB, `xSemaphoreTake(sem_vsync_end, portMAX_DELAY)` è limitato dal periodo di aggiornamento del display (tipicamente 60 Hz → ≤ 17 ms).

2. **Sicurezza nelle ISR**: `disp_on_vsync_event` e `notify_lvgl_flush_ready` vengono eseguite nel contesto ISR. Usano solo le primitive FreeRTOS `FromISR`. `disp_on_vsync_event` restituisce `high_task_awoken` per consentire un cambio di contesto immediato verso il task LVGL sbloccato.

3. **Flush-ready deve essere chiamata esattamente una volta per ogni flush**: la modalità di rendering parziale di LVGL chiama ripetutamente `lvgl_flush_cb`. Ogni chiamata deve comportare esattamente una `lv_display_flush_ready()` — non di più e non di meno. Ometterla causa un deadlock di LVGL; chiamarla due volte corrompe lo stato del rendering.

4. **Controllo di nullità di `disp_panel` in `bsp_accessFs`**: entrambe le funzioni di accesso al FS verificano `if (!disp_panel) return ESP_OK` per gestire in sicurezza le chiamate durante il boot iniziale, prima che il pannello sia inizializzato.

5. **Nessuna allocazione dinamica nel percorso di flush**: i buffer di disegno vengono allocati una sola volta durante `init_lvgl()` (vedi [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)). Nelle schede RGB si usa `MALLOC_CAP_SPIRAM` (è richiesta una PSRAM esterna). Nelle schede SPI/I80 si usa `MALLOC_CAP_DMA` (SRAM interna con supporto DMA). Il percorso di flush stesso non effettua alcuna allocazione dinamica.

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Modulo principale: sequenza completa di inizializzazione della scheda e punto di ingresso `board_init()` |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Fratello: inizializzazione di LVGL, allocazione dei buffer di disegno, configurazione del timer di tick |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Fratello: inizializzazione del controller touch e `touch_read_cb` registrato sullo stesso `lv_display_t` |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | Driver di pannelli SPI (ILI9341, ST7796 SPI) — chiamati da `board_init()` prima di `init_lvgl()` |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Driver di pannelli Intel 8080 (RM68120, ST7796 i80) |
| [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) | Driver di pannelli paralleli RGB (EK9716) |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Riferimento sull'architettura: architettura dei driver SPI vs RGB, matematica di orientamento/rotazione, risoluzione fisica vs logica |
| [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Regole di allocazione della memoria rilevanti per il dimensionamento dei buffer e gli schemi di scrittura a chunk |
