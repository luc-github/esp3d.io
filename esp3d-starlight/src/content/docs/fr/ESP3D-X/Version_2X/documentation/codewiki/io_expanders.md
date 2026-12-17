---
title: "Module IO Expanders"
---

# Module IO Expanders

## Introduction

Le module `io_expanders` fournit des pilotes C légers et indépendants de la carte pour deux circuits intégrés d'extension GPIO I²C utilisés dans toute la famille de cartes prises en charge : le **CH422G** et le **TCA9554**. Les deux puces répondent à une contrainte fondamentale de l'ESP32 — le nombre de broches GPIO directement accessibles est souvent trop faible pour connecter simultanément un contrôleur d'affichage, un contrôleur tactile, une carte SD, un buzzer et tout autre circuit de la carte. Au lieu d'utiliser des GPIO à usage général, ces cartes acheminent certains signaux sélectionnés (activation du rétroéclairage, réinitialisation tactile, sélection de la carte SD, réinitialisation LCD) par l'intermédiaire d'un extenseur I²C qui ne nécessite que deux fils de bus partagés, quel que soit le nombre de signaux qu'il commande.

Ce module se trouve entièrement sous `hardware/common/drivers/` et est partagé par toutes les cartes qui l'instancient. Il n'a aucune connaissance de la carte sur laquelle il s'exécute — toute la politique propre à la carte (quelles broches sont des entrées, quel doit être l'état initial des sorties, quel port I²C utiliser) est injectée au moyen d'une structure de configuration fournie par la couche BSP de la carte.

---

## Architecture et position dans le système

Les extenseurs IO se situent juste au-dessus du pilote de bus I²C et sont utilisés exclusivement par le code d'initialisation BSP de la carte. Ils ne sont pas accessibles depuis la couche applicative ni depuis LVGL.

```mermaid
graph TD
    subgraph Application["Couche application (Core 1)"]
        LVGL["LVGL / UIManager"]
    end

    subgraph BSP["Board Support Package (BSP)"]
        board_init["board_init.c\n(spécifique à la carte)"]
        bsp_accessFs["bsp_accessFs / bsp_releaseFs"]
    end

    subgraph IO_Expanders["Module IO Expanders\nhardware/common/drivers/"]
        CH422G["io_ch422g\n(sortie seule, double adresse)"]
        TCA9554["io_tca9554\n(bidirectionnel, décalage de registre)"]
    end

    subgraph Bus["Pilotes de bus"]
        I2C["bus_i2c\n(bus I²C partagé)"]
    end

    subgraph HW["Matériel physique"]
        CH422G_HW["CI CH422G\nsortie push-pull EXIO0-7"]
        TCA9554_HW["CI TCA9554\nport bidirectionnel 8 bits"]
        SD["CS carte SD"]
        BL["Activation du rétroéclairage"]
        TR["Réinitialisation tactile"]
        LR["Réinitialisation LCD"]
    end

    LVGL -->|"lv_display_flush_ready()"| board_init
    board_init -->|"configuration unique au démarrage"| CH422G
    board_init -->|"configuration unique au démarrage"| TCA9554
    bsp_accessFs -->|"bascule CS SD facultative"| CH422G
    CH422G -->|"i2c_master_write_to_device()"| I2C
    TCA9554 -->|"i2c_master_write_read_device()"| I2C
    I2C --> CH422G_HW
    I2C --> TCA9554_HW
    CH422G_HW --> SD
    CH422G_HW --> BL
    CH422G_HW --> TR
    TCA9554_HW --> BL
    TCA9554_HW --> TR
    TCA9554_HW --> LR
```

### Key design constraints

| Constraint | Impact |
|---|---|
| I²C timeout fixed at **50 ms** | Short enough to avoid blocking LVGL polling on Core 1 during a flush cycle |
| **No dynamic allocation** | Both drivers use file-scope static variables exclusively — safe on a fragmented heap |
| **Singleton per chip type** | Each driver manages exactly one device instance; boards that need two expanders of the same type must use a different driver or extend the state |
| **All functions are C** | Headers are wrapped in `extern "C"` so BSP code written in C++ can include them without mangling issues |

---

## Component Descriptions

### CH422G — Output-Only Expander

**Files:** `hardware/common/drivers/io_ch422g/io_ch422g.c` · `io_ch422g.h` · `io_ch422g_config.h`

The CH422G is an 8-bit I²C GPIO expander with an unusual addressing model: instead of a single I²C device address with a register-select byte, it exposes each functional register at its own **fixed bus address**:

| Register | I²C address | Purpose |
|---|---|---|
| System / Mode | `0x24` | Write `0x01` to enable push-pull output mode on EXIO0–7 |
| Output data | `0x38` | Per-bit output value for EXIO0–7 |

This means the chip supports **output only** — there is no readable input register, and direction is not configurable by the application. The driver reflects this constraint by offering only `io_ch422g_write_output_pins()`.

**Board usage:** `esp32s3_8048_touch_lcd_7`  
On that board the SD card chip-select (`SD_CS`) is not connected to any ESP32 GPIO; it is routed through EXIO3 of the CH422G instead. Since the SPI2_HOST bus has no other device, `SD_CS` is driven low once at boot and never needs to toggle per-transaction.

### TCA9554 — Bidirectional Expander

**Files:** `hardware/common/drivers/io_tca9554/io_tca9554.c` · `io_tca9554.h` · `io_tca9554_config.h`

The TCA9554 is a standard 8-bit I²C GPIO expander that follows the conventional register-offset model: all registers are accessed through a **single device address** with a register-select byte prepended to each transaction.

| Register | Offset | Purpose |
|---|---|---|
| Input port | `0x00` | Read current logic state of all pins (bypasses output latch) |
| Output port | `0x01` | Latch value driven on output-configured pins |
| Polarity inversion | `0x02` | Per-bit: `1` = invert the reported input state |
| Configuration | `0x03` | Per-bit direction: `1` = input, `0` = output |

The driver supports **address probing**: the board supplies up to three candidate addresses (zero-terminated array in `io_tca9554_config_t`). During `io_tca9554_configure()` the driver iterates the list and stops at the first address that ACKs a configuration register write. This accommodates boards where the hardware address pins (`A0`–`A2`) may be wired in different ways across revisions.

**Board usage:** `esp32s3_hmi43v3`  
On that board both the display backlight enable and the touch reset line are routed through the TCA9554, so the expander must be initialized *before* both the display driver and the touch controller.

---

## Configuration Structures

### `io_ch422g_config_t`

```c
typedef struct {
    i2c_port_t i2c_port;    // I²C port number (I2C_NUM_0 or I2C_NUM_1)
    int i2c_clk_speed;      // I²C clock speed in Hz (typically 400000)
    uint8_t initial_output; // Per-bit initial state of EXIO0–7
} io_ch422g_config_t;
```

`i2c_clk_speed` est stockée dans la configuration, mais le pilote actuel n'appelle pas lui-même `i2c_param_config()` — il suppose que le bus a déjà été initialisé par le pilote `bus_i2c`. Le champ est présent pour la documentation et par cohérence avec les autres configurations de pilotes.

### `io_tca9554_config_t`

```c
typedef struct {
    uint8_t i2c_addr[3];    // Candidate addresses, 0-terminated (e.g. {0x20, 0x21, 0})
    i2c_port_t i2c_port;    // I²C port number
    int i2c_clk_speed;      // I²C clock speed in Hz
    uint8_t direction_mask; // Per-bit: 1 = input, 0 = output
    uint8_t initial_output; // Initial value written to the output port
} io_tca9554_config_t;
```

`direction_mask` et `initial_output` relèvent purement de la politique de la carte — le pilote ne suppose aucune valeur par défaut. Un `direction_mask` valant `0xFF` fait de toutes les broches des entrées; `0x00` fait de toutes les broches des sorties.

---

## Référence de l'API

### API CH422G

#### `io_ch422g_configure()`

```c
esp_err_t io_ch422g_configure(const io_ch422g_config_t *config);
```

Initialise le CH422G. Effectue deux écritures I²C :
1. `0x01` → registre système (`0x24`) — sélectionne le mode de sortie push-pull.
2. `config->initial_output` → registre de sortie (`0x38`) — définit l'état initial des broches.

Peut être appelé plusieurs fois en toute sécurité; les appels suivants renvoient `ESP_OK` immédiatement sans réinitialiser.

| Paramètre | Description |
|---|---|
| `config` | Pointeur vers un `io_ch422g_config_t` rempli. Ne doit pas valoir `NULL`. |

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_ARG` si `config` vaut `NULL`; un code d'erreur I²C si la transaction sur le bus échoue.

---

#### `io_ch422g_write_output_pins()`

```c
esp_err_t io_ch422g_write_output_pins(uint8_t pin_val);
```

Écrit `pin_val` dans le registre de sortie EXIO0–7 (adresse I²C `0x38`). Le bit 0 correspond à EXIO0, le bit 7 à EXIO7. Doit être appelé uniquement après `io_ch422g_configure()`.

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_STATE` s'il n'est pas initialisé; une erreur I²C sinon.

---

#### `io_ch422g_deinit()`

```c
void io_ch422g_deinit(void);
```

Efface le drapeau interne d'initialisation. N'écrit pas dans le matériel. Après cet appel, toutes les fonctions de l'API qui vérifient l'initialisation renverront `ESP_ERR_INVALID_STATE` jusqu'à ce que `io_ch422g_configure()` soit appelé de nouveau.

---

### API TCA9554

#### `io_tca9554_configure()`

```c
esp_err_t io_tca9554_configure(const io_tca9554_config_t *config);
```

Initialise le TCA9554. Teste chaque adresse de `config->i2c_addr[]` dans l'ordre; la première qui acquitte une écriture dans un registre de configuration est utilisée pour toutes les opérations suivantes. Écrit ensuite `config->initial_output` dans le registre de port de sortie.

Peut être appelé plusieurs fois en toute sécurité; les appels suivants renvoient `ESP_OK` immédiatement sans nouveau test des adresses.

| Paramètre | Description |
|---|---|
| `config` | Pointeur vers un `io_tca9554_config_t` rempli. Ne doit pas valoir `NULL`. |

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_ARG` si `config` vaut `NULL`; le dernier code d'erreur I²C si aucune adresse n'a acquitté.

---

#### `io_tca9554_set_configuration()`

```c
esp_err_t io_tca9554_set_configuration(uint8_t val);
```

Écrit `val` dans le registre de configuration (`0x03`). Chaque bit définit indépendamment le sens : `1` = entrée, `0` = sortie. Le sens initial est déjà appliqué par `io_tca9554_configure()` via `config->direction_mask`; n'appeler cette fonction que s'il faut modifier le sens à l'exécution.

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_STATE` s'il n'est pas initialisé; une erreur I²C sinon.

---

#### `io_tca9554_write_output_pins()`

```c
esp_err_t io_tca9554_write_output_pins(uint8_t pin_val);
```

Écrit `pin_val` dans le registre de port de sortie (`0x01`). N'affecte que les broches configurées en sorties; les broches configurées en entrées ignorent cette valeur.

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_STATE` s'il n'est pas initialisé; une erreur I²C sinon.

---

#### `io_tca9554_read_output_pins()`

```c
esp_err_t io_tca9554_read_output_pins(uint8_t *pin_val);
```

Relit le **registre de verrouillage de sortie** (`0x01`) — la dernière valeur écrite, et non l'état réel des broches. Utile pour les séquences lire-modifier-écrire sans exiger de registre ombre externe.

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_STATE` s'il n'est pas initialisé ou si `pin_val` vaut `NULL`; une erreur I²C sinon.

---

#### `io_tca9554_read_input_pins()`

```c
esp_err_t io_tca9554_read_input_pins(uint8_t *pin_val);
```

Lit le **registre de port d'entrée** (`0x00`), qui reflète le niveau logique réel de chaque broche, quel que soit le réglage du sens. Sur les broches configurées en sortie, il relit l'état piloté; sur les broches configurées en entrée, il lit le niveau du signal externe.

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_STATE` s'il n'est pas initialisé ou si `pin_val` vaut `NULL`; une erreur I²C sinon.

---

#### `io_tca9554_set_polarity_inversion()`

```c
esp_err_t io_tca9554_set_polarity_inversion(uint8_t val);
```

Écrit `val` dans le registre d'inversion de polarité (`0x02`). Bit par bit : `1` = la broche d'entrée correspondante est renvoyée inversée par `io_tca9554_read_input_pins()`. N'affecte ni les broches de sortie ni le registre de sortie.

**Renvoie :** `ESP_OK` en cas de succès; `ESP_ERR_INVALID_STATE` s'il n'est pas initialisé; une erreur I²C sinon.

---

#### `io_tca9554_deinit()`

```c
void io_tca9554_deinit(void);
```

Efface l'adresse interne et le drapeau d'initialisation. N'écrit pas dans le matériel. Après cet appel, toutes les fonctions de l'API renverront `ESP_ERR_INVALID_STATE` jusqu'à ce que `io_tca9554_configure()` soit appelé de nouveau.

---

## Flux d'initialisation

### Initialisation du CH422G

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_ch422g.c
    participant I2C as Pilote I²C ESP-IDF

    BSP->>Driver: io_ch422g_configure(&cfg)
    Driver->>Driver: vérifier _is_initialized → false
    Driver->>Driver: stocker _i2c_port
    Driver->>I2C: i2c_master_write_to_device(0x24, [0x01], 50 ms)
    note over I2C: Registre système : mode de sortie push-pull
    I2C-->>Driver: ESP_OK
    Driver->>Driver: _is_initialized = true
    Driver->>Driver: io_ch422g_write_output_pins(cfg.initial_output)
    Driver->>I2C: i2c_master_write_to_device(0x38, [initial_output], 50 ms)
    note over I2C: Registre de sortie : état initial des broches
    I2C-->>Driver: ESP_OK
    Driver-->>BSP: ESP_OK
```

### Initialisation du TCA9554 (avec sondage des adresses)

```mermaid
sequenceDiagram
    participant BSP as board_init.c (BSP)
    participant Driver as io_tca9554.c
    participant I2C as pilote I²C ESP-IDF

    BSP->>Driver: io_tca9554_configure(&cfg)
    Driver->>Driver: vérifier _is_initialized → false
    Driver->>Driver: memcpy de la config vers _config statique

    loop Pour chaque adresse candidate tant que addr != 0
        Driver->>I2C: i2c_master_write_to_device(addr, [0x03, direction_mask], 50 ms)
        alt ACK reçu (périphérique trouvé)
            I2C-->>Driver: ESP_OK
            Driver->>Driver: stocker _i2c_addr, arrêter le sondage
        else NACK (aucun périphérique à cette adresse)
            I2C-->>Driver: erreur I²C
            Driver->>Driver: effacer _i2c_addr, essayer la suivante
        end
    end

    alt Aucune adresse n'a répondu
        Driver-->>BSP: dernière erreur I²C
    else Périphérique trouvé à _i2c_addr
        Driver->>I2C: i2c_master_write_to_device(_i2c_addr, [0x01, initial_output], 50 ms)
        note over I2C: Registre de sortie : état initial des broches
        I2C-->>Driver: ESP_OK
        Driver->>Driver: _is_initialized = true
        Driver-->>BSP: ESP_OK
    end
```

---

## I²C Communication Models

The two drivers use fundamentally different I²C transaction patterns, reflecting the different chip architectures:

```mermaid
graph LR
    subgraph CH422G_model["CH422G - dual fixed-address model"]
        direction TB
        ch_sys["Write to addr 0x24\n→ mode_byte only"]
        ch_out["Write to addr 0x38\n→ output_byte only"]
    end

    subgraph TCA9554_model["TCA9554 - register-offset model"]
        direction TB
        tca_wr["Write to addr A\n→ reg_byte + data_byte"]
        tca_rd["Read from addr A\n→ write reg_byte\n   read data_byte"]
    end
```

| Aspect | CH422G | TCA9554 |
|---|---|---|
| Adresses I²C utilisées | Deux (`0x24`, `0x38`) | Une (sondée à partir de la liste de candidates) |
| Sélection du registre | Encodée dans l'adresse de destination | Premier octet de chaque transaction |
| Capacités de lecture | Aucune | Port d'entrée et verrou de sortie |
| Contrôle de la direction | Sortie fixe uniquement | Par bit via le registre de configuration |
| Type de transaction I²C | `write_to_device` uniquement | `write_to_device` + `write_read_device` |

---

## Flux de données : écriture d'une broche à l'exécution

Une fois initialisé, une écriture sur une broche provenant de la couche BSP suit un chemin synchrone minimal, sans changement de tâche ni file d'attente :

```mermaid
flowchart LR
    BSP["Appelant BSP\npar ex. bsp_accessFs()"] -->|"io_ch422g_write_output_pins(val)"| CHK{"_is_initialized?"}
    CHK -->|Non| ERR["return\nESP_ERR_INVALID_STATE"]
    CHK -->|Oui| I2C_TX["i2c_master_write_to_device()\ndélai d'attente de 50 ms"]
    I2C_TX --> PHY["Bus I²C physique\n(partagé avec le tactile, l'écran)"]
    PHY --> IC["Circuit intégré d'extension"]
    IC --> PIN["La broche GPIO change d'état"]
```

The 50 ms timeout is intentionally short. If the I²C bus is locked or the device is absent, the call returns an error without stalling the LVGL task.

---

## Board × Expander Matrix

| Board | Expander | Signals routed through expander |
|---|---|---|
| `esp32s3_8048_touch_lcd_7` | CH422G | SD_CS (EXIO3 active-low), Touch Reset (EXIO2), LCD Reset (EXIO1), EXIO5 held high |
| `esp32s3_hmi43v3` | TCA9554 | Backlight enable, Touch reset |

Boards not listed manage all required signals through direct ESP32 GPIOs and do not link these drivers.

---

## Usage Pattern (BSP Perspective)

The following shows the canonical sequence for integrating an IO expander in a board's `board_init.c`:

```c
// 1. Initialize the shared I²C bus first (see bus_drivers module)
ret = bus_i2c_init(&i2c_bus_config);
if (ret != ESP_OK) { return ret; }

// 2. Configure the expander (CH422G example)
io_ch422g_config_t ch422g_cfg = {
    .i2c_port       = I2C_PORT_IDX,
    .i2c_clk_speed  = I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  // board-specific constant
};
ret = io_ch422g_configure(&ch422g_cfg);
if (ret != ESP_OK) {
    esp3d_log_e("CH422G IO expander initialization failed: %d", ret);
    return ret;
}

// 3. Initialize display and touch drivers that depend on expander pins
ret = init_lvgl();
// ...
```

**Contrainte de séquencement :** l'extension IO doit être configurée avant tout pilote qui dépend d'une broche qu'elle commande. Sur `esp32s3_hmi43v3`, le TCA9554 doit être initialisé avant les contrôleurs d'affichage et tactile, car les deux dépendent de signaux commandés par l'extension (rétroéclairage, réinitialisation du tactile).

---

## Notes de conception

### Pourquoi des singletons statiques ?

Les deux pilotes stockent tout leur état dans des variables statiques de portée fichier (`_is_initialized`, `_i2c_port`, `_config`, `_i2c_addr`). Sur un ESP32 limité en mémoire doté d'un tas fragmenté, éviter `malloc()` dans les chemins d'initialisation des pilotes élimine une catégorie d'échecs d'allocation, au prix de la flexibilité. Le matériel lui-même est un singleton — il y a au plus un CH422G et un TCA9554 par carte. Voir [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour les contraintes générales de tas qui motivent ce patron dans l'ensemble du code.

### Pourquoi pas de support des interruptions ?

Le TCA9554 possède une sortie `INT` qui passe à l'état bas lorsque l'une des broches d'entrée change ; le CH422G n'a aucune sortie d'interruption. Les lectures pilotées par interruption ne sont pas actuellement câblées, car :
- Les cartes qui utilisent ces extensions ne connectent pas la ligne `INT` à une GPIO de l'ESP32.
- Les signaux acheminés à travers les extensions (rétroéclairage, reset, SD CS) sont soit en écriture seule, soit interrogés assez rarement pour qu'une vérification périodique suffise.

Si la lecture des entrées pilotée par interruption est ajoutée à l'avenir, `io_tca9554_read_input_pins()` est déjà présent et peut être appelé depuis une tâche différée déclenchée par une ISR GPIO — la transaction I²C elle-même ne doit pas s'exécuter à l'intérieur de l'ISR.

### Délai d'attente I²C et sécurité LVGL

Le délai d'attente de 50 ms (`I2C_TIMEOUT_MS`) empêche le contexte appelant de se bloquer indéfiniment si l'extension ne répond pas. Comme `board_init()` s'exécute avant le démarrage de la tâche LVGL, et que les écritures à l'exécution (par ex. `bsp_accessFs`) peuvent être déclenchées depuis n'importe quel contexte, un délai d'attente borné est essentiel. 50 ms est bien au-dessus du temps de transaction I²C au pire cas à 100–400 kHz, mais suffisamment court pour ne pas affecter la réactivité de l'interface, qui exige que les callbacks de vidage se terminent bien dans une période de trame (~16 ms à 60 Hz).

---

## Modules liés

| Module | Relation |
|---|---|
| [bsp.md](bsp.md) | Couche BSP qui instancie et configure les extensions IO pendant `board_init()` |
| [bus_drivers.md](bus_drivers.md) | Fournit le bus I²C partagé (`bus_i2c`) dont dépendent les deux pilotes d'extension — il doit être initialisé avant tout appel à une extension |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Les pilotes tactiles (FT5x06, GT911) partagent le même bus I²C et peuvent dépendre de lignes de réinitialisation commandées par l'extension |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Les pilotes d'affichage I80 peuvent nécessiter des lignes de reset/rétroéclairage commandées par l'extension avant l'initialisation du panneau |
