---
title: "Driver LCD di fabbrica"
---

# Driver LCD di fabbrica

## Panoramica

Il modulo `factory_lcd_drivers` fornisce i driver di display specifici per ogni scheda, usati esclusivamente dalla **Factory Application**: l'app minima ESP-IDF flashata durante la fase di produzione. Ogni driver è un file C sottile e autonomo che inizializza il controller del pannello, gestisce la retroilluminazione ed esegue il blit di regioni rettangolari di pixel provenienti dal rasterizer [`factory_graphics`](factory_graphics.md) (`gfx.c`) della Factory App.

Questi driver sono **intenzionalmente isolati** dallo stack principale del firmware: non hanno dipendenze da LVGL, nessuna chiamata a `esp3d_log` e nessun livello di driver del fornitore `esp_lcd` dove basta un master SPI diretto. Questo mantiene il binario di produzione piccolo e completamente avviabile da una flash nuova e non inizializzata.

Tre famiglie distinte di interfacce hardware sono coperte su tutte le schede supportate:

| Interfaccia | Controller | Schede |
|---|---|---|
| SPI | ILI9341 | `pibot_pendant_v1_0` |
| SPI | ST7796 | `esp32_3248s035c` · `esp32_3248s035r` · `esp32s3_bzm_tft35_gt911` |
| Intel 8080 (I80) | RM68120 | `esp32s3_hmi43v3` |
| Intel 8080 (I80) | ST7796 I80 | `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB parallelo | ST7262 | `esp32s3_8048s043c` · `esp32s3_8048s050c` |

> **Nota sull'ambito:** il nodo `factory_lcd_drivers` nell'albero dei moduli elenca esplicitamente i file ST7796-SPI e ST7262. I driver RM68120, ST7796-I80 e ILI9341 si trovano alla stessa livello, all'interno di [`factory_hardware_drivers`](factory_app.md), ma svolgono lo stesso ruolo architettonico e sono documentati qui insieme per avere un quadro completo.

---

## Architettura

```mermaid
graph TD
    subgraph Factory_App["Applicazione di fabbrica"]
        GFX["gfx.c\n(rasterizer di pixel)"]
        MAIN["main.c\n(app_main)"]
    end

    subgraph LCD_Drivers["Driver LCD di fabbrica"]
        ILI["ili9341.c\nSPI · pibot_pendant_v1_0"]
        ST7796_SPI["st7796.c\nSPI · 3248s035c/r · bzm_tft35"]
        RM["rm68120.c\nI80 · hmi43v3"]
        ST7796_I80["st7796_i80.c\nI80 · zx3d50ce02s"]
        ST7262["st7262.c\nRGB · 8048s043c/050c"]
    end

    subgraph HW_Components["Componenti hardware condivisi"]
        DISP_ST7262["disp_st7262\nhardware/drivers_video_rgb"]
        BSP_RM68120["disp_rm68120\nhardware/drivers_video_i80"]
        BSP_ST7796_I80["disp_st7796_i80\nhardware/drivers_video_i80"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        SPI_MASTER["driver spi_master"]
        ESP_LCD["esp_lcd_rgb_panel"]
        GPIO["driver gpio"]
    end

    GFX -->|"flush(x0,y0,x1,y1,data,len)"| ILI
    GFX -->|"flush(...)"| ST7796_SPI
    GFX -->|"flush(...)"| RM
    GFX -->|"flush(...)"| ST7796_I80
    GFX -->|"flush(...)"| ST7262

    MAIN -->|"*_init() / *_backlight()"| ILI
    MAIN -->|"*_init() / *_backlight()"| ST7796_SPI
    MAIN -->|"*_init() / *_backlight()"| RM
    MAIN -->|"*_init() / *_backlight()"| ST7796_I80
    MAIN -->|"*_init() / *_backlight()"| ST7262

    ILI --> SPI_MASTER
    ST7796_SPI --> SPI_MASTER
    SPI_MASTER --> GPIO

    ST7262 --> DISP_ST7262
    DISP_ST7262 --> ESP_LCD
    ESP_LCD --> GPIO

    RM --> BSP_RM68120
    ST7796_I80 --> BSP_ST7796_I80
```

---

## Famiglie di driver

### 1 · Famiglia SPI (ILI9341 / ST7796)

Tutti i pannelli collegati via SPI condividono lo stesso pattern di basso livello: un `spi_device_handle_t` statico, un GPIO DC (dati/comando) e tre primitive basate su `spi_device_polling_transmit`.

```mermaid
classDiagram
    class SPIDriver {
        <<Famiglia pannelli SPI>>
        -spi_device_handle_t spi_dev
        -lcd_cmd(uint8_t cmd)
        -lcd_data(const uint8_t* data, int len)
        -lcd_data_byte(uint8_t val)
        +init() esp_err_t
        +backlight(bool on)
        +flush(x0,y0,x1,y1,data*,len)
    }

    class ILI9341Driver {
        board: pibot_pendant_v1_0
        reset: software (cmd 0x01)
        inversione: ON (cmd 0x21)
        gamma: minima (nessuna)
    }

    class ST7796Driver_3248s035c {
        board: esp32_3248s035c
        reset: HW o SW (RST può essere NC)
        pin_bit() protezione per pin NC
        gamma: set di cmd esteso
    }

    class ST7796Driver_3248s035r {
        board: esp32_3248s035r
        reset: solo hardware (RST cablato)
        gamma: set di cmd esteso
    }

    class ST7796Driver_bzm {
        board: esp32s3_bzm_tft35_gt911
        reset: solo hardware (RST cablato)
        gamma: set di cmd esteso
    }

    SPIDriver <|-- ILI9341Driver
    SPIDriver <|-- ST7796Driver_3248s035c
    SPIDriver <|-- ST7796Driver_3248s035r
    SPIDriver <|-- ST7796Driver_bzm
```

#### Primitive interne

| Funzione | Stato del pin DC | Scopo |
|---|---|---|
| `lcd_cmd(cmd)` | LOW (0) | Invia un indirizzo di registro comando di un byte |
| `lcd_data(data, len)` | HIGH (1) | Invia un payload di dati multi-byte |
| `lcd_data_byte(val)` | HIGH (1) | Wrapper di comodità — chiama `lcd_data(&val, 1)` |

Questi tre helper sono `static` all'interno di ciascun file driver e non vengono mai esposti all'esterno.

#### Guard `pin_bit()` — solo esp32_3248s035c

La variante di pannello `esp32_3248s035c` non ha la linea RST (`TFT_RST = GPIO_NUM_NC`). Usare direttamente una costante di compilazione `GPIO_NUM_NC` (che è `-1`) in un'espressione di shift `1ULL << PIN` attiva `-Wshift-count-negative` anche all'interno di una guard `GPIO_IS_VALID_GPIO()` in runtime. L'helper `pin_bit()` risolve il problema:

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

Quando RST è `GPIO_NUM_NC` il driver ricorre a un comando di reset software (`0x01`) seguito da un ritardo di 150 ms, invece di commutare il pin. Le varianti `esp32_3248s035r` e `esp32s3_bzm_tft35_gt911` hanno RST collegato e non necessitano di questa protezione.

#### Differenze di inizializzazione tra ILI9341 e ST7796

| Passaggio | ILI9341 | ST7796 |
|---|---|---|
| Reset | Reset SW (0x01) + 150 ms | Pin RST HW (10 ms basso / 120 ms alto) |
| Inversione del display | ON (cmd 0x21) | Non necessaria |
| Controllo gamma | Nessuno | Cmd esteso 0xF0 + tabelle 0xE0 / 0xE1 |
| Formato pixel | RGB565 (0x55) | RGB565 (0x55) |
| Rotazione MADCTL | Tabella di ricerca a 4 voci | Stessa tabella di ricerca a 4 voci |

---

### 2 · Famiglia Intel 8080 (I80) (RM68120 / ST7796-I80)

Le schede `esp32s3_hmi43v3` e `esp32s3_zx3d50ce02s_usrc_4832` usano controller con bus parallelo I80. Il driver di fabbrica per queste schede **non** reimplementa il protocollo del pannello; lo delega invece ai componenti BSP condivisi di `hardware/drivers_video_i80` (vedi [`bsp_display_drivers_i80`](bsp_display_drivers_i80.md)) e contribuisce con un solo file: una callback di completamento del flush sicura per le ISR.

```mermaid
sequenceDiagram
    participant GFX as gfx.c
    participant Driver as Driver I80 di fabbrica
    participant BSP as disp_rm68120 / disp_st7796_i80
    participant ISR as IRAM_ATTR callback

    GFX->>Driver: flush(x0, y0, x1, y1, data, len)
    Driver->>BSP: esp_lcd_panel_draw_bitmap()
    Note over BSP: Il trasferimento DMA I80 inizia
    BSP-->>ISR: L'interrupt di completamento del trasferimento viene generato
    ISR->>Driver: xSemaphoreGiveFromISR()
    Driver-->>GFX: semaforo acquisito, il flush restituisce
```

Entrambe le callback I80 seguono un pattern identico sicuro per l'ISR:

```c
static void IRAM_ATTR rm68120_flush_ready_cb(void) {
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

> **`IRAM_ATTR` è obbligatorio** — queste callback vengono eseguite in un contesto di interrupt. Collocarle in flash (il valore predefinito) causerebbe un errore della cache delle istruzioni se si verifica un cache miss durante l'ISR.

---

### 3 · Famiglia RGB parallela (ST7262)

Le schede `esp32s3_8048s043c` e `esp32s3_8048s050c` usano un'interfaccia RGB parallela a 16 bit gestita da `esp_lcd_rgb_panel`. Il driver di fabbrica è un **wrapper leggero** attorno al componente condiviso `disp_st7262` di `hardware/drivers_video_rgb` (vedi [`bsp_display_drivers_rgb`](bsp_display_drivers_rgb.md)) — lo stesso componente usato dal firmware principale per queste schede.

Differenze principali rispetto alla famiglia SPI:

| Proprietà | SPI / I80 | RGB parallelo |
|---|---|---|
| Framebuffer | Nessuno (dati dei pixel trasmessi in streaming per comando) | Persistente in PSRAM |
| Meccanismo di trasferimento | Sequenza di comando + dati per regione | `esp_lcd_panel_draw_bitmap()` copia in PSRAM |
| Pin DC | Richiesto | Non applicabile |
| Ordine dei byte atteso dal pannello | Big-endian (convenzione SPI) | Little-endian nativo |
| Dipendenza dal pannello | Autonoma (nessun componente condiviso) | Riutilizza il componente `disp_st7262` |

#### Requisito di byte-swap

`gfx.c` produce sempre pixel RGB565 big-endian, la convenzione condivisa da tutti i pannelli SPI. Il cablaggio RGB ST7262 attende l'ordine little-endian nativo. Il driver corregge questo all'interno di `st7262_flush()` usando un **buffer di lavoro statico**:

```c
/* Swap into scratch — NOT in place.
 * gfx_hline()/gfx_fill_rect() fill their line buffer once and call
 * flush() once per row with the SAME buffer pointer. Swapping in place
 * would flip the bytes back and forth on every call, producing
 * alternating wrong-colour rows. */
static uint16_t scratch[SCREEN_WIDTH];
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

> Il `len` passato a `flush()` è un **numero di pixel**, non un numero di byte. Questo è coerente in ogni implementazione di `gfx.c` delle schede.

#### Orientamento

`esp32s3_8048s043c` e `esp32s3_8048s050c` sono montate in orientamento orizzontale nativo. `DISP_ST7262_ORIENTATION_LANDSCAPE` è un puro passthrough: non viene applicata alcuna trasformazione `swap_xy` o `mirror` e le risoluzioni fisica e logica sono identiche. Diversamente da `esp32s3_4827s043c` (documentato nel BSP del firmware principale), che è ruotato di 90° e ha dimensioni fisiche/logiche diverse. Vedi [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per i calcoli completi di orientamento e rotazione.

---

## Mappatura scheda-driver

```mermaid
graph LR
    subgraph SPI_Boards["Interfaccia SPI"]
        B1["pibot_pendant_v1_0\n320x240 ILI9341"]
        B2["esp32_3248s035c\n480x320 ST7796\nRST = NC"]
        B3["esp32_3248s035r\n480x320 ST7796\nRST cablato"]
        B4["esp32s3_bzm_tft35_gt911\n480x320 ST7796\nRST cablato"]
    end

    subgraph I80_Boards["Interfaccia Intel 8080"]
        B5["esp32s3_hmi43v3\n800x480 RM68120"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\n480x320 ST7796-I80"]
    end

    subgraph RGB_Boards["RGB parallelo"]
        B7["esp32s3_8048s043c\n800x480 ST7262"]
        B8["esp32s3_8048s050c\n800x480 ST7262"]
    end

    B1 --> DRV_ILI["ili9341.c"]
    B2 --> DRV_ST7796["st7796.c"]
    B3 --> DRV_ST7796
    B4 --> DRV_ST7796
    B5 --> DRV_RM["rm68120.c"]
    B6 --> DRV_ST7796_I80["st7796_i80.c"]
    B7 --> DRV_ST7262["st7262.c"]
    B8 --> DRV_ST7262
```

---

## Flusso di inizializzazione

Tutti i driver SPI e RGB condividono lo stesso ciclo di vita, guidato da `app_main`:

```mermaid
flowchart TD
    START([app_main]) --> INIT["driver_init()"]
    INIT --> GPIO_CFG["Configurazione GPIO\nDC · LED · RST"]
    GPIO_CFG --> BL_OFF["Retroilluminazione OFF\ngpio_set_level(TFT_LED, 0)"]
    BL_OFF --> BUS_FREE["spi_bus_free()\nazzera lo stato SPI residuo\ndel SW_RESET del firmware precedente"]
    BUS_FREE --> BUS_INIT["spi_bus_initialize()"]
    BUS_INIT --> DEV_ADD["spi_bus_add_device()"]
    DEV_ADD --> RESET{"RST collegato?"}
    RESET -->|Sì| HW_RST["Reset HW\nRST LOW 10ms poi HIGH 120ms"]
    RESET -->|No| SW_RST["Reset SW\nlcd_cmd(0x01) + 150ms"]
    HW_RST --> SLEEP_OUT["lcd_cmd(0x11) Sleep Out\n+ 120ms di ritardo"]
    SW_RST --> SLEEP_OUT
    SLEEP_OUT --> MADCTL["MADCTL (0x36)\nrotazione da hw_config.h"]
    MADCTL --> COLMOD["COLMOD (0x3A) = 0x55\n16-bit RGB565"]
    COLMOD --> GAMMA["Tabelle gamma\nsolo ST7796: 0xF0 / 0xE0 / 0xE1"]
    GAMMA --> DISP_ON["lcd_cmd(0x29) Display ON\n+ 50ms"]
    DISP_ON --> RETURN["Restituisce esp_err_t ad app_main"]
    RETURN --> BL_ON["driver_backlight(true)\ngfx_init() prosegue"]

    style BUS_FREE fill:#fff3cd,stroke:#856404
    style RESET fill:#cfe2ff,stroke:#084298
```

> **SPI bus pre-free:** Dopo un reset software di ESP-IDF, la periferica SPI2 può mantenere la configurazione precedente. Chiamare `spi_bus_free()` prima di `spi_bus_initialize()` è un'operazione difensiva inutile (no-op) quando il bus non è mai stato inizializzato in questo avvio, e una pulizia necessaria quando lo è stato.

---

## Flusso di flush (trasferimento di pixel)

### Flush SPI (ILI9341 / ST7796)

```mermaid
flowchart TD
    GFX["gfx.c chiama flush(x0, y0, x1, y1, data, len)"]
    GFX --> COL_CMD["lcd_cmd(0x2A)\nImpostazione indirizzo colonna"]
    COL_CMD --> COL_DATA["lcd_data(col_bytes, 4)"]
    COL_DATA --> ROW_CMD["lcd_cmd(0x2B)\nImpostazione indirizzo riga"]
    ROW_CMD --> ROW_DATA["lcd_data(row_bytes, 4)"]
    ROW_DATA --> MEM_CMD["lcd_cmd(0x2C)\nScrittura in memoria"]
    MEM_CMD --> DC_HIGH["gpio_set_level(DC, 1)"]
    DC_HIGH --> LOOP{"byte rimanenti > 0?"}
    LOOP -->|Sì| CHUNK["spi_device_polling_transmit\nblocchi fino a 4096 byte"]
    CHUNK --> LOOP
    LOOP -->|No| DONE([Ritorna])
```

Il limite di 4096 byte per chunk è imposto dai vincoli di dimensione della DMA SPI di ESP-IDF. Un frame RGB565 completo 480×320 è di 307 200 byte, il che richiede almeno 75 chunk.

### Flush RGB parallelo (ST7262)

```mermaid
flowchart TD
    GFX["gfx.c chiama flush(x0, y0, x1, y1, data, len)"]
    GFX --> GUARD{"s_panel != NULL?"}
    GUARD -->|No| BAIL([Esce subito - pannello non pronto])
    GUARD -->|Sì| SWAP["Byte-swap dei pixel in scratch[SCREEN_WIDTH]\nda big-endian a little-endian nativo"]
    SWAP --> DRAW["esp_lcd_panel_draw_bitmap\n(panel, x0, y0, x1+1, y1+1, scratch)"]
    DRAW --> PSRAM["Il DMA del pannello RGB copia scratch\nnel framebuffer in PSRAM"]
    PSRAM --> DONE([Ritorna])
```

---

## Supporto alla rotazione

Tutti i controller SPI e I80 supportano quattro orientamenti tramite il registro MADCTL (`0x36`). I driver di fabbrica usano gli stessi valori di bit MADCTL del firmware principale:

| `SCREEN_ROTATION` | Valore MADCTL | Descrizione |
|---|---|---|
| `0` | `0x28` | Orizzontale (predefinito) |
| `1` | `0x48` | Verticale |
| `2` | `0xE8` | Orizzontale invertito |
| `3` | `0x88` | Verticale invertito |

`SCREEN_ROTATION` è definito per scheda in `hw_config.h`. La maschera `& 0x03` applicata al momento della ricerca impedisce accessi fuori dai limiti per qualsiasi valore imprevisto.

---

## Relazione con i driver del firmware principale

I driver di fabbrica replicano deliberatamente — pur essendo disaccoppiati dallo — stack di visualizzazione del firmware principale:

```mermaid
graph TD
    subgraph Main_FW["Firmware principale (percorso BSP / LVGL)"]
        DISP_ST7796_MAIN["disp_st7796/st7796.c\ndriver del vendor esp_lcd"]
        DISP_ST7262_MAIN["componente disp_st7262\npannello RGB"]
        DISP_ILI_MAIN["disp_ili9341/disp_ili9341_spi.c\ndriver del vendor esp_lcd"]
    end

    subgraph Factory_FW["Applicazione di fabbrica"]
        FACTORY_ST7796["Fabbrica st7796.c\nspi_master semplice, senza esp_lcd"]
        FACTORY_ST7262["Fabbrica st7262.c\nwrapper, riusa disp_st7262"]
        FACTORY_ILI["Fabbrica ili9341.c\nspi_master semplice, senza esp_lcd"]
    end

    DISP_ST7796_MAIN -.->|"sequenza di init replicata"| FACTORY_ST7796
    DISP_ILI_MAIN -.->|"sequenza di init replicata"| FACTORY_ILI
    DISP_ST7262_MAIN -->|"riutilizzato così com'è"| FACTORY_ST7262

    style FACTORY_ST7262 fill:#d1e7dd,stroke:#0f5132
    style DISP_ST7262_MAIN fill:#d1e7dd,stroke:#0f5132
```

- **Pannelli SPI (ILI9341, ST7796):** Nella factory la sequenza di init viene reimplementata direttamente sul driver grezzo `spi_master`. Non vengono incluse l'astrazione del vendor `esp_lcd` né `esp3d_log`. La sequenza di init e i valori MADCTL/gamma sono allineati al driver del firmware principale, così da produrre un output visivo identico in entrambe le app.

- **RGB parallelo (ST7262):** La factory **riutilizza** `hardware/drivers_video_rgb/disp_st7262` senza modifiche. Questo componente non ha dipendenze da LVGL, quindi il riutilizzo diretto è sicuro.

- **Pannelli I80 (RM68120, ST7796-I80):** La factory riutilizza i componenti I80 condivisi di `hardware/drivers_video_i80` e contribuisce solo con la callback ISR di flush-ready.

---

## Integrazione con gfx.c

I driver della factory vengono utilizzati esclusivamente tramite l'interfaccia a tre funzioni attesa da [`gfx.c`](factory_graphics.md):

```c
/* Called once at startup by app_main */
esp_err_t <controller>_init(void);

/* Called after gfx_init() succeeds — turns on the backlight */
void <controller>_backlight(bool on);

/* Called by gfx_flush() — one call per scan line or filled rectangle */
void <controller>_flush(uint16_t x0, uint16_t y0,
                        uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`gfx.c` è l'**unico** chiamante di `flush()`. Passa sempre `len` come numero di pixel (non byte), in modo coerente su tutte le schede. Il puntatore `data` può riferirsi a un buffer che viene riutilizzato nella chiamata successiva: i driver non devono modificarlo direttamente. (Il buffer scratch statico ST7262 esiste esattamente per questo motivo.)

---

## Vincoli di progettazione

| Vincolo | Motivazione |
|---|---|
| Nessuna dipendenza da LVGL | L'app factory non ha lo stack LVGL; i driver devono essere autonomi |
| Niente `esp3d_log` | Mantiene il binario factory indipendente dal sottosistema di logging del firmware principale |
| Nessuna allocazione dinamica | Tutto lo stato dei driver è `static`; nel livello dei driver non si usa l'heap |
| Chunk SPI da 4096 byte | Limite di dimensione per trasferimento della DMA SPI di ESP-IDF; il chunking è obbligatorio per i blit a frame intero |
| `IRAM_ATTR` sulle callback I80 | Sono chiamate dal contesto ISR; il posizionamento in flash causa fault della cache delle istruzioni |
| Buffer scratch statico nel flush ST7262 | Impedisce che lo byte-swap corrompa i buffer di riga condivisi di `gfx.c` tra chiamate ripetute |
| `spi_bus_free()` prima dell'inizializzazione | Azzera lo stato dei registri della periferica SPI lasciato dal firmware precedente dopo SW_RESET |
| `& 0x03` sull'indice di rotazione | Protegge da accessi fuori dai limiti per valori `SCREEN_ROTATION` inattesi |

---

## Documentazione correlata

- [`factory_app.md`](factory_app.md) — Punto di ingresso dell'app factory e struttura generale
- [`factory_core.md`](factory_core.md) — Logica principale dell'app factory (menu, azioni di aggiornamento, feedback visivo)
- [`factory_graphics.md`](factory_graphics.md) — Rasterizer di pixel di `gfx.c` che chiama questi driver
- [`factory_touch.md`](factory_touch.md) — Driver companion dei controller touch
- [`factory_hardware_drivers.md`](factory_app.md) — Set completo dei driver hardware factory, inclusi ILI9341, RM68120, ST7796-I80, pulsanti, buzzer ed encoder
- [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — Architettura dei display del firmware principale: SPI vs RGB parallelo, risoluzione fisica/logica, orientamento e matematica della rotazione
- [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) — Driver dei pannelli SPI del firmware principale (ILI9341, ST7796)
- [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) — Driver RGB paralleli del firmware principale (ST7262, EK9716, ILI9485)
- [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) — Driver dei pannelli I80 del firmware principale (RM68120, ST7796-I80)
