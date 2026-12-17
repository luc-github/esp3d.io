---
title: "Pilotes de bus"
---

# Pilotes de bus

## Introduction

Le module **bus_drivers** fournit des abstractions de bus de communication partagées et réutilisables pour la Hardware Abstraction Layer (HAL). Il met en œuvre deux types de bus complémentaires qui forment l'épine dorsale de communication physique de tous les pilotes de périphériques embarqués :

- **`bus_i2c`** — pilote maître I2C matériel ESP-IDF avec une initialisation multi-clients sécurisée (empêche une double installation lorsque plusieurs périphériques partagent le même port I2C).
- **`bus_sw_spi`** — bus SPI logiciel (bit-bang) destiné aux contrôleurs tactiles qui ne peuvent pas partager le périphérique SPI matériel de l'écran.

Ce module se situe au niveau le plus bas de la pile HAL. Les pilotes de périphériques de plus haut niveau — contrôleurs tactiles, expanders E/S — appellent ce module au lieu d'appeler directement les API de bus d'ESP-IDF. Cela garantit une voie d'initialisation unique et sécurisée, même lorsque plusieurs pilotes sont câblés sur le même bus physique.

---

## Architecture

```mermaid
graph TD
    subgraph HAL["Couche d'abstraction matérielle"]
        subgraph bus_drivers["bus_drivers (ce module)"]
            I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
            SWSPI["bus_sw_spi\nhardware/common/drivers/bus_sw_spi/"]
        end

        subgraph touch["Contrôleurs tactiles"]
            FT5["touch_ft5x06 (I2C)"]
            FT6["touch_ft6336u (I2C)"]
            GT9["touch_gt911 (I2C)"]
            XPT["touch_xpt2046 (SPI logiciel)"]
        end

        subgraph ioexp["Extensionneurs d'E/S"]
            TCA["io_tca9554 (I2C)"]
            CH4["io_ch422g (I2C)"]
        end
    end

    subgraph ESP_IDF["Pilotes ESP-IDF"]
        HW_I2C["i2c_driver_install()\ni2c_param_config()\ni2c_driver_delete()"]
        HW_GPIO["GPIO bit-bang\n(cs/clk/mosi/miso)"]
    end

    subgraph BSP["Support de carte (BSP)"]
        BOARD["board_init.c\n(BSP par carte)"]
    end

    FT5 --> I2C
    FT6 --> I2C
    GT9 --> I2C
    TCA --> I2C
    CH4 --> I2C
    XPT --> SWSPI

    I2C --> HW_I2C
    SWSPI --> HW_GPIO

    BOARD --> touch
    BOARD --> ioexp

    style bus_drivers fill:#2a4a6b,color:#fff,stroke:#4a8abf
    style touch fill:#1a3a2a,color:#fff,stroke:#3a7a5a
    style ioexp fill:#3a2a1a,color:#fff,stroke:#7a5a3a
    style ESP_IDF fill:#1a1a3a,color:#fff,stroke:#4a4abf
    style BSP fill:#2a1a3a,color:#fff,stroke:#7a4abf
```

---

## Composants

### `bus_i2c` — pilote de bus I2C matériel

**Source :** `hardware/common/drivers/bus_i2c/bus_i2c.c`  
**En-tête :** `hardware/common/drivers/bus_i2c/bus_i2c.h`

Enveloppe le pilote maître I2C d'ESP-IDF avec un **garde d'initialisation multi-clients sécurisée**. Ce garde est essentiel sur les cartes où deux pilotes de périphériques sans lien entre eux (par ex. un expander E/S TCA9554 et un contrôleur tactile GT911) ciblent tous deux le même port I2C. Sans ce garde, le second appel à `i2c_driver_install()` peut renvoyer `ESP_FAIL` au lieu du `ESP_ERR_INVALID_STATE` attendu, ce qui fait échouer la séquence d'initialisation de la carte.

#### Conception — déduplication des ports partagés

```c
// Module-level tracking array — one entry per I2C port
static bool s_installed[I2C_NUM_MAX] = {false};
```

Le tableau statique `s_installed[]` indique quels ports I2C ont déjà été initialisés. Lors de tout appel ultérieur à `bus_i2c_init()` pour un port déjà installé, la fonction renvoie immédiatement `ESP_OK` sans toucher au pilote. La première carte qui en a eu besoin est `esp32s3_hmi43v3`, où l'expander TCA9554 et le contrôleur tactile GT911 partagent tous deux le port I2C 0.

#### API

| Fonction | Signature | Description |
|---|---|---|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda_pin, gpio_num_t scl_pin, int clk_speed)` | Installe le pilote maître I2C sur `port`. Idempotent : renvoie immédiatement `ESP_OK` s'il est déjà installé. Active les résistances de rappel internes SDA/SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Désinstalle le pilote I2C et efface le drapeau de suivi, ce qui permet à `bus_i2c_init()` de réinstaller le pilote si nécessaire. |

#### Flux d'initialisation

```mermaid
flowchart TD
    A["Le pilote périphérique appelle\nbus_i2c_init(port, sda, scl, speed)"] --> B{s_installed\nport déjà configuré ?}
    B -- Oui --> C["Retourner ESP_OK immédiatement\n(aucune action - pilote déjà actif)"]
    B -- Non --> D["i2c_param_config()\ndéfinir le mode, les broches, les pull-up, la vitesse"]
    D --> E["i2c_driver_install()\ninstaller le pilote maître"]
    E --> F{ret == ESP_OK ou\nESP_ERR_INVALID_STATE ?}
    F -- "Non (erreur réelle)" --> G["Retourner le code d'erreur\nà l'appelant"]
    F -- Oui --> H["s_installed[port] = true"]
    H --> I["Retourner ESP_OK"]

    style C fill:#1a3a1a,color:#fff
    style G fill:#3a1a1a,color:#fff
    style I fill:#1a3a1a,color:#fff
```

---

### `bus_sw_spi` — pilote de bus SPI logiciel (bit-bang)

**Source :** `hardware/common/drivers/bus_sw_spi/bus_sw_spi.h`

Fournit une implémentation SPI logicielle au-dessus de simples broches GPIO. Utilisée exclusivement pour les **contrôleurs tactiles résistifs** (XPT2046) sur les cartes où le circuit tactile ne peut pas partager le bus SPI matériel du panneau d'affichage (par ex., `esp32_2432s028r`, `esp32_3248s035r`).

#### Structure de configuration

```c
typedef struct {
    int8_t cs_pin;    // Chip-select (active-low)
    int8_t clk_pin;   // SPI clock (SCK)
    int8_t mosi_pin;  // Master-out, slave-in (MOSI)
    int8_t miso_pin;  // Master-in, slave-out (MISO)
} bus_sw_spi_config_t;
```

#### API

| Fonction | Signature | Description |
|---|---|---|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Configure les broches GPIO pour le SPI en bit-bang. Doit être appelé une fois avant toute lecture. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Active CS, émet l'octet de registre/de commande, lit une réponse de 16 bits, puis désactive CS. Renvoie la valeur de 16 bits lue. |

#### Chronogramme des transactions SPI

```mermaid
sequenceDiagram
    participant Driver as Pilote tactile<br/>(xpt2046)
    participant SWSPI as bus_sw_spi
    participant GPIO as Broches GPIO ESP32

    Driver->>SWSPI: bus_sw_spi_read_reg16(0x90)
    SWSPI->>GPIO: CS → BAS
    loop 8 cycles d'horloge (octet de commande)
        SWSPI->>GPIO: Bascule CLK + bit MOSI
    end
    loop 16 cycles d'horloge (mot de réponse)
        SWSPI->>GPIO: Bascule CLK
        GPIO-->>SWSPI: Échantillonnage MISO
    end
    SWSPI->>GPIO: CS → HAUT
    SWSPI-->>Driver: uint16_t résultat
```

---

## Intégration avec le BSP

Le module bus_drivers est transparent pour le code d'initialisation de la carte. Le fichier `board_init.c` de chaque BSP initialise directement les pilotes de périphériques (contrôleurs tactiles, expanders E/S), et ces pilotes appellent en interne `bus_i2c` ou `bus_sw_spi`.

```mermaid
graph LR
    subgraph Board["board_init.c (par carte)"]
        BI["board_init()"]
        IT["init_touch_controller()"]
    end

    subgraph Peripherals["Pilotes périphériques"]
        GT["touch_gt911_init()"]
        TCA["io_tca9554_init()"]
        XPT["touch_xpt2046_init()"]
    end

    subgraph Buses["bus_drivers"]
        I2C["bus_i2c_init()"]
        SWS["bus_sw_spi_init()"]
    end

    BI --> IT
    BI --> TCA
    IT --> GT
    IT --> XPT

    GT  -->|"port I2C 0"| I2C
    TCA -->|"port I2C 0"| I2C
    XPT -->|"broches GPIO"| SWS

    style Buses fill:#2a4a6b,color:#fff,stroke:#4a8abf
```

> **Note :** L'appel à `bus_i2c_init()` depuis `touch_gt911_init()` et depuis `io_tca9554_init()` cible tous deux le port 0 sur des cartes comme `esp32s3_hmi43v3`. Le garde de déduplication garantit que seul le premier appel installe le pilote ; le second est une opération sans effet.

---

## Choix du bus par périphérique

| Périphérique | Pilote | Bus | Cartes |
|---|---|---|---|
| FocalTech FT5x06 | `touch_ft5x06` | `bus_i2c` | `esp32s3_4827s043c`, `esp32s3_8048_touch_lcd_7` |
| FocalTech FT6336U | `touch_ft6336u` | `bus_i2c` | `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` |
| Goodix GT911 | `touch_gt911` | `bus_i2c` | `esp32s3_bzm_tft35_gt911`, `esp32s3_hmi43v3` |
| XPT2046 | `touch_xpt2046` | `bus_sw_spi` | `esp32_2432s028r`, `esp32_3248s035r` |
| TI TCA9554 | `io_tca9554` | `bus_i2c` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| CH422G | `io_ch422g` | `bus_i2c` | `esp32s3_8048_touch_lcd_7` et les modèles 80xx associés |

---

## Contraintes mémoire et d'exécution sur ESP32

- **État statique uniquement :** le tableau `s_installed[]` est un tableau statique de taille connue à la compilation (`I2C_NUM_MAX` entrées, généralement 2 sur ESP32 et 1 sur ESP32-S3). Aucune allocation dans le tas n'a lieu dans ce module.
- **Aucune tâche FreeRTOS :** les deux pilotes sont purement synchrones. `bus_sw_spi_read_reg16()` est une routine GPIO bloquante en bit-bang ; elle ne doit pas être appelée depuis une ISR ni depuis la tâche LVGL pendant un vidage de trame.
- **Séparation Core 0 / Core 1 :** l'initialisation du bus a lieu depuis le contexte d'initialisation du BSP (Core 0). Après l'initialisation, les callbacks de lecture tactile (`touch_read_cb`) sont invoqués par LVGL sur le Core 1. La fonction `bus_sw_spi_read_reg16()` est sans état entre les appels et convient à ce schéma d'accès tant qu'un seul appelant est actif à la fois (ce que garantit le modèle d'interrogation de LVGL).
- **Évitement des conflits SPI :** sur les cartes à tactile résistif (XPT2046), le panneau d'affichage utilise le périphérique SPI matériel et `bus_sw_spi` fonctionne indépendamment sur des broches GPIO dédiées, ce qui élimine tout besoin d'arbitrage ou de verrouillage du bus.

---

## Dépendances et modules associés

| Module | Relation | Documentation |
|---|---|---|
| `touch_controllers` | Principal consommateur de `bus_i2c` (FT5x06, FT6336U, GT911) et de `bus_sw_spi` (XPT2046) | [touch_controllers.md](touch_controllers.md) |
| `io_expanders` | Consommateur de `bus_i2c` (TCA9554, CH422G) | [io_expanders.md](io_expanders.md) |
| `bsp` / `board_init` | Orchestre l'initialisation des périphériques ; bus_drivers est appelé de manière transitive | [bsp_board_initialization.md](bsp_board_initialization.md) |

---

## Structure des fichiers

```
hardware/common/drivers/
├── bus_i2c/
│   ├── bus_i2c.h          # Public API: bus_i2c_init(), bus_i2c_deinit()
│   └── bus_i2c.c          # Implementation with s_installed[] dedup guard
└── bus_sw_spi/
    ├── bus_sw_spi.h        # Public API + bus_sw_spi_config_t struct
    └── bus_sw_spi.c        # Bit-bang GPIO implementation
```
