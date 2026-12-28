---
title: "Añadir nuevos ajustes"
---

# Añadir nuevos ajustes
Archivos fuente relevantes

- [main/core/commands/esp0.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp0.cpp)
- [main/core/commands/esp100.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp)
- [main/core/commands/esp132.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp)
- [main/core/commands/esp133.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp133.cpp)
- [main/core/commands/esp281.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp)
- [main/core/commands/esp400.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp)
- [main/core/commands/esp950.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp950.cpp)
- [main/core/esp3d_commands.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp)
- [main/core/esp3d_settings.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp)
- [main/core/includes/esp3d_commands.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h)
- [main/core/includes/esp3d_settings.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h)
- [main/core/includes/esp3d_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc)
- [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc)

Esta guía explica cómo añadir nuevos ajustes persistentes al firmware del Pibot CNC Pendant mediante el sistema de ajustes basado en macros X. Los ajustes se almacenan en NVS (Non-Volatile Storage) y, opcionalmente, pueden configurarse a través de archivos INI durante las actualizaciones del firmware.

---

## Descripción general del sistema de ajustes

El sistema de ajustes utiliza macros X para generar código en tiempo de compilación, produciendo enumeraciones seguras con tipos, tablas de metadatos y comprobaciones de validación a partir de una única definición. Los ajustes se clasifican en:

- Ajustes principales ([main/core/includes/esp3d_settings_defs.inc#43-250](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L43-L250)) - Sistema, red, servicios, interfaz de usuario y autenticación.
- Ajustes de destino ([main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#21-240](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L21-L240)) - Ajustes específicos de CNC/firmware, como los pasos de jog, la configuración de la sonda o el comportamiento del cambio de herramienta.

Todos los ajustes están gestionados por la clase `ESP3DSettings` ([main/core/esp3d_settings.cpp#180-181](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L180-L181)), con persistencia automática en NVS y versionado de esquema. La instancia global se llama `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

Fuentes:[main/core/includes/esp3d_settings.h#107-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L107-L113)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp3d_settings.cpp#127-130](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L127-L130)

---

## Arquitectura del patrón de macro X

El patrón de macro X permite definir cada ajuste una sola vez mediante la macro `ESP3D_SET_DEF`, que se expande varias veces durante la compilación para generar distintos artefactos de código.

### Mapeo de lenguaje natural a entidades de código (Arquitectura)

Título: Mapeo de entidades del sistema de ajustes

```mermaid
flowchart LR
    subgraph subGraph1 ["Espacio de entidades de código (Implementación)"]
        ENUM["ESP3DSettingIndex (Identificador con seguridad de tipos)"]
        DESC["ESP3DSettingDescription (Estructura de metadatos)"]
        TABLE["ESP3DSettingsData#91;#93; (Tabla de búsqueda)"]
        NVS["nvs_handle (Motor de almacenamiento)"]
    end
    subgraph subGraph0 ["Capa de definición (Espacio de lenguaje natural)"]
        DEF["Macro ESP3D_SET_DEF (La 'fuente de verdad')"]
    end
    DEF --> ENUM
    DEF --> DESC
    DEF --> TABLE
    TABLE --> NVS
```

Sources:[main/core/includes/esp3d_settings.h#102-113](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L102-L113)[main/core/esp3d_settings.cpp#115-125](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L115-L125)[main/core/esp3d_settings.cpp#156-160](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L156-L160)

---

## Paso 1: Defina su ajuste

### Sintaxis de la definición de un ajuste

```
ESP3D_SET_DEF(enum_name,        // Identifier used in code (e.g., esp3d_baud_rate)
              "nvs_key",         // NVS storage key (max 15 chars, e.g., "sys_baud")
              type,              // byte_t, integer_t, string_t, ip_t, float_t
              size,              // Max size (bytes for byte/int, string length)
              "default_value",   // Default as string
              ini_info)          // INI_ENTRY("section", "key") or NO_INI
```

### Ejemplo: Añadir una marca de función de destino

Añada en [main/target/cnc/fluidnc/esp3d_target_settings_defs.inc](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc):

```
ESP3D_SET_DEF(esp3d_new_feature_enabled,
              "tgt_new_feat",
              byte_t,
              1,
              "1",
              INI_ENTRY("pendant", "New_feature_enabled"))
```

Sources:[main/core/includes/esp3d_settings_defs.inc#34-40](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L34-L40)[main/core/includes/esp3d_settings.h#168-178](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L168-L178)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#39-44](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L39-L44)

---

## Paso 2: reglas y validación de las claves NVS

### Restricciones de las claves NVS

| Regla | Requisito | Justificación |
| --- | --- | --- |
| Longitud máxima | 15 caracteres | limitación de la API NVS de ESP-IDF ([main/core/esp3d_settings.cpp#158-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L158-L159)) |
| Unicidad | Debe ser globalmente única | Evita colisiones de almacenamiento |
| Convención de nombres | Usar prefijos | `sys_`, `net_`, `tgt_`, `jog_` ([main/core/includes/esp3d_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L15-L15)[main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#15](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_target_settings_defs.inc#L15-L15)) |

### Validación en tiempo de compilación

El sistema valida automáticamente las claves NVS en tiempo de compilación mediante `static_assert` dentro de un espacio de nombres anónimo en el archivo de implementación ([main/core/esp3d_settings.cpp#157-159](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L157-L159)):

```
#define ESP3D_SET_DEF_VALIDATE(enum_name, nvs_key, type, size, default_val, ini_section, ini_key) \
    static_assert(const_strlen(nvs_key) <= NVS_KEY_MAX_LEN, \
                  "NVS key '" nvs_key "' exceeds 15 character limit");
```

Fuentes:[main/core/esp3d_settings.cpp#145-174](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L145-L174)[main/core/includes/esp3d_settings_defs.inc#12-16](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_defs.inc#L12-L16)

---

## Paso 3: Tipos y tamaños de los ajustes

### Referencia de tipos ([main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162))

| Tipo | Tipo C | Campo de tamaño | Caso de uso |
| --- | --- | --- | --- |
| `byte_t` | `uint8_t` | 1 | Banderas booleanas, enums pequeños |
| `integer_t` | `uint32_t` | 4 | Velocidades de baudios, puertos, intervalos |
| `string_t` | `char[]` | Longitud máxima | SSIDs, contraseñas, nombres de host |
| `ip_t` | `uint32_t` | 4 | Direcciones IPv4 ([main/core/includes/esp3d_settings.h#156](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L156-L156)) |
| `float_t` | `char[]` | 15 | Valores de punto flotante (almacenados como cadena) |

Fuentes:[main/core/includes/esp3d_settings.h#151-162](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L151-L162)[main/core/includes/esp3d_settings.h#171-173](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L171-L173)

---

## Paso 4: Lectura y escritura de ajustes

El acceso a los ajustes se realiza mediante la instancia global `esp3dXsettings` ([main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)).

### Diagrama de flujo de datos

Título: Flujo de acceso a los ajustes

```mermaid
flowchart LR
    subgraph subGraph2 ["Almacenamiento (NVS)"]
        FLASH["Partición de memoria flash NVS (ESP3D_X)"]
    end
    subgraph subGraph1 ["Servicio de ajustes (ESP3DSettings)"]
        READ["readByte / readUint32 / readString"]
        WRITE["writeByte / writeUint32 / writeString"]
    end
    subgraph subGraph0 ["Lógica de la aplicación"]
        APP["Pantalla/Servicio"]
    end
    APP --> READ
    READ --> FLASH
    APP --> WRITE
    WRITE --> FLASH
```

### Ejemplo de implementación

```
#include "esp3d_settings.h"
 
// Reading an integer setting
uint32_t baud = esp3dXsettings.readUint32(ESP3DSettingIndex::esp3d_baud_rate);
 
// Writing a string setting
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_sta_ssid, "MyNetwork");
```

Sources:[main/core/esp3d_settings.cpp#57](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L57-L57)[main/core/esp3d_settings.cpp#62](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L62-L62)[main/core/esp100.cpp#80-82](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L80-L82)[main/core/esp100.cpp#208-209](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp100.cpp#L208-L209)

---

## Paso 5: Exponerlo en el comando ESP400

El comando `[ESP400]` exporta los ajustes a clientes externos (WebUI, serie) en formato JSON o de texto ([main/core/commands/esp400.cpp#98-100](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L98-L100)). Para incluir su ajuste:

1. Defina las etiquetas/valores: añada matrices de cadenas para las etiquetas de la interfaz si se trata de un ajuste de tipo lista ([main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)).
2. Despacho: llame a `dispatchSetting()` en la función `ESP400` ([main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)).

```
// Example in esp400.cpp for a list setting
if (!dispatchSetting(json, "system/system",
                     ESP3DSettingIndex::esp3d_baud_rate, "baud", BaudRateList,
                     BaudRateList, sizeof(BaudRateList) / sizeof(char*), -1,
                     -1, -1, nullptr, true, target, requestId)) {
    esp3d_log_e("Error sending response to clients");
}
```

Sources:[main/core/commands/esp400.cpp#32-36](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L32-L36)[main/core/commands/esp400.cpp#128-134](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L128-L134)[main/core/commands/esp400.cpp#160-166](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp400.cpp#L160-L166)

---

## Paso 6: Implementación de los controladores de comandos manuales

Para los ajustes que requieren una acción inmediata (como cambiar las velocidades de serie o los temas), se implementan comandos `ESP` específicos en la clase `ESP3DCommands` ([main/core/includes/esp3d_commands.h#34](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_commands.h#L34-L34)).

### Flujo de procesamiento de comandos

Título: Flujo del comando ESP hasta la actualización de los ajustes

```mermaid
flowchart TD
    MSG["ESP3DMessage (p. ej. #91;ESP281#93;2)"]
    PROC["ESP3DCommands::process()"]
    EXEC["ESP3DCommands::execute_internal_command()"]
    CMD["ESP3DCommands::ESP281()"]
    VAL["esp3dXsettings.isValid*()"]
    SAVE["esp3dXsettings.write*()"]
    ACT["ui_manager.setTheme() (Acción inmediata)"]
    RESP["ESP3DCommands::dispatchAnswer()"]
    MSG --> PROC
    PROC --> EXEC
    EXEC --> CMD
    CMD --> VAL
    VAL --> SAVE
    SAVE --> ACT
    ACT --> RESP
```

Sources:[main/core/esp3d_commands.cpp#135-142](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_commands.cpp#L135-L142)[main/core/commands/esp281.cpp#31-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp281.cpp#L31-L108)[main/core/commands/esp132.cpp#29-86](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp132.cpp#L29-L86)

---

## Paso 7: Versionado del esquema

Al añadir o modificar ajustes, debe actualizar el sistema de versionado para garantizar que NVS se inicialice correctamente.

- Versión principal: Incremente `ESP3D_SETTINGS_VERSION_MAJOR` si cambia el tamaño o el tipo de un ajuste existente. Esto provoca un restablecimiento completo de todos los ajustes a sus valores predeterminados durante `checkSchemaVersion()` ([main/core/esp3d_settings.cpp#240-244](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L240-L244)).
- Versión menor: Incremente `ESP3D_SETTINGS_VERSION_MINOR` si añade un ajuste nuevo. Esto conserva los ajustes existentes al tiempo que inicializa el nuevo ([main/core/esp3d_settings.cpp#248-251](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L248-L251)).

Sources:[main/core/esp3d_settings.cpp#233-257](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L233-L257)[main/core/includes/esp3d_settings_version.h#1-10](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings_version.h#L1-L10)
