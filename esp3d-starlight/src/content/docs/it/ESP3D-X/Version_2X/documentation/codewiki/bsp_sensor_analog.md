---
title: "Modulo BSP Sensor Analog"
---

# Modulo BSP Sensor Analog

## Introduzione

Il modulo `bsp_sensor_analog` è un driver generico e leggero per sensori analogici destinato alla piattaforma ESP32/ESP32-S3. Fornisce un'astrazione pulita dell'API `adc_oneshot` di ESP-IDF 5.x ed è progettato per **casi d'uso di telemetria / monitoraggio**: misurare grandezze fisiche come la tensione, la temperatura (tramite termistore) o qualsiasi altro parametro esprimibile come tensione analogica.

Caratteristiche principali del design:

| Caratteristica | Valore |
|---|---|
| Posizione | `hardware/common/drivers/sensor_analog/` |
| Ambito | Istanza singola condivisa (singleton) |
| API ADC | ESP-IDF `adc_oneshot` (modalità oneshot) |
| Flag di build | `SENSOR_ANALOG=ON` → `ESP3D_SENSOR_ANALOG_FEATURE=1` |
| Filtraggio | Nessuno (uso di telemetria; il filtraggio appartiene al livello applicativo) |
| Sicurezza del thread | Non rientrante — il chiamante deve serializzare l'accesso |

> **Da non confondere con** il driver del potenziometro [`bsp_physical_inputs`](bsp_physical_inputs.md) (`phy_potentiometer`). Entrambi usano internamente `adc_oneshot`, ma svolgono ruoli completamente diversi. Vedi [§ Relazione con `phy_potentiometer`](#relazione-con-phy_potentiometer).

---

## Architettura

### Posizione nello stack a livelli

```mermaid
graph TD
    subgraph Application["Livello applicativo"]
        ESP3D["ESP3DSensor<br/>(main/modules/sensors/esp3d_sensor.h/.cpp)"]
    end
    subgraph HAL["Livello di astrazione dell'hardware"]
        SA["sensor_analog<br/>(hardware/common/drivers/sensor_analog/)"]
        CUST["Hook di personalizzazione<br/>(customizations/sensor_analog/customizations.h)"]
    end
    subgraph IDF["ESP-IDF 5.x"]
        ADC["adc_oneshot API<br/>(esp_adc/adc_oneshot.h)"]
    end
    subgraph HW["Hardware fisico"]
        PIN["Pin GPIO ADC<br/>(divisore di tensione, termistore, ecc.)"]
    end

    ESP3D -- "sensor_analog_read()" --> SA
    ESP3D -- "sensor_analog_get_unit()" --> SA
    CUST -- "fn di conversione + stringa dell'unità" --> SA
    SA -- "adc_oneshot_read()" --> ADC
    ADC --> PIN
```

### Panoramica dei componenti

```mermaid
graph LR
    subgraph bsp_sensor_analog["bsp_sensor_analog (hardware/common/drivers/sensor_analog/)"]
        CFG["sensor_analog_config.h<br/>─────────────────<br/>sensor_analog_config_t<br/>sensor_analog_data_t<br/>sensor_analog_converter_fn_t"]
        HDR["sensor_analog.h<br/>─────────────────<br/>sensor_analog_configure()<br/>sensor_analog_read()<br/>sensor_analog_get_unit()<br/>sensor_analog_deinit()"]
        IMPL["sensor_analog.c<br/>─────────────────<br/>_config (static)<br/>_adc_handle (static)<br/>_is_initialized (static)"]
    end

    CFG --> HDR
    HDR --> IMPL
```

---

## Componenti

### `sensor_analog_config.h` — Tipi di dati

#### `sensor_analog_converter_fn_t`

Un puntatore a funzione che trasforma un valore ADC grezzo a 12 bit in un valore fisico.

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

`raw_value` varia da 0 a 4095 per un ADC a 12 bit. Il `float` restituito è espresso nell'unità fisica richiesta dal sensore. Passare `NULL` fa sì che `sensor_analog_read()` utilizzi il valore intero grezzo convertito in `float`.

---

#### `sensor_analog_data_t`

Struttura risultato popolata da `sensor_analog_read()`.

```c
typedef struct {
    bool  valid;    // true if the ADC read succeeded
    int   raw;      // Raw ADC integer (0-4095 at 12-bit)
    float value;    // Physical value after conversion (e.g. 3.14 V)
} sensor_analog_data_t;
```

| Campo | Descrizione |
|---|---|
| `valid` | Protegge da dati obsoleti. Controlla sempre questo campo prima di usare `value`. |
| `raw` | Conteggio ADC non elaborato. Utile per la calibrazione o il debug. |
| `value` | Output del convertitore (oppure il valore grezzo convertito in float quando non è impostato un convertitore). |

---

#### `sensor_analog_config_t`

Configurazione passata a `sensor_analog_configure()` una sola volta all'avvio.

```c
typedef struct {
    adc_unit_t                   adc_unit;      // ADC_UNIT_1 or ADC_UNIT_2
    adc_channel_t                adc_channel;   // ESP-IDF channel constant
    adc_atten_t                  adc_atten;     // ADC_ATTEN_DB_0/2_5/6/12
    adc_bitwidth_t               adc_bitwidth;  // ADC_BITWIDTH_12 (typical)
    sensor_analog_converter_fn_t converter;     // NULL = identity (raw as float)
    const char                  *unit;          // e.g. "V", "C", "%", "mV"
} sensor_analog_config_t;
```

| Campo | Indicazioni |
|---|---|
| `adc_unit` | Si consiglia `ADC_UNIT_1`. `ADC_UNIT_2` non è utilizzabile con Wi-Fi attivo su ESP32. |
| `adc_atten` | `ADC_ATTEN_DB_12` fornisce una gamma di ingresso 0–3.9 V su ESP32; regola in base alla tensione che il tuo sensore eroga. |
| `adc_bitwidth` | `ADC_BITWIDTH_12` è la risoluzione standard a 12 bit (0–4095). |
| `converter` | Impostalo su `NULL` per esporre i conteggi grezzi, oppure puntalo a una funzione specifica della scheda (vedi [§ Personalizzazione](#personalizzazione)). |
| `unit` | Stringa memorizzata tramite puntatore — deve rimanere valida per tutta la durata del driver (usa un letterale di stringa o una macro in `customizations.h`). |

---

### `sensor_analog.h` — API pubblica

#### `sensor_analog_configure()`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Inizializza l'unità ADC oneshot e configura il canale selezionato. È possibile chiamarla di nuovo se è già inizializzata senza problemi — restituisce `ESP_OK` immediatamente senza ri-inizializzare.

| Ritorno | Significato |
|---|---|
| `ESP_OK` | Driver pronto |
| `ESP_ERR_INVALID_ARG` | `config == NULL` |
| Errore ADC di ESP-IDF | Configurazione dell'unità o del canale non riuscita; `_adc_handle` viene liberato e azzerato |

---

#### `sensor_analog_read()`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Esegue una singola lettura ADC oneshot e, se è configurato un convertitore, trasforma il valore grezzo. In caso di successo, `data->valid` viene impostato a `true`.

| Ritorno | Significato |
|---|---|
| `ESP_OK` | `data` popolato, `data->valid == true` |
| `ESP_ERR_INVALID_ARG` | `data == NULL` |
| `ESP_ERR_INVALID_STATE` | Driver non inizializzato |
| Errore ADC di ESP-IDF | Lettura hardware non riuscita; `data->valid` resta `false` |

---

#### `sensor_analog_get_unit()`

```c
const char *sensor_analog_get_unit(void);
```

Restituisce la stringa dell'unità dalla configurazione memorizzata (ad es. `"V"`, `"C"`). Restituisce `""` se non è stato inizializzato o se non è stata impostata alcuna unità.

---

#### `sensor_analog_deinit()`

```c
void sensor_analog_deinit(void);
```

Rilascia l'handle dell'unità ADC oneshot e reimposta lo stato interno. Può essere chiamato anche su un driver già deinizializzato (operazione no-op).

---

## Flusso dei dati

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant SA as driver sensor_analog
    participant ADC as ESP-IDF adc_oneshot
    participant SENS as ESP3DSensor
    participant CB as Callback utente

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit()
    SA->>ADC: adc_oneshot_config_channel()
    ADC-->>SA: handle salvato in _adc_handle

    loop Ogni _interval ms (ESP3DSensor::handle)
        SENS->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(_adc_handle, channel, &raw)
        ADC-->>SA: valore intero grezzo
        SA->>SA: data.value = config.converter(raw)
        SA-->>SENS: ESP_OK, data.valid=true
        SENS->>CB: callback(data, user_ctx)
    end

    Note over SENS: getDataString() chiama<br/>sensor_analog_get_unit()
```

---

## Macchina a stati interna

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : modulo caricato

    Uninitialized --> Initialized : sensor_analog_configure() restituisce ESP_OK

    Initialized --> Reading : sensor_analog_read() chiamata
    Reading --> Initialized : lettura completata (successo o errore)

    Initialized --> Uninitialized : sensor_analog_deinit()

    Uninitialized --> Uninitialized : sensor_analog_deinit() [no-op]
    Initialized --> Initialized : sensor_analog_configure() [già inizializzato, restituisce ESP_OK immediatamente]
```

**Variabili statiche interne:**

| Variabile | Tipo | Descrizione |
|---|---|---|
| `_config` | `sensor_analog_config_t` | Copia della configurazione passata all'inizializzazione |
| `_is_initialized` | `bool` | Protegge la ri-inizializzazione e le chiamate di lettura |
| `_adc_handle` | `adc_oneshot_unit_handle_t` | Handle dell'unità ADC di ESP-IDF |

---

## Integrazione con il sistema di build

```mermaid
graph TD
    A["CMakeLists.txt<br/>OPTION(SENSOR_ANALOG ON)"] --> B["cmake/features.cmake<br/>add_compile_options(-DESP3D_SENSOR_ANALOG_FEATURE=1)<br/>componente 'sensor_analog' incluso nella build"]
    B --> C["cmake/sanity_check.cmake<br/>Verifica che esattamente uno tra<br/>SENSOR_DHT / SENSOR_BMP280 / SENSOR_ANALOG sia impostato su ON"]
    C --> D["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE<br/>#include 'sensor_analog.h'"]
    D --> E["ESP3DSensor::doRead()<br/>chiama sensor_analog_read()<br/>ESP3DSensor::getDataString()<br/>chiama sensor_analog_get_unit()"]
```

### Esclusione reciproca tra i tipi di sensore

`cmake/sanity_check.cmake` garantisce che **esattamente un** tipo di sensore sia attivo per ogni build:

| Opzione CMake | Driver | Misurazioni |
|---|---|---|
| `SENSOR_DHT=ON` | `sensor_dht` | Temperatura + Umidità (DHT11 / DHT22, 1-wire) |
| `SENSOR_BMP280=ON` | `sensor_bmp280` | Temperatura + Pressione ± Umidità (I²C) |
| `SENSOR_ANALOG=ON` | `sensor_analog` | Qualsiasi tensione analogica (ADC) |

Se non è richiesto alcun sensore, tutte e tre devono essere `OFF` e anche `ESP3D_SENSOR_FEATURE` deve essere `OFF`.

---

## Personalizzazione

La logica di conversione specifica della scheda o del prodotto risiede esclusivamente in:

```
customizations/sensor_analog/customizations.h
```

Questo file è **l'unico file che deve essere modificato** per adattare `sensor_analog` a un nuovo sensore. La versione predefinita è fornita con un esempio di partitore di tensione lineare:

```c
// Unit label displayed after the value (e.g. in [ESP210] response)
#define SENSOR_ANALOG_UNIT_STR  "V"

// Converter: 12-bit ADC, ADC_ATTEN_DB_12 → 0–3.9 V linear range on ESP32
static inline float sensor_analog_converter(int raw_value)
{
    return (float)raw_value * 3.9f / 4095.0f;
}

#define SENSOR_ANALOG_CONVERTER_FN  sensor_analog_converter
```

### Formule di conversione comuni

| Tipo di sensore | Stringa dell'unità | Formula |
|---|---|---|
| Tensione diretta (atten. 11 dB, ESP32) | `"V"` | `raw * 3.9f / 4095.0f` |
| Tensione diretta (atten. 11 dB, ESP32-S3) | `"V"` | `raw * 3.1f / 4095.0f` |
| Termistore NTC | `"C"` | Equazione di Steinhart-Hart applicata alla tensione derivata |
| Sensore di luce (percentuale) | `"%"` | `(float)raw * 100.0f / 4095.0f` |
| Pass-through del valore grezzo | `"raw"` | `NULL` (nessun convertitore; int grezzo convertito in float) |

> **Nota sulla memoria:** `sensor_analog_converter` è `static inline` nell'header. Non aggiunge alcun overhead a runtime e non richiede RAM aggiuntiva dopo l'inizializzazione.

---

## Integrazione con il livello applicativo

La classe `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h`) è l'unico consumatore di `sensor_analog` a livello applicativo. Essa:

1. **Non chiama** `sensor_analog_configure()`: tale responsabilità appartiene a `board_init()`.
2. Chiama `sensor_analog_read()` dentro `ESP3DSensor::doRead()` a ogni intervallo di polling.
3. Mappa i campi di `sensor_analog_data_t` in `ESP3DSensorData` (`analog_value`, `analog_raw`, `analog_valid`).
4. Chiama `sensor_analog_get_unit()` dentro `getDataString()` per produrre l'output formattato (ad es. `"3.3[V]"`) compatibile con il comando `[ESP210]` e la distribuzione WebSocket.

```mermaid
graph LR
    SA["sensor_analog_read()<br/>sensor_analog_get_unit()"]
    ES["ESP3DSensor::doRead()<br/>ESP3DSensor::getDataString()"]
    CB["callback esp3d_sensor_cb_t<br/>(aggiornamento dell'interfaccia, push WebSocket, ...)"]
    CMD["Risposta al comando ESP210<br/>ad es. '3.3[V]'"]

    SA --> ES
    ES --> CB
    ES --> CMD
```

Per i dettagli completi su `ESP3DSensor`, il suo meccanismo di polling e l'integrazione con `[ESP210]`, consulta la documentazione del modulo **Core Platform & Application Services**.

---

## Relazione con `phy_potentiometer`

Entrambi i driver usano internamente `adc_oneshot`, ma servono scopi completamente diversi e non devono essere confusi:

| Aspetto | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Ruolo** | Sensore di telemetria (monitoraggio, segnalazione) | Dispositivo di input dell'interfaccia (selettore di velocità / avanzamento della pulsantiera) |
| **Percorso** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |
| **Modulo genitore** | `bsp_sensor_analog` (questo modulo) | [`bsp_physical_inputs`](bsp_physical_inputs.md) |
| **Filtraggio** | Nessuno (lettura oneshot singola) | Media mobile a 5 campioni, soglia adattiva |
| **Calibrazione** | Nessuna | Schema di adattamento lineare o di adattamento di curva dell'ADC |
| **Consumatore dell'output** | `ESP3DSensor` → `[ESP210]` / WebSocket | `potentiometer_read_cb` → LVGL `LV_EVENT_POTENTIOMETER_CHANGED` |
| **Flag di build** | `SENSOR_ANALOG=ON` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE=1` |
| **Può coesistere** | Sì, su canali ADC separati | Sì, su canali ADC separati |

---

## Esempio di utilizzo

Configurazione minima a livello di scheda (pattern usato in `board_init.c`):

```c
#include "sensor_analog.h"
#include "customizations/sensor_analog/customizations.h"

static const sensor_analog_config_t analog_sensor_cfg = {
    .adc_unit     = ADC_UNIT_1,
    .adc_channel  = ADC_CHANNEL_0,            // GPIO1 on ESP32-S3
    .adc_atten    = ADC_ATTEN_DB_12,           // 0–3.9 V input range (ESP32)
    .adc_bitwidth = ADC_BITWIDTH_12,           // 12-bit resolution (0–4095)
    .converter    = SENSOR_ANALOG_CONVERTER_FN,
    .unit         = SENSOR_ANALOG_UNIT_STR,
};

// Called from board_init(), guarded by #if ESP3D_SENSOR_ANALOG_FEATURE
esp_err_t ret = sensor_analog_configure(&analog_sensor_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("Analog sensor init failed: %d", ret);
    return ret;
}

// Direct read (normally done automatically by ESP3DSensor::handle()):
sensor_analog_data_t data;
ret = sensor_analog_read(&data);
if (ret == ESP_OK && data.valid) {
    esp3d_log("Sensor: raw=%d, value=%.2f %s",
              data.raw, data.value, sensor_analog_get_unit());
}
```

---

## Vincoli e limitazioni

| Vincolo | Dettaglio |
|---|---|
| **Singleton** | Un solo canale ADC per build. Una seconda chiamata a `sensor_analog_configure()` viene accettata silenziosamente (restituisce `ESP_OK`) senza ri-inizializzare: vince la prima configurazione. |
| **Nessun filtro** | Singola lettura oneshot per ogni chiamata a `sensor_analog_read()`. I segnali rumorosi dovrebbero essere mediati all'interno della funzione di conversione o nel livello applicativo. |
| **ADC_UNIT_2 + Wi-Fi** | `ADC_UNIT_2` non è disponibile mentre il Wi-Fi è attivo su ESP32 (limitazione dell'hardware). Usa `ADC_UNIT_1` in tutte le build con la rete attiva. |
| **Non sicuro per ISR** | `adc_oneshot_read()` non deve essere chiamato da un contesto di interrupt. Chiama `sensor_analog_read()` solo dal contesto di un task. |
| **Impronta di memoria** | Tre variabili statiche (`_config` ≈ 28 byte, `_is_initialized`, `_adc_handle`); nessuna allocazione sull'heap dopo `sensor_analog_configure()`. |
| **Esclusività del tipo di sensore** | Il sistema di build impone esattamente un tipo di sensore (`SENSOR_DHT`, `SENSOR_BMP280` o `SENSOR_ANALOG`) per immagine del firmware. |

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [`bsp_physical_inputs`](bsp_physical_inputs.md) | Driver BSP fratello; `phy_potentiometer` usa lo stesso periferale ADC per l'input dell'interfaccia invece che per la telemetria. |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | `board_init()` chiama `sensor_analog_configure()` quando `ESP3D_SENSOR_ANALOG_FEATURE=1`. |
| [`bsp`](bsp.md) | Modulo BSP principale che raggruppa tutti i sotto-moduli dei driver hardware. |
