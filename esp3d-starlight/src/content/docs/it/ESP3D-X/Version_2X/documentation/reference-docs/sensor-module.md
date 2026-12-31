---
title: "Modulo sensore — Riferimento"
---

Controllo: `ESP3D_SENSOR_FEATURE` (opzione CMake `SENSOR_SERVICE`)

---

> **Stato: inattivo / non in distribuzione.** `SENSOR_SERVICE` è completamente collegato tramite `cmake/features.cmake` e `cmake/sanity_check.cmake`, e il codice di runtime (`main/modules/sensors/`, `[ESP210]`, impostazioni `[ESP400]/[ESP401]`, record TXT `sensor` mDNS) è completo e compilabile — ma **nessun `CMakeLists.txt` o `variants.py` di una scheda imposta mai `SENSOR_SERVICE` (o `SENSOR_DHT`/`SENSOR_BMP280`/`SENSOR_ANALOG`) a `ON`**. Non compare affatto nella lista `OPTION()` del `CMakeLists.txt` di alcuna scheda (confermato da una ricerca nell'intero repository: solo `main/CMakeLists.txt` e i file `cmake/*.cmake` fanno riferimento alla variabile). Si tratta di lavoro preparatorio riservato per un futuro port di ESP3D-X con hardware per sensori (secondo il manutentore), non di un bug o di una dimenticanza. Nessuna parte di questo documento si applica a qualche SKU attualmente in distribuzione, incluso il PiBot CNC pendant.

---

## Tipi di sensore supportati

Per ogni build viene compilato **esattamente un** driver di sensore: `SENSOR_SERVICE` richiede la selezione di esattamente uno tra `SENSOR_DHT`, `SENSOR_BMP280`, `SENSOR_ANALOG` (imposto in `cmake/sanity_check.cmake:186-201`, "Enable exactly one of...").

| Tipo | Flag CMake | Define della funzionalità | Driver | Dati |
|---|---|---|---|---|
| DHT11 / DHT22 | `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | temperatura (°C), umidità (%) |
| BMP280 / BME280 | `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | temperatura, pressione, umidità (solo BME280) |
| Analogico (ADC) | `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | valore ADC grezzo + valore convertito tramite funzione dell'utente |

### Driver DHT

`hardware/common/drivers/sensor_dht/sensor_dht.h` / `.c` — protocollo one-wire implementato via bit-banging su un singolo GPIO (`sensor_dht_config_t::data_pin`), richiede un pull-up esterno da 4,7k–10k. `sensor_dht_read()` è bloccante (~4-5 ms) e usa una sezione critica di FreeRTOS (`portMUX`) per la lettura dei bit sensibile ai tempi. Intervallo minimo di nuova lettura: 1 s (DHT11) / 2 s (DHT22): un polling più rapido restituisce dati obsoleti o errori di lettura.

### Driver BMP280/BME280

`hardware/common/drivers/sensor_bmp280/sensor_bmp280.h` / `.c` — sensore I2C; `sensor_bmp280_configure()` esegue il probe del bus, legge l'ID del chip per rilevare automaticamente se si tratta di un BMP280 o di un BME280 e carica i dati di calibrazione. Richiede che il bus I2C sia già inizializzato (ad esempio tramite `bus_i2c_init()`) prima della chiamata. L'umidità viene valorizzata solo per il BME280 (`sensor_bmp280_data_t`/`ESP3DSensorData::humidity_valid` resta false sul BMP280 semplice — `esp3d_sensor.cpp:123-126`).

### Driver analogico

`hardware/common/drivers/sensor_analog/sensor_analog.h` / `.c` — lettura ADC oneshot (`esp_adc/adc_oneshot.h`) su unità/canale/attenuazione/larghezza di bit configurabili, con un puntatore a funzione `sensor_analog_converter_fn_t` facoltativo per convertire il codice ADC grezzo in un'unità fisica (temperatura, tensione, %, ...); `unit` è una stringa di visualizzazione impostata in `sensor_analog_config_t`.

---

## Architettura del driver

```
ESP3DSensor (main/modules/sensors/esp3d_sensor.h/.cpp)   ← single C++ facade, one instance: esp3d_sensor
        |
        | doRead()  — #if-selected at compile time, only one branch compiled in
        v
sensor_dht_read() | sensor_bmp280_read() | sensor_analog_read()   ← C driver, board-specific pin config
```

- `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h:69`) è l'unica facade, indipendentemente dal driver compilato. Normalizza i risultati in un'unica struct `ESP3DSensorData` (`esp3d_sensor.h:32-43`: campi temperatura/umidità/pressione/analogico, ciascuno con un flag `_valid`; i campi non applicabili al tipo di sensore compilato restano `false`).
- Il driver di basso livello deve già essere configurato (`sensor_dht_configure()` / `sensor_bmp280_configure()` / `sensor_analog_configure()`) dal codice di inizializzazione della scheda prima che venga chiamato `ESP3DSensor::begin()`: `ESP3DSensor` non tocca mai direttamente la configurazione di GPIO/I2C/ADC (`esp3d_sensor.h:76-79`).
- `doRead()` (`esp3d_sensor.cpp:94-146`) è una singola catena `#if/#elif` che seleziona il driver compilato; non esiste dispatch a runtime né supporto per più tipi di sensore simultanei in una stessa build.
- `getModelString()` (`esp3d_sensor.cpp:75-88`) e `getDataString()` (`esp3d_sensor.cpp:224-268`) sono invece diramati a tempo di compilazione in modo analogo e producono, ad esempio, `"24.5[C] 65.2[%]"` per il DHT, `"24.5[C] 1013.2[Pa] 65.2[%]"` per il BME280 e formati di tipo `"12.3[V]"` per l'analogico.

### Modello di polling

- `ESP3DSensor::begin()` (`esp3d_sensor.cpp:152`) legge l'intervallo di polling da NVS (`ESP3DSettingIndex::esp3d_sensor_interval`, valore predefinito `30000` ms — `main/core/includes/esp3d_settings_defs.inc:717-722`) e viene chiamato una volta all'avvio da `main/core/esp3d_x.cpp:149-155`.
- `ESP3DSensor::handle()` (`esp3d_sensor.cpp:186`) è un polling non bloccante, limitato dall'intervallo (confronta il tempo trascorso di `esp_timer_get_time()` con `_interval`, senza delay o task FreeRTOS propri), chiamato a ogni tick del servizio di rete da `main/modules/network/esp3d_x_network.cpp:107-109`. Se `_interval == 0`, il polling automatico è disattivato: `readNow()` può comunque forzare una lettura immediata.
- In caso di lettura riuscita, una callback registrata (`esp3d_sensor_cb_t`, impostata tramite `setCallback()`) viene invocata in modo sincrono dal contesto che ha chiamato `handle()`/`readNow()`: non c'è alcun livello di indirezione observer/sottoscrizione.

---

## Integrazione con `ESP3DValuesIndex` / `esp3d_values`

**Nessuna.** A differenza della maggior parte degli altri sottosistemi di questo codebase (WiFi, stato della connessione, ecc.), il modulo sensore **non** registra un osservabile `ESP3DValuesIndex`. Non esiste alcuna voce `sensor_*` nel sistema dei values e nessuna schermata dell'interfaccia o widget LVGL attualmente si sottoscrive ai dati dei sensori. I dati dei sensori sono esposti solo tramite:

- comando `[ESP210]` (`main/core/commands/esp210.cpp:32`): ottiene/imposta l'intervallo di polling (l'impostazione è consentita solo all'amministratore), restituisce tipo + intervallo + valore corrente formattato come testo semplice o JSON.
- `[ESP400]` (`main/core/commands/esp400.cpp:549`): elenca `esp3d_sensor_interval` tra le impostazioni generali.
- `[ESP401]` (`main/core/commands/esp401.cpp:229-230`): percorso generico di scrittura delle impostazioni; scrivendo `esp3d_sensor_interval` chiama anche `esp3d_sensor.setInterval(value32)` per applicare la modifica a runtime.
- `[ESP420]` (`main/core/commands/esp420.cpp:868`): include la lettura corrente del sensore (o `"OFF"` se non avviato) nel dump delle informazioni del dispositivo.
- record TXT `sensor` mDNS `_device-info._tcp` (`docs/features/mdns.md`, ottenuto da `ESP3DSensor::getModelString()`): pubblicizza `"DHT22"`, `"BMP280"`, `"BME280"` o `"ANALOG"` quando la funzionalità è compilata.

Qualsiasi futura integrazione nell'interfaccia (una tessera nella schermata di stato, ecc.) dovrebbe aggiungere una nuova voce `ESP3DValuesIndex` e trasmetterle i dati della callback di `esp3d_sensor`: questo collegamento non esiste oggi.

---

## Integrazione nella build

| Elemento | Posizione |
|---|---|
| Flag della funzionalità | `SENSOR_SERVICE` / `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` — nessun `OPTION()` in alcun `CMakeLists.txt` di una scheda; letto come non impostato/`OFF` ovunque |
| Controllo "esattamente un tipo" | `cmake/sanity_check.cmake:186-201` |
| Define di compilazione | `cmake/features.cmake:282-291` → `ESP3D_SENSOR_FEATURE`, `ESP3D_SENSOR_{DHT,BMP280,ANALOG}_FEATURE` |
| Directory sorgente inclusa | `main/CMakeLists.txt:54-56` — `modules/sensors` solo se `SENSOR_SERVICE` |
| Esclusione dei componenti quando disattivata | `cmake/features.cmake:242-256` — i componenti IDF `sensor_analog`/`sensor_bmp280`/`sensor_dht` sono esclusi se il rispettivo flag specifico non è attivo |
| Impostazione NVS | `main/core/includes/esp3d_settings_defs.inc:717-722` — `esp3d_sensor_interval`, valore predefinito `30000` ms |

---

## File principali

| File | Ruolo |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | facade `ESP3DSensor` — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | driver one-wire per DHT11/DHT22 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | driver I2C per BMP280/BME280 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | driver ADC oneshot |
| `main/core/commands/esp210.cpp` | `[ESP210]` — ottiene/imposta l'intervallo, ottiene la lettura corrente |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Integrazione generica per elenco/scrittura delle impostazioni |
| `main/core/commands/esp420.cpp` | `[ESP420]` dump delle informazioni del dispositivo |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` all'avvio |
| `main/modules/network/esp3d_x_network.cpp:107-109` | tick di polling di `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | definizione dell'impostazione NVS `esp3d_sensor_interval` |
| `cmake/features.cmake` / `cmake/sanity_check.cmake` | collegamento dei flag della funzionalità e convalida "esattamente un tipo di sensore" |

## Documentazione correlata

- [mdns.md](mdns-services.md) — record TXT `sensor` in `_device-info._tcp`.
