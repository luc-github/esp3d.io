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

## Diagramme des composants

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

#### Référence des méthodes

| Méthode | Description |
|---|---|
| `begin()` | Lit l'intervalle d'interrogation dans `ESP3DSettings` (clé NVS `esp3d_sensor_interval`, 30 000 ms par défaut). Le pilote de bas niveau **doit** déjà avoir été configuré par `board_init`. Retourne `true` en cas de succès. |
| `end()` | Arrête l'interrogation et réinitialise l'état interne. |
| `handle()` | Interrogation non bloquante, soumise à l'intervalle. Appelée par le tick du service réseau. Appelle `doRead()` si l'intervalle est écoulé, puis déclenche le callback de façon synchrone. |
| `readNow()` | Déclenche une lecture immédiate en dehors du calendrier normal des intervalles. Retourne `true` en cas de succès. |
| `getData()` | Retourne une référence `const` vers le dernier `ESP3DSensorData` en cache. |
| `getDataString()` | Formate les données sous forme de chaîne compatible ESP210 (par ex. `"24.5[C] 65.2[%]"`). Retourne un pointeur vers un tampon statique interne de 128 octets — valide jusqu'à l'appel suivant. |
| `setCallback(cb, ctx)` | Enregistre un callback invoqué après chaque lecture réussie. Passez `nullptr` pour le désenregistrer. |
| `setInterval(ms)` | Change l'intervalle d'interrogation à l'exécution. `0` désactive l'interrogation automatique (utilisez `readNow()` manuellement). |
| `getModelString()` | **Statique.** Ramifiée à la compilation. Retourne `"DHT11"`, `"DHT22"`, `"BMP280"`, `"BME280"` ou `"ANALOG"`. |
| `started()` | Renvoie `true` si actif. |
| `interval()` | Renvoie l'intervalle d'interrogation actuel en millisecondes. |

---

### `esp3d_sensor_cb_t` — Type de callback de données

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

Exactement **un** pilote est compilé par build. `SENSOR_SERVICE` exige de sélectionner exactement un parmi `SENSOR_DHT`, `SENSOR_BMP280` ou `SENSOR_ANALOG` — vérification assurée dans `cmake/sanity_check.cmake:186-201`.

| Option CMake | Define de fonctionnalité | Chemin du pilote | Données renseignées |
|---|---|---|---|
| `SENSOR_DHT` | `ESP3D_SENSOR_DHT_FEATURE` | `hardware/common/drivers/sensor_dht/` | `temperature`, `humidity` |
| `SENSOR_BMP280` | `ESP3D_SENSOR_BMP280_FEATURE` | `hardware/common/drivers/sensor_bmp280/` | `temperature`, `pressure`, `humidity` (BME280 only) |
| `SENSOR_ANALOG` | `ESP3D_SENSOR_ANALOG_FEATURE` | `hardware/common/drivers/sensor_analog/` | `analog_value`, `analog_raw` |

### DHT Driver (`sensor_dht`)

Protocole one-wire implémenté par logiciel (bit-banging) sur un seul GPIO (`sensor_dht_config_t::data_pin`). Nécessite une résistance de pull-up externe de 4,7 kΩ–10 kΩ. `sensor_dht_read()` est **bloquant (~4–5 ms)** et utilise une section critique FreeRTOS (`portMUX`) pour la lecture des bits sensible au timing.

> **Intervalle de relecture minimal :** 1 s pour DHT11, 2 s pour DHT22. Une interrogation plus rapide renvoie des données obsolètes ou des erreurs de lecture.

### BMP280 / BME280 Driver (`sensor_bmp280`)

Capteur I²C. `sensor_bmp280_configure()` sonde le bus, lit l'ID de la puce pour détecter automatiquement BMP280 ou BME280, et charge les données de calibration. **Nécessite que le bus I²C soit initialisé** (par ex. via `bus_i2c_init()`) avant l'appel. L'humidité n'est renseignée que pour le BME280 — `ESP3DSensorData::humidity_valid` reste `false` sur un simple BMP280.

### Pilote analogique (`sensor_analog`)

Lecture ADC one-shot via `esp_adc/adc_oneshot.h` d'ESP-IDF. Unité, canal, atténuation et largeur de bits configurables. Un pointeur de fonction optionnel `sensor_analog_converter_fn_t` convertit l'entier ADC brut en une unité physique. Le champ `unit` dans `sensor_analog_config_t` est une chaîne d'affichage utilisée dans `getDataString()`.

Pour l'API complète du pilote analogique, voir [analog_sensor.md](analog_sensor.md).

#### `sensor_analog_config_t`

| Champ | Type | Description |
|---|---|---|
| `adc_unit` | `adc_unit_t` | `ADC_UNIT_1` or `ADC_UNIT_2` |
| `adc_channel` | `adc_channel_t` | Canal ADC connecté à la broche du capteur |
| `adc_atten` | `adc_atten_t` | Atténuation de l'entrée (affecte la plage de tension mesurable) |
| `adc_bitwidth` | `adc_bitwidth_t` | Résolution de l'ADC (généralement 12 bits sur ESP32-S3) |
| `converter` | `sensor_analog_converter_fn_t` | `raw int → float`. Passez `NULL` pour transmettre la valeur brute telle quelle. |
| `unit` | `const char*` | Libellé de l'unité affichée, par ex. `"V"`, `"C"`, `"%"` |

#### Convertisseur par défaut (`customizations/sensor_analog/customizations.h`)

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

**Aucun par défaut.** Contrairement à la plupart des autres sous-systèmes (état du WiFi, état de la connexion, etc.), le module de capteur n'enregistre **pas** d'observable `ESP3DValuesIndex`. Il n'existe aucune entrée `sensor_*` dans le système de valeurs, et aucun écran de l'interface web ni aucun widget LVGL ne s'abonne actuellement aux données du capteur.

Les données du capteur sont actuellement exposées uniquement par les commandes ESP et mDNS :

| Point d'exposition | Détail |
|---|---|
| `[ESP210]` | Obtenir/définir l'intervalle d'interrogation (définition réservée à l'administrateur) ; renvoie le type + l'intervalle + la valeur formatée actuelle en texte brut ou JSON (`main/core/commands/esp210.cpp:32`) |
| `[ESP400]` | Liste `esp3d_sensor_interval` parmi les paramètres généraux (`esp400.cpp:549`) |
| `[ESP401]` | Écriture générique des paramètres ; lors de l'écriture de `esp3d_sensor_interval`, appelle aussi `esp3d_sensor.setInterval(value32)` en direct (`esp401.cpp:229-230`) |
| `[ESP420]` | Inclut la lecture du capteur de courant (ou `"OFF"` s'il n'est pas démarré) dans le dump des informations de l'appareil (`esp420.cpp:868`) |
| Enregistrement TXT mDNS `sensor` | Diffuse le nom du modèle compilé — voir [Network & Web Services](Network_and_Web_Services.md) |

Toute intégration future à l'interface (par ex. une tuile d'écran d'état) nécessiterait l'ajout d'une nouvelle entrée `ESP3DValuesIndex` et l'envoi de données de rappel vers `esp3d_values` — cette mécanique de connexion n'existe pas aujourd'hui. Voir [values.md](values.md) pour l'API système observable.

---

## Configuration de compilation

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
