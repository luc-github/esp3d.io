---
title: "Pilotes de bus BSP"
---

# Pilotes de bus BSP

## Aperçu

Le module `bsp_bus_drivers` fournit des **abstractions de bus de communication de bas niveau** pour la couche d'abstraction matérielle (HAL). Il contient exactement deux pilotes :

| Pilote | Protocole | Objectif |
|--------|----------|---------|
| `bus_i2c` | I²C (matériel) | Bus maître I²C partagé — sert plusieurs périphériques simultanément (contrôleurs tactiles, extenseurs d'E/S) |
| `bus_sw_spi` | SPI (bit-banged) | Bus SPI logiciel — pour les contrôleurs tactiles qui ne peuvent pas partager le bus SPI matériel de l'écran |

Ces pilotes sont des **composants d'infrastructure**, et non des API destinées à l'utilisateur final. Ils se situent en dessous des contrôleurs tactiles et des extenseurs d'E/S, et au-dessus des pilotes périphériques ESP-IDF. Aucun code applicatif ne les appelle directement — ils sont toujours appelés par [bsp_touch_controllers](bsp_touch_controllers.md) et [bsp_io_expanders](bsp_io_expanders.md) lors de [bsp_board_initialization](bsp_board_initialization.md).

---

## Architecture

### Position dans la couche d'abstraction matérielle

```mermaid
graph TD
    BSP["BSP - board_init.c\n(bsp_board_initialization)"]

    subgraph BUS["bsp_bus_drivers - Module actuel"]
        I2C["bus_i2c\nMaître I²C matériel"]
        SWSPI["bus_sw_spi\nSPI logiciel (bit-bang)"]
    end

    subgraph TOUCH["bsp_touch_controllers"]
        FT5["FT5x06 (I²C)"]
        FT6["FT6336U (I²C)"]
        GT9["GT911 (I²C)"]
        XPT["XPT2046 (SPI)"]
    end

    subgraph IOEXP["bsp_io_expanders"]
        TCA["TCA9554 (I²C)"]
        CH4["CH422G (I²C)"]
    end

    ESPIDF["ESP-IDF\ni2c_driver_install / GPIO"]

    BSP -->|"appelle bus_i2c_init()"| I2C
    BSP -->|"appelle bus_sw_spi_init()"| SWSPI

    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    I2C --> TCA
    I2C --> CH4

    SWSPI --> XPT

    I2C --> ESPIDF
    SWSPI --> ESPIDF

    style BUS fill:#e8f5e9,stroke:#388e3c
```

### Sélection du bus selon la carte

Le `board_init.c` de chaque carte sélectionne son bus en fonction des périphériques montés :

```mermaid
flowchart LR
    subgraph I2C_Boards["Cartes bus I²C"]
        B1["esp32s3_4827s043c\nGT911"]
        B2["esp32s3_8048_touch_lcd_7\nCH422G + GT911"]
        B3["esp32s3_8048s043c/050c/070c\nGT911"]
        B4["esp32s3_bzm_tft35_gt911\nGT911"]
        B5["esp32s3_hmi43v3\nFT5x06 + TCA9554"]
        B6["esp32s3_zx3d50ce02s_usrc_4832\nFT5x06"]
        B7["pibot_pendant_v1_0\nFT6336U"]
    end

    subgraph SWSPI_Boards["Cartes SPI logiciel"]
        C1["esp32_2432s028r\nXPT2046"]
    end

    subgraph HWSPI_Boards["Cartes SPI matériel\n(pas de bus_sw_spi)"]
        D1["esp32_3248s035r\nXPT2046 sur le SPI d'affichage"]
    end

    I2C_Boards --> BUS_I2C["bus_i2c"]
    SWSPI_Boards --> BUS_SWSPI["bus_sw_spi"]
    HWSPI_Boards --> ESP_SPI["ESP-IDF spi_bus_add_device\n(direct - pas de surcouche bus)"]
```

> **Note sur `esp32_3248s035r`** : sur cette carte, le contrôleur tactile XPT2046 est connecté directement au bus SPI matériel de l'écran à l'aide de `spi_bus_add_device()`. Il n'utilise **pas** `bus_sw_spi`. Le pilote `bus_sw_spi` n'est nécessaire que lorsque le contrôleur tactile fonctionne sur un bus SPI totalement distinct et dédié (comme sur `esp32_2432s028r`).

---

## Composants

### 1. Pilote de bus I²C (`bus_i2c`)

**Fichiers** : `hardware/common/drivers/bus_i2c/bus_i2c.c` / `bus_i2c.h`

#### Objectif

Fournit une surcouche de **bus maître I²C idempotente**. Le problème critique qu'elle résout : sur les cartes où un contrôleur tactile et un extenseur d'E/S partagent le même bus I²C physique, les deux pilotes appellent `bus_i2c_init()` de manière indépendante. Sans cette surcouche, le second appel à `i2c_driver_install()` échouerait — ESP-IDF ne renvoie pas de manière fiable `ESP_ERR_INVALID_STATE` lors d'une réinstallation (on a observé le renvoi de `ESP_FAIL` sur `esp32s3_hmi43v3`). La surcouche suit les ports installés dans un tableau statique et rend l'init appelable plusieurs fois en toute sécurité.

#### API

| Fonction | Signature | Description |
|----------|-----------|-------------|
| `bus_i2c_init` | `esp_err_t bus_i2c_init(i2c_port_t port, gpio_num_t sda, gpio_num_t scl, int clk_speed)` | Installe le pilote maître I²C sur `port`. Idempotent — renvoie `ESP_OK` immédiatement s'il est déjà installé. Active les pull-ups sur SDA et SCL. |
| `bus_i2c_deinit` | `esp_err_t bus_i2c_deinit(i2c_port_t port)` | Supprime le pilote I²C de `port` et efface son indicateur de suivi. |

#### Suivi interne

```c
/* Per-port installation state */
static bool s_installed[I2C_NUM_MAX] = {false};
```

Ce tableau statique persiste pendant toute la durée de vie du firmware. Un port est marqué comme installé après un `i2c_driver_install()` réussi et n'est effacé que par `bus_i2c_deinit()`.

#### Configuration

Le pilote configure toujours l'I²C en mode maître avec les pull-ups matériels activés :

```c
i2c_config_t conf = {
    .mode             = I2C_MODE_MASTER,
    .sda_io_num       = sda_pin,
    .scl_io_num       = scl_pin,
    .sda_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .scl_pullup_en    = GPIO_PULLUP_ENABLE,   // always ON
    .master.clk_speed = clk_speed,
};
```

---

### 2. Pilote de bus SPI logiciel (`bus_sw_spi`)

**Fichiers** : `hardware/common/drivers/bus_sw_spi/bus_sw_spi.c` / `bus_sw_spi.h`

#### Objectif

Met en œuvre un **bus SPI bit-bangé (logiciel)** pour le contrôleur tactile XPT2046 lorsqu'il ne peut pas partager le bus SPI matériel de l'écran. C'est nécessaire sur des cartes comme `esp32_2432s028r` où l'écran et le tactile se trouvent sur des bus SPI distincts, avec des temporisations ou une gestion du CS incompatibles.

#### Structure de configuration

```c
typedef struct {
    int8_t cs_pin;    // Chip Select GPIO
    int8_t clk_pin;   // Clock GPIO
    int8_t mosi_pin;  // MOSI GPIO
    int8_t miso_pin;  // MISO GPIO
} bus_sw_spi_config_t;
```

#### API

| Fonction | Signature | Description |
|----------|-----------|-------------|
| `bus_sw_spi_init` | `esp_err_t bus_sw_spi_init(const bus_sw_spi_config_t *config)` | Configure les quatre broches GPIO pour le fonctionnement en SPI bit-bangé. |
| `bus_sw_spi_read_reg16` | `uint16_t bus_sw_spi_read_reg16(uint8_t reg)` | Envoie un octet de commande/registre et lit une réponse de 16 bits en générant les horloges. Utilisé par `touch_xpt2046_spi_read_reg12` pour lire la valeur ADC brute de 12 bits. |

#### Intégration du XPT2046

Le fichier `touch_xpt2046_def.h` au niveau de la carte fournit un adaptateur léger qui associe `bus_sw_spi_read_reg16()` à l'interface de callback du pilote XPT2046 :

```c
static inline uint16_t touch_xpt2046_spi_read_reg12(uint8_t reg) {
    return bus_sw_spi_read_reg16(reg) >> 3;  // 16-bit raw → 12-bit ADC value
}
```

Ce callback est branché dans `touch_xpt2046_config_t.read_reg12_fn` lors de l'initialisation de la carte, ce qui laisse le pilote XPT2046 lui-même indépendant du bus — il ne voit que le callback, pas le type de bus.

---

## Flux de données et séquences d'initialisation

### Initialisation du bus I²C (schéma de bus partagé)

```mermaid
sequenceDiagram
    participant BI as board_init.c
    participant BUS as bus_i2c
    participant IO as io_ch422g / io_tca9554
    participant TC as touch_gt911 / touch_ft5x06

    BI->>BUS: bus_i2c_init(port, sda, scl, freq)
    BUS->>BUS: vérifier s_installed[port]
    alt Port non encore installé
        BUS->>BUS: i2c_param_config()
        BUS->>BUS: i2c_driver_install()
        BUS->>BUS: s_installed[port] = true
    else Port déjà installé
        BUS-->>BI: ESP_OK (aucune action)
    end
    BUS-->>BI: ESP_OK

    opt Extenseur d'E/S présent (p. ex. esp32s3_8048_touch_lcd_7)
        BI->>IO: io_ch422g_configure(&cfg)
        IO->>BUS: bus_i2c_init(port, ...) ← idempotent, retourne immédiatement
        IO->>BUS: i2c_master_write_read_device(...)
    end

    BI->>TC: touch_gt911_configure(&cfg)
    TC->>BUS: bus_i2c_init(port, ...) ← idempotent, retourne immédiatement
    TC->>BUS: i2c_master_write_read_device(...)
```

### Initialisation du SPI logiciel (bus réservé au tactile)

```mermaid
sequenceDiagram
    participant BI as board_init.c (esp32_2432s028r)
    participant BSS as bus_sw_spi
    participant XPT as touch_xpt2046

    BI->>BSS: bus_sw_spi_init(&sw_spi_cfg)
    BSS->>BSS: gpio_set_direction(cs, clk, mosi, miso)
    BSS-->>BI: ESP_OK

    BI->>XPT: touch_xpt2046_configure(&cfg)
    Note over XPT: cfg.read_reg12_fn = touch_xpt2046_spi_read_reg12

    loop Sondage tactile LVGL (toutes les 10 ms)
        XPT->>BSS: bus_sw_spi_read_reg16(reg)
        BSS->>BSS: bit-bang CS/CLK/MOSI/MISO
        BSS-->>XPT: uint16_t raw_value
        XPT->>XPT: raw_value >> 3 → 12-bit ADC
    end
```

---

## Schéma de bus partagé : I²C

Le schéma de conception le plus important de ce module est le **bus I²C partagé**. Sur de nombreuses cartes, un seul bus I²C relie deux périphériques indépendants — généralement un contrôleur tactile et un extenseur d'E/S. Chaque pilote appelle `bus_i2c_init()` de manière indépendante lors de sa propre initialisation.

```mermaid
graph LR
    subgraph SharedI2C["Bus I²C physique (partagé)"]
        GT["GT911 Touch\n(adresse 0x5D ou 0x14)"]
        CH["Extension E/S CH422G\n(adresse 0x24)"]
    end

    BUS["bus_i2c\nsuivi de s_installed"] --> GT
    BUS --> CH

    BI1["board_init:\ninit_touch_controller()"] -->|"1er appel : installe le pilote"| BUS
    BI1 -->|"io_ch422g_configure()"| CH
    BI1 -->|"touch_gt911_configure()"| GT
```

**Pourquoi la surcouche est nécessaire** : sur `esp32s3_hmi43v3`, l'initialisation de l'extenseur TCA9554 et le pilote tactile FT5x06 tentent tous les deux `i2c_driver_install()` sur le même port. Sans idempotence, le second appel renvoie `ESP_FAIL` (et non `ESP_ERR_INVALID_STATE` comme le laisse entendre la documentation ESP-IDF), ce qui provoque un échec d'initialisation spurieux. Le garde statique `s_installed[]` l'empêche complètement.

---

## Matrice carte × pilote de bus

| Carte | Bus I²C | Bus SPI logiciel | Contrôleur tactile | Extenseur d'E/S |
|-------|:-------:|:----------:|-----------------|-------------|
| `esp32_2432s028r` | ✗ | ✓ | XPT2046 | — |
| `esp32_3248s035r` | ✗ | ✗ | XPT2046 (SPI matériel, direct) | — |
| `esp32s3_4827s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✗ | GT911 | CH422G |
| `esp32s3_8048s043c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s050c` | ✓ | ✗ | GT911 | — |
| `esp32s3_8048s070c` | ✓ | ✗ | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✗ | GT911 | — |
| `esp32s3_hmi43v3` | ✓ | ✗ | FT5x06 | TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✗ | FT5x06 | — |
| `pibot_pendant_v1_0` | ✓ | ✗ | FT6336U | — |
| `dlc32_max_lcd` | — | — | (propre à la carte) | — |
| `fysetc_wifi_pro` | — | — | aucun | — |

---

## Dépendances

### Amont (dont ce module dépend)

| Dépendance | Rôle |
|------------|------|
| **Pilote I²C ESP-IDF** | `i2c_param_config`, `i2c_driver_install`, `i2c_driver_delete`, `i2c_master_write_read_device` |
| **Pilote GPIO ESP-IDF** | Configuration GPIO et réglage de la direction des broches du SPI logiciel |

### Aval (modules qui dépendent de ce module)

| Module | Documentation | Utilisation |
|--------|--------------|-------|
| Contrôleurs tactiles | [bsp_touch_controllers.md](bsp_touch_controllers.md) | `bus_i2c_init` (FT5x06, FT6336U, GT911) · `bus_sw_spi_init` / `bus_sw_spi_read_reg16` (XPT2046) |
| Extenseurs d'E/S | [bsp_io_expanders.md](bsp_io_expanders.md) | `bus_i2c_init` (TCA9554, CH422G) |
| Initialisation de la carte | [bsp_board_initialization.md](bsp_board_initialization.md) | Appelle `bus_i2c_init` / `bus_sw_spi_init` au démarrage |

```mermaid
graph TD
    BUS_DRV["bsp_bus_drivers\n(module actuel)"]

    TOUCH["bsp_touch_controllers\nFT5x06 · FT6336U · GT911 · XPT2046"]
    IO_EXP["bsp_io_expanders\nTCA9554 · CH422G"]
    BOARD["bsp_board_initialization\nboard_init.c"]

    BUS_DRV -->|"transport I²C"| TOUCH
    BUS_DRV -->|"transport I²C"| IO_EXP
    BOARD -->|"bus_i2c_init / bus_sw_spi_init"| BUS_DRV

    TOUCH -->|"touch_read_cb → LVGL indev"| LVGL["Framework UI\n(LVGL)"]
    IO_EXP -->|"GPIO d'extension"| PANEL["init du panneau d'affichage\nmultiplexeur carte SD"]
```

---

## Contraintes de conception

### Mémoire

Les deux pilotes n'utilisent que du **stockage statique** (`s_installed[]` pour l'I²C ; état des GPIO pour le SPI logiciel). Il n'y a **aucune allocation dans le tas** à l'exécution. C'est volontaire sur un ESP32 limité en mémoire, où une allocation dynamique sur le chemin d'initialisation risque de provoquer de la fragmentation. Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour le budget global du tas.

### Sécurité temps réel

- `bus_i2c_init` / `bus_i2c_deinit` ne sont **pas sûrs en ISR**. Ils doivent être appelés uniquement depuis un contexte de tâche — toujours depuis `board_init()` avant le démarrage de la tâche LVGL.
- `bus_sw_spi_read_reg16()` est appelé depuis le callback de lecture tactile de LVGL (`touch_read_cb`), qui s'exécute sur la tâche LVGL (Core 1) toutes les 10 ms. La boucle bit-bang doit s'exécuter dans une marge sûre de la période de tick LVGL. **Ne l'appelez pas depuis une ISR à haute fréquence.**
- Les lectures I²C émises par les contrôleurs tactiles et les expanders d'E/S pendant l'interrogation LVGL utilisent `i2c_master_write_read_device()`, qui bloque pendant toute la durée de la transaction I²C. Maintenez les fréquences d'horloge I²C dans des plages éprouvées (généralement 400 kHz) pour éviter de bloquer la tâche LVGL. Voir [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) pour les contraintes de temporisation de la tâche LVGL.

### Ordre d'initialisation d'un bus partagé

Lorsqu'un contrôleur tactile et un expander d'E/S partagent un même port I²C, le BSP de la carte **doit initialiser le bus une seule fois** avant de configurer l'un ou l'autre périphérique. Le schéma recommandé (issu de `esp32s3_8048_touch_lcd_7`) :

```c
// 1. Initialize shared bus once
bus_i2c_init(I2C_PORT_IDX, I2C_SDA_PIN, I2C_SCL_PIN, I2C_FREQ_HZ);

// 2. Configure IO expander (calls bus_i2c_init internally — no-op)
io_ch422g_configure(&ch422g_cfg);

// 3. Configure touch controller (calls bus_i2c_init internally — no-op)
touch_gt911_configure(&touch_gt911_default_config);
```

L'idempotence de `bus_i2c_init()` rend l'ordre des étapes flexible — n'importe quel pilote de périphérique peut l'appeler en toute sécurité, même si le bus est déjà actif.

### Limitations du SPI logiciel

L'implémentation SPI bit-bang est **à instance unique** : elle stocke l'état des broches dans des variables statiques au niveau du module. Un seul bus SPI logiciel peut être actif à la fois dans une compilation du firmware. Cela suffit car une seule variante de carte est compilée à la fois et qu'au plus un contrôleur tactile XPT2046 est présent par carte.
