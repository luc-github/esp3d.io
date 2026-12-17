---
title: "Module de capteurs"
---

# Module de capteurs

Garde : `ESP3D_SENSOR_FEATURE` (option CMake `SENSOR_SERVICE`)

> **État : dormant / non livré.** `SENSOR_SERVICE` est entièrement câblé dans `cmake/features.cmake` et `cmake/sanity_check.cmake`, et le code d'exécution (`main/modules/sensors/`, `[ESP210]`, les réglages `[ESP400]/[ESP401]`, l'enregistrement TXT mDNS `sensor`) est complet et compilable — mais **aucun `CMakeLists.txt` ni aucun `variants.py` de carte ne définit actuellement `SENSOR_SERVICE` à `ON`**. Il s'agit d'une base réservée pour un futur portage ESP3D-X équipé de matériel de capteurs, et non d'un bug ou d'un oubli. Rien de tout ceci ne s'applique à un SKU actuellement livré.

---

## Introduction

Le module de capteurs (`main/modules/sensors/`) fournit une interface unifiée pour lire des données environnementales provenant de l'un des plusieurs pilotes matériels de capteurs compilés dans le firmware au moment de la compilation. Un objet global unique `esp3d_sensor` gère le capteur sélectionné, assure l'interrogation périodique, met en forme la sortie pour la commande `[ESP210]` et notifie les callbacks enregistrés à chaque lecture réussie.

Le module est une **abstraction à pilote unique, sélectionnée à la compilation** : exactement un pilote de capteur est compilé par build, choisi via les options CMake `SENSOR_SERVICE` + `SENSOR_DHT` / `SENSOR_BMP280` / `SENSOR_ANALOG` (imposée dans `cmake/sanity_check.cmake:186-201`). Il se situe dans le groupe [Stockage et configuration](filesystem.md), aux côtés des modules de système de fichiers, de service de mise à jour et de fichier de configuration, car l'intervalle d'interrogation est un réglage persistant stocké dans la NVS via [`ESP3DSettings`](Core_Platform_and_Infrastructure.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    A[ESP3DX::begin\nmain/core/esp3d_x.cpp] --> B[esp3d_sensor.begin]
    B --> J[ESP3DSettings - NVS\nesp3d_sensor_interval\ndéfaut 30 000 ms]
    J --> B

    B --> C{SENSOR_TYPE\noption CMake}
    C -->|SENSOR_DHT| D[Pilote DHT One-wire\nhardware/common/drivers/sensor_dht]
    C -->|SENSOR_BMP280| E[Pilote BMP280 / BME280 I²C\nhardware/common/drivers/sensor_bmp280]
    C -->|SENSOR_ANALOG| G[Pilote sensor_analog\nhardware/common/drivers/sensor_analog]

    G --> H[Unité ESP-IDF ADC Oneshot]
    H --> I[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]

    K[Tick du service réseau\nesp3d_x_network.cpp] --> L[esp3d_sensor.handle]
    L --> M{Intervalle écoulé ?}
    M -->|oui| N[doRead\nbranché à la compilation\naucun dispatch à l'exécution]
    N --> O[ESP3DSensorData]
    O --> P[esp3d_sensor_cb_t callback\nappelé de façon synchrone]
    O --> Q[getDataString\np. ex. 24.5C 65.2%]
    P --> R[Action définie par l'appelant\np. ex. push vers esp3d_values\nou WebSocket]
    Q --> T[Gestionnaire de commande ESP210\ntype + intervalle + lecture]
```

---

## Component Diagram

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

    ESP3DSensor *-- ESP3DSensorData : owns (value member)
    ESP3DSensor ..> sensor_analog_config_t : pre-configured by BSP before begin
    ESP3DSensor ..> sensor_analog_data_t : produced by driver on each read
```

---

## Composants principaux

### `ESP3DSensorData` — structure de lecture unifiée

**Fichier :** `main/modules/sensors/esp3d_sensor.h`

Une structure plate représentant une lecture capteur complète. Tous les champs sont toujours présents, quel que soit le pilote compilé. Les champs non produits par le pilote actif restent à `0.0f / 0` avec leur drapeau `_valid` à `false`.

| Champ | Type | Description |
|---|---|---|
| `valid` | `bool` | `true` si la lecture la plus récente a réussi globalement |
| `temperature` | `float` | Température en °C |
| `temperature_valid` | `bool` | `true` pour DHT11, DHT22, BMP280, BME280 |
| `humidity` | `float` | Humidité relative en % |
| `humidity_valid` | `bool` | `true` pour DHT11, DHT22, BME280 |
| `pressure` | `float` | Pression atmosphérique (unité définie par le pilote) |
| `pressure_valid` | `bool` | `true` pour BMP280, BME280 |
| `analog_value` | `float` | Lecture analogique convertie (p. ex. tension en V) |
| `analog_valid` | `bool` | `true` pour le pilote ANALOG |
| `analog_raw` | `int` | Valeur ADC brute 12 bits (pilote ANALOG uniquement) |

---

### `ESP3DSensor` — gestionnaire de capteurs

**Fichier :** `main/modules/sensors/esp3d_sensor.h` / `esp3d_sensor.cpp`

La classe de gestion centrale. Une instance globale unique `esp3d_sensor` est déclarée en bas de l'en-tête. La classe est `final` et non copiable. Elle normalise les résultats de n'importe quel pilote compilé dans la structure commune `ESP3DSensorData` — le consommateur n'a jamais besoin de savoir quel pilote a été compilé.

#### Cycle de vie

```mermaid
stateDiagram-v2
    [*] --> Uninitialized
    Uninitialized --> Started : begin()\nlit l'intervalle depuis la NVS\npilote préconfiguré par board_init
    Started --> Started : handle()\ndoRead périodique + callback si l'intervalle est écoulé
    Started --> Started : readNow()\nlecture immédiate contournant le minuteur d'intervalle
    Started --> Uninitialized : end()
```

#### Method Reference

| Method | Description |
|---|---|
| `begin()` | Reads polling interval from `ESP3DSettings` (NVS key `esp3d_sensor_interval`, default 30 000 ms). The low-level driver **must** already be configured by `board_init`. Returns `true` on success. |
| `end()` | Stops polling, resets internal state. |
| `handle()` | Non-blocking, interval-gated poll. Called from the network service tick. Calls `doRead()` if the interval has elapsed, then fires the callback synchronously. |
| `readNow()` | Triggers an immediate read outside the normal interval schedule. Returns `true` on success. |
| `getData()` | Returns a `const` reference to the last cached `ESP3DSensorData`. |
| `getDataString()` | Formats data as an ESP210-compatible string (e.g. `"24.5[C] 65.2[%]"`). Returns pointer to an internal 128-byte static buffer — valid until the next call. |
| `setCallback(cb, ctx)` | Register a callback invoked after every successful read. Pass `nullptr` to unregister. |
| `setInterval(ms)` | Change polling interval at runtime. `0` disables automatic polling (use `readNow()` manually). |
| `getModelString()` | **Static.** Compile-time branched. Returns `"DHT11"`, `"DHT22"`, `"BMP280"`, `"BME280"`, or `"ANALOG"`. |
| `started()` | Returns `true` if active. |
| `interval()` | Returns the current polling interval in milliseconds. |

---

### `esp3d_sensor_cb_t` — Data Callback Type

```c
typedef void (*esp3d_sensor_cb_t)(const ESP3DSensorData &data, void *user_ctx);
```

Appelé **de façon synchrone** depuis le même contexte d'exécution que `handle()` ou `readNow()` — aucune indirection observateur/abonnement. Le module de capteurs lui-même ne fournit aucune intégration `ESP3DValuesIndex` ; ce câblage doit être ajouté par l'appelant si un affichage dans l'interface est nécessaire (voir [Intégration ESP3DValues](#esp3dvaluesindex--esp3d_values-integration) ci-dessous).

> ⚠️ **Contrainte LVGL :** si le callback modifie des objets LVGL, il doit être appelé depuis le Core 1 (la tâche LVGL). Utilisez une détection de changement avant de mettre à jour les widgets afin d'éviter les redessins inutiles.

---

## Types de capteurs pris en charge

```mermaid
graph LR
    OPT[SENSOR_TYPE\noption CMake] --> D1[SENSOR_DHT\nDHT11 / DHT22\none-wire]
    OPT --> D2[SENSOR_BMP280\nBMP280 / BME280\nI²C]
    OPT --> D3[SENSOR_ANALOG\nADC oneshot\n+ convertisseur utilisateur]
    D3 --> C1[sensor_analog_configure\nhardware/common/drivers/sensor_analog]
    D3 --> C2[sensor_analog_deinit]
    D3 --> C3[sensor_analog_converter_fn_t\ncustomizations/sensor_analog]
```

Exactly **one** driver is compiled per build. `SENSOR_SERVICE` requires selecting exactly one of `SENSOR_DHT`, `SENSOR_BMP280`, or `SENSOR_ANALOG` — enforced in `cmake/sanity_check.cmake:186-201`.

| CMake flag | Feature define | Driver path | Data populated |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`, `humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`, `pressure`, `humidity` (BME280 only) |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`, `analog_raw` |

### DHT Driver (`sensor_dht`)

Bit-banged one-wire protocol on a single GPIO (`sensor_dht_config_t::data_pin`). Requires an external 4.7 kΩ–10 kΩ pull-up resistor. `sensor_dht_read()` is **blocking (~4–5 ms)** and uses a FreeRTOS critical section (`portMUX`) for the timing-sensitive bit read.

> **Minimum re-read interval:** 1 s for DHT11, 2 s for DHT22. Faster polling returns stale data or read errors.

### BMP280 / BME280 Driver (`sensor_bmp280`)

I²C sensor. `sensor_bmp280_configure()` probes the bus, reads the chip ID to auto-detect BMP280 vs BME280, and loads calibration data. **Requires the I²C bus to be initialized** (e.g. via `bus_i2c_init()`) before calling. Humidity is only populated for BME280 — `ESP3DSensorData::humidity_valid` remains `false` on plain BMP280.

### Analog Driver (`sensor_analog`)

ADC oneshot read via ESP-IDF `esp_adc/adc_oneshot.h`. Configurable unit, channel, attenuation, and bit width. An optional `sensor_analog_converter_fn_t` function pointer converts the raw ADC integer to a physical unit. The `unit` field in `sensor_analog_config_t` is a display string used in `getDataString()`.

For the full analog driver API, see [analog_sensor.md](analog_sensor.md).

#### `sensor_analog_config_t`

| Field | Type | Description |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` or `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | ADC channel connected to the sensor pin |
| `adc_atten` | `adc_atten_t` | Input attenuation (affects measurable voltage range) |
| `adc_bitwidth` | `adc_bitwidth_t` | ADC resolution (typically 12-bit on ESP32-S3) |
| `converter` | `sensor_analog_converter_fn_t` | `raw int → float`. Pass `NULL` for raw value passthrough. |
| `unit` | `const char*` | Display unit label, e.g. `"V"`, `"C"`, `"%"` |

#### Default Converter (`customizations/sensor_analog/customizations.h`)

```c
static inline float sensor_analog_converter(int raw_value) {
    return (float)raw_value * 3.9f / 4095.0f;
}
```

Convertit la plage ADC 12 bits (0–4095) en 0–3.9 V. Remplacez-la par une fonction spécifique à la carte pour convertir en température, en pourcentage ou en toute autre unité.

---

## Flux de données

```mermaid
flowchart TD
    A[Broche matérielle\nADC / One-wire / I²C] --> B[Pilote bas niveau\nsensor_analog / sensor_dht / sensor_bmp280]
    B --> C[Structure de données du pilote\np. ex. sensor_analog_data_t]
    C --> D[ESP3DSensor::doRead\nbranché à la compilation\naucun dispatch à l'exécution\nmappe vers ESP3DSensorData]
    D --> E[ESP3DSensorData\nmis en cache dans le membre _data]
    E --> F[getData\nréférence constante vers la structure en cache]
    E --> G[getDataString\ntampon statique de 128 octets\np. ex. 24.5C 65.2% ou 1.23V]
    E --> H[esp3d_sensor_cb_t callback\nappelé de façon synchrone à chaque lecture]
    G --> I[Gestionnaire de commande ESP210\ntype + intervalle + lecture\ntexte brut ou JSON]
    I --> J[Transport actif\nsérie / BT / USB / WiFi]
    H --> K[Action définie par l'appelant\np. ex. esp3d_values.set_value\nou push WebSocket]
```

## Séquence d'initialisation et d'interrogation

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin
    participant BSP as board_init (BSP)
    participant Drv as Pilote bas niveau
    participant Mgr as ESP3DSensor
    participant NVS as ESP3DSettings (NVS)
    participant Tick as Tick réseau\nesp3d_x_network.cpp

    BSP->>Drv: sensor_*_configure(&config)
    Note over Drv: ADC / I²C / GPIO initialisés\npilote prêt pour les lectures

    Boot->>Mgr: esp3d_sensor.begin()
    Mgr->>NVS: readUint32(esp3d_sensor_interval)
    NVS-->>Mgr: _interval ms (par défaut 30 000)
    Mgr-->>Boot: true (_started = true)

    loop À chaque tick des services réseau
        Tick->>Mgr: esp3d_sensor.handle()
        Mgr->>Mgr: elapsed >= _interval?
        alt oui
            Mgr->>Drv: doRead() - appel de lecture du pilote
            Drv-->>Mgr: structure de données du pilote
            Mgr->>Mgr: remplir ESP3DSensorData
            Mgr->>Mgr: appeler _callback(_data, _callbackCtx)
        else non
            Mgr->>Mgr: aucune opération
        end
    end
```

---

## `ESP3DValuesIndex` / `esp3d_values` Integration

**None by default.** Unlike most other subsystems (WiFi status, connection status, etc.), the sensor module does **not** register an `ESP3DValuesIndex` observable. There is no `sensor_*` entry in the values system, and no UI screen or LVGL widget currently subscribes to sensor data.

Sensor data is currently exposed only through ESP commands and mDNS:

| Exposure point | Detail |
|---|---|
| `[ESP210]` | Get/set polling interval (admin-only to set); returns type + interval + current formatted value as plain text or JSON (`main/core/commands/esp210.cpp:32`) |
| `[ESP400]` | Lists `esp3d_sensor_interval` among general settings (`esp400.cpp:549`) |
| `[ESP401]` | Generic settings-write; on writing `esp3d_sensor_interval` also calls `esp3d_sensor.setInterval(value32)` live (`esp401.cpp:229-230`) |
| `[ESP420]` | Includes current sensor reading (or `"OFF"` if not started) in the device info dump (`esp420.cpp:868`) |
| mDNS `sensor` TXT record | Advertises the compiled model name — see [Network & Web Services](Network_and_Web_Services.md) |

Any future UI integration (e.g. a status screen tile) would require adding a new `ESP3DValuesIndex` entry and pushing callback data into `esp3d_values` — that plumbing does not exist today. See [values.md](values.md) for the observable system API.

---

## Build Configuration

```mermaid
flowchart LR
    A[board CMakeLists.txt\nSENSOR_SERVICE=ON\nSENSOR_ANALOG=ON] --> B[cmake/features.cmake\ndefine mapping]
    B --> C[ESP3D_SENSOR_FEATURE\nESP3D_SENSOR_ANALOG_FEATURE]
    C --> D[sensor_analog.c compiled\nhardware/common/drivers/sensor_analog]
    C --> E[customizations/sensor_analog/customizations.h\nincluded for converter fn]
    C --> F[main/modules/sensors/ included\nmain/CMakeLists.txt]
    C --> G[ESP3DSensor::doRead\nuses sensor_analog_read branch]
    H[cmake/sanity_check.cmake\nline 186-201] -->|enforce exactly one type| C
```

| Indicateur CMake | Doit être activé (ON) en plus de `SENSOR_SERVICE` | Pilote compilé |
|---|---|---|
| `SENSOR_DHT` | Oui | DHT11/DHT22 one-wire |
| `SENSOR_BMP280` | Oui | BMP280/BME280 I²C |
| `SENSOR_ANALOG` | Oui | ADC oneshot + convertisseur utilisateur |
| _(aucun défini)_ | — | Rejeté par `cmake/sanity_check.cmake` |

---

## Contraintes mémoire de l'ESP32

Le module de capteurs suit les règles de contrainte mémoire du projet :

- **Aucune allocation dynamique** dans `handle()` ou `doRead()` — tous les tampons sont de taille fixe.
- `_dataString[128]` est un tampon membre de taille statique pour `getDataString()`.
- `ESP3DSensorData` est un membre de valeur à l'intérieur de `ESP3DSensor` (réside dans `.bss`, pas de tas).
- Le callback est un simple pointeur de fonction — aucune allocation dans le tas pour les listes d'abonnés.
- `sensor_analog_config_t` est copié dans un stockage statique interne au pilote lors de `sensor_analog_configure()` — aucune allocation à l'exécution après l'initialisation.

---

## Fichiers clés

| Fichier | Rôle |
|---|---|
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Façade `ESP3DSensor` — `begin()`/`handle()`/`readNow()`/`getDataString()` |
| `hardware/common/drivers/sensor_dht/sensor_dht.{h,c,config.h}` | Pilote one-wire DHT11/DHT22 |
| `hardware/common/drivers/sensor_bmp280/sensor_bmp280.{h,c,config.h}` | Pilote I²C BMP280/BME280 |
| `hardware/common/drivers/sensor_analog/sensor_analog.{h,c,config.h}` | Pilote ADC oneshot |
| `customizations/sensor_analog/customizations.h` | Convertisseur ADC → tension par défaut (`raw * 3.9 / 4095`) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — définir/obtenir l'intervalle, obtenir la lecture actuelle |
| `main/core/commands/esp400.cpp` / `esp401.cpp` | Intégration générique à la liste/écriture des réglages |
| `main/core/commands/esp420.cpp` | `[ESP420]` vidage des informations de l'appareil |
| `main/core/esp3d_x.cpp:149-155` | `esp3d_sensor.begin()` au démarrage |
| `main/modules/network/esp3d_x_network.cpp:107-109` | Tick d'interrogation `esp3d_sensor.handle()` |
| `main/core/includes/esp3d_settings_defs.inc:711-724` | Réglage NVS `esp3d_sensor_interval` (30 000 ms par défaut) |
| `cmake/features.cmake` | Correspondance indicateur de fonctionnalité → définition |
| `cmake/sanity_check.cmake:186-201` | Application de la règle « exactement un type de capteur » |

---

## Documentation associée

| Document | Pertinence |
|---|---|
| [analog_sensor.md](analog_sensor.md) | API complète du pilote `sensor_analog` (config ADC, deinit, structure de données) |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | Tous les pilotes matériels : écran, tactile, expanders E/S, entrées physiques |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings` (NVS), système observable `ESP3DValues` |
| [values.md](values.md) | API `ESP3DValues` — nécessaire si une intégration future à l'interface web est ajoutée |
| [filesystem.md](filesystem.md) | Module voisin du groupe Stockage et configuration |
| [update_service.md](update_service.md) | Module voisin du groupe Stockage et configuration |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | Enregistrement TXT mDNS `sensor`, transports de communication |
| [bsp_board_initialization.md](bsp_board_initialization.md) | BSP `board_init()` — préconfiguration du pilote de capteur par carte |


## Documents de conception (dépôt)

- [sensors](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)
