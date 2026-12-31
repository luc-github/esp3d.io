---
title: "factory_encoder"
---

# factory_encoder

## Panoramica

`factory_encoder` è il driver dell'encoder rotativo utilizzato esclusivamente nell'applicazione factory. Fornisce un'implementazione minima, senza interrupt, della decodifica in quadratura tramite la periferica **PCNT** (Pulse Counter) di ESP-IDF.

Il driver espone esattamente due funzioni — `encoder_init()` e `encoder_read()` — ed è interrogato direttamente dal loop principale dell'app factory. Non ci sono ISR, code FreeRTOS né callback: il progetto è volutamente mantenuto il più semplice possibile per il contesto factory, in cui un intervallo di polling di ~100 ms è più che sufficiente.

La stessa implementazione è condivisa identica in tutte le schede supportate. Una protezione a tempo di compilazione (`GPIO_IS_VALID_GPIO`) consente allo stesso binario di funzionare su schede prive di encoder fisico: `encoder_init()` restituisce immediatamente `ESP_OK` e `encoder_read()` restituisce sempre 0.

---

## Posizione nel sistema

`factory_encoder` risiede nel livello [Applicazione Factory & Bootloader](factory_app.md). È un driver di input hardware alla pari di [factory_buttons](factory_buttons.md) e [factory_touch](factory_touch.md). Tutti e tre sono utilizzati da `factory_input_dispatch` in `main.c` per generare eventi di navigazione unificati per il sistema di menu.

```mermaid
graph TD
    FA["factory_app<br/>(main.c)"]
    FID["factory_input_dispatch<br/>(dispatch_button / touch_hint_hit_test)"]
    FMS["factory_menu_system<br/>(menu_move / menu_select)"]
    FE["factory_encoder<br/>encoder_init / encoder_read"]
    FB["factory_buttons<br/>button_is_pressed / button_wait_press"]
    FT["factory_touch<br/>touch_init / touch_read"]

    FA --> FID
    FID --> FMS
    FE -->|clic| FID
    FB -->|premuto| FID
    FT -->|x,y| FID
```

A livello hardware, il driver dell'encoder di fabbrica è una controparte semplificata del driver `phy_encoder` di produzione [bsp_physical_inputs](bsp_physical_inputs.md). Il driver di produzione aggiunge il supporto per le callback (`encoder_pcnt_on_reach`) e il tracciamento cumulativo dei passi (`phy_encoder_get_total_steps`); il driver di fabbrica omette queste funzionalità per mantenere il binario di fabbrica piccolo e semplice.

---

## Schede supportate

Il modulo `factory_encoder` viene istanziato per le seguenti schede (un `encoder.c` per ogni directory della scheda). Tutti i file contengono un'implementazione identica; differiscono solo le costanti dei pin in `hw_config.h`.

| Scheda | File sorgente |
|---|---|
| esp32_3248s035c | `boards/esp32_3248s035c/Factory/main/encoder.c` |
| esp32_3248s035r | `boards/esp32_3248s035r/Factory/main/encoder.c` |
| esp32s3_4827s043c | `boards/esp32s3_4827s043c/Factory/main/encoder.c` |
| esp32s3_8048_touch_lcd_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/encoder.c` |
| esp32s3_8048s043c | `boards/esp32s3_8048s043c/Factory/main/encoder.c` |
| esp32s3_8048s050c | `boards/esp32s3_8048s050c/Factory/main/encoder.c` |

Le assegnazioni dei pin specifiche della scheda vengono iniettate tramite `hw_config.h` (`ENCODER_A_PIN`, `ENCODER_B_PIN`). Le schede prive di un encoder fisico definiscono tali costanti come `GPIO_NUM_NC`.

---

## Architettura

### Stato statico

```c
static pcnt_unit_handle_t s_pcnt_unit = NULL;  // PCNT unit handle
static bool s_initialized = false;              // guard for encoder_read()
```

Tutto lo stato è statico a livello di file e locale al modulo. Non esiste una struttura dati condivisa né alcun overhead di sincronizzazione — adatto a un'applicazione di factory monocoda.

### Configurazione di PCNT

Il driver configura un'unità PCNT con due canali per eseguire una decodifica in quadratura standard:

```mermaid
flowchart LR
    subgraph Encoder_Hardware["Hardware encoder"]
        A["Segnale A<br/>(ENCODER_A_PIN)"]
        B["Segnale B<br/>(ENCODER_B_PIN)"]
    end

    subgraph PCNT_Unit["Unità PCNT  (limiti ±1000)"]
        CHA["Canale A<br/>edge=A_PIN, level=B_PIN"]
        CHB["Canale B<br/>edge=B_PIN, level=A_PIN"]
        CTR["Registro del contatore"]
    end

    A -->|segnale di frontiera| CHA
    B -->|segnale di livello| CHA
    B -->|segnale di frontiera| CHB
    A -->|segnale di livello| CHB
    CHA -->|±1| CTR
    CHB -->|±1| CTR
```

**Azioni sul fronte del canale A:**
- Fronte positivo su A → DECREASE (movimento in senso orario)
- Fronte negativo su A → INCREASE

**Azioni sul livello del canale A:**
- B alto → MANTIENE l'azione corrente
- B basso → INVERTI l'azione corrente

**Azioni sul fronte del canale B:**
- Fronte positivo su B → INCREASE
- Fronte negativo su B → DECREASE

**Azioni sul livello del canale B:**
- A alto → MANTIENE l'azione corrente
- A basso → INVERTI l'azione corrente

Questo produce la tabella di decodifica in quadratura standard: quattro transizioni del contatore per ogni ciclo meccanico completo, una per fronte su ciascuno dei due segnali. Combinata con `PULSES_PER_DETENT = 4`, la divisione intera risultante fornisce esattamente un click per scatto meccanico con un encoder standard a 4 impulsi per ciclo.

### Filtro glitch

Sull'unità PCNT viene applicato un filtro hardware anti-glitch da 1000 ns:

```c
pcnt_glitch_filter_config_t filt = { .max_glitch_ns = 1000 };
pcnt_unit_set_glitch_filter(s_pcnt_unit, &filt);
```

Questo valore è intenzionalmente identico all'impostazione usata dal driver `phy_encoder` di produzione, per garantire un comportamento di debounce coerente nell'intero ciclo di vita del firmware.

---

## API

### `encoder_init()`

```c
esp_err_t encoder_init(void);
```

**Responsabilità**: configurare l'unità PCNT, applicare il filtro glitch, configurare le azioni di decodifica quadraturale su entrambi i canali, abilitare i pull-up interni e avviare il contatore.

**Flusso**:

```mermaid
flowchart TD
    START([encoder_init chiamato]) --> CHK{"GPIO_IS_VALID_GPIO\nA_PIN E B_PIN?"}
    CHK -- No --> SKIP["Log: nessun encoder su questa scheda\nreturn ESP_OK\ns_initialized resta false"]
    CHK -- Sì --> UNIT["pcnt_new_unit\n(limi ±1000)"]
    UNIT --> FILT["pcnt_unit_set_glitch_filter\n(1000 ns)"]
    FILT --> CHA["pcnt_new_channel A\nedge=A_PIN, level=B_PIN"]
    CHA --> CHB["pcnt_new_channel B\nedge=B_PIN, level=A_PIN"]
    CHB --> EDGE["Imposta le azioni edge e level\n(tabella di decodifica quadraturale)"]
    EDGE --> PULL["gpio_set_pull_mode\nPULLUP_ONLY su A e B"]
    PULL --> EN["pcnt_unit_enable\npcnt_unit_clear_count\npcnt_unit_start"]
    EN --> DONE["s_initialized = true\nreturn ESP_OK"]
```

**Note**:
- Tutte le chiamate ESP-IDF usano `ESP_ERROR_CHECK` — qualsiasi errore hardware interrompe l'esecuzione con un panic. Questo è appropriato per un ambiente di test di fabbrica, in cui una scheda configurata in modo errato deve essere immediatamente visibile.
- I pull-up interni sono abilitati perché nessuna delle schede supportate fornisce resistori di pull-up esterni sulle linee dei segnali dell'encoder.
- Il flag `s_initialized` impedisce a `encoder_read()` di chiamare `pcnt_unit_get_count()` su un handle NULL sulle schede prive di encoder.

**Valore restituito**: `esp_err_t` — sempre `ESP_OK` in funzionamento normale (gli errori hardware causano un panic tramite `ESP_ERROR_CHECK`).

---

### `encoder_read()`

```c
int encoder_read(void);
```

**Responsabilità**: Restituisce il numero di scatti di detent accumulati dall'ultima chiamata, quindi reimposta il contatore.

**Flusso**:

```mermaid
flowchart TD
    START([encoder_read chiamato]) --> CHK{s_initialized?}
    CHK -- No --> RET0[return 0]
    CHK -- Sì --> GET["pcnt_unit_get_count → count"]
    GET --> DIV["clicks = count / PULSES_PER_DETENT"]
    DIV --> NZ{clicks != 0?}
    NZ -- No --> RETC[return 0]
    NZ -- Sì --> CLR["pcnt_unit_clear_count\n(pulsi residui scartati)"]
    CLR --> LOG["ESP_LOGV: pulses=X clicks=Y"]
    LOG --> RETV[return clicks]
```

**Valore restituito**: Numero intero di scatti di detent dall'ultima lettura non nulla.
- Positivo → rotazione in senso orario
- Negativo → rotazione in senso antiorario
- 0 → nessun movimento rilevato, oppure encoder non presente su questa scheda

**Gestione del resto**: Dopo aver diviso il conteggio grezzo degli impulsi per `PULSES_PER_DETENT`, eventuali impulsi di resto vengono scartati quando il contatore viene azzerato. Questo impedisce derive di accumulo nel tempo. Con un polling di 100 ms, la probabilità che un resto perso produca un errore di navigazione visibile è trascurabile — un detent meccanico parziale non si completa mai tra un polling e l'altro alle normali velocità di rotazione manuale.

---

## Flusso dei dati

```mermaid
sequenceDiagram
    participant HW as Hardware dell'encoder
    participant PCNT as Driver PCNT di ESP-IDF
    participant ENC as factory_encoder
    participant ML as Ciclo principale di fabbrica

    HW->>PCNT: Fronti dei segnali A/B (hardware, continui)
    PCNT->>PCNT: Registro contatore di incremento/decremento

    ML->>ENC: encoder_read()
    ENC->>PCNT: pcnt_unit_get_count()
    PCNT-->>ENC: Conteggio grezzo (ad es. 8)
    ENC->>ENC: clic = 8 / 4 = 2
    ENC->>PCNT: pcnt_unit_clear_count()
    ENC-->>ML: 2 (due scatti in senso orario)

    ML->>ML: dispatch_button / menu_move(+2)
```

---

## Integrazione con l'applicazione di fabbrica

`encoder_init()` viene chiamato una volta durante l'avvio di `app_main()`, insieme a `buttons_init()`, `buzzer_init()` e `touch_init()`. Da quel momento il loop principale dell'app di fabbrica esegue il polling di `encoder_read()` a ogni iterazione (~100 ms) e passa il risultato a `dispatch_button()` in `factory_input_dispatch`.

```mermaid
sequenceDiagram
    participant AM as app_main
    participant ENC as encoder_init
    participant BT as buttons_init
    participant ML as ciclo principale
    participant ER as encoder_read
    participant DB as dispatch_button
    participant MM as menu_move

    AM->>ENC: encoder_init()
    AM->>BT: buttons_init()
    AM->>ML: Entra nel ciclo di polling

    loop Ogni 100ms
        ML->>ER: encoder_read()
        ER-->>ML: clic
        ML->>DB: dispatch_button(clicks, ...)
        DB->>MM: menu_move(clicks)
    end
```

L'encoder fornisce l'input di navigazione principale sulle schede che includono un controllo rotativo fisico. Sulle schede prive di uno (ad es. pannelli solo touch), `encoder_read()` restituisce silenziosamente 0 e tutta la navigazione viene gestita esclusivamente tramite touch e pulsanti.

---

## Costanti chiave e parametri regolabili

| Costante | Valore | Definita in | Scopo |
|---|---|---|---|
| `PULSES_PER_DETENT` | `4` | `encoder.c` | Impulsi PCNT grezzi per scatto meccanico. Aumentare se la rotazione risulta troppo sensibile; diminuire se è troppo poco reattiva. |
| `high_limit` | `1000` | `encoder_init()` | Limite superiore del contatore PCNT — impedisce il riavvolgimento hardware tra un polling e l'altro. |
| `low_limit` | `-1000` | `encoder_init()` | Limite inferiore del contatore PCNT. |
| `max_glitch_ns` | `1000` | `encoder_init()` | Finestra di debounce hardware in nanosecondi. Corrisponde all'impostazione del firmware di produzione. |
| `ENCODER_A_PIN` | specifico della scheda | `hw_config.h` | Numero GPIO del segnale A dell'encoder. Impostare su `GPIO_NUM_NC` se la scheda non ha un encoder. |
| `ENCODER_B_PIN` | specifico della scheda | `hw_config.h` | Numero GPIO del segnale B dell'encoder. Impostare su `GPIO_NUM_NC` se la scheda non ha un encoder. |

---

## Relazione con il driver encoder di produzione

Il driver encoder di fabbrica e il driver encoder BSP di produzione (`phy_encoder`) sono implementazioni parallele ma indipendenti, basate sullo stesso periferico PCNT di ESP-IDF:

| Funzionalità | `factory_encoder` | `bsp_physical_inputs` / `phy_encoder` |
|---|---|---|
| Periferico | PCNT | PCNT |
| Decodifica quadraturale (2 canali) | ✅ | ✅ |
| Filtro glitch (1000 ns) | ✅ | ✅ |
| Protezione per scheda assente (`GPIO_NUM_NC`) | ✅ | ✅ |
| ISR / callback di reach | ❌ | ✅ `encoder_pcnt_on_reach` |
| Tracciamento cumulativo dei passi | ❌ | ✅ `phy_encoder_get_total_steps` |
| Struct di configurazione (`phy_encoder_config_t`) | ❌ (solo costanti dei pin) | ✅ |
| Deinizializzazione | ❌ | ✅ `phy_encoder_deinit` |

Il driver di fabbrica omette deliberatamente le funzionalità di cui non ha bisogno. L'applicazione di fabbrica ha una durata breve (viene eseguita una sola volta per la convalida hardware e il flash del firmware), quindi la deinizializzazione e l'accumulazione basata sugli interrupt aggiungono complessità senza alcun vantaggio.

---

## Registrazione

Questo modulo segue la convenzione di logging di fabbrica fornita da [factory_logging](factory_logging.md) (`factory_log.h`):

| Macro | Livello | Innesco |
|---|---|---|
| `FACTORY_LOGD` | Debug | `encoder_init()`: messaggio di salto per scheda assente e riepilogo di init riuscito con i numeri dei pin e il numero di impulsi. |
| `ESP_LOGV` | Verbose | `encoder_read()`: traccia per ogni lettura che mostra il conteggio grezzo degli impulsi e il valore del click calcolato. |

L'output Verbose (`ESP_LOGV`) è soppresso nelle build normali. Per osservare i dati grezzi degli impulsi durante il debug della sensibilità dell'encoder su una nuova scheda, compilare con `CONFIG_LOG_DEFAULT_LEVEL_VERBOSE` o promuovere temporaneamente la chiamata di log a `ESP_LOGD`.

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [factory_app](factory_app.md) | Applicazione principale; possiede `app_main()` e il ciclo principale di polling che chiama entrambe le funzioni API. |
| [factory_buttons](factory_buttons.md) | Driver di input fratello; i pulsanti fisici vengono inviati allo stesso percorso `dispatch_button()`. |
| [factory_touch](factory_touch.md) | Driver di input fratello; il pannello touch capacitivo/resistivo è anch'esso integrato in `dispatch_button()`. |
| [factory_logging](factory_logging.md) | Fornisce la macro `FACTORY_LOGD` e l'helper per il silenzio dello stack SD usato in tutti i driver factory. |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Controparte del firmware di produzione (`phy_encoder`); driver encoder completo con callback e disinizializzazione. |
