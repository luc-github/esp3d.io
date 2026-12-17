---
title: "sensor_analog — Pilote de capteur analogique (ADC Oneshot)"
---

# sensor_analog — Pilote de capteur analogique (ADC Oneshot)

Pilote matériel de bas niveau qui encapsule l'API **ADC oneshot** de l'ESP-IDF pour l'entrée de capteurs analogiques génériques.  
Emplacement : `hardware/common/drivers/sensor_analog/`

> **État de la build :** Le drapeau `SENSOR_ANALOG` est compilé et testé à l'édition de liens, mais il **n'est activé dans aucun `CMakeLists.txt` de carte actuel**. Il constitue une base réservée pour de futurs matériels de capteurs ESP3D-X.  
> Pour la façade de plus haut niveau qui sélectionne `sensor_analog`, `sensor_dht` ou `sensor_bmp280` à la compilation, voir [sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md).

---

## Table des matières

1. [Objectif et périmètre](#1-objectif-et-périmètre)
2. [Architecture du module](#2-architecture-du-module)
3. [Structure des fichiers](#3-structure-des-fichiers)
4. [Structures de données](#4-structures-de-données)
5. [API publique](#5-api-publique)
6. [Flux de données](#6-flux-de-données)
7. [Interaction entre les composants](#7-interaction-entre-les-composants)
8. [Intégration : façade ESP3DSensor](#8-intégration--façade-esp3dsensor)
9. [sensor_analog vs phy_potentiometer](#9-sensor_analog-vs-phy_potentiometer)
10. [Câblage de la build et drapeaux de fonctionnalité](#10-intégration-à-la-compilation-et-drapeaux-de-fonctionnalité)
11. [Contraintes ESP32](#11-contraintes-esp32)
12. [Exemple d'utilisation](#12-exemple-dutilisation)
13. [Fichiers clés](#13-fichiers-clés)
14. [Documentation associée](#14-documentation-associée)

---

## 1. Objectif et périmètre

`sensor_analog` est un **pilote ADC oneshot minimal et générique** destiné à lire un canal analogique unique et à convertir l'entier ADC brut en une valeur flottante physiquement significative.

Objectifs de conception :
- **Enveloppe fine** autour de `esp_adc/adc_oneshot.h` — aucun filtrage, aucune calibration, aucune tâche interne.
- **Indépendant de la carte** — l'unité ADC, le canal, l'atténuation et la largeur de bits sont tous des paramètres d'exécution.
- **Injection du convertisseur** — un `sensor_analog_converter_fn_t` fourni par l'utilisateur traduit le code ADC brut en l'unité du capteur (°C, V, %, etc.) sans lier le pilote à un matériel de capteur particulier.
- **Sûr en mémoire** — n'utilise qu'une seule instance statique ; aucune allocation sur le tas.

Il fait partie des trois pilotes de capteurs qui peuvent être compilés dans une build ESP3D-X ; les deux autres sont `sensor_dht` (one-wire, DHT11/DHT22) et `sensor_bmp280` (I2C, BMP280/BME280). Un seul est sélectionné par build via CMake.

---

## 2. Architecture du module

```mermaid
graph TD
    subgraph "Couche applicative"
        A[ESP3DSensor facade<br/>main/modules/sensors/]
    end

    subgraph "Pilote sensor_analog"
        B["sensor_analog_configure()"]
        C["sensor_analog_read()"]
        D["sensor_analog_deinit()"]
        E["sensor_analog_get_unit()"]
        F[État statique<br/>_config · _adc_handle · _is_initialized]
    end

    subgraph "Pilote ADC ESP-IDF"
        G[adc_oneshot_new_unit]
        H[adc_oneshot_config_channel]
        I[adc_oneshot_read]
        J[adc_oneshot_del_unit]
    end

    subgraph "Init de la carte / BSP"
        K[Configuration propre à la carte<br/>sensor_analog_config_t]
        L["fonction de conversion<br/>(float(*)(int) fournie par l'utilisateur)"]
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

## 3. Structure des fichiers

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

Le composant est **exclu de la build** sauf si `SENSOR_ANALOG` vaut `ON` (`cmake/features.cmake`, lignes 242–256).

---

## 4. Structures de données

### `sensor_analog_converter_fn_t`

```c
typedef float (*sensor_analog_converter_fn_t)(int raw_value);
```

Callback fourni par l'utilisateur qui convertit l'entier ADC brut (0–4095 pour 12 bits) en une valeur physique dans l'unité naturelle du capteur. Passez `NULL` pour utiliser le code ADC brut converti en `float` sans modification.

**Exemples :**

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

Configuration transmise une seule fois à `sensor_analog_configure()`. Copiée dans le stockage statique — l'appelant n'a pas besoin de conserver la structure après le retour de la fonction.

| Champ | Type | Description |
|-------|------|-------------|
| `adc_unit` | `adc_unit_t` | Unité matérielle ADC (`ADC_UNIT_1` ou `ADC_UNIT_2`) |
| `adc_channel` | `adc_channel_t` | Canal ADC associé à la broche GPIO du capteur |
| `adc_atten` | `adc_atten_t` | Atténuation d'entrée (`ADC_ATTEN_DB_0` … `ADC_ATTEN_DB_12`) |
| `adc_bitwidth` | `adc_bitwidth_t` | Résolution ADC (`ADC_BITWIDTH_12` → plage 0–4095) |
| `converter` | `sensor_analog_converter_fn_t` | Callback de conversion, ou `NULL` pour une sortie brute en `float` |
| `unit` | `const char *` | Chaîne d'unité affichée (par exemple `"C"`, `"V"`, `"%"`) |

**Atténuation par rapport à la plage de tension d'entrée utilisable (ESP32, ADC1) :**

| `adc_atten` | Plage d'entrée utilisable |
|---|---|
| `ADC_ATTEN_DB_0` | 0 – ~950 mV |
| `ADC_ATTEN_DB_2_5` | 0 – ~1250 mV |
| `ADC_ATTEN_DB_6` | 0 – ~1750 mV |
| `ADC_ATTEN_DB_12` | 0 – ~3100 mV *(le plus courant ; couvre les capteurs 0–3.3 V)* |

---

### `sensor_analog_data_t`

Structure de sortie remplie par `sensor_analog_read()`.

| Champ | Type | Description |
|-------|------|-------------|
| `valid` | `bool` | `true` uniquement après une lecture ADC et une conversion réussies |
| `raw` | `int` | Entier ADC brut (0–4095 pour 12 bits) |
| `value` | `float` | `converter(raw)` si un convertisseur est défini ; sinon `(float)raw` |

---

## 5. API publique

Tous les symboles sont déclarés dans `sensor_analog.h` avec des gardes `extern "C"`, ce qui rend le pilote appelable depuis du C comme depuis du C++.

---

### `sensor_analog_configure`

```c
esp_err_t sensor_analog_configure(const sensor_analog_config_t *config);
```

Initialise l'unité ADC oneshot de l'ESP-IDF et configure le canal sélectionné.

**Comportement :**
- **Idempotent.** Si le pilote est déjà initialisé, il journalise un message et renvoie `ESP_OK` — aucune réinitialisation.
- Copie `*config` dans le stockage statique (`_config`).
- Crée un `adc_oneshot_unit_handle_t` via `adc_oneshot_new_unit()`.
- Configure le canal via `adc_oneshot_config_channel()`. En cas d'échec, il libère la poignée d'unité et renvoie l'erreur.

| Paramètre | Sens | Remarques |
|-----------|-----------|-------|
| `config` | en entrée | Pointeur vers un `sensor_analog_config_t` rempli. Ne doit pas être `NULL`. |

**Renvoie :** `ESP_OK`, `ESP_ERR_INVALID_ARG` (config nulle) ou un code d'erreur ADC de l'ESP-IDF.

---

### `sensor_analog_read`

```c
esp_err_t sensor_analog_read(sensor_analog_data_t *data);
```

Effectue une lecture ADC oneshot unique et remplit `*data`.

**Comportement :**
- Réinitialise `data->valid = false`, `data->raw = 0`, `data->value = 0.0f` à l'entrée.
- Renvoie `ESP_ERR_INVALID_STATE` s'il est appelé avant `sensor_analog_configure()`.
- Appelle `adc_oneshot_read()` avec la poignée de canal stockée.
- Si un `converter` a été fourni, stocke `converter(raw)` dans `data->value` ; sinon stocke `(float)raw`.
- Définit `data->valid = true` uniquement en cas de succès complet.

| Paramètre | Sens | Remarques |
|-----------|-----------|-------|
| `data` | en sortie | Pointeur vers le `sensor_analog_data_t` à remplir. Ne doit pas être `NULL`. |

**Renvoie :** `ESP_OK`, `ESP_ERR_INVALID_ARG` (data nul), `ESP_ERR_INVALID_STATE` (non initialisé) ou un code d'erreur de lecture ADC.

---

### `sensor_analog_get_unit`

```c
const char *sensor_analog_get_unit(void);
```

Renvoie la chaîne `unit` stockée dans la configuration, ou `""` si le pilote n'est pas initialisé ou si `config.unit` valait `NULL`.

---

### `sensor_analog_deinit`

```c
void sensor_analog_deinit(void);
```

Libère la poignée d'unité ADC oneshot et efface tout l'état statique. Appel sans danger si le pilote n'est pas initialisé (aucune action).

---

## 6. Flux de données

```mermaid
sequenceDiagram
    participant BSP as Carte BSP / Init
    participant SA as sensor_analog
    participant ADC as ESP-IDF ADC oneshot
    participant SVC as ESP3DSensor Facade

    BSP->>SA: sensor_analog_configure(&config)
    SA->>ADC: adc_oneshot_new_unit(unit_id)
    ADC-->>SA: adc_handle
    SA->>ADC: adc_oneshot_config_channel(channel, atten, bitwidth)
    ADC-->>SA: ESP_OK
    SA-->>BSP: ESP_OK (_is_initialized = true)

    loop Interrogation toutes les N ms (depuis NVS esp3d_sensor_interval, par défaut 30 000 ms)
        SVC->>SA: sensor_analog_read(&data)
        SA->>ADC: adc_oneshot_read(adc_handle, channel)
        ADC-->>SA: raw_value (int, 0-4095)
        SA->>SA: data.value = converter(raw) OU (float)raw
        SA-->>SVC: ESP_OK · data.valid=true · data.raw · data.value
        SVC->>SVC: Normaliser vers ESP3DSensorData
        SVC->>SVC: Appeler le callback enregistré (esp3d_sensor_cb_t)
    end

    BSP->>SA: sensor_analog_deinit()
    SA->>ADC: adc_oneshot_del_unit(adc_handle)
    SA->>SA: _is_initialized = false · _adc_handle = NULL
```

---

## 7. Interaction entre les composants

```mermaid
graph LR
    subgraph "Système de compilation"
        CM["cmake/features.cmake<br/>SENSOR_ANALOG ON<br/>→ ESP3D_SENSOR_ANALOG_FEATURE"]
        SC["cmake/sanity_check.cmake<br/>Exactement un seul type de capteur"]
    end

    subgraph "Couche pilote (C)"
        SA["sensor_analog<br/>hardware/common/drivers/sensor_analog/"]
        LOG["esp3d_log<br/>components/esp3d_log/"]
        ADCIDF["esp_adc<br/>(intégré à ESP-IDF)"]
    end

    subgraph "Couche application (C++)"
        ESP3DS["ESP3DSensor<br/>main/modules/sensors/esp3d_sensor.cpp"]
        CMD210["[ESP210] commande<br/>main/core/commands/esp210.cpp"]
        NVS["NVS : esp3d_sensor_interval<br/>via ESP3DSettings"]
    end

    CM --> SA
    SC --> CM
    SA --> LOG
    SA --> ADCIDF
    ESP3DS -->|"#if ESP3D_SENSOR_ANALOG_FEATURE"| SA
    CMD210 --> ESP3DS
    NVS --> ESP3DS
```

`sensor_analog` n'a **aucune dépendance** vis-à-vis de LVGL, des tâches FreeRTOS, des services réseau ou du système de valeurs observables ESP3DValues. C'est un pilote C pur avec stockage statique, appelable depuis n'importe quel contexte sans risque de violer les contraintes de concurrence de LVGL.

---

## 8. Intégration : façade ESP3DSensor

`sensor_analog` est utilisé exclusivement par l'intermédiaire de la façade C++ `ESP3DSensor` dans `main/modules/sensors/`. Pour l'architecture complète de la façade — modèle d'interrogation, état de l'intégration à `ESP3DValues`, commandes `[ESP210]`/`[ESP420]` et enregistrement TXT mDNS `sensor` — voir **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)**.

La branche de compilation pertinente dans `esp3d_sensor.cpp` :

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

La façade normalise le résultat dans une structure unifiée `ESP3DSensorData`. `getDataString()` le met ensuite en forme en chaînes telles que `"12.3[V]"` pour les réponses à `[ESP210]` et `[ESP420]`.

> **Aucune intégration à `ESP3DValues`.** Contrairement au statut WiFi ou aux données de position, les lectures des capteurs ne sont pas transmises au système de valeurs observables. Aucun écran LVGL ne s'abonne actuellement aux données de capteur. Ajouter une tuile d'interface nécessiterait une nouvelle entrée `ESP3DValuesIndex` — ce câblage n'existe pas aujourd'hui.

---

## 9. `sensor_analog` vs `phy_potentiometer`

Les deux pilotes utilisent `esp_adc/adc_oneshot.h` pour lire une broche GPIO analogique. Ce sont des **pilotes indépendants** qui répondent à des objectifs différents et à des consommateurs différents.

```mermaid
graph LR
    subgraph "sensor_analog - capteur d'environnement"
        SA1[Lecture unique ponctuelle]
        SA2[Fonction de conversion facultative]
        SA3[Aucun filtrage]
        SA4[Aucun étalonnage ADC]
        SA5[Chaîne d'unité pour l'affichage]
        SA6[Consommateur : ESP3DSensor / ESP210]
    end

    subgraph "phy_potentiometer - périphérique d'entrée UI"
        PP1[1-3 échantillons par interrogation]
        PP2[Filtre moyenne mobile sur 5 échantillons]
        PP3["Étalonnage ADC (ajustement linéaire / par courbe selon la puce)"]
        PP4[Seuil de variation adaptatif : 8-15 unités ADC]
        PP5[Détection d'inactivité : fenêtre de 2 s]
        PP6[Consommateur : LVGL potentiometer_read_cb]
        PP7[Émet LV_EVENT_POTENTIOMETER_CHANGED]
    end
```

| Préoccupation | `sensor_analog` | `phy_potentiometer` |
|---|---|---|
| **Usage principal** | Capteurs génériques : température, tension, lumière | Bouton physique de correction de la vitesse d'avancement |
| **Filtrage** | Aucun | Moyenne mobile (5 échantillons) + seuil adaptatif |
| **Calibration ADC** | Aucune | `adc_cali_scheme` — ajustement linéaire (ESP32) ou ajustement par courbe (ESP32-S3) |
| **Type de sortie** | `float` valeur physique + entier brut | Entier ADC brut filtré (0–4095) |
| **Consommateur** | Façade `ESP3DSensor` | LVGL `lv_indev_t` (potentiometer_read_cb) |
| **Carte** | Toute (lorsque `SENSOR_ANALOG` est ON) | `pibot_pendant_v1_0` |
| **Protection de fonctionnalité** | `SENSOR_ANALOG` (actuellement OFF partout) | Toujours ON pour le BSP pibot_pendant_v1_0 |
| **Emplacement** | `hardware/common/drivers/sensor_analog/` | `hardware/common/drivers/phy_potentiometer/` |

> **Important :** `potentiometer_read_cb` dans `boards/pibot_pendant_v1_0/components/bsp/board_init.c` appelle `phy_potentiometer_read()`, **et non** `sensor_analog_read()`. Les deux pilotes ne partagent pas d'état.

---

## 10. Intégration à la compilation et drapeaux de fonctionnalité

```mermaid
flowchart TD
    A["CMakeLists.txt de la carte<br/>OPTION(SENSOR_SERVICE OFF)<br/>OPTION(SENSOR_ANALOG OFF)"]
    B["cmake/features.cmake"]
    C["#define ESP3D_SENSOR_FEATURE<br/>#define ESP3D_SENSOR_ANALOG_FEATURE"]
    D["Composant exclu de la compilation<br/>(features.cmake lignes 242-256)"]
    E["cmake/sanity_check.cmake<br/>Un seul parmi SENSOR_DHT /<br/>SENSOR_BMP280 / SENSOR_ANALOG doit être ON"]
    F["main/CMakeLists.txt<br/>modules/sensors/ inclus"]
    G["esp3d_sensor.cpp<br/>#if ESP3D_SENSOR_ANALOG_FEATURE"]
    H["sensor_analog.c"]

    A -->|configuration cmake| B
    B -->|"SENSOR_SERVICE ON + SENSOR_ANALOG ON"| C
    B -->|"SENSOR_ANALOG OFF"| D
    C --> E
    C --> F
    F --> G
    G --> H
```

| Drapeau CMake | Effet |
|---|---|
| `SENSOR_SERVICE OFF` *(par défaut pour toutes les cartes)* | Tout le sous-système de capteurs est exclu ; `sensor_analog` n'est pas compilé |
| `SENSOR_SERVICE ON` + `SENSOR_ANALOG ON` | Le composant `sensor_analog` est inclus ; `ESP3D_SENSOR_ANALOG_FEATURE` est défini |
| Plusieurs drapeaux de type de capteur `ON` simultanément | Erreur de compilation levée par `cmake/sanity_check.cmake` lignes 186–201 |

**Intervalle d'interrogation NVS :** `esp3d_sensor_interval` (par défaut 30 000 ms, défini dans `main/core/includes/esp3d_settings_defs.inc` lignes 717–722). Ajustable à chaud via `[ESP401]` sans republication du firmware.

---

## 11. Contraintes ESP32

### Instance statique unique

`sensor_analog.c` utilise trois variables statiques au niveau du module :

```c
static sensor_analog_config_t _config;
static bool _is_initialized = false;
static adc_oneshot_unit_handle_t _adc_handle = NULL;
```

**Un seul canal de capteur analogique peut être actif par binaire.** Cela est renforcé par le système de compilation (exactement un type de capteur par compilation) et par la garde d'initialisation idempotente.

### Conflit ADC2 / WiFi

L'ADC2 de l'ESP32 est partagé avec le chemin matériel RF du WiFi et **ne peut pas être utilisé de manière fiable tant que le WiFi est actif**. Sélectionnez toujours `ADC_UNIT_1` dans `sensor_analog_config_t` lorsque le WiFi est activé.

### Aucune allocation sur le tas

`sensor_analog_configure()` n'utilise que des structures de configuration ESP-IDF locales à la pile. La seule ressource persistante (`_adc_handle`) est un pointeur opaque vers le pool interne du pilote ADC d'ESP-IDF — aucun `malloc()` n'est appelé dans le pilote lui-même. Cela satisfait l'exigence du projet consistant à éviter l'allocation dynamique dans les pilotes matériels.

### Sûreté de thread

Il n'y a **aucun mutex** protégeant `_is_initialized`, `_adc_handle` ou `_config`. Le pilote suppose que :

1. `sensor_analog_configure()` est appelé une seule fois lors de l'initialisation de la carte, avant le démarrage de toute tâche FreeRTOS appelant `sensor_analog_read()`.
2. `sensor_analog_read()` est appelé depuis un seul contexte (la boucle network-tick qui pilote `ESP3DSensor::handle()`).
3. `sensor_analog_deinit()` n'est appelé que lors d'une séquence d'arrêt contrôlée, jamais en parallèle de `sensor_analog_read()`.

Si un accès concurrent devient nécessaire, ajoutez un spinlock `portMUX_TYPE` aux points d'appel — ne modifiez pas le pilote lui-même.

---

## 12. Exemple d'utilisation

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

---

## 13. Fichiers clés

| Fichier | Rôle |
|---|---|
| `hardware/common/drivers/sensor_analog/sensor_analog_config.h` | `sensor_analog_config_t`, `sensor_analog_data_t`, `sensor_analog_converter_fn_t` |
| `hardware/common/drivers/sensor_analog/sensor_analog.h` | API publique (`configure`, `read`, `get_unit`, `deinit`) |
| `hardware/common/drivers/sensor_analog/sensor_analog.c` | Implémentation — instance statique unique, ADC en one-shot |
| `hardware/common/drivers/sensor_analog/CMakeLists.txt` | Composant IDF ; nécessite `esp3d_log`, `esp_adc` |
| `main/modules/sensors/esp3d_sensor.h` / `.cpp` | Façade `ESP3DSensor` ; appelle `sensor_analog_configure()` et `sensor_analog_read()` |
| `cmake/features.cmake` | Associe le drapeau `SENSOR_ANALOG` → `ESP3D_SENSOR_ANALOG_FEATURE` ; exclut le composant lorsqu'il est OFF |
| `cmake/sanity_check.cmake` | Impose exactement un pilote de capteur par compilation (lignes 186–201) |
| `main/core/commands/esp210.cpp` | `[ESP210]` — obtenir/définir l'intervalle d'interrogation du capteur, obtenir la lecture actuelle |
| `main/core/includes/esp3d_settings_defs.inc` | Définition NVS de `esp3d_sensor_interval` (lignes 717–722, par défaut 30 000 ms) |
| `hardware/common/drivers/phy_potentiometer/phy_potentiometer.c` | Pilote de bouton distinct — **sans rapport** avec `sensor_analog` |

---

## 14. Documentation associée

- **[sensors.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/sensors.md)** — la façade `ESP3DSensor`, les trois types de pilotes de capteurs, le modèle d'interrogation, les commandes `[ESP210]`/`[ESP420]`, l'enregistrement TXT mDNS `sensor` et l'état d'intégration de `ESP3DValues`.
- **[esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)** — les niveaux de macros `esp3d_log` / `esp3d_log_e` et la configuration du backend utilisés dans l'ensemble de ce pilote.
- **[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)** — contraintes de fragmentation du tas pertinentes pour tous les pilotes matériels ESP32.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — clavier virtuel LVGL et gestion des entrées (consommateur de `phy_potentiometer`, pas de `sensor_analog`).
- **[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)** — architecture des pilotes de panneaux SPI / I80 / RGB, pour situer la couche plus large des pilotes BSP.
