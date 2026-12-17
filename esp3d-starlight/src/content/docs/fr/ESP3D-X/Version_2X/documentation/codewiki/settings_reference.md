---
title: "Référence des paramètres"
---

# Référence des paramètres
Fichiers sources pertinents

- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)
- [main/target/cnc/grblhal/esp3d_data_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_data_type.h)
- [main/target/cnc/grblhal/esp3d_target.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target.h)
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc)

Cette page fournit une référence complète de tous les paramètres configurables du firmware PiBot CNC Pendant. Chaque paramètre est identifié par une valeur d'énumération `ESP3DSettingIndex`, stockée dans la flash NVS avec une clé unique (15 caractères maximum), et possède des métadonnées associées comprenant le type, la taille, la valeur par défaut et, en option, un mappage vers un fichier INI.

Pour des informations sur l'architecture des paramètres et le patron X-macro utilisé pour générer ces données, voir **4.1 Architecture des paramètres** Pour les méthodes de validation et le traitement des valeurs par défaut, voir **4.2 Système de validation** Pour exporter les paramètres via la commande ESP400, voir **4.4 Commande ESP400**

---

## Structure de définition des paramètres

Tous les paramètres sont définis à l'aide d'un patron X-macro dans les fichiers suivants :

- [main/core/includes/esp3d_settings_defs.inc#47-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L240) - Paramètres du système central, du réseau et de l'interface utilisateur.
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L275) - Paramètres spécifiques à la cible FluidNC.
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L250) - Paramètres spécifiques à la cible grblHAL.

Chaque définition de paramètre se développe en plusieurs artefacts de code :

### Correspondance entre définition et code

Le diagramme suivant fait le lien entre les définitions de paramètres en langage naturel et leurs entités de code respectives.

```mermaid
flowchart TD
    subgraph subGraph3 ["Objets d'exécution"]
        DESC["ESP3DSettingDescription struct {index, nvs_key, type, size}"]
        CLASS["ESP3DSettings classe esp3dXsettings instance"]
    end
    subgraph subGraph2 ["Artefacts générés"]
        ENUM["ESP3DSettingIndex enum esp3d_baud_rate esp3d_x_jog_steps"]
        DATA["ESP3DSettingsData#91;#93; tableau de ESP3DSettingDescription"]
    end
    subgraph subGraph1 ["Expansion X-Macro (espace des entités de code)"]
        XMACRO["ESP3D_SET_DEF macro (enum_name, nvs_key, type, size, default, ini_info)"]
    end
    subgraph subGraph0 ["Fichiers de définition (espace en langage naturel)"]
        CORE_DEF["esp3d_settings_defs.inc 'Vitesse série'"]
        TARGET_DEF["esp3d_target_settings_defs.inc 'Pas de jog axe X'"]
    end
    CORE_DEF --> XMACRO
    TARGET_DEF --> XMACRO
    XMACRO --> ENUM
    XMACRO --> DATA
    DATA --> DESC
    DESC --> CLASS
```

Sources:[main/core/includes/esp3d_settings_defs.inc#1-26](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L1-L26)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L1-L18)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L1-L18)

---

## Setting Types

Settings are strongly typed using the `ESP3DSettingType` enumeration:

| Type | C Type | Storage | Description |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 byte | Boolean flags, enumerations 0-255 |
| `integer_t` | `uint32_t` | 4 bytes | Port numbers, timeouts, baud rates |
| `string_t` | `const char*` | Variable | Hostnames, SSIDs, passwords, scripts |
| `ip_t` | `uint32_t` | 4 bytes | IPv4 addresses (stored as packed integer) |
| `float_t` | `const char*` | Max 15 chars | Floating point values stored as strings |

Sources:[main/core/includes/esp3d_settings_defs.inc#49-149](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L49-L149)

---

## NVS Storage Details

Settings are stored in NVS flash with specific prefix rules to ensure uniqueness within the 15-character key limit.

| Prefix | Category | Example Key |
| --- | --- | --- |
| `sys_` | System / Version | `sys_baud` |
| `net_` | Network / Hostname | `net_hostname` |
| `sta_` | WiFi Station | `sta_ssid` |
| `ap_` | WiFi Access Point | `ap_ssid` |
| `ui_` | User Interface | `ui_lang` |
| `scr_` | Screen / Display | `scr_bright` |
| `tgt_` | Target Specific | `tgt_mpg` |
| `jog_` | Jogging Config | `jog_x_steps` |

Sources:[main/core/includes/esp3d_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L12-L15)

---

## Core Settings Reference

### System Settings

Settings controlling core system behavior and serial communication.

| Setting | NVS Key | Type | Size | Default | INI Section/Key | Description |
| --- | --- | --- | --- | --- | --- | --- |
| `esp3d_version` | `sys_version` | string_t | 25 | `"Invalid data"` | NO_INI | Internal version tracking |
| `esp3d_baud_rate` | `sys_baud` | integer_t | 4 | `UART_BAUD_RATE_STR` | system/Baud_rate | UART serial baud rate |
| `esp3d_spi_divider` | `sys_spi_div` | byte_t | 1 | `1` | NO_INI | SPI divider for SD card |
| `esp3d_radio_boot_mode` | `net_radio_boot` | byte_t | 1 | `1` | services/Radio_enabled | Radio enabled at boot (0=off, 1=on) |

Sources:[main/core/includes/esp3d_settings_defs.inc#47-76](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L76)

---

### Network and WiFi Settings

Configuration for connectivity and wireless services.

| Setting | NVS Key | Type | Size | Default | Description |
| --- | --- | --- | --- | --- | --- |
| `esp3d_radio_mode` | `net_radio_mode` | byte_t | 1 | `3` (WiFi) / `4` (BT) | 0=OFF, 1=STA, 2=AP, 3=Setup, 4=BT, 5=BLE |
| `esp3d_fallback_mode` | `sta_fallback` | byte_t | 1 | `3` | Fallback if STA connection fails |
| `esp3d_hostname` | `net_hostname` | string_t | 32 | `ESP3D_HOSTNAME` | Device network name |
| `esp3d_sta_ssid` | `sta_ssid` | string_t | 32 | `""` | WiFi Station SSID |
| `esp3d_sta_ip_mode` | `sta_ip_mode` | byte_t | 1 | `0` | 0=DHCP, 1=Static |
| `esp3d_ap_ssid` | `ap_ssid` | string_t | 32 | `"esp3dx"` | WiFi Access Point SSID |
| `esp3d_http_port` | `http_port` | integer_t | 4 | `80` | Web Server port |

Sources:[main/core/includes/esp3d_settings_defs.inc#79-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L79-L240)

---

### UI and Display Settings

Settings for the LVGL-based touchscreen interface and power management.

| Setting | NVS Key | Type | Size | Default | Description |
| --- | --- | --- | --- | --- | --- |
| `esp3d_ui_language` | `ui_lang` | string_t | 16 | `"en"` | Language code for UI |
| `esp3d_ui_theme` | `ui_theme` | byte_t | 1 | `0` | UI Theme (0=Light, 1=Dark) |
| `esp3d_screen_brightness` | `scr_bright` | byte_t | 1 | `255` | Active backlight level (0-255) |
| `esp3d_screen_dim_brightness` | `scr_dim_bright` | byte_t | 1 | `50` | Dimmed backlight level |
| `esp3d_screen_timeout` | `scr_timeout` | integer_t | 4 | `60` | Seconds before dimming |
| `esp3d_screen_off_timeout` | `scr_off_timeout` | integer_t | 4 | `300` | Seconds before sleep |

Sources:[main/core/includes/esp3d_settings_defs.inc#630-675](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L630-L675)

---

## Target-Specific Settings (FluidNC / grblHAL)

These settings are defined in target-specific `.inc` files and manage the CNC pendant behavior.

### Jog Configuration (Steps and Feedrates)

Jogging values are stored as semicolon-separated strings to allow dynamic population of UI selection menus.

| Setting | NVS Key | Type | Size | Default | Axis |
| --- | --- | --- | --- | --- | --- |
| `esp3d_x_jog_steps` | `jog_x_steps` | string_t | 128 | `"0.01;0.1;1;10;50;100"` | X |
| `esp3d_z_jog_steps` | `jog_z_steps` | string_t | 128 | `"0.01;0.1;1;10;50"` | Z |
| `esp3d_x_jog_feedrates` | `jog_x_feed` | string_t | 128 | `"100;500;1000;2000;5000"` | X |
| `esp3d_a_jog_feedrates` | `jog_a_feed` | string_t | 128 | `"60;180;360;720;1440"` | A |

Sources:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#75-172](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L75-L172)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#90-187](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L90-L187)

### UI Feature Flags and Hardware Tweaks

| Setting | NVS Key | Type | Size | Default | Description |
| --- | --- | --- | --- | --- | --- |
| `esp3d_probe_enabled` | `tgt_probe` | byte_t | 1 | `1` | Show Probe screen in UI |
| `esp3d_macros_enabled` | `tgt_macros` | byte_t | 1 | `1` | Show Macros screen in UI |
| `esp3d_change_tool_enabled` | `tgt_tool_chg` | byte_t | 1 | `1` | Show Tool Change screen in UI |
| `esp3d_mpg_enabled` | `tgt_mpg` | byte_t | 1 | `0` | grblHAL MPG token mode (grblHAL only) |
| `esp3d_swap_rx_tx` | `tgt_swap_rxtx` | byte_t | 1 | `0` | Swap UART RX/TX pins |
| `esp3d_bypass_safety_focus` | `tgt_byp_safe` | byte_t | 1 | `0` | Bypass safety focus check |
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | byte_t | 1 | `0` | Settings list: jog settings of the 6 axes (1) or of the detected axes only (0) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | byte_t | 1 | `0` | Jog and probe in the report unit with a unit word in every `$J` / probe line (1), or in the modal G20/G21 (0). Label *Commands in position unit*. INI `[pendant] Jog_in_position_unit` |

Sources:[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-83](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L83)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-68](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L68)

---

## Settings Data Flow and Access

The following diagram illustrates the data flow from NVS storage through the `ESP3DSettings` class to specific command processors like `ESP132` (Socket Address) and `ESP133` (Socket Port).

### Command Access Flow

```mermaid
flowchart LR
    subgraph subGraph2 ["Commands (Code Entities)"]
        ESP132["ESP3DCommands::ESP132 (Socket Client Address)"]
        ESP133["ESP3DCommands::ESP133 (Socket Client Port)"]
    end
    subgraph Management
        CLASS["ESP3DSettings esp3dXsettings"]
        READ_INT["readUint32()"]
        READ_STR["readString()"]
    end
    subgraph Storage
        NVS["NVS Flash 'ESP3D_X'"]
    end
    NVS --> READ_INT
    NVS --> READ_STR
    READ_INT --> CLASS
    READ_STR --> CLASS
    CLASS --> ESP132
    CLASS --> ESP133
```

Sources:[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)[main/core/commands/esp133.cpp#29-83](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp#L29-L83)

## Persistance de l'état d'exécution

Certaines configurations ne sont pas destinées à la configuration INI mais sont persistées dans la NVS afin de conserver l'état de l'interface web entre les redémarrages. Elles utilisent la macro `NO_INI`.

- Indices de jog : `esp3d_x_jog_step_idx`, `esp3d_x_jog_feedrate_idx`, etc. [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)
- Spécificités cibles : `esp3d_swap_rx_tx` est utilisé pour la configuration UART matérielle. [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-30](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L30)

Sources : [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#194-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L194-L250)
