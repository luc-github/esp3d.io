---
title: "Module BSP Sensor Analog"
---

# Module BSP Sensor Analog

## Introduction

Le module `bsp_sensor_analog` est un pilote de capteur analogique générique et léger pour la plateforme ESP32/ESP32-S3. Il fournit une abstraction propre au-dessus de l'API `adc_oneshot` d'ESP-IDF 5.x et est conçu pour les **cas d'usage de télémétrie / surveillance** — mesurer des grandeurs physiques telles que la tension, la température (via une thermistance) ou tout autre paramètre pouvant s'exprimer sous forme de tension analogique.

Propriétés de conception clés :

| Propriété | Valeur |
|---|---|
| Emplacement | `hardware/common/drivers/sensor_analog/` |
| Portée | Instance unique partagée (singleton) |
| API ADC | ESP-IDF `adc_oneshot` (mode oneshot) |
| Drapeau de build | `SENSOR_ANALOG=ON` → `ESP3D_SENSOR_ANALOG_FEATURE=1` |
| Filtrage | Aucun (usage télémétrie ; le filtrage relève de la couche application) |
| Sécurité de thread | Non ré-entrant — l'appelant doit sérialiser l'accès |

> **À ne pas confondre avec** le pilote de potentiomètre [`bsp_physical_inputs`](bsp_physical_inputs.md) (`phy_potentiometer`). Tous deux utilisent `adc_oneshot` en interne, mais ils remplissent des rôles totalement différents. Voir [§ Relation avec `phy_potentiometer`](#relation-avec-phy_potentiometer).

---

## Architecture

### Position dans la pile en couches

```mermaid
graph TD
    subgraph Application["Couche applicative"]
        ESP3D["ESP3DSensor<br/>(main/modules/sensors/esp3d_sensor.h/.cpp)"]
    end
    subgraph HAL["Couche d'abstraction matérielle"]
        SA["sensor_analog<br/>(hardware/common/drivers/sensor_analog/)"]
        CUST["Point d'accroche de personnalisation<br/>(customizations/sensor_analog/customizations.h)"]
    end
    subgraph IDF["ESP-IDF 5.x"]
        ADC["adc_oneshot API<br/>(esp_adc/adc_oneshot.h)"]
    end
    subgraph HW["Matériel physique"]
        PIN["Broche GPIO ADC<br/>(diviseur de tension, thermistance, etc.)"]
    end

    ESP3D -- "sensor_analog_read()" --> SA
    ESP3D -- "sensor_analog_get_unit()" --> SA
    CUST -- "fonction de conversion + chaîne d'unité" --> SA
    SA -- "adc_oneshot_read()" --> ADC
    ADC --> PIN
```

### Vue d'ensemble des composants

```mermaid
graph LR
    subgraph bsp_sensor_analog["bsp_sensor_analog (hardware/common/drivers/sensor_analog/)"]
        CFG["sensor_analog_config.h<br/>─────────────────<br/>sensor_analog_config_t<br/>sensor_analog_data_t<br/>sensor_analog_converter_fn_t"]
        HDR["sensor_analog.h<br/>─────────────────<br/>sensor_analog_configure()<br/>sensor_analog_read()<br/>sensor_analog_get_unit()<br/>sensor_analog_deinit()"]
        IMPL["sensor_analog.c<br/>─────────────────<br/>_config (statique)<br/>_adc_handle (statique)<br/>_is_initialized (statique)"]
    end

    CFG --> HDR
    HDR --> IMPL
```

---

## Composants

### `sensor_analog_config.h` — Types de données

#### `sensor_analog_converter_fn_t`

Un pointeur de fonction qui transforme une valeur ADC brute 12 bits en une valeur physique.

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

`raw_value` varie de 0 à 4095 pour un ADC 12 bits. Le `float` renvoyé est exprimé dans l'unité physique requise par le capteur. Passer `NULL` amène `sensor_analog_read()` à utiliser la valeur entière brute convertie en `float`.

---

#### `sensor_analog_data_t`

Structure de résultat remplie par `sensor_analog_read()`.

```c
typedef struct {
    bool  valid;    // true if the ADC read succeeded
    int   raw;      // Raw ADC integer (0-4095 at 12-bit)
    float value;    // Physical value after conversion (e.g. 3.14 V)
} sensor_analog_data_t;
```

| Champ | Description |
|---|---|
| `valid` | Protège contre les données obsolètes. Vérifiez toujours ce champ avant d'utiliser `value`. |
| `raw` | Comptage ADC non traité. Utile pour l'étalonnage ou le débogage. |
| `value` | Sortie du convertisseur (ou valeur brute convertie en float lorsqu'aucun convertisseur n'est défini). |

---

#### `sensor_analog_config_t`

Configuration passée à `sensor_analog_configure()` une seule fois au démarrage.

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

| Champ | Conseils |
|---|---|
| `adc_unit` | `ADC_UNIT_1` recommandé. `ADC_UNIT_2` n'est pas utilisable avec le Wi-Fi actif sur ESP32. |
| `adc_atten` | `ADC_ATTEN_DB_12` donne une plage d'entrée de 0–3.9 V sur ESP32 ; ajustez-la selon la tension fournie par votre capteur. |
| `adc_bitwidth` | `ADC_BITWIDTH_12` correspond à la résolution standard 12 bits (0–4095). |
| `converter` | À définir sur `NULL` pour exposer les comptages bruts, ou à faire pointer vers une fonction spécifique à la carte (voir [§ Personnalisation](#personnalisation)). |
| `unit` | Chaîne stockée par pointeur — elle doit rester valide pendant toute la durée de vie du pilote (utilisez un littéral de chaîne ou une macro de `customizations.h`). |

---

### `sensor_analog.h` — API publique

#### `sensor_analog_configure()`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Initialise l'unité ADC oneshot et configure le canal sélectionné. Peut être appelé à nouveau si le module est déjà initialisé — il renvoie alors `ESP_OK` immédiatement sans réinitialiser.

| Retour | Signification |
|---|---|
| `ESP_OK` | Pilote prêt |
| `ESP_ERR_INVALID_ARG` | `config == NULL` |
| Erreur ADC ESP-IDF | Échec de la configuration de l'unité ou du canal ; `_adc_handle` est libéré et remis à zéro |

---

#### `sensor_analog_read()`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Effectue une lecture ADC oneshot unique et, si un convertisseur est configuré, transforme la valeur brute. En cas de succès, `data->valid` est mis à `true`.

| Retour | Signification |
|---|---|
| `ESP_OK` | `data` remplie, `data->valid == true` |
| `ESP_ERR_INVALID_ARG` | `data == NULL` |
| `ESP_ERR_INVALID_STATE` | Pilote non initialisé |
| Erreur ADC ESP-IDF | Échec de lecture matériel ; `data->valid` reste `false` |

---

#### `sensor_analog_get_unit()`

```c
const char *sensor_analog_get_unit(void);
```

Renvoie la chaîne d'unité issue de la configuration stockée (par ex. `"V"`, `"C"`). Renvoie `""` si le module n'est pas initialisé ou si aucune unité n'a été définie.

---

#### `sensor_analog_deinit()`

```c
void sensor_analog_deinit(void);
```

Libère le handle de l'unité ADC oneshot et réinitialise l'état interne. Sans effet s'il est appelé sur un pilote déjà désinitialisé (no-op).

---

## Flux de données

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant SA as pilote sensor_analog
    participant ADC as ESP-IDF adc_oneshot
    participant SENS as ESP3DSensor
    participant CB as Callback utilisateur

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit()
    SA->>ADC: adc_oneshot_config_channel()
    ADC-->>SA: handle stocké dans _adc_handle

    loop Toutes les _interval ms (ESP3DSensor::handle)
        SENS->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(_adc_handle, channel, &raw)
        ADC-->>SA: valeur entière brute
        SA->>SA: data.value = config.converter(raw)
        SA-->>SENS: ESP_OK, data.valid=true
        SENS->>CB: callback(data, user_ctx)
    end

    Note over SENS: getDataString() appelle<br/>sensor_analog_get_unit()
```

---

## Machine d'états interne

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : module chargé

    Uninitialized --> Initialized : sensor_analog_configure() renvoie ESP_OK

    Initialized --> Reading : sensor_analog_read() est appelé
    Reading --> Initialized : lecture terminée (succès ou erreur)

    Initialized --> Uninitialized : sensor_analog_deinit()

    Uninitialized --> Uninitialized : sensor_analog_deinit() [sans effet]
    Initialized --> Initialized : sensor_analog_configure() [déjà initialisé, renvoie immédiatement ESP_OK]
```

**Variables statiques internes :**

| Variable | Type | Description |
|---|---|---|
| `_config` | `sensor_analog_config_t` | Copie de la configuration passée à l'initialisation |
| `_is_initialized` | `bool` | Protège contre la réinitialisation et les appels de lecture |
| `_adc_handle` | `adc_oneshot_unit_handle_t` | Handle de l'unité ADC ESP-IDF |

---

## Intégration au système de build

```mermaid
graph TD
    A["CMakeLists.txt<br/>OPTION(SENSOR_ANALOG ON)"] --> B["cmake/features.cmake<br/>add_compile_options(-DESP3D_SENSOR_ANALOG_FEATURE=1)<br/>composant 'sensor_analog' inclus dans la compilation"]
    B --> C["cmake/sanity_check.cmake<br/>Vérifie que exactement un de<br/>SENSOR_DHT / SENSOR_BMP280 / SENSOR_ANALOG est activé"]
    C --> D["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE<br/>#include 'sensor_analog.h'"]
    D --> E["ESP3DSensor::doRead()<br/>appelle sensor_analog_read()<br/>ESP3DSensor::getDataString()<br/>appelle sensor_analog_get_unit()"]
```

### Exclusion mutuelle entre les types de capteurs

`cmake/sanity_check.cmake` impose que **exactement un** type de capteur soit actif par build :

| Option CMake | Pilote | Mesure |
|---|---|---|
| `SENSOR_DHT=ON` | `sensor_dht` | Température + Humidité (DHT11 / DHT22, 1-wire) |
| `SENSOR_BMP280=ON` | `sensor_bmp280` | Température + Pression ± Humidité (I²C) |
| `SENSOR_ANALOG=ON` | `sensor_analog` | Toute tension analogique (ADC) |

Si aucun capteur n'est requis, les trois doivent être à `OFF` et `ESP3D_SENSOR_FEATURE` doit également être à `OFF`.

---

## Personnalisation

La logique de conversion spécifique à une carte ou à un produit se trouve exclusivement dans :

```
customizations/sensor_analog/customizations.h
```

Ce fichier est le **seul fichier à modifier** pour adapter `sensor_analog` à un nouveau capteur. La version par défaut fournit un exemple linéaire de pont diviseur de tension :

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

### Formules de conversion courantes

| Type de capteur | Chaîne d'unité | Formule |
|---|---|---|
| Tension directe (atten 11 dB, ESP32) | `"V"` | `raw * 3.9f / 4095.0f` |
| Tension directe (atten 11 dB, ESP32-S3) | `"V"` | `raw * 3.1f / 4095.0f` |
| Thermistance NTC | `"C"` | Équation de Steinhart-Hart appliquée à la tension dérivée |
| Capteur de lumière (pourcentage) | `"%"` | `(float)raw * 100.0f / 4095.0f` |
| Passage direct de la valeur brute | `"raw"` | `NULL` (aucun convertisseur ; entier brut converti en float) |

> **Note mémoire :** `sensor_analog_converter` est `static inline` dans l'en-tête. Elle n'ajoute aucune surcharge à l'exécution et ne nécessite aucune RAM supplémentaire après l'initialisation.

---

## Intégration avec la couche application

La classe `ESP3DSensor` (`main/modules/sensors/esp3d_sensor.h`) est l'unique consommateur de `sensor_analog` au niveau de la couche application. Elle :

1. **N'appelle pas** `sensor_analog_configure()` — cette responsabilité revient à `board_init()`.
2. Appelle `sensor_analog_read()` dans `ESP3DSensor::doRead()` à chaque intervalle d'interrogation.
3. Mappe les champs de `sensor_analog_data_t` vers `ESP3DSensorData` (`analog_value`, `analog_raw`, `analog_valid`).
4. Appelle `sensor_analog_get_unit()` dans `getDataString()` pour produire une sortie formatée (par ex. `"3.3[V]"`) compatible avec la commande `[ESP210]` et la diffusion WebSocket.

```mermaid
graph LR
    SA["sensor_analog_read()<br/>sensor_analog_get_unit()"]
    ES["ESP3DSensor::doRead()<br/>ESP3DSensor::getDataString()"]
    CB["esp3d_sensor_cb_t callback<br/>(mise à jour de l'UI, envoi WebSocket, ...)"]
    CMD["Réponse de commande ESP210<br/>p. ex. '3.3[V]'"]

    SA --> ES
    ES --> CB
    ES --> CMD
```

Pour tous les détails sur `ESP3DSensor`, son mécanisme d'interrogation et l'intégration de `[ESP210]`, consultez la documentation du module **Core Platform & Application Services**.

---

## Relation avec `phy_potentiometer`

Les deux pilotes utilisent `adc_oneshot` en interne, mais ils ont des objectifs totalement différents et ne doivent pas être confondus :

| Aspect | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Rôle** | Capteur de télémétrie (surveillance, rapport) | Périphérique d'entrée UI (sélecteur de vitesse / d'avance du boîtier de commande) |
| **Emplacement** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |
| **Module parent** | `bsp_sensor_analog` (ce module) | [`bsp_physical_inputs`](bsp_physical_inputs.md) |
| **Filtrage** | Aucun (lecture unique oneshot) | Moyenne mobile sur 5 échantillons, seuil adaptatif |
| **Calibration** | Aucune | Schéma d'ajustement linéaire ou par courbe de l'ADC |
| **Consommateur de sortie** | `ESP3DSensor` → `[ESP210]` / WebSocket | `potentiometer_read_cb` → LVGL `LV_EVENT_POTENTIOMETER_CHANGED` |
| **Drapeau de compilation** | `SENSOR_ANALOG=ON` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE=1` |
| **Coexistence possible** | Oui, sur des canaux ADC distincts | Oui, sur des canaux ADC distincts |

---

## Exemple d'utilisation

Configuration minimale au niveau de la carte (schéma utilisé dans `board_init.c`) :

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

## Contraintes et limitations

| Contrainte | Détail |
|---|---|
| **Singleton** | Un seul canal ADC par compilation. Un second appel à `sensor_analog_configure()` est accepté silencieusement (retourne `ESP_OK`) sans réinitialisation — la première configuration l'emporte. |
| **Aucun filtrage** | Une seule lecture oneshot par appel à `sensor_analog_read()`. Les signaux bruités devraient être moyennés dans la fonction de conversion ou au niveau de l'application. |
| **ADC_UNIT_2 + Wi-Fi** | `ADC_UNIT_2` est indisponible tant que le Wi-Fi est actif sur ESP32 (limitation matérielle du silicium). Utilisez `ADC_UNIT_1` dans toutes les compilations avec réseau. |
| **Non sûr pour les ISR** | `adc_oneshot_read()` ne doit pas être appelé depuis un contexte d'interruption. Appelez `sensor_analog_read()` uniquement depuis un contexte de tâche. |
| **Empreinte mémoire** | Trois variables statiques (`_config` ≈ 28 octets, `_is_initialized`, `_adc_handle`) ; aucune allocation sur le tas après `sensor_analog_configure()`. |
| **Exclusivité du type de capteur** | Le système de compilation impose exactement un type de capteur (`SENSOR_DHT`, `SENSOR_BMP280` ou `SENSOR_ANALOG`) par image firmware. |

---

## Modules associés

| Module | Relation |
|---|---|
| [`bsp_physical_inputs`](bsp_physical_inputs.md) | Pilote BSP frère ; `phy_potentiometer` utilise la même périphérie ADC pour l'entrée UI plutôt que pour la télémétrie. |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | `board_init()` appelle `sensor_analog_configure()` lorsque `ESP3D_SENSOR_ANALOG_FEATURE=1`. |
| [`bsp`](bsp.md) | Module BSP parent regroupant tous les sous-modules de pilotes matériels. |
