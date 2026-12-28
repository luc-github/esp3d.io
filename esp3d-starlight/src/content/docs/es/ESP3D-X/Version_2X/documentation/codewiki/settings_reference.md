---
title: "Referencia de ajustes"
---

# Referencia de ajustes
Archivos fuente relevantes

- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)
- [main/target/cnc/grblhal/esp3d_data_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_data_type.h)
- [main/target/cnc/grblhal/esp3d_target.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target.h)
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc)

Esta página ofrece una referencia completa de todos los ajustes configurables del firmware del PiBot CNC Pendant. Cada ajuste se identifica mediante un valor de enumeración `ESP3DSettingIndex`, se almacena en la memoria flash NVS con una clave única (máx. 15 caracteres) y tiene metadatos asociados, como el tipo, el tamaño, el valor predeterminado y el mapeo opcional a un archivo INI.

Para obtener información sobre la arquitectura de los ajustes y el patrón X-macro utilizado para generar estos datos, consulte **4.1 Arquitectura de los ajustes** Para conocer los métodos de validación y el tratamiento de los valores predeterminados, consulte **4.2 Sistema de validación** Para exportar ajustes mediante el comando ESP400, consulte **4.4 Comando ESP400**

---

## Estructura de la definición de los ajustes

Todos los ajustes se definen mediante un patrón X-macro en los siguientes archivos:

- [main/core/includes/esp3d_settings_defs.inc#47-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L240) - Ajustes del sistema central, la red y la interfaz de usuario.
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L275) - Ajustes específicos del destino FluidNC.
- [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L250) - Ajustes específicos del destino grblHAL.

Cada definición de ajuste se expande en varios artefactos de código:

### Mapeo de la definición al código

El siguiente diagrama relaciona las definiciones de ajustes en lenguaje natural con sus respectivas entidades de código.

```mermaid
flowchart TD
    subgraph subGraph3 ["Objetos en tiempo de ejecución"]
        DESC["ESP3DSettingDescription struct {index, nvs_key, type, size}"]
        CLASS["ESP3DSettings clase esp3dXsettings instancia"]
    end
    subgraph subGraph2 ["Artefactos generados"]
        ENUM["ESP3DSettingIndex enum esp3d_baud_rate esp3d_x_jog_steps"]
        DATA["ESP3DSettingsData#91;#93; matriz de ESP3DSettingDescription"]
    end
    subgraph subGraph1 ["Expansión de X-Macro (Espacio de entidades de código)"]
        XMACRO["ESP3D_SET_DEF macro (enum_name, nvs_key, type, size, default, ini_info)"]
    end
    subgraph subGraph0 ["Archivos de definición (Espacio de lenguaje natural)"]
        CORE_DEF["esp3d_settings_defs.inc 'Velocidad en baudios del puerto serie'"]
        TARGET_DEF["esp3d_target_settings_defs.inc 'Pasos de jog del eje X'"]
    end
    CORE_DEF --> XMACRO
    TARGET_DEF --> XMACRO
    XMACRO --> ENUM
    XMACRO --> DATA
    DATA --> DESC
    DESC --> CLASS
```

Fuentes:[main/core/includes/esp3d_settings_defs.inc#1-26](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L1-L26)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L1-L18)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#1-18](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L1-L18)

---

## Tipos de ajustes

Los ajustes tienen un tipo fuerte mediante la enumeración `ESP3DSettingType`:

| Tipo | Tipo C | Almacenamiento | Descripción |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 byte | Banderas booleanas, enumeraciones 0-255 |
| `integer_t` | `uint32_t` | 4 bytes | Números de puerto, tiempos de espera, tasas de baudios |
| `string_t` | `const char*` | Variable | Nombres de host, SSID, contraseñas, scripts |
| `ip_t` | `uint32_t` | 4 bytes | Direcciones IPv4 (almacenadas como entero empaquetado) |
| `float_t` | `const char*` | Máx. 15 caracteres | Valores de punto flotante almacenados como cadenas |

Sources:[main/core/includes/esp3d_settings_defs.inc#49-149](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L49-L149)

---

## Detalles del almacenamiento NVS

Los ajustes se almacenan en la memoria flash NVS con reglas de prefijo específicas para garantizar la unicidad dentro del límite de clave de 15 caracteres.

| Prefijo | Categoría | Ejemplo de clave |
| --- | --- | --- |
| `sys_` | Sistema / Versión | `sys_baud` |
| `net_` | Red / Nombre de host | `net_hostname` |
| `sta_` | WiFi Station | `sta_ssid` |
| `ap_` | Punto de acceso WiFi | `ap_ssid` |
| `ui_` | Interfaz de usuario | `ui_lang` |
| `scr_` | Pantalla / Visualización | `scr_bright` |
| `tgt_` | Específico del destino | `tgt_mpg` |
| `jog_` | Configuración de avance manual | `jog_x_steps` |

Fuentes:[main/core/includes/esp3d_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#12-15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L12-L15)

---

## Referencia de ajustes del núcleo

### Ajustes del sistema

Ajustes que controlan el comportamiento del sistema central y la comunicación serie.

| Ajuste | Clave NVS | Tipo | Tamaño | Predeterminado | Sección/clave INI | Descripción |
| --- | --- | --- | --- | --- | --- | --- |
| `esp3d_version` | `sys_version` | string_t | 25 | `"Invalid data"` | NO_INI | Seguimiento interno de la versión |
| `esp3d_baud_rate` | `sys_baud` | integer_t | 4 | `UART_BAUD_RATE_STR` | system/Baud_rate | Velocidad en baudios del puerto serie UART |
| `esp3d_spi_divider` | `sys_spi_div` | byte_t | 1 | `1` | NO_INI | Divisor SPI para la tarjeta SD |
| `esp3d_radio_boot_mode` | `net_radio_boot` | byte_t | 1 | `1` | services/Radio_enabled | Radio activada al arrancar (0=desactivado, 1=activado) |

Sources:[main/core/includes/esp3d_settings_defs.inc#47-76](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L47-L76)

---

### Ajustes de red y WiFi

Configuración para la conectividad y los servicios inalámbricos.

| Ajuste | Clave NVS | Tipo | Tamaño | Predeterminado | Descripción |
| --- | --- | --- | --- | --- | --- |
| `esp3d_radio_mode` | `net_radio_mode` | byte_t | 1 | `3` (WiFi) / `4` (BT) | 0=OFF, 1=STA, 2=AP, 3=Setup, 4=BT, 5=BLE |
| `esp3d_fallback_mode` | `sta_fallback` | byte_t | 1 | `3` | Alternativa si la conexión STA falla |
| `esp3d_hostname` | `net_hostname` | string_t | 32 | `ESP3D_HOSTNAME` | Nombre de red del dispositivo |
| `esp3d_sta_ssid` | `sta_ssid` | string_t | 32 | `""` | WiFi Station SSID |
| `esp3d_sta_ip_mode` | `sta_ip_mode` | byte_t | 1 | `0` | 0=DHCP, 1=Static |
| `esp3d_ap_ssid` | `ap_ssid` | string_t | 32 | `"esp3dx"` | SSID del punto de acceso WiFi |
| `esp3d_http_port` | `http_port` | integer_t | 4 | `80` | Puerto del servidor web |

Sources:[main/core/includes/esp3d_settings_defs.inc#79-240](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L79-L240)

---

### Ajustes de la interfaz de usuario y la pantalla

Ajustes para la interfaz táctil basada en LVGL y la gestión de energía.

| Ajuste | Clave NVS | Tipo | Tamaño | Predeterminado | Descripción |
| --- | --- | --- | --- | --- | --- |
| `esp3d_ui_language` | `ui_lang` | string_t | 16 | `"en"` | Código de idioma para la interfaz |
| `esp3d_ui_theme` | `ui_theme` | byte_t | 1 | `0` | UI Theme (0=Light, 1=Dark) |
| `esp3d_screen_brightness` | `scr_bright` | byte_t | 1 | `255` | Nivel de retroiluminación activa (0-255) |
| `esp3d_screen_dim_brightness` | `scr_dim_bright` | byte_t | 1 | `50` | Nivel de retroiluminación atenuada |
| `esp3d_screen_timeout` | `scr_timeout` | integer_t | 4 | `60` | Segundos antes de atenuar el brillo |
| `esp3d_screen_off_timeout` | `scr_off_timeout` | integer_t | 4 | `300` | Segundos antes de suspender |

Sources:[main/core/includes/esp3d_settings_defs.inc#630-675](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L630-L675)

---

## Ajustes específicos del destino (FluidNC / grblHAL)

Estos ajustes se definen en archivos `.inc` específicos del destino y gestionan el comportamiento del mando CNC.

### Configuración de avance manual (pasos y velocidades de avance)

Los valores de avance manual se almacenan como cadenas separadas por punto y coma para permitir poblar dinámicamente los menús de selección de la interfaz.

| Ajuste | Clave NVS | Tipo | Tamaño | Predeterminado | Eje |
| --- | --- | --- | --- | --- | --- |
| `esp3d_x_jog_steps` | `jog_x_steps` | string_t | 128 | `"0.01;0.1;1;10;50;100"` | X |
| `esp3d_z_jog_steps` | `jog_z_steps` | string_t | 128 | `"0.01;0.1;1;10;50"` | Z |
| `esp3d_x_jog_feedrates` | `jog_x_feed` | string_t | 128 | `"100;500;1000;2000;5000"` | X |
| `esp3d_a_jog_feedrates` | `jog_a_feed` | string_t | 128 | `"60;180;360;720;1440"` | A |

Sources:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#75-172](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L75-L172)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#90-187](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L90-L187)

### Indicadores de funciones de la interfaz y ajustes de hardware

| Ajuste | Clave NVS | Tipo | Tamaño | Predeterminado | Descripción |
| --- | --- | --- | --- | --- | --- |
| `esp3d_probe_enabled` | `tgt_probe` | byte_t | 1 | `1` | Mostrar la pantalla Probe en la interfaz |
| `esp3d_macros_enabled` | `tgt_macros` | byte_t | 1 | `1` | Mostrar la pantalla Macros en la interfaz |
| `esp3d_change_tool_enabled` | `tgt_tool_chg` | byte_t | 1 | `1` | Mostrar la pantalla Cambio de herramienta en la interfaz |
| `esp3d_mpg_enabled` | `tgt_mpg` | byte_t | 1 | `0` | Modo de token MPG de grblHAL (solo grblHAL) |
| `esp3d_swap_rx_tx` | `tgt_swap_rxtx` | byte_t | 1 | `0` | Intercambiar los pines UART RX/TX |
| `esp3d_bypass_safety_focus` | `tgt_byp_safe` | byte_t | 1 | `0` | Omitir la comprobación de foco de seguridad |
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | byte_t | 1 | `0` | Lista de ajustes: ajustes de jog de los 6 ejes (1) o solo de los ejes detectados (0) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | byte_t | 1 | `0` | Jog y sondeo en la unidad de informe con una palabra de unidad en cada línea `$J` / de sondeo (1), o en la modal G20/G21 (0). Etiqueta *Commands in position unit*. INI `[pendant] Jog_in_position_unit` |

Fuentes:[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-83](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L83)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#25-68](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L25-L68)

---

## Flujo y acceso a los datos de los ajustes

El siguiente diagrama ilustra el flujo de datos desde el almacenamiento NVS a través de la clase `ESP3DSettings` hasta procesadores de comandos específicos como `ESP132` (dirección de socket) y `ESP133` (puerto de socket).

### Flujo de acceso a comandos

```mermaid
flowchart LR
    subgraph subGraph2 ["Comandos (entidades de código)"]
        ESP132["ESP3DCommands::ESP132 (dirección del cliente de socket)"]
        ESP133["ESP3DCommands::ESP133 (puerto del cliente de socket)"]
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

Fuentes:[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)[main/core/commands/esp133.cpp#29-83](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp#L29-L83)

## Persistencia del estado en tiempo de ejecución

Algunos ajustes no están pensados para la configuración INI, sino que se guardan en NVS para mantener el estado de la interfaz web entre reinicios. Estos usan la macro `NO_INI`.

- Índices de jog:`esp3d_x_jog_step_idx`, `esp3d_x_jog_feedrate_idx`, etc. [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)
- Específicos del destino:`esp3d_swap_rx_tx` se utiliza para la configuración del UART de hardware. [main/target/cnc/grblhal/esp3d_target_settings_defs.inc#25-30](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L25-L30)

Fuentes:[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#179-275](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L179-L275)[main/target/cnc/grblhal/esp3d_target_settings_defs.inc#194-250](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_target_settings_defs.inc#L194-L250)
