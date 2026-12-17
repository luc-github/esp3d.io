---
title: "Extenseurs d'E/S BSP"
---

# Extenseurs d'E/S BSP

## Introduction

Le module `bsp_io_expanders` fournit des pilotes légers et indépendants de la carte pour les extenseurs d'E/S I2C, utilisés dans la Hardware Abstraction Layer (HAL). Il couvre actuellement deux puces — **CH422G** et **TCA9554** — qui toutes deux étendent le nombre de lignes GPIO disponibles via le bus I2C. Ces pilotes sont partagés par toutes les variantes de carte prises en charge et se trouvent sous `hardware/common/drivers/`.

Les extenseurs d'E/S sont utilisés partout où l'ESP32 ou l'ESP32-S3 ne dispose pas de suffisamment de broches GPIO natives pour commander les signaux de rétroéclairage de l'écran, les lignes de réinitialisation, les broches d'activation ou d'autres signaux de contrôle au niveau de la carte. Le code BSP spécifique à la carte dans [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) instancie et configure ces pilotes au démarrage ; ils reposent sur le bus I2C fourni par [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph HAL["Couche d'abstraction matérielle"]
        subgraph BSP["Package de support de carte"]
            BOARD_INIT["bsp_board_initialization\n(board_init)"]
        end

        subgraph IO_EXP["bsp_io_expanders (ce module)"]
            CH422G["Pilote CH422G\nio_ch422g.c\nio_ch422g_config.h"]
            TCA9554["Pilote TCA9554\nio_tca9554.c\nio_tca9554_config.h"]
        end

        subgraph BUS["bsp_bus_drivers"]
            I2C["bus_i2c\n(pilote i2c ESP-IDF)"]
        end
    end

    BOARD_INIT -->|"io_ch422g_configure()"| CH422G
    BOARD_INIT -->|"io_tca9554_configure()"| TCA9554
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_to_device()\ni2c_master_write_read_device()"| I2C
    I2C -->|"Transactions du bus I2C"| HW["Puces d'extension d'E/S physiques"]
```

Les deux pilotes suivent le même cycle de vie :

1. Le BSP appelle `*_configure()` une seule fois pendant `board_init`.
2. Le BSP (ou le code d'initialisation de l'écran/du tactile) appelle les fonctions d'écriture/lecture selon les besoins à l'exécution.
3. `*_deinit()` marque le pilote comme non initialisé; le bus I2C lui-même est géré séparément par [`bsp_bus_drivers`](bsp_bus_drivers.md).

---

## Description des composants

### Pilote CH422G

**Fichiers :**
- `hardware/common/drivers/io_ch422g/io_ch422g.c`
- `hardware/common/drivers/io_ch422g/io_ch422g_config.h`

Le CH422G est un extenseur d'E/S purement **en sortie** (EXIO0–EXIO7, push-pull) doté d'un modèle d'adressage I2C non conventionnel : au lieu d'une seule adresse de dispositif combinée à un octet de sélection de registre, la puce expose chaque registre sous la forme d'une **adresse de bus I2C distincte et fixe**. Cela signifie :

| Registre | Adresse I2C fixe | Rôle |
|---|---|---|
| Système/mode | `0x24` | Configure EXIO0-7 en mode sortie push-pull (écriture de `0x01`) |
| Données de sortie | `0x38` | Commande EXIO0-7 à l'état haut/bas (un octet, un bit par broche) |

Le pilote maintient un état singleton (`_is_initialized`, `_i2c_port`) afin de pouvoir être appelé depuis n'importe où dans le BSP sans passer de handle.

#### Structure de configuration — `io_ch422g_config_t`

| Champ | Type | Description |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Port I2C de l'ESP-IDF (`I2C_NUM_0` ou `I2C_NUM_1`) |
| `i2c_clk_speed` | `int` | Fréquence d'horloge I2C en Hz |
| `initial_output` | `uint8_t` | Masque de bits écrit sur EXIO0-7 lors de l'initialisation |

#### API publique

| Fonction | Renvoie | Description |
|---|---|---|
| `io_ch422g_configure(const io_ch422g_config_t *config)` | `esp_err_t` | Place la puce en mode sortie et écrit la valeur de sortie initiale. Doit être appelée une fois avant toute écriture. |
| `io_ch422g_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Écrit les 8 bits de sortie simultanément. |
| `io_ch422g_deinit(void)` | `void` | Réinitialise le drapeau d'initialisation; ne touche pas au bus I2C. |

> **Remarque :** Les adresses I2C `0x24` et `0x38` sont des constantes codées en dur dans le pilote — elles sont définies par la puce, et non par la politique de la carte. Seuls `initial_output` et les réglages de port proviennent du BSP de la carte.

---

### Pilote TCA9554

**Fichiers :**
- `hardware/common/drivers/io_tca9554/io_tca9554.c`
- `hardware/common/drivers/io_tca9554/io_tca9554_config.h`

Le TCA9554 est un extenseur d'E/S **bidirectionnel 8 bits** complet qui utilise un modèle I2C conventionnel : une seule adresse de dispositif avec un octet de décalage de registre. Il prend en charge le contrôle de la direction par broche, l'inversion de polarité, ainsi que les opérations de lecture et d'écriture.

#### Carte des registres

| Registre | Décalage | Description |
|---|---|---|
| Port d'entrée | `0x00` | Lit le niveau logique réel de chaque broche (quelle que soit la direction) |
| Port de sortie | `0x01` | Définit la bascule de sortie pour les broches configurées en sortie |
| Inversion de polarité | `0x02` | Inverse la polarité observée lors des lectures d'entrée (1 = inversé par bit) |
| Configuration | `0x03` | Direction de la broche : 1 = entrée, 0 = sortie |

Comme l'adresse I2C de la puce est définie par des broches d'adressage matériel (A0, A1, A2), le pilote prend en charge la **découverte automatique de l'adresse** : le BSP de la carte fournit jusqu'à trois adresses candidates dans `i2c_addr[]`; le pilote sonde chacune d'elles lors de la configuration et utilise la première qui répond avec succès.

#### Structure de configuration — `io_tca9554_config_t`

| Champ | Type | Description |
|---|---|---|
| `i2c_addr[3]` | `uint8_t[]` | Adresses I2C candidates, terminées par zéro |
| `i2c_port` | `i2c_port_t` | Port I2C de l'ESP-IDF |
| `i2c_clk_speed` | `int` | Fréquence d'horloge I2C en Hz |
| `direction_mask` | `uint8_t` | Direction par bit (1 = entrée, 0 = sortie) |
| `initial_output` | `uint8_t` | Valeur initiale de la bascule de sortie écrite lors de la configuration |

#### API publique

| Fonction | Renvoie | Description |
|---|---|---|
| `io_tca9554_configure(const io_tca9554_config_t *config)` | `esp_err_t` | Sonde les adresses candidates, définit la direction, écrit la sortie initiale. |
| `io_tca9554_deinit(void)` | `void` | Réinitialise les drapeaux d'état; ne touche pas au bus I2C. |
| `io_tca9554_set_configuration(uint8_t val)` | `esp_err_t` | Met à jour le registre de direction à l'exécution (1 = entrée, 0 = sortie par bit). |
| `io_tca9554_write_output_pins(uint8_t pin_val)` | `esp_err_t` | Écrit les 8 bits de sortie simultanément via le registre Port de sortie. |
| `io_tca9554_read_output_pins(uint8_t *pin_val)` | `esp_err_t` | Relit le registre de la bascule de sortie (et non le niveau réel de la broche). |
| `io_tca9554_read_input_pins(uint8_t *pin_val)` | `esp_err_t` | Lit le niveau logique réel des 8 broches via le registre Port d'entrée. |
| `io_tca9554_set_polarity_inversion(uint8_t val)` | `esp_err_t` | Définit le registre d'inversion de polarité (1 = inversion par bit). |

---

## Comparaison des pilotes

| Fonctionnalité | CH422G | TCA9554 |
|---|---|---|
| Nombre de broches | 8 (EXIO0-7) | 8 (P0-P7) |
| Direction | Sortie uniquement | Configurable par bit |
| Schéma d'adressage I2C | Deux adresses de bus fixes distinctes par registre | Adresse unique du dispositif + octet de décalage de registre |
| Sondage d'adresse | Inutile (fixé par la puce) | Oui — jusqu'à 3 adresses candidates analysées |
| Lecture d'entrée | Non | Oui (`io_tca9554_read_input_pins`) |
| Relecture de la bascule de sortie | Non | Oui (`io_tca9554_read_output_pins`) |
| Inversion de polarité | Non | Oui (`io_tca9554_set_polarity_inversion`) |
| Changement de direction à l'exécution | Non | Oui (`io_tca9554_set_configuration`) |
| Garde de délai d'expiration I2C | 50 ms | 50 ms |

---

## Flux de données

### Séquence d'initialisation

```mermaid
sequenceDiagram
    participant BSP as board_init (BSP)
    participant DRV as Pilote d'extension d'E/S
    participant I2C as ESP-IDF I2C
    participant CHIP as Puce physique

    BSP->>DRV: *_configure(&config)
    DRV->>I2C: Écrire le registre de mode/direction
    I2C->>CHIP: Transaction I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV->>I2C: Écrire le registre de sortie initial
    I2C->>CHIP: Transaction I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK (_is_initialized = true)
```

### Écriture à l'exécution (les deux pilotes)

```mermaid
sequenceDiagram
    participant BSP as Appelant (BSP / Init affichage)
    participant DRV as Pilote d'extenseur d'E/S
    participant I2C as ESP-IDF I2C
    participant CHIP as Puce physique

    BSP->>DRV: *_write_output_pins(val)
    DRV->>DRV: Garde : vérification de _is_initialized
    DRV->>I2C: i2c_master_write_to_device(port, addr, &val, 1, timeout)
    I2C->>CHIP: Transaction d'écriture I2C
    CHIP-->>I2C: ACK
    I2C-->>DRV: ESP_OK
    DRV-->>BSP: ESP_OK
```

### Lecture à l'exécution (TCA9554 uniquement)

```mermaid
sequenceDiagram
    participant BSP as Appelant (BSP)
    participant DRV as Pilote TCA9554
    participant I2C as ESP-IDF I2C
    participant CHIP as Puce TCA9554

    BSP->>DRV: io_tca9554_read_input_pins(&pin_val)
    DRV->>DRV: Garde : _is_initialized + pin_val != NULL
    DRV->>I2C: i2c_master_write_read_device(port, addr, &reg, 1, &data, 1, timeout)
    I2C->>CHIP: Écrire l'octet d'adresse du registre (0x00)
    CHIP-->>I2C: Octet de données (états des broches) + ACK
    I2C-->>DRV: 1 octet dans data
    DRV-->>BSP: ESP_OK + *pin_val rempli
```

---

## Flux de découverte de l'adresse du TCA9554

```mermaid
flowchart TD
    A["io_tca9554_configure() appelé"] --> B["Copier la configuration dans _config statique"]
    B --> C["i = 0, probe_ret = ESP_FAIL"]
    C --> D{"i2c_addr[i] != 0\nET i < 3 ?"}
    D -->|Non| E["Aucun périphérique trouvé"]
    E --> F["Retourner probe_ret\n(ESP_ERR_*)"]
    D -->|Oui| G["Définir _i2c_addr = i2c_addr[i]"]
    G --> H["Écrire CONFIGURATION_REG\navec direction_mask"]
    H --> I{"ESP_OK ?"}
    I -->|Non| J["_i2c_addr = 0, i++"]
    J --> D
    I -->|Oui| K["Périphérique confirmé à l’adresse"]
    K --> L["Écrire OUTPUT_PORT_REG\navec initial_output"]
    L --> M["_is_initialized = true"]
    M --> N["Retourner ESP_OK"]
```

---

## Notes d'implémentation

### Pattern singleton
Les deux pilotes utilisent un état statique au niveau du module (`_is_initialized`, `_i2c_port`/`_config`, `_i2c_addr`). Cela signifie qu'une seule instance de chaque type de puce peut être active par compilation. Il s'agit d'un choix de conception délibéré afin d'éviter l'allocation sur le tas (heap) sur l'ESP32 aux capacités mémoire limitées — voir les contraintes mémoire de `CLAUDE.md`.

### Délai d'expiration I2C
Les deux pilotes codent en dur un délai d'expiration I2C de 50 ms (`I2C_TIMEOUT_MS 50`). Il est volontairement court pour éviter de bloquer la tâche LVGL exécutée sur le Core 1. Le commentaire dans les fichiers source l'indique explicitement : *« keep short to avoid blocking LVGL polling »*. Voir [`bsp_bus_drivers`](bsp_bus_drivers.md) pour l'initialisation du bus I2C.

### Propagation des erreurs
Toutes les fonctions publiques renvoient un `esp_err_t`. Des vérifications de garde contre une utilisation avant initialisation sont présentes dans chaque fonction d'écriture/lecture — elles renvoient immédiatement `ESP_ERR_INVALID_STATE` si le pilote n'a pas été configuré. Les échecs survenant pendant la configuration sont journalisés avec `esp3d_log_e()` et propagés jusqu'à `board_init`.

### Particularité d'adressage du CH422G
Le CH422G n'a pas d'octet d'adresse de registre dans son protocole I2C. Chaque registre constitue une adresse de dispositif I2C distincte sur le bus. Lorsqu'on écrit dans la puce, seul un **unique octet de données** est envoyé (aucun octet d'adresse de registre préalable). C'est l'inverse du schéma conventionnel utilisé par le TCA9554 et par la plupart des autres périphériques I2C.

---

## Dépendances

```mermaid
graph TD
    IO_EXP["bsp_io_expanders"] --> BUS["bsp_bus_drivers\n(bus_i2c)"]
    IO_EXP --> LOG["esp3d_log\n(macros de log)"]
    IO_EXP --> ESPIDF["ESP-IDF\ndriver/i2c.h"]
    BOARD["bsp_bsp_board_initialization"] --> IO_EXP
```

| Dépendance | Rôle |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Fournit le `i2c_port_t` initialisé utilisé dans toutes les transactions. Le bus I2C **doit** être initialisé avant d'appeler une fonction `*_configure()`. |
| `esp3d_log` | Journalisation de diagnostic via les macros `esp3d_log()` et `esp3d_log_e()` |
| ESP-IDF `driver/i2c.h` | `i2c_master_write_to_device`, `i2c_master_write_read_device` |

Les pilotes **n'initialisent pas** eux-mêmes le bus I2C. Le BSP est chargé d'appeler l'initialisation du bus I2C avant d'appeler `io_ch422g_configure()` ou `io_tca9554_configure()`.

---

## Modules liés

| Module | Relation |
|---|---|
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | Fournit le bus I2C sous-jacent partagé par les expanders d'IO, les contrôleurs tactiles et les autres périphériques |
| [`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md) | Appelle `*_configure()` au démarrage ; gère le cycle de vie des instances d'expander d'IO |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | Les contrôleurs tactiles (FT5x06, GT911) partagent le même bus I2C que les expanders d'IO |
| [`bsp`](bsp.md) | Module BSP parent regroupant tous les pilotes matériels du HAL |
