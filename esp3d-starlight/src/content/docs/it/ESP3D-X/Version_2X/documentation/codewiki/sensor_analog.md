---
title: "sensor_analog — driver di sensore analogico (ADC Oneshot)"
---

# sensor_analog — driver di sensore analogico (ADC Oneshot)

Driver hardware di basso livello che incapsula l'API **ADC oneshot** di ESP-IDF per l'input di sensori analogici generici.  
Posizione: `hardware/common/drivers/sensor_analog/`

> **Stato della build:** il flag `SENSOR_ANALOG` viene compilato e testato in fase di linking ma **non è abilitato in alcun `CMakeLists.txt` di scheda attualmente presente**. Rappresenta un lavoro preparatorio riservato per i futuri hardware di sensori ESP3D-X.  
> Per la facciata di livello superiore che sceglie tra `sensor_analog`, `sensor_dht` e `sensor_bmp280` in fase di compilazione, consulta [sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md).

---

## Indice

1. [Scopo e ambito](#1-scopo-e-ambito)
2. [Architettura del modulo](#2-architettura-del-modulo)
3. [Struttura dei file](#3-struttura-dei-file)
4. [Strutture dati](#4-strutture-dati)
5. [API pubblica](#5-api-pubblica)
6. [Flusso dei dati](#6-flusso-dei-dati)
7. [Interazione tra i componenti](#7-interazione-tra-i-componenti)
8. [Integrazione: facciata ESP3DSensor](#8-integrazione-facade-esp3dsensor)
9. [sensor_analog vs phy_potentiometer](#9-sensor_analog-rispetto-a-phy_potentiometer)
10. [ Collegamenti di build e flag di funzionalità](#10-collegamenti-di-build-e-flag-delle-funzionalità)
11. [Vincoli ESP32](#11-vincoli-di-esp32)
12. [Esempio di utilizzo](#12-esempio-di-utilizzo)
13. [File principali](#13-file-principali)
14. [Documentazione correlata](#14-documentazione-correlata)

---

## 1. Scopo e ambito

`sensor_analog` è un **driver ADC oneshot minimale e generico** per leggere un singolo canale analogico e convertire il valore intero grezzo dell'ADC in un valore float con significato fisico.

Obiettivi di progettazione:
- **Wrapper sottile** attorno a `esp_adc/adc_oneshot.h` — nessuna filtratura, nessuna calibrazione, nessun task interno.
- **Indipendente dalla scheda** — unità ADC, canale, attenuazione e ampiezza in bit sono tutti parametri di esecuzione.
- **Iniezione del convertitore** — una `sensor_analog_converter_fn_t` fornita dall'utente converte il codice ADC grezzo nell'unità del sensore (°C, V, %, ecc.) senza accoppiare il driver a un hardware di sensore specifico.
- **Sicuro per la memoria** — usa una sola istanza statica; nessuna allocazione sull'heap.

È uno dei tre driver di sensore che possono essere compilati in una build ESP3D-X; gli altri due sono `sensor_dht` (one-wire, DHT11/DHT22) e `sensor_bmp280` (I2C, BMP280/BME280). Ne viene selezionato esattamente uno per build tramite CMake.

---

## 2. Architettura del modulo

```mermaid
graph TD
    subgraph "Livello applicativo"
        A[Facade ESP3DSensor<br/>main/modules/sensors/]
    end

    subgraph "Driver sensor_analog"
        B["sensor_analog_configure()"]
        C["sensor_analog_read()"]
        D["sensor_analog_deinit()"]
        E["sensor_analog_get_unit()"]
        F[Stato statico<br/>_config · _adc_handle · _is_initialized]
    end

    subgraph "Driver ADC ESP-IDF"
        G[adc_oneshot_new_unit]
        H[adc_oneshot_config_channel]
        I[adc_oneshot_read]
        J[adc_oneshot_del_unit]
    end

    subgraph "Inizializzazione scheda / BSP"
        K[Configurazione specifica della scheda<br/>sensor_analog_config_t]
        L["fn di conversione<br/>(float(*)(int) fornita dall'utente)"]
    end

    K -->|"sensor_analog_configure(config)"| B
    B --> G
    B --> H
    B --> F
    A -->|"sensor_analog_read(&data)"| C
    C --> I
    C --> L
    D --> J
    D --> F
    A -->|"sensor_analog_get_unit()"| E
    E --> F
```

---

## 3. Struttura dei file

```
hardware/common/drivers/sensor_analog/
├── CMakeLists.txt           # IDF component: requires esp3d_log, esp_adc
├── sensor_analog_config.h   # sensor_analog_config_t, sensor_analog_data_t, converter fn type
├── sensor_analog.h          # Public API declarations
└── sensor_analog.c          # Implementation (static single-instance)
```

### CMakeLists.txt

```cmake
idf_component_register(
    SRCS "sensor_analog.c"
    INCLUDE_DIRS .
    REQUIRES esp3d_log esp_adc
)
```

Il componente è **escluso dalla build** a meno che `SENSOR_ANALOG` non sia `ON` (`cmake/features.cmake`, righe 242–256).

---

## 4. Strutture dati

### `sensor_analog_converter_fn_t`

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

Callback fornita dall'utente che converte il valore intero grezzo dell'ADC (0–4095 per 12 bit) in un valore fisico nell'unità naturale del sensore. Passa `NULL` per usare il codice ADC grezzo convertito in `float` senza modifiche.

**Esempi:**

```c
// 12-bit ADC → voltage (0–3.3 V with ADC_ATTEN_DB_12)
float adc_to_volts(int raw) {
    return raw * (3.3f / 4095.0f);
}

// NTC thermistor: simplified linear approximation
float adc_to_celsius(int raw) {
    return raw * 0.0806f - 10.0f;
}

// 0–100 % scale (e.g. light level)
float adc_to_percent(int raw) {
    return (raw / 4095.0f) * 100.0f;
}
```

---

### `sensor_analog_config_t`

Configurazione passata una volta a `sensor_analog_configure()`. Copiata in memoria statica — chi chiama non deve conservare la struct dopo il ritorno della chiamata.

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `adc_unit` | `adc_unit_t` | Unità hardware dell'ADC (`ADC_UNIT_1` o `ADC_UNIT_2`) |
| `adc_channel` | `adc_channel_t` | Canale ADC mappato sul pin GPIO del sensore |
| `adc_atten` | `adc_atten_t` | Attenuazione in ingresso (`ADC_ATTEN_DB_0` … `ADC_ATTEN_DB_12`) |
| `adc_bitwidth` | `adc_bitwidth_t` | Risoluzione dell'ADC (`ADC_BITWIDTH_12` → intervallo 0–4095) |
| `converter` | `sensor_analog_converter_fn_t` | Callback di conversione, oppure `NULL` per l'output grezzo in `float` |
| `unit` | `const char *` | Stringa dell'unità visualizzata (ad es. `"C"`, `"V"`, `"%"`) |

**Attenuazione e intervallo di tensione di ingresso utilizzabile (ESP32, ADC1):**

| `adc_atten` | Intervallo di ingresso utilizzabile |
|---|---|
| `ADC_ATTEN_DB_0` | 0 – ~950 mV |
| `ADC_ATTEN_DB_2_5` | 0 – ~1250 mV |
| `ADC_ATTEN_DB_6` | 0 – ~1750 mV |
| `ADC_ATTEN_DB_12` | 0 – ~3100 mV *(la più comune; copre i sensori 0–3,3 V)* |

---

### `sensor_analog_data_t`

Struttura di output popolata da `sensor_analog_read()`.

| Campo | Tipo | Descrizione |
|-------|------|-------------|
| `valid` | `bool` | `true` solo dopo una lettura e una conversione dell'ADC riuscita |
| `raw` | `int` | Valore intero grezzo dell'ADC (0–4095 per 12 bit) |
| `value` | `float` | `converter(raw)` se è impostata una callback di conversione; `(float)raw` altrimenti |

---

## 5. API pubblica

Tutti i simboli sono dichiarati in `sensor_analog.h` con guardie `extern "C"`, il che rende il driver chiamabile sia in C sia in C++.

---

### `sensor_analog_configure`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Inizializza l'unità oneshot ADC di ESP-IDF e configura il canale selezionato.

**Comportamento:**
- **Idempotente.** Se è già stata inizializzata, registra un messaggio e restituisce `ESP_OK` — nessuna nuova inizializzazione.
- Copia `*config` nell'area di memoria statica (`_config`).
- Crea un `adc_oneshot_unit_handle_t` tramite `adc_oneshot_new_unit()`.
- Configura il canale tramite `adc_oneshot_config_channel()`. In caso di errore, rilascia l'handle dell'unità e restituisce l'errore.

| Parametro | Direzione | Note |
|-----------|-----------|-------|
| `config` | in | Puntatore a un `sensor_analog_config_t` compilato. Non deve essere `NULL`. |

**Restituisce:** `ESP_OK`, `ESP_ERR_INVALID_ARG` (config null) oppure un codice di errore ADC di ESP-IDF.

---

### `sensor_analog_read`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Esegue una singola lettura ADC oneshot e popola `*data`.

**Comportamento:**
- All'ingresso reimposta `data->valid = false`, `data->raw = 0`, `data->value = 0.0f`.
- Restituisce `ESP_ERR_INVALID_STATE` se viene chiamato prima di `sensor_analog_configure()`.
- Chiama `adc_oneshot_read()` con l'handle del canale memorizzato.
- Se è stato fornito un `converter`, memorizza `converter(raw)` in `data->value`; altrimenti memorizza `(float)raw`.
- Imposta `data->valid = true` solo in caso di successo completo.

| Parametro | Direzione | Note |
|-----------|-----------|-------|
| `data` | out | Puntatore a `sensor_analog_data_t` da compilare. Non deve essere `NULL`. |

**Restituisce:** `ESP_OK`, `ESP_ERR_INVALID_ARG` (dati null), `ESP_ERR_INVALID_STATE` (non inizializzato) oppure un codice di errore di lettura ADC.

---

### `sensor_analog_get_unit`

```c
const char *sensor_analog_get_unit(void);
```

Restituisce la stringa `unit` memorizzata nella configurazione, oppure `""` se il driver non è inizializzato o se `config.unit` era `NULL`.

---

### `sensor_analog_deinit`

```c
void sensor_analog_deinit(void);
```

Rilascia l'handle dell'unità oneshot dell'ADC e azzera tutto lo stato statico. È possibile chiamarlo anche quando non è inizializzato (no-op).

---

## 6. Flusso dei dati

```mermaid
sequenceDiagram
    participant BSP as BSP della scheda / Init
    participant SA as sensor_analog
    participant ADC as ESP-IDF ADC oneshot
    participant SVC as ESP3DSensor Facade

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit(unit_id)
    ADC-->>SA: adc_handle
    SA->>ADC: adc_oneshot_config_channel(channel, atten, bitwidth)
    ADC-->>SA: ESP_OK
    SA-->>BSP: ESP_OK (_is_initialized = true)

    loop Polling ogni N ms (da NVS esp3d_sensor_interval, valore predefinito 30 000 ms)
        SVC->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(adc_handle, channel)
        ADC-->>SA: raw_value (int, 0-4095)
        SA->>SA: data.value = converter(raw) OR (float)raw
        SA-->>SVC: ESP_OK · data.valid=true · data.raw · data.value
        SVC->>SVC: Normalizzazione in ESP3DSensorData
        SVC->>SVC: Richiamare la callback registrata (esp3d_sensor_cb_t)
    end

    BSP->>SA: sensor_analog_deinit()
    SA->>ADC: adc_oneshot_del_unit(adc_handle)
    SA->>SA: _is_initialized = false · _adc_handle = NULL
```

---

## 7. Interazione tra i componenti

```mermaid
graph LR
    subgraph "Sistema di compilazione"
        CM["cmake/features.cmake<br/>SENSOR_ANALOG ON<br/>→ ESP3D_SENSOR_ANALOG_FEATURE"]
        SC["cmake/sanity_check.cmake<br/>Esattamente un tipo di sensore"]
    end

    subgraph "Driver Layer (C)"
        SA["sensor_analog<br/>hardware/common/drivers/sensor_analog/"]
        LOG["esp3d_log<br/>components/esp3d_log/"]
        ADCIDF["esp_adc<br/>(integrato in ESP-IDF)"]
    end

    subgraph "Application Layer (C++)"
        ESP3DS["ESP3DSensor<br/>main/modules/sensors/esp3d_sensor.cpp"]
        CMD210["[ESP210] comando<br/>main/core/commands/esp210.cpp"]
        NVS["NVS: esp3d_sensor_interval<br/>tramite ESP3DSettings"]
    end

    CM --> SA
    SC --> CM
    SA --> LOG
    SA --> ADCIDF
    ESP3DS -->|"#if ESP3D_SENSOR_ANALOG_FEATURE"| SA
    CMD210 --> ESP3DS
    NVS --> ESP3DS
```

`sensor_analog` non ha **alcuna dipendenza** da LVGL, dai task FreeRTOS, dai servizi di rete o dal sistema osservabile ESP3DValues. È un driver C puro con memoria statica, chiamabile da qualsiasi contesto senza rischiare i vincoli di concorrenza di LVGL.

---

## 8. Integrazione: facade ESP3DSensor

`sensor_analog` viene utilizzato esclusivamente tramite la facade C++ `ESP3DSensor` in `main/modules/sensors/`. Per l'architettura completa della facade — modello di polling, stato dell'integrazione con `ESP3DValues`, comandi `[ESP210]`/`[ESP420]` e record TXT `sensor` mDNS — vedi **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)**.

Il ramo di compilazione rilevante all'interno di `esp3d_sensor.cpp`:

```cpp
// Simplified from esp3d_sensor.cpp — doRead()
#if defined(ESP3D_SENSOR_ANALOG_FEATURE)
    sensor_analog_data_t d;
    esp_err_t ret = sensor_analog_read(&d);
    if (ret == ESP_OK && d.valid) {
        _data.analog       = d.value;
        _data.analog_valid = true;
    }
    return ret;
```

La facade normalizza il risultato in una struct `ESP3DSensorData` unificata. `getDataString()` lo formatta quindi in stringhe come `"12.3[V]"` per le risposte di `[ESP210]` e `[ESP420]`.

> **Nessuna integrazione con `ESP3DValues`.** A differenza dello stato WiFi o dei dati di posizione, le letture dei sensori non vengono inviate al sistema di valori osservabili. Nessuna schermata LVGL attualmente si sottoscrive ai dati dei sensori. Aggiungere una tessera dell'interfaccia richiedrebbe una nuova voce `ESP3DValuesIndex`: questo collegamento non esiste oggi.

---

## 9. `sensor_analog` rispetto a `phy_potentiometer`

Entrambi i driver usano `esp_adc/adc_oneshot.h` per leggere un pin GPIO analogico. Sono **driver indipendenti** che servono scopi e consumatori diversi.

```mermaid
graph LR
    subgraph "sensor_analog - sensore ambientale"
        SA1[Lettura singola one-shot]
        SA2[Funzione di conversione opzionale]
        SA3[Nessun filtro]
        SA4[Nessuna calibrazione ADC]
        SA5[Stringa dell'unità per la visualizzazione]
        SA6[Utilizzatore: ESP3DSensor / ESP210]
    end

    subgraph "phy_potentiometer - dispositivo di input dell'interfaccia"
        PP1[1-3 campioni per polling]
        PP2[Filtro a media mobile a 5 campioni]
        PP3["Calibrazione ADC (adattamento lineare / a curva per chip)"]
        PP4[Soglia di variazione adattiva: 8-15 unità ADC]
        PP5[Rilevamento di inattività: finestra di 2 s]
        PP6[Consumatore: LVGL potentiometer_read_cb]
        PP7[Emette LV_EVENT_POTENTIOMETER_CHANGED]
    end
```

| Aspetto | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Uso principale** | Sensori generici: temperatura, tensione, luce | Manopola fisica di override della velocità di avanzamento / velocità |
| **Filtraggio** | Nessuno | Media mobile (5 campioni) + soglia adattiva |
| **Calibrazione ADC** | Nessuna | `adc_cali_scheme` — adattamento lineare (ESP32) o adattamento a curva (ESP32-S3) |
| **Tipo di output** | Valore fisico `float` + intero grezzo | Intero ADC grezzo filtrato (0–4095) |
| **Consumatore** | Facciata `ESP3DSensor` | LVGL `lv_indev_t` (potentiometer_read_cb) |
| **Scheda** | Qualsiasi (quando `SENSOR_ANALOG` è ON) | `pibot_pendant_v1_0` |
| **Protezione della funzionalità** | `SENSOR_ANALOG` (attualmente OFF ovunque) | Sempre ON per il BSP pibot_pendant_v1_0 |
| **Percorso** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |

> **Importante:** `potentiometer_read_cb` in `boards/pibot_pendant_v1_0/components/bsp/board_init.c` chiama `phy_potentiometer_read()`, **non** `sensor_analog_read()`. I due driver non condividono lo stato.

---

## 10. Collegamenti di build e flag delle funzionalità

```mermaid
flowchart TD
    A["CMakeLists.txt della scheda<br/>OPTION(SENSOR_SERVICE OFF)<br/>OPTION(SENSOR_ANALOG OFF)"]
    B["cmake/features.cmake"]
    C["#define ESP3D_SENSOR_FEATURE<br/>#define ESP3D_SENSOR_ANALOG_FEATURE"]
    D["Componente escluso dalla build<br/>(features.cmake righe 242-256)"]
    E["cmake/sanity_check.cmake<br/>Esattamente UNA di SENSOR_DHT /<br/>SENSOR_BMP280 / SENSOR_ANALOG deve essere ON"]
    F["main/CMakeLists.txt<br/>modules/sensors/ incluso"]
    G["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE"]
    H["sensor_analog.c"]

    A -->|configurazione cmake| B
    B -->|"SENSOR_SERVICE ON + SENSOR_ANALOG ON"| C
    B -->|"SENSOR_ANALOG OFF"| D
    C --> E
    C --> F
    F --> G
    G --> H
```

| Flag CMake | Effetto |
|---|---|
| `SENSOR_SERVICE OFF` *(predefinito per tutte le schede)* | Sottosistema sensori interamente escluso; `sensor_analog` non compilato |
| `SENSOR_SERVICE ON` + `SENSOR_ANALOG ON` | Componente `sensor_analog` incluso; `ESP3D_SENSOR_ANALOG_FEATURE` definito |
| Più flag di tipo di sensore `ON` contemporaneamente | Errore di build sollevato da `cmake/sanity_check.cmake` righe 186–201 |

**Intervallo di polling NVS:** `esp3d_sensor_interval` (predefinito 30 000 ms, definito in `main/core/includes/esp3d_settings_defs.inc` righe 717–722). Regolabile in tempo reale tramite `[ESP401]` senza flashare di nuovo.

---

## 11. Vincoli di ESP32

### Istanza statica singola

`sensor_analog.c` utilizza tre variabili statiche a livello di modulo:

```c
static sensor_analog_config_t _config;
static bool _is_initialized = false;
static adc_oneshot_unit_handle_t _adc_handle = NULL;
```

**Solo un canale di sensore analogico può essere attivo per binario.** Questo è rafforzato dal sistema di build (esattamente un tipo di sensore per build) e dalla guardia di inizializzazione idempotente.

### Conflitto ADC2 / WiFi

L'ADC2 dell'ESP32 è condiviso con il percorso hardware RF del WiFi e **non può essere usato in modo affidabile mentre il WiFi è attivo**. Seleziona sempre `ADC_UNIT_1` in `sensor_analog_config_t` quando il WiFi è abilitato.

### Nessuna allocazione nell'heap

`sensor_analog_configure()` usa solo struct di configurazione ESP-IDF locali nello stack. L'unica risorsa persistente (`_adc_handle`) è un puntatore opaco nel pool interno del driver ADC di ESP-IDF — nel driver stesso non viene chiamata alcuna `malloc()`. Ciò soddisfa il requisito del progetto di evitare l'allocazione dinamica nei driver hardware.

### Sicurezza dei thread

Non **c'è alcun mutex** che protegge `_is_initialized`, `_adc_handle` o `_config`. Il driver presume che:

1. `sensor_analog_configure()` venga chiamato una sola volta all'inizializzazione della scheda, prima che inizino eventuali task FreeRTOS che chiamano `sensor_analog_read()`.
2. `sensor_analog_read()` venga chiamato da un singolo contesto (il ciclo network-tick che gestisce `ESP3DSensor::handle()`).
3. `sensor_analog_deinit()` venga chiamato solo durante una sequenza di arresto controllata, mai in parallelo con `sensor_analog_read()`.

Se l'accesso concorrente diventa necessario, aggiungi uno spinlock `portMUX_TYPE` nei punti di chiamata: non modificare il driver stesso.

---

## 12. Esempio di utilizzo

```c
#include "sensor_analog.h"

// ── Converter function ────────────────────────────────────────────────────────
// 12-bit ADC (0–4095), ADC_ATTEN_DB_12 (0–3.1 V), 3.3 V supply
// NTC voltage divider, simplified linear fit:
static float ntc_to_celsius(int raw) {
    float voltage = raw * (3.3f / 4095.0f);
    return (voltage - 0.5f) * 100.0f;  // Example only — replace with real curve
}

// ── Board init (called once, before tasks start) ──────────────────────────────
void board_init_temperature_sensor(void) {
    sensor_analog_config_t cfg = {
        .adc_unit     = ADC_UNIT_1,
        .adc_channel  = ADC_CHANNEL_6,    // GPIO34 on ESP32
        .adc_atten    = ADC_ATTEN_DB_12,  // Covers 0–3.1 V
        .adc_bitwidth = ADC_BITWIDTH_12,  // 0–4095 range
        .converter    = ntc_to_celsius,
        .unit         = "C",
    };

    esp_err_t ret = sensor_analog_configure(&cfg);
    if (ret != ESP_OK) {
        esp3d_log_e("Temperature sensor init failed: %d", ret);
    }
}

// ── Polling read (called from ESP3DSensor::doRead() on the polling interval) ──
void read_temperature_sensor(void) {
    sensor_analog_data_t data;
    esp_err_t ret = sensor_analog_read(&data);
    if (ret == ESP_OK && data.valid) {
        esp3d_log("Temperature: %.1f [%s]  raw=%d",
                  data.value,
                  sensor_analog_get_unit(),
                  data.raw);
    } else {
        esp3d_log_e("Temperature read error: %d", ret);
    }
}
```

## 13. File principali

| File | Ruolo |
|---|---|
| `hardware/common/drivers/sensor_analog/sensor_analog_config.h` | `sensor_analog_config_t`, `sensor_analog_data_t`, `sensor_analog_converter_fn_t` |
| `hardware/common/drivers/sensor_analog/sensor_analog.h` | API pubblica (`configure`, `read`, `get_unit`, `deinit`) |
| `hardware/common/drivers/sensor_analog/sensor_analog.c` | Implementazione — istanza singola statica, ADC oneshot |
| `hardware/common/drivers/sensor_analog/CMakeLists.txt` | Componente IDF; richiede `esp3d_log`, `esp_adc` |
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Facade `ESP3DSensor`; chiama `sensor_analog_configure()` e `sensor_analog_read()` |
| `cmake/features.cmake` | Mappa il flag `SENSOR_ANALOG` → `ESP3D_SENSOR_ANALOG_FEATURE`; esclude il componente quando è OFF |
| `cmake/sanity_check.cmake` | Impone esattamente un driver di sensore per build (righe 186–201) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — ottiene/imposta l'intervallo di polling del sensore, ottiene la lettura corrente |
| `main/core/includes/esp3d_settings_defs.inc` | Definizione NVS `esp3d_sensor_interval` (righe 717–722, valore predefinito 30 000 ms) |
| `hardware/common/drivers/phy_potentiometer/phy_potentiometer.c` | Driver separato della manopola — **non correlato** a `sensor_analog` |

---

## 14. Documentazione correlata

- **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)** — La facade `ESP3DSensor`, tutti e tre i tipi di driver di sensore, il modello di polling, i comandi `[ESP210]`/`[ESP420]`, il record TXT `sensor` mDNS e lo stato dell'integrazione con `ESP3DValues`.
- **[esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)** — Livelli delle macro `esp3d_log` / `esp3d_log_e` e configurazione del backend utilizzati in tutto questo driver.
- **[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)** — Vincoli di frammentazione dell'heap rilevanti per tutti i driver hardware ESP32.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — Tastiera virtuale LVGL e gestione dell'input (consumatore di `phy_potentiometer`, non di `sensor_analog`).
- **[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)** — Architettura dei driver dei pannelli SPI / I80 / RGB per contestualizzare il più ampio livello di driver BSP.
