---
title: "Contrôleurs tactiles"
---

# Contrôleurs tactiles

Le module `touch_controllers` fournit un ensemble unifié de pilotes matériels de bas niveau pour tous les contrôleurs d'écran tactile utilisés dans les SKU de cartes pris en charge. Chaque pilote est autonome, alloué statiquement et expose une API C cohérente afin que le BSP au niveau de la carte puisse l'appeler de la même manière, quel que soit le composant sous-jacent.

Cinq contrôleurs sont pris en charge :

| Pilote | Technologie | Bus | Cartes |
|---|---|---|---|
| **AXS5106L** (a14) | Capacitif (I²C) | I²C, nouvelle API `driver/i2c_master.h` | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **FT5x06** | Capacitif (I²C) | I²C | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| **FT6336U** | Capacitif (I²C) | I²C | `pibot_pendant_v1_0` |
| **GT911** | Capacitif (I²C) | I²C | `esp32_3248s035c`, `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_bzm_tft35_gt911`, `esp32s3_8048_touch_lcd_7` |
| **XPT2046** | Résistif (SPI) | SPI (HW ou SW) | `esp32_2432s028r`, `esp32_3248s035r` |

---

## Architecture

```mermaid
graph TD
    subgraph BSP["Board Support Package (par carte)"]
        BSP_INIT["init_touch_controller()"]
        BSP_CB["touch_read_cb() - callback indev LVGL"]
    end

    subgraph BUS["Pilotes de bus"]
        I2C["bus_i2c\n(I²C partagé)"]
        SWSPI["bus_sw_spi\n(SPI logiciel)"]
        HWSPI["ESP-IDF SPI\n(SPI matériel)"]
    end

    subgraph DRIVERS["Pilotes de contrôleurs tactiles (ce module)"]
        FT5["touch_ft5x06\nI²C capacitif"]
        FT6["touch_ft6336u\nI²C capacitif"]
        GT9["touch_gt911\nI²C capacitif"]
        XPT["touch_xpt2046\nSPI résistif"]
    end

    subgraph LVGL["LVGL (Core 1)"]
        INDEV["lv_indev_t\n(périphérique pointeur)"]
    end

    ACT["activity_manager\n(réveil / délai d'extinction de l'écran)"]

    BSP_INIT -->|"init du bus puis configure()"| I2C
    BSP_INIT -->|"init du bus puis configure()"| SWSPI
    BSP_INIT -->|"init du bus puis configure()"| HWSPI
    I2C --> FT5
    I2C --> FT6
    I2C --> GT9
    SWSPI --> XPT
    HWSPI -->|"callback read_reg12_fn"| XPT

    BSP_CB -->|"appelle *_read()"| FT5
    BSP_CB -->|"appelle *_read()"| FT6
    BSP_CB -->|"appelle *_read()"| GT9
    BSP_CB -->|"appelle *_read()"| XPT
    BSP_CB -->|"correspond à lv_indev_data_t"| INDEV
    BSP_CB --> ACT
```

The drivers sit between the raw bus layer and LVGL. The BSP owns the bus (I²C or SPI) and the LVGL input-device registration; the driver owns the chip-level protocol, GPIO interrupt wiring, and coordinate transforms.

---

## Source Layout

```
hardware/common/drivers/
├── touch_axs5106/               # a14, new I2C master API (see "AXS5106L" below)
│   ├── touch_axs5106.c
│   ├── touch_axs5106.h
│   └── touch_axs5106_config.h  # touch_axs5106_config_t / touch_axs5106_data_t
├── touch_ft5x06/
│   ├── touch_ft5x06.c          # Driver implementation
│   ├── touch_ft5x06.h          # Public header
│   └── touch_ft5x06_config.h   # touch_ft5x06_config_t / touch_ft5x06_data_t
├── touch_ft6336u/
│   ├── touch_ft6336u.c
│   ├── touch_ft6336u.h
│   └── touch_ft6336u_config.h
├── touch_gt911/
│   ├── touch_gt911.c
│   ├── touch_gt911.h
│   └── touch_gt911_config.h
└── touch_xpt2046/
    ├── touch_xpt2046.c
    ├── touch_xpt2046.h
    └── touch_xpt2046_config.h

boards/<board>/components/bsp/
├── board_init.c                # init_touch_controller(), touch_read_cb()
└── touch_xpt2046_def.h         # Board-specific SPI read callback (XPT2046 boards only)
```

---

## Unified API

All drivers implement the same conceptual API. Types are driver-prefixed but structurally identical (AXS5106L: the config carries an `i2c_master_bus_handle_t` created by the BSP instead of a port number, see below).

### Configuration

```c
// Configure and initialize the controller.
// Must be called once after the underlying bus is up.
// Returns ESP_OK on success, ESP_ERR_* otherwise.
esp_err_t touch_ft5x06_configure (const touch_ft5x06_config_t  *config);
esp_err_t touch_ft6336u_configure(const touch_ft6336u_config_t *config);
esp_err_t touch_gt911_configure  (const touch_gt911_config_t   *config);
esp_err_t touch_xpt2046_configure(const touch_xpt2046_config_t *config);
```

### Lecture (appelée à chaque tick LVGL depuis `touch_read_cb`)

```c
touch_ft5x06_data_t  touch_ft5x06_read (void);
touch_ft6336u_data_t touch_ft6336u_read(void);
touch_gt911_data_t   touch_gt911_read  (void);
touch_xpt2046_data_t touch_xpt2046_read(void);
```

Tous renvoient la même structure logique :

```c
typedef struct {
    bool    is_pressed; // true when a touch is detected
    int16_t x;          // X coordinate (after transforms), -1 when not pressed
    int16_t y;          // Y coordinate (after transforms), -1 when not pressed
} touch_<driver>_data_t;
```

### Désinitialisation

```c
void touch_ft5x06_deinit (void);
void touch_ft6336u_deinit(void);
void touch_gt911_deinit  (void);
void touch_xpt2046_deinit(void);
```

Supprime le gestionnaire d'ISR GPIO (le cas échéant) et efface l'état d'initialisation. Le bus lui-même n'est pas détruit — cela reste de la responsabilité du BSP.

### Accesseurs

```c
uint16_t touch_<driver>_get_x_max(void);
uint16_t touch_<driver>_get_y_max(void);
```

Renvoient les limites effectives de la résolution tactile **après** toute transformation `swap_xy`. Utilisées par le BSP lorsqu'il met à l'échelle les coordonnées tactiles en coordonnées de pixels de l'affichage.

---

## Structures de configuration

### Champs communs (tous les pilotes I²C)

| Champ | Type | Description |
|---|---|---|
| `i2c_port` | `i2c_port_t` | Numéro de port I²C ESP-IDF |
| `i2c_clk_speed` | `int` | Fréquence d'horloge I²C en Hz |
| `rst_pin` | `int8_t` | GPIO pour la réinitialisation matérielle, `-1` s'il n'est pas câblé |
| `int_pin` | `int8_t` | GPIO pour l'interruption, `-1` s'il n'est pas câblé |
| `swap_xy` | `bool` | Échange X ↔ Y avant de renvoyer les données |
| `invert_x` | `bool` | Inverse l'axe X (`x_max − x`) |
| `invert_y` | `bool` | Inverse l'axe Y (`y_max − y`) |
| `x_max` | `uint16_t` | Largeur de la résolution tactile; `0` = lue depuis le périphérique |
| `y_max` | `uint16_t` | Hauteur de la résolution tactile; `0` = lue depuis le périphérique |

### Champs spécifiques à chaque pilote

#### `touch_ft5x06_config_t` et `touch_gt911_config_t`

```c
uint8_t i2c_addr[3];  // Candidate I²C addresses, 0-terminated
```

Les deux contrôleurs peuvent être configurés en usine sur différentes adresses I²C. Le pilote sonde chaque adresse candidate dans l'ordre et utilise la première qui répond.

#### `touch_ft6336u_config_t`

```c
uint8_t i2c_addr;     // Single fixed I²C address
```

#### `touch_xpt2046_config_t`

Le XPT2046 est résistif et repose sur le SPI, sa configuration diffère donc sensiblement :

```c
typedef struct {
    int8_t irq_pin;                              // IRQ pin, -1 if not wired
    touch_xpt2046_read_reg12_fn_t read_reg12_fn; // Board SPI read callback
    uint16_t touch_threshold;                    // Pressure threshold (Z1+4095-Z2)
    bool swap_xy;
    bool invert_x;
    bool invert_y;
    uint16_t x_max;
    uint16_t y_max;
} touch_xpt2046_config_t;
```

Le callback `read_reg12_fn` découple le pilote de la propriété du bus SPI : sur la plupart des cartes, le XPT2046 partage le bus SPI de l'affichage, la transaction doit donc être émise par le code au niveau de la carte. Le callback effectue un transfert SPI de 16 bits et renvoie le résultat ADC de 12 bits.

---

## Détails par pilote

### FT5x06 (capacitif, I²C, adresses de registre sur 8 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant FT5x06
    participant GPIO
    participant I2C_Bus

    BSP->>FT5x06: touch_ft5x06_configure(&cfg)
    FT5x06->>GPIO: Broche INT → OUTPUT, niveau LOW
    FT5x06->>GPIO: Cycle sur la broche RST (10 ms)
    FT5x06->>GPIO: Broche INT → INPUT, ISR sur front descendant
    FT5x06->>I2C_Bus: Sondage des adresses candidates (écriture des registres de calibration, lecture des ID)
    FT5x06->>I2C_Bus: Lecture de x/y max en mode TEST_STATE (si absent de la configuration)
    FT5x06-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>FT5x06: touch_ft5x06_read()
        alt _touch_active == false (broche INT câblée)
            FT5x06-->>BSP: {is_pressed=false}
        else
            FT5x06->>I2C_Bus: Lecture du registre TOUCH_POINTS (0x02)
            FT5x06->>I2C_Bus: Lecture de TOUCH1_XH..YL (4 octets à 0x03)
            FT5x06->>FT5x06: Application de swap_xy / invert_x / invert_y
            FT5x06-->>BSP: {is_pressed, x, y}
        end
    end
```

**Interrupt strategy:** ISR sets `_touch_active = true` (IRAM-safe, volatile). `read()` skips the I²C transaction when the flag is clear and an INT pin is wired. The flag is cleared at the start of each read cycle.

**Address probing:** up to three candidate addresses are tried in order. The driver writes FT5x06 vendor threshold registers during probing; the first address that acknowledges all writes is adopted.

**Auto-detection of limits:** if `x_max` or `y_max` is `0` in the config, the driver switches the chip into `TEST_STATE` (register `0x00 = 0x40`), reads the hardware limits from registers `0x0C–0x0F`, then returns to `OP_STATE`.

---

### FT6336U (Capacitive, I²C, 8-bit register addresses)

```mermaid
sequenceDiagram
    participant BSP
    participant FT6336U
    participant GPIO
    participant I2C_Bus

    BSP->>FT6336U: touch_ft6336u_configure(&cfg)
    FT6336U->>GPIO: RST pin cycle (20 ms low, 300 ms stabilization)
    FT6336U->>I2C_Bus: Ping (read CHIP_ID register)
    FT6336U->>I2C_Bus: Write DEVICE_MODE, THRESHHOLD, TOUCHRATE_ACTIVE
    FT6336U->>GPIO: INT pin → INPUT, falling-edge ISR (if wired)
    FT6336U->>I2C_Bus: Write INTERRUPT_MODE (trigger vs. polling)
    FT6336U->>I2C_Bus: Read VENDOR_ID, CHIP_ID (log only)
    FT6336U-->>BSP: ESP_OK

    loop LVGL tick (Core 1)
        BSP->>FT6336U: touch_ft6336u_read()
        alt No interrupt AND not previously pressed
            FT6336U-->>BSP: {is_pressed=false}
        else
            FT6336U->>I2C_Bus: Burst read 5 regs: TOUCH_POINTS, XH, XL, YH, YL (0x02-0x06)
            FT6336U->>FT6336U: Apply swap_xy / invert_x / invert_y
            FT6336U->>FT6336U: Update _was_pressed state
            FT6336U-->>BSP: {is_pressed, x, y}
        end
    end
```

**Stratégie hybride interruption + interrogation :** le FT6336U ne déclenche pas de manière fiable une interruption de relâchement. Un drapeau `_was_pressed` garantit que les registres sont relus à chaque cycle jusqu'à la confirmation de `touch_points == 0`, ce qui assure une transition de relâchement fiable. Lorsqu'aucune broche INT n'est câblée, la puce est configurée en mode interrogation (`INTERRUPT_MODE = 0`) et toutes les lectures sont inconditionnelles.

---

### GT911 (capacitif, I²C, adresses de registre sur 16 bits)

```mermaid
sequenceDiagram
    participant BSP
    participant GT911
    participant GPIO
    participant I2C_Bus

    BSP->>GT911: touch_gt911_configure(&cfg)
    GT911->>GPIO: Broche INT → OUTPUT, niveau LOW (sélection d'adresse)
    GT911->>GPIO: Cycle sur la broche RST (10 ms)
    GT911->>GPIO: Broche INT → INPUT, ISR sur front descendant
    GT911->>I2C_Bus: Sondage des adresses candidates (lecture de PRODUCT_ID @ 0x8140)
    GT911->>I2C_Bus: Lecture de XY_MAX @ 0x8048 (si x_max/y_max == 0)
    GT911-->>BSP: ESP_OK

    loop Tick LVGL (Core 1)
        BSP->>GT911: touch_gt911_read()
        alt _touch_active == false (broche INT câblée)
            GT911-->>BSP: {is_pressed=false}
        else
            GT911->>I2C_Bus: Lecture de l'octet d'état @ 0x814E
            alt status & 0x80 == 0 OU touch_points == 0
                GT911->>I2C_Bus: Écriture de 0 à 0x814E (effacement de l'état)
                GT911-->>BSP: {is_pressed=false}
            else
                GT911->>I2C_Bus: Lecture de 4 octets de coordonnées @ 0x8150
                GT911->>I2C_Bus: Écriture de 0 à 0x814E (effacement de l'état)
                GT911->>GT911: Application de swap_xy / invert_x / invert_y
                GT911-->>BSP: {is_pressed, x, y}
            end
        end
    end
```

**Sélection d'adresse par câblage :** le GT911 lit le niveau de la broche INT pendant sa séquence de réinitialisation pour choisir entre les adresses I²C `0x5D` et `0x14`. Placer INT à LOW avant de relâcher RST configure le périphérique sur `0x5D`. Après la réinitialisation, la broche est reconfigurée en entrée d'interruption en état flottant. Le pilote sonde alors les deux adresses candidates afin de confirmer celle qui a été sélectionnée.

**Acquittement du registre d'état :** après chaque lecture, le registre `0x814E` doit recevoir la valeur `0x00` pour acquitter les données et réarmer l'interruption. Omettre cette étape provoque le blocage du contrôleur sur les dernières coordonnées renvoyées.

### XPT2046 (résistif, SPI)

```mermaid
sequenceDiagram
    participant BSP
    participant XPT2046
    participant GPIO_IRQ
    participant SPI_Callback

    BSP->>XPT2046: touch_xpt2046_configure(&cfg)
    XPT2046->>GPIO_IRQ: Configurer la broche IRQ en entrée (lecture du niveau, pas d'ISR)
    XPT2046-->>BSP: ESP_OK

    loop tick LVGL (cœur 1)
        BSP->>XPT2046: touch_xpt2046_read()
        alt broche IRQ à HIGH (aucun toucher)
            XPT2046-->>BSP: {is_pressed=false}
        else
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z1_READ)
            XPT2046->>SPI_Callback: read_reg12_fn(CMD_Z2_READ)
            XPT2046->>XPT2046: z = Z1 + 4095 - Z2
            alt z < touch_threshold
                XPT2046-->>BSP: {is_pressed=false}
            else
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_X_READ)
                XPT2046->>SPI_Callback: read_reg12_fn(CMD_Y_READ)
                XPT2046->>XPT2046: Appliquer swap_xy / invert_x / invert_y
                XPT2046-->>BSP: {is_pressed=true, x (0-4095), y (0-4095)}
            end
        end
    end
```

**SPI ownership:** the XPT2046 shares the display SPI bus on all known boards. The driver cannot own the bus because the SPI host must be time-multiplexed. Instead, the board defines a `touch_xpt2046_spi_read_reg12` inline function in `touch_xpt2046_def.h` and passes it as `read_reg12_fn` in the config.

**Two SPI strategies across boards:**
- `esp32_2432s028r`: the XPT2046 is on its own bit-banged (software) SPI bus — the callback delegates to `bus_sw_spi_read_reg16`.
- `esp32_3248s035r`: the XPT2046 shares a hardware SPI bus with the display — the callback issues a raw `spi_device_transmit`.

**Raw ADC coordinates:** unlike the I²C drivers, XPT2046 returns raw 12-bit ADC values (0–4095). The BSP's `touch_read_cb` applies a linear calibration mapping (`TOUCH_CALIBRATION_X_MIN/MAX`) to convert these to display pixel coordinates.

---

### AXS5106L (Capacitive, I²C, new I²C master API) — a14

Used by the [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md). Register usage comes from the Waveshare 1.47" demo (`esp_lcd_touch_axs5106`): no init sequence and no firmware upload, only a reset pulse, then block reads.

**Different from the other I²C drivers:**

- It uses the **new** `driver/i2c_master.h` API (component requires `esp_driver_i2c`), not the legacy API through `bus_i2c`. The BSP creates the bus with `i2c_new_master_bus()` and passes the handle in `touch_axs5106_config_t.i2c_bus`; the driver only adds its device (`i2c_master_bus_add_device()`, 7-bit address, `i2c_clk_speed`). Legacy and new APIs cannot be linked in the same firmware (IDF aborts at boot), see [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md).
- **No repeated start**: a register read is a write of the register address, a STOP, then a separate read (`i2c_master_transmit()` + `i2c_master_receive()`). `i2c_master_transmit_receive()` did not work on hardware, as in the Waveshare reference.
- **No interrupt**: the INT pin is not used; every `touch_axs5106_read()` reads the controller (I²C timeout 50 ms to keep LVGL polling short).

`touch_axs5106_configure()`:

1. Already initialized → `ESP_OK`. `config == NULL` or no `i2c_bus` → `ESP_ERR_INVALID_ARG`.
2. Reset **before any I²C access** (the device only answers once out of reset): RST low 10 ms, high, then 50 ms (the reference waits 10 ms; 50 ms is a margin before the probe).
3. `i2c_master_probe()` at the configured address (default `TOUCH_AXS5106_I2C_ADDR_DEFAULT` = `0x63`), 100 ms.
4. Add the device on the bus.

`touch_axs5106_read()` reads 14 bytes from register `0x01` (length kept from the reference, 2 points; only point 1 is used):

| Byte | Content |
|---|---|
| `buf[1]` low nibble | number of touch points (1–2 = pressed) |
| `buf[2]` low nibble, `buf[3]` | point 1 X (12 bits) |
| `buf[4]` low nibble, `buf[5]` | point 1 Y (12 bits) |

Then the common transform chain (swap, `x = x_max - x`, `y = y_max - y`). A read error returns `{is_pressed = false, x = -1, y = -1}`. `touch_axs5106_deinit()` removes the device from the bus (the bus belongs to the BSP).

---

## Coordinate Transform Pipeline

All drivers apply the same optional transform chain internally, in this order:

```mermaid
flowchart LR
    RAW["Raw (x, y)\nfrom hardware"] --> SWAP
    SWAP{"swap_xy?"} -->|Yes| SWAP_DO["x ↔ y"]
    SWAP -->|No| INV_X
    SWAP_DO --> INV_X
    INV_X{"invert_x?"} -->|Yes| INV_X_DO["x = x_max − x"]
    INV_X -->|No| INV_Y
    INV_X_DO --> INV_Y
    INV_Y{"invert_y?"} -->|Yes| INV_Y_DO["y = y_max − y"]
    INV_Y -->|No| DONE["Transformed (x, y)\nreturned to BSP"]
    INV_Y_DO --> DONE
```

Ces transformations gèrent l'orientation physique de montage du panneau. Le BSP peut ensuite appliquer une seconde étape de mise à l'échelle linéaire lorsque la résolution native du contrôleur tactile diffère de la résolution en pixels de l'affichage (par ex. `esp32s3_4827s043c` convertit les coordonnées tactiles natives du GT911 en coordonnées en pixels de l'affichage à l'aide de `get_x_max()` / `get_y_max()`).

---

## Modèle d'intégration au BSP

Chaque carte suit le même modèle à deux fonctions, quel que soit le pilote sélectionné.

### `init_touch_controller()` — appelée une seule fois depuis `board_init()`

```c
static esp_err_t init_touch_controller(void) {
    // 1. Initialize the bus (I²C or SPI) — owned by the BSP
    esp_err_t ret = bus_i2c_init(I2C_PORT, SDA_PIN, SCL_PIN, I2C_FREQ_HZ);
    if (ret != ESP_OK) { return ret; }

    // 2. Call the driver configure with a board-specific default config struct
    ret = touch_gt911_configure(&touch_gt911_default_config);
    if (ret != ESP_OK) { return ret; }

    return ESP_OK;
}
```

> **Remarque :** `esp32s3_hmi43v3` fait exception — son FT5x06 partage un bus I²C qui est initialisé ailleurs dans board_init, si bien que `init_touch_controller()` appelle directement `touch_ft5x06_configure()` sans appeler `bus_i2c_init`.

### `touch_read_cb()` — enregistré comme callback du périphérique d'entrée pointeur LVGL

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data) {
    static bool last_pressed_state        = false;
    static bool touch_consumed_for_wakeup = false;

    touch_<driver>_data_t touch_data = touch_<driver>_read();

    if (touch_data.is_pressed) {
        if (!last_pressed_state) {
            // Transition: released → pressed
            if (activity_process_event()) {          // Wake-up gate
                data->state   = LV_INDEV_STATE_PRESSED;
                data->point.x = touch_data.x;       // (scaled if needed)
                data->point.y = touch_data.y;
                touch_consumed_for_wakeup = false;
            } else {
                touch_consumed_for_wakeup = true;    // Suppress wake-up press
                data->state = LV_INDEV_STATE_RELEASED;
            }
            last_pressed_state = true;
        } else {
            // Sustain press
            data->state   = touch_consumed_for_wakeup
                                ? LV_INDEV_STATE_RELEASED
                                : LV_INDEV_STATE_PRESSED;
            data->point.x = touch_data.x;
            data->point.y = touch_data.y;
        }
    } else {
        if (last_pressed_state) {
            // Transition: pressed → released
            if (!touch_consumed_for_wakeup) {
                activity_process_event();            // Extend screen-on timer
            }
            last_pressed_state        = false;
            touch_consumed_for_wakeup = false;
        }
        data->state = LV_INDEV_STATE_RELEASED;
    }
}
```

**Consommation du réveil :** la première pression tactile survenant après l'expiration du délai de l'écran est interceptée par `activity_process_event()`, qui réveille l'affichage et renvoie `false`. Le BSP masque cette pression à LVGL afin qu'un appui qui ne sert qu'à réveiller l'écran n'active pas en plus un élément d'interface situé sous le doigt.

Ce callback s'exécute sur **la tâche de LVGL (cœur 1)**. Les fonctions `read()` du pilote sont donc toujours appelées depuis le cœur 1 et ne doivent pas bloquer plus longtemps que le timeout I²C (50 ms maximum). Tous les gestionnaires d'ISR sont placés en IRAM (`IRAM_ATTR`) et ne définissent qu'un drapeau volatile — ils n'accèdent jamais directement à l'I²C ou au SPI.

---

## Résumé de la gestion des interruptions

```mermaid
flowchart TB
    subgraph ISR["Contexte ISR (IRAM, n'importe quel cœur)"]
        FLAG["_touch_active = true\n(bool volatile)"]
    end
    subgraph LVGL_TASK["Tâche LVGL - cœur 1"]
        READ["touch_*_read()"]
        CHECK{"Broche INT câblée ?\n+ drapeau défini ?\nou _was_pressed ?\n(FT6336U uniquement)"}
        I2C_READ["Lecture du bus I²C / SPI"]
        RETURN_EMPTY["return {is_pressed=false}"]
        RETURN_DATA["return {is_pressed, x, y}"]
    end

    GPIO_INT["Front descendant GPIO (broche INT/IRQ)"] --> FLAG
    READ --> CHECK
    CHECK -->|"ignorer"| RETURN_EMPTY
    CHECK -->|"lecture"| I2C_READ
    I2C_READ --> RETURN_DATA
```

Le **XPT2046** n'a pas d'ISR : la broche IRQ est interrogée de manière synchrone avec `gpio_get_level()` dans `read()`, car les contrôleurs résistifs ne verrouillent pas un registre d'état — l'ADC brut doit toujours être lu tant que le doigt appuie.

Le **AXS5106L** n'a pas d'ISR non plus : sa broche INT n'est pas câblée dans le pilote, chaque `read()` effectue la lecture par bloc I²C.

---

## Empreinte mémoire

Tout l'état du pilote est **alloué statiquement** — aucun `malloc` ni `new` n'est utilisé dans ce module. Chaque pilote contient :

- Une copie de sa structure `config_t`
- Quelques variables d'état scalaires (`_is_initialized`, `_i2c_addr`, `_x_max`, `_y_max`, `_touch_active`, et `_was_pressed` pour le FT6336U)

Un seul pilote est compilé dans une image firmware donnée (le BSP de chaque carte inclut exactement un composant de pilote tactile), la consommation de RAM est donc celle d'un seul pilote — généralement moins de 64 octets de `.bss`.

---

## Matrice carte-pilote

| Carte | Pilote | Bus | Adresse(s) I²C |
|---|---|---|---|
| `ESP32_S3_TOUCH_LCD_1_47` | AXS5106L | I²C (nouvelle API maître) | `0x63` (fixe, détectée) |
| `esp32_2432s028r` | XPT2046 | SPI logiciel | — |
| `esp32_3248s035c` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32_3248s035r` | XPT2046 | SPI matériel | — |
| `esp32s3_4827s043c` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32s3_8048_touch_lcd_7` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32s3_8048s043c` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32s3_8048s050c` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32s3_8048s070c` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32s3_bzm_tft35_gt911` | GT911 | I²C | `0x5D`, `0x14` (détectées) |
| `esp32s3_hmi43v3` | FT5x06 | I²C | `0x38`, `0x3B` (détectées) |
| `esp32s3_zx3d50ce02s_usrc_4832` | FT5x06 | I²C | `0x38`, `0x3B` (détectées) |
| `pibot_pendant_v1_0` | FT6336U | I²C | `0x38` (fixe) |

---

## Documentation associée

- **Initialisation de la carte BSP** (init du bus, enregistrement LVGL, flush de l'affichage) : [bsp_board_initialization.md](bsp_board_initialization.md)
- **Pilotes de bus** (I²C, SPI logiciel) : [bus_drivers.md](bus_drivers.md)
- **Pilotes d'affichage** (pilotes de panneau SPI qui partagent le bus avec le XPT2046) : [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)
- **Architecture des pilotes d'affichage** (types de panneau, RGB/I80, rotation) : [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Système d'interface LVGL et architecture des écrans** : [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Système d'entrée** (gestionnaire d'activité, délai d'expiration de l'écran, réveil) : [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
