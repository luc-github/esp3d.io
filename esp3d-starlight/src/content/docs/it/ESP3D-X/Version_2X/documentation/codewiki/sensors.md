---
title: "Modulo sensori"
---

# Modulo sensori

Guarda: `ESP3D_SENSOR_FEATURE` (opzione CMake `SENSOR_SERVICE`)

> **Stato: dormiente / non incluso nei prodotti distribuiti.** `SENSOR_SERVICE` è completamente collegato tramite `cmake/features.cmake` e `cmake/sanity_check.cmake`, e il codice di runtime (`main/modules/sensors/`, `[ESP210]`, impostazioni `[ESP400]/[ESP401]`, il record TXT `sensor` mDNS) è completo e compilabile — ma **nessun `CMakeLists.txt` o `variants.py` di una scheda imposta attualmente `SENSOR_SERVICE` a `ON`**. Si tratta di lavoro preparatorio riservato per un futuro porting di ESP3D-X con hardware di sensing, non di un bug o di una dimenticanza. Nulla di quanto qui descritto si applica ad alcuno SKU attualmente in distribuzione.

---

## Introduzione

Il modulo Sensors (`main/modules/sensors/`) fornisce un'interfaccia unificata per leggere dati ambientali da uno dei diversi driver hardware di sensore compilati nel firmware a tempo di compilazione. Un unico oggetto globale `esp3d_sensor` gestisce il sensore selezionato, si occupa del polling periodico, formatta l'output per il comando `[ESP210]` e notifica le callback registrate a ogni lettura riuscita.

Il modulo è un'**astrazione a driver singolo selezionata a tempo di compilazione**: esattamente un driver di sensore viene compilato per ogni build, scelto tramite le opzioni CMake `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` (imposto in `cmake/sanity_check.cmake:186-201`). Fa parte del gruppo [Archiviazione e configurazione](filesystem.md) insieme ai moduli del filesystem, del servizio di aggiornamento e dei file di configurazione, perché l'intervallo di polling è un'impostazione persistente supportata da NVS tramite [`ESP3DSettings`](Core_Platform_and_Infrastructure.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    A[ESP3DX::begin\nmain/core/esp3d_x.cpp] --> B[esp3d_sensor.begin]
    B --> J[ESP3DSettings - NVS\nesp3d_sensor_interval\npredefinito 30 000 ms]
    J --> B

    B --> C{SENSOR_TYPE\nopzione CMake}
    C -->|SENSOR_DHT| D[Driver One-wire DHT\nhardware/common/drivers/sensor_dht]
    C -->|SENSOR_BMP280| E[Driver I²C BMP280 / BME280\nhardware/common/drivers/sensor_bmp280]
    C -->|SENSOR_ANALOG| G[Driver sensor_analog\nhardware/common/drivers/sensor_analog]

    G --> H[Unità Oneshot ADC di ESP-IDF]
    H --> I[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]

    K[Tick del servizio di rete\nesp3d_x_network.cpp] --> L[esp3d_sensor.handle]
    L --> M{Intervallo trascorso?}
    M -->|sì| N[doRead\nramificato in fase di compilazione\nnessun dispatch a runtime]
    N --> O[ESP3DSensorData]
    O --> P[callback esp3d_sensor_cb_t\nchiamata in modo sincrono]
    O --> Q[getDataString\nad es. 24.5C 65.2%]
    P --> R[Azione definita dal chiamante\nad es. invio a esp3d_values\no WebSocket]
    Q --> T[Gestore comandi ESP210\ntipo + intervallo + lettura]
```

---

## Diagramma dei componenti

```mermaid
classDiagram
    class ESP3DSensorData {
        +bool valid
        +float temperature
        +bool temperature_valid
        +float humidity
        +bool humidity_valid
        +float pressure
        +bool pressure_valid
        +float analog_value
        +bool analog_valid
        +int analog_raw
    }

    class ESP3DSensor {
        -bool _started
        -uint32_t _interval
        -int64_t _lastReadTime
        -ESP3DSensorData _data
        -esp3d_sensor_cb_t _callback
        -void* _callbackCtx
        -char _dataString[128]
        +begin() bool
        +end() void
        +handle() void
        +started() bool
        +interval() uint32_t
        +setInterval(uint32_t) void
        +readNow() bool
        +getData() const ESP3DSensorData&
        +getDataString() const char*
        +setCallback(cb, ctx) void
        +getModelString()$ const char*
        -doRead() bool
    }

    class sensor_analog_config_t {
        +adc_unit_t adc_unit
        +adc_channel_t adc_channel
        +adc_atten_t adc_atten
        +adc_bitwidth_t adc_bitwidth
        +sensor_analog_converter_fn_t converter
        +const char* unit
    }

    class sensor_analog_data_t {
        +bool valid
        +int raw
        +float value
    }

    ESP3DSensor *-- ESP3DSensorData : possiede (membro value)
    ESP3DSensor ..> sensor_analog_config_t : pre-configurato dal BSP prima di begin
    ESP3DSensor ..> sensor_analog_data_t : prodotto dal driver a ogni lettura
```

---

## Componenti principali

### `ESP3DSensorData` — Struct di lettura unificata

**File:** `main/modules/sensors/esp3d_sensor.h`

Una struct flat che rappresenta una singola lettura completa del sensore. Tutti i campi sono sempre presenti, indipendentemente dal driver compilato. I campi non prodotti dal driver attivo restano a `0.0f / 0` con il rispettivo flag `_valid` impostato a `false`.

| Campo | Tipo | Descrizione |
|---|---|---|
| `valid` | `bool` | `true` se la lettura più recente è riuscita nel complesso |
| `temperature` | `float` | Temperatura in °C |
| `temperature_valid` | `bool` | `true` per DHT11, DHT22, BMP280, BME280 |
| `humidity` | `float` | Umidità relativa in % |
| `humidity_valid` | `bool` | `true` per DHT11, DHT22, BME280 |
| `pressure` | `float` | Pressione atmosferica (unità definita dal driver) |
| `pressure_valid` | `bool` | `true` per BMP280, BME280 |
| `analog_value` | `float` | Lettura analogica convertita (ad es. tensione in V) |
| `analog_valid` | `bool` | `true` per il driver ANALOG |
| `analog_raw` | `int` | Valore ADC grezzo a 12 bit (solo driver ANALOG) |

---

### `ESP3DSensor` — Gestore dei sensori

**File:** `main/modules/sensors/esp3d_sensor.h` / `esp3d_sensor.cpp`

La classe di gestione centrale. Un'unica istanza globale `esp3d_sensor` è dichiarata alla fine dell'header. La classe è `final` e non copabile. Normalizza i risultati di qualsiasi driver compilato nella struct comune `ESP3DSensorData` — il consumatore non ha mai bisogno di sapere quale driver è stato compilato.

#### Ciclo di vita

```mermaid
stateDiagram-v2
    [*] --> Uninitialized
    Uninitialized --> Started : begin()\nlegge l'intervallo da NVS\ndriver preconfigurato da board_init
    Started --> Started : handle()\ndoRead periodico + callback se l'intervallo è scaduto
    Started --> Started : readNow()\nlettura immediata che ignora il timer dell'intervallo
    Started --> Uninitialized : end()
```

#### Riferimento dei metodi

| Metodo | Descrizione |
|---|---|
| `begin()` | Legge l'intervallo di polling da `ESP3DSettings` (chiave NVS `esp3d_sensor_interval`, predefinito 30 000 ms). Il driver di basso livello **deve** essere già configurato da `board_init`. Restituisce `true` in caso di successo. |
| `end()` | Interrompe il polling e azzera lo stato interno. |
| `handle()` | Poll non bloccante, limitato dall'intervallo. Chiamato dal tick del servizio di rete. Chiama `doRead()` se l'intervallo è scaduto, quindi esegue la callback in modo sincrono. |
| `readNow()` | Esegue una lettura immediata fuori dalla pianificazione normale dell'intervallo. Restituisce `true` in caso di successo. |
| `getData()` | Restituisce un riferimento `const` all'ultimo `ESP3DSensorData` in cache. |
| `getDataString()` | Formatta i dati come stringa compatibile con ESP210 (ad es. `"24.5[C] 65.2[%]"`). Restituisce un puntatore a un buffer statico interno di 128 byte — valido fino alla chiamata successiva. |
| `setCallback(cb, ctx)` | Registra una callback invocata dopo ogni lettura riuscita. Passa `nullptr` per deregistrarla. |
| `setInterval(ms)` | Cambia l'intervallo di polling a runtime. `0` disabilita il polling automatico (usa `readNow()` manualmente). |
| `getModelString()` | **Statico.** Ramificato a tempo di compilazione. Restituisce `"DHT11"`, `"DHT22"`, `"BMP280"`, `"BME280"` o `"ANALOG"`. |
| `started()` | Restituisce `true` se è attivo. |
| `interval()` | Restituisce l'intervallo di polling corrente in millisecondi. |

---

### `esp3d_sensor_cb_t` — Tipo di callback dei dati

```c
typedef void (*esp3d_sensor_cb_t)(const ESP3DSensorData &data, void *user_ctx);
```

Richiamato **in modo sincrono** dallo stesso contesto di esecuzione di `handle()` o `readNow()`: nessuna indirezione di tipo osservatore/sottoscrizione. Il modulo del sensore non fornisce alcuna integrazione con `ESP3DValuesIndex`; tale collegamento deve essere aggiunto dal chiamante se è necessaria la visualizzazione nell'interfaccia (vedi [Integrazione con ESP3DValues](#integrazione-di-esp3dvaluesindex--esp3d_values) sotto).

> ⚠️ **Vincolo LVGL:** se la callback modifica oggetti LVGL, deve essere chiamata dal Core 1 (il task LVGL). Usa il rilevamento delle modifiche prima di aggiornare i widget per evitare ridisegni non necessari.

---

## Tipi di sensore supportati

```mermaid
graph LR
    OPT[SENSOR_TYPE\nOpzione CMake] --> D1[SENSOR_DHT\nDHT11 / DHT22\none-wire]
    OPT --> D2[SENSOR_BMP280\nBMP280 / BME280\nI²C]
    OPT --> D3[SENSOR_ANALOG\nADC oneshot\n+ convertitore utente]
    D3 --> C1[sensor_analog_configure\nhardware/common/drivers/sensor_analog]
    D3 --> C2[sensor_analog_deinit]
    D3 --> C3[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]
```

Per build viene compilato **esattamente un** driver. `SENSOR_SERVICE` richiede la selezione di esattamente uno tra `SENSOR_DHT`, `SENSOR_BMP280` e `SENSOR_ANALOG`: requisito imposto in `cmake/sanity_check.cmake:186-201`.

| Flag CMake | Definizione di feature | Percorso del driver | Dati popolati |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`, `humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`, `pressure`, `humidity` (solo BME280) |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`, `analog_raw` |

### Driver DHT (`sensor_dht`)

Protocollo one-wire bit-banging su un singolo GPIO (`sensor_dht_config_t::data_pin`). Richiede una resistenza di pull-up esterna da 4,7 kΩ–10 kΩ. `sensor_dht_read()` è **bloccante (~4–5 ms)** e usa una sezione critica FreeRTOS (`portMUX`) per la lettura dei bit sensibile ai tempi.

> **Intervallo minimo di nuova lettura:** 1 s per DHT11, 2 s per DHT22. Un polling più veloce restituisce dati obsoleti o errori di lettura.

### Driver BMP280 / BME280 (`sensor_bmp280`)

Sensore I²C. `sensor_bmp280_configure()` esegue il probe del bus, legge l'ID del chip per rilevare automaticamente se si tratta di un BMP280 o di un BME280 e carica i dati di calibrazione. **Richiede che il bus I²C sia inizializzato** (ad es. tramite `bus_i2c_init()`) prima della chiamata. L'umidità viene popolata solo per il BME280: su un semplice BMP280 `ESP3DSensorData::humidity_valid` resta `false`.

### Driver analogico (`sensor_analog`)

Lettura ADC oneshot tramite `esp_adc/adc_oneshot.h` di ESP-IDF. Unità, canale, attenuazione e larghezza di bit configurabili. Un puntatore a funzione `sensor_analog_converter_fn_t` facoltativo converte il valore intero grezzo dell'ADC in un'unità fisica. Il campo `unit` in `sensor_analog_config_t` è una stringa di visualizzazione usata in `getDataString()`.

Per l'API completa del driver analogico, vedi [analog_sensor.md](analog_sensor.md).

#### `sensor_analog_config_t`

| Campo | Tipo | Descrizione |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` o `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | Canale ADC collegato al pin del sensore |
| `adc_atten` | `adc_atten_t` | Attenuazione in ingresso (incide sull'intervallo di tensione misurabile) |
| `adc_bitwidth` | `adc_bitwidth_t` | Risoluzione ADC (tipicamente a 12 bit su ESP32-S3) |
| `converter` | `sensor_analog_converter_fn_t` | `int grezzo → float`. Passa `NULL` per il passaggio diretto del valore grezzo. |
| `unit` | `const char*` | Etichetta dell'unità di visualizzazione, ad es. `"V"`, `"C"`, `"%"` |

#### Converter predefinito (`customizations/sensor_analog/customizations.h`)

```c
static inline float sensor_analog_converter(int raw_value) {
    return (float)raw_value * 3.9f / 4095.0f;
}
```

Converte l'intervallo ADC a 12 bit (0–4095) in 0–3,9 V. Sostituiscilo con una funzione specifica della scheda per convertire in temperatura, percentuale o in qualsiasi altra unità.

---

## Flusso dei dati

```mermaid
flowchart TD
    A[Pin hardware\nADC / One-wire / I²C] --> B[Driver di basso livello\nsensor_analog / sensor_dht / sensor_bmp280]
    B --> C[Struct dati del driver\nad es. sensor_analog_data_t]
    C --> D[ESP3DSensor::doRead\nramificato in fase di compilazione\nnessun dispatch a runtime\ncorrisponde a ESP3DSensorData]
    D --> E[ESP3DSensorData\nin cache nel membro _data]
    E --> F[getData\nriferimento const alla struct in cache]
    E --> G[getDataString\nbuffer statico da 128 byte\nad es. 24.5C 65.2% o 1.23V]
    E --> H[callback esp3d_sensor_cb_t\ninvocata in modo sincrono a ogni lettura]
    G --> I[Gestore comandi ESP210\ntipo + intervallo + lettura\ntesto semplice o JSON]
    I --> J[Trasporto attivo\nSeriale / BT / USB / WiFi]
    H --> K[Azione definita dal chiamante\nad es. esp3d_values.set_value\no push WebSocket]
```

---

## Inizializzazione e sequenza di polling

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin
    participant BSP as board_init (BSP)
    participant Drv as Driver di basso livello
    participant Mgr as ESP3DSensor
    participant NVS as ESP3DSettings (NVS)
    participant Tick as Tick di rete\nesp3d_x_network.cpp

    BSP->>Drv: sensor_*_configure(&config)
    Note over Drv: ADC / I²C / GPIO inizializzati\ndriver pronto per le letture

    Boot->>Mgr: esp3d_sensor.begin()
    Mgr->>NVS: readUint32(esp3d_sensor_interval)
    NVS-->>Mgr: _interval ms (predefinito 30 000)
    Mgr-->>Boot: true (_started = true)

    loop Ogni tick del servizio di rete
        Tick->>Mgr: esp3d_sensor.handle()
        Mgr->>Mgr: elapsed >= _interval?
        alt sì
            Mgr->>Drv: doRead() - chiamata di lettura del driver
            Drv-->>Mgr: struttura dati del driver
            Mgr->>Mgr: popola ESP3DSensorData
            Mgr->>Mgr: invoca _callback(_data, _callbackCtx)
        else no
            Mgr->>Mgr: no-op
        end
    end
```

---

## Integrazione di `ESP3DValuesIndex` / `esp3d_values`

**Nessuna per impostazione predefinita.** A differenza della maggior parte degli altri sottotemi (stato WiFi, stato della connessione, ecc.), il modulo dei sensori **non** registra un observable `ESP3DValuesIndex`. Non esiste una voce `sensor_*` nel sistema dei valori e nessuna schermata dell'interfaccia web o widget LVGL attualmente si sottoscrive ai dati dei sensori.

I dati dei sensori sono attualmente esposti solo tramite i comandi ESP e mDNS:

| Punto di esposizione | Dettaglio |
|---|---|
| `[ESP210]` | Ottiene/imposta l'intervallo di polling (l'impostazione è consentita solo all'amministratore); restituisce tipo + intervallo + valore corrente formattato come testo semplice o JSON (`main/core/commands/esp210.cpp:32`) |
| `[ESP400]` | Elenca `esp3d_sensor_interval` tra le impostazioni generali (`esp400.cpp:549`) |
| `[ESP401]` | Scrittura generica delle impostazioni; scrivendo `esp3d_sensor_interval` chiama anche `esp3d_sensor.setInterval(value32)` in tempo reale (`esp401.cpp:229-230`) |
| `[ESP420]` | Include la lettura corrente del sensore (o `"OFF"` se non avviato) nel dump delle informazioni del dispositivo (`esp420.cpp:868`) |
| Record TXT mDNS `sensor` | Annuncia il nome del modello compilato — vedi [Rete e servizi web](Network_and_Web_Services.md) |

Qualsiasi futura integrazione nell'interfaccia web (ad esempio una tessera nella schermata di stato) richiederebbe l'aggiunta di una nuova voce `ESP3DValuesIndex` e l'invio dei dati della callback in `esp3d_values`: tale collegamento non esiste ancora oggi. Vedi [values.md](values.md) per l'API del sistema di observable.

---

## Configurazione della build

```mermaid
flowchart LR
    A[CMakeLists.txt della scheda\nSENSOR_SERVICE=ON\nSENSOR_ANALOG=ON] --> B[cmake/features.cmake\nmappatura delle definizioni]
    B --> C[ESP3D_SENSOR_FEATURE\nESP3D_SENSOR_ANALOG_FEATURE]
    C --> D[sensor_analog.c compilato\nhardware/common/drivers/sensor_analog]
    C --> E[customizations/sensor_analog/customizations.h\nincluso per la funzione del convertitore]
    C --> F[main/modules/sensors/ incluso\nmain/CMakeLists.txt]
    C --> G[ESP3DSensor::doRead\nusa il ramo sensor_analog_read]
    H[cmake/sanity_check.cmake\nrighe 186-201] -->|viene imposto esattamente un tipo| C
```

| Flag CMake | Deve essere ON insieme a `SENSOR_SERVICE` | Driver compilato |
|---|---|---|
| `SENSOR_DHT` | Sì | DHT11/DHT22 one-wire |
| `SENSOR_BMP280` | Sì | BMP280/BME280 I²C |
| `SENSOR_ANALOG` | Sì | ADC oneshot + convertitore utente |
| _(nessuna impostato)_ | — | Respinto da `cmake/sanity_check.cmake` |

---

## Vincoli di memoria dell'ESP32

Il modulo dei sensori segue le regole del progetto sui vincoli di memoria:

- **Nessuna allocazione dinamica** in `handle()` o `doRead()` — tutti i buffer sono di dimensione fissa.
- `_dataString[128]` è un buffer membro di dimensione statica per `getDataString()`.
- `ESP3DSensorData` è un membro per valore all'interno di `ESP3DSensor` (risiede in `.bss`, nessun heap).
- La callback è un singolo puntatore a funzione — nessuna allocazione sull'heap per gli elenchi di subscriber.
- `sensor_analog_config_t` viene copiato nello storage statico interno del driver durante `sensor_analog_configure()` — nessuna allocazione a runtime dopo l'inizializzazione.

---

## File principali

| File | Ruolo |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Facciata `ESP3DSensor` — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | Driver one-wire DHT11/DHT22 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | Driver I²C BMP280/BME280 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | Driver ADC oneshot |
| `customizations/sensor_analog/customizations.h` | Convertitore ADC → tensione predefinito (`raw * 3.9 / 4095`) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — ottieni/imposta intervallo, ottieni la lettura corrente |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Integrazione generica per elenco/scrittura delle impostazioni |
| `main/core/commands/esp420.cpp` | `[ESP420]` dump delle informazioni del dispositivo |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` all'avvio |
| `main/modules/network/esp3d_x_network.cpp:107-109` | Tick di polling di `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | Impostazione NVS `esp3d_sensor_interval` (valore predefinito 30 000 ms) |
| `cmake/features.cmake` | Mappatura flag di funzionalità → define |
| `cmake/sanity_check.cmake:186-201` | Applicazione della regola "Esattamente un tipo di sensore" |

---

## Documentazione correlata

| Documento | Rilevanza |
|---|---|
| [analog_sensor.md](analog_sensor.md) | API completa del driver `sensor_analog` (configurazione ADC, deinit, struttura dati) |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | Tutti i driver hardware: display, touch, espansori IO, ingressi fisici |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings` (NVS), sistema osservabile `ESP3DValues` |
| [values.md](values.md) | API di `ESP3DValues` — necessaria se si aggiunge in futuro un'integrazione nell'interfaccia |
| [filesystem.md](filesystem.md) | Modulo fratello nel gruppo Storage & Configuration |
| [update_service.md](update_service.md) | Modulo fratello nel gruppo Storage & Configuration |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Record TXT `sensor` mDNS, trasporti di comunicazione |
| [bsp_board_initialization.md](bsp_board_initialization.md) | BSP `board_init()` — preconfigurazione del driver del sensore per scheda |


## Documenti di progettazione (repository)

- [sensors](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)
