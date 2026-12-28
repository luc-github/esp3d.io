---
title: "Guía de desarrollo"
---

# Guía de desarrollo
Archivos fuente relevantes

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [docs/guides/ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1)
- [docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1)
- [docs/ui_resources/roadmap.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/roadmap.md?plain=1)
- [docs/user documentation/ui_resources_customization.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md?plain=1)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/package_user_resources_kit.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/package_user_resources_kit.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)
- [tools/fonts/font_c_to_fnt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/font_c_to_fnt.py)
- [tools/fonts/requirements.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/requirements.txt)
- [tools/fonts/ttf_to_fnt.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/ttf_to_fnt.py)
- [tools/images/image_c_to_bin.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/images/image_c_to_bin.py)

Este documento ofrece orientación práctica para los desarrolladores que amplían o modifican el firmware del PiBot CNC Pendant. Cubre tareas habituales de desarrollo, como añadir ajustes, crear pantallas, ampliar la compatibilidad con G-code y trabajar con el sistema de traducciones.

Documentación relacionada:

- Para la descripción general de la arquitectura del sistema, consulte [Arquitectura del sistema](Board_Support_Packages.md)
- Para más detalles sobre la gestión de ajustes, consulte [Gestión de ajustes](Communication_Transports.md)
- Para la arquitectura del sistema de interfaz de usuario, consulte [Sistema de interfaz de usuario](ui_components.md)
- Para más detalles sobre el manejador de G-code, consulte [Servicio de manejador de G-code](UI_Framework_and_Screens.md)

---

## Patrones fundamentales de arquitectura

Antes de entrar en tareas de desarrollo concretas, es esencial comprender estos patrones fundamentales para mantener la calidad y la coherencia del código.

### Patrón X-macro para los ajustes

El firmware utiliza X-macros para definir los ajustes en un único lugar y genera tanto los valores de enum como las tablas de metadatos en tiempo de compilación. Esto garantiza la coherencia entre los identificadores de los ajustes y sus claves de almacenamiento.

Título: Flujo de generación de ajustes

```mermaid
flowchart TD
    DEFS["esp3d_settings_defs.inc Macros ESP3D_SET_DEF"]
    TARGET_DEFS["esp3d_target_settings_defs.inc Macros específicas del destino"]
    ENUM_GEN["Generación del enum #include en esp3d_settings.h"]
    TABLE_GEN["Generación de la tabla #include en esp3d_settings.cpp"]
    ENUM["ESP3DSettingIndex enum Identificadores de la API pública"]
    TABLE["ESP3DSettingsData#91;#93; Tabla de metadatos"]
    VALIDATION["Validación en tiempo de compilación Comprobaciones de la longitud de la clave NVS"]
    DEFS --> ENUM_GEN
    DEFS --> TABLE_GEN
    TARGET_DEFS --> ENUM_GEN
    TARGET_DEFS --> TABLE_GEN
    ENUM_GEN --> ENUM
    TABLE_GEN --> TABLE
    TABLE --> VALIDATION
```

Fuentes: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#108-119](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L108-L119), [main/core/esp3d_settings.cpp#125-144](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L125-L144)

### Gestión de recursos de la interfaz de usuario

Los iconos y las fuentes no se compilan en el firmware, sino que residen en una partición flash dedicada `ui_resources`. Esto permite personalizar sin necesidad de volver a grabar todo el firmware.

Título: Flujo de compilación de recursos de la interfaz de usuario

```mermaid
flowchart LR
    PNG["PNG Orígenes resources/resolution/"]
    FNT["Orígenes de fuentes resources/fonts/"]
    CFG["resources_config.py Metadatos"]
    GEN["generate_resources.py"]
    BIN["ui_resources.bin Partición Flash"]
    HDR["esp3d_ui_offsets.h Desplazamientos compilados"]
    PNG --> GEN
    FNT --> GEN
    CFG --> GEN
    GEN --> BIN
    GEN --> HDR
```

Fuentes: [docs/guides/ui_resources_guide.md#46-56](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md?plain=1#L46-L56), [docs/ui_resources/development.md#13-28](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md?plain=1#L13-L28), [tools/build_scripts/generate_resources.py#156-159](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/generate_resources.py#L156-L159)

### Patrón de ciclo de vida de los componentes

Todos los componentes de la interfaz siguen un estricto patrón de destrucción en dos fases para evitar condiciones de carrera provocadas por eventos de hardware o callbacks que llegan tarde.

Título: Ciclo de vida de los componentes de la interfaz

Fuentes: [main/display/cnc/fluidnc/screens/files_screen.cpp#104-107](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L104-L107), [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145)

---

## Sistema de compilación e indicadores de funciones

El firmware utiliza un sistema de compilación basado en CMake integrado con ESP-IDF. La selección de funciones se controla mediante los indicadores `OPTION()` del `CMakeLists.txt` raíz, que después se traducen en defines del preprocesador de C++ en `cmake/features.cmake`.

- Destinos de firmware: solo puede estar activo un destino de firmware a la vez (por ejemplo, `TARGET_FW_FLUIDNC`) [cmake/sanity_check.cmake#43](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L43-L43).
- Funciones de hardware: indicadores como `HARDWARE_ENCODER` u `HARDWARE_BUTTONS` controlan la inclusión de controladores de entrada concretos [boards/pibot_pendant_v1_0/board_config.cmake#92-95](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L92-L95).
- Restricciones de recursos: WiFi y Bluetooth son mutuamente excluyentes en las placas ESP32 sin PSRAM, para evitar la contención de memoria [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).
- Backends de registro: el indicador `ESP3D_LOG_BACKEND` (0=Serial, 1=SD, 2=UART2, 3=Telnet, 4=WebSocket) determina qué módulo de salida se enlaza [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33).

Para más detalles, consulte [Sistema de compilación e indicadores de funciones](guide_build_system.md).

Fuentes: [CMakeLists.txt#6-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L55), [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64), [cmake/sanity_check.cmake#68-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L68-L77), [main/CMakeLists.txt#25-33](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L25-L33)

---

## Añadir pantallas nuevas

Las pantallas son los contenedores principales de la interfaz. Añadir una pantalla nueva implica ampliar la clase `GenericScreen` y registrar el nuevo tipo en el `UIManager`.

1. Definición del enum: añada un nuevo valor a `ESP3DScreenType`[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61).
2. Implementación: cree una nueva clase/espacio de nombres que siga los patrones de herencia de `GenericScreen`.
3. Registro: actualice la función centralizada `createScreen()` para instanciar su clase [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232).

Para más detalles, consulte [Añadir pantallas nuevas](guide_adding_screens.md).

Fuentes: [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61), [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)

---

## Añadir ajustes nuevos

Los ajustes son valores de configuración persistentes que se almacenan en NVS. El sistema utiliza un patrón de X-macro definido en archivos `.inc` para gestionar los metadatos, la validación y los valores predeterminados.

- Definición: modifique `esp3d_settings_defs.inc` o `esp3d_target_settings_defs.inc`.
- Validación: implemente la lógica personalizada en `isValidIntegerSetting()` o en funciones similares de `esp3d_settings.cpp`.
- Acceso: utilice `esp3dTftsettings.readUint32()` o `esp3dTftsettings.readString()`.

Para más detalles, consulte [Añadir ajustes nuevos](guide_adding_settings.md).

Fuentes: [main/core/includes/esp3d_settings.h#97-108](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_settings.h#L97-L108), [main/core/esp3d_settings.cpp#699-737](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_settings.cpp#L699-L737)

---

## Añadir valores en tiempo real

El servicio `esp3dTftValues` gestiona el estado del sistema en tiempo real (por ejemplo, posiciones, estado).

- Índice: añada un nuevo índice a `ESP3DValuesIndex`.
- Propagación: actualice el analizador de estado de G-code para extraer y establecer el valor.
- Suscripción: las pantallas pueden suscribirse a las actualizaciones mediante `add_callback()`[main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150).

Para más detalles, consulte [Añadir valores en tiempo real](guide_adding_realtime_values.md).

Fuentes: [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150), [main/display/cnc/fluidnc/screens/files_screen.cpp#170-171](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L170-L171)

---

## Ampliar la compatibilidad con G-code

El tratamiento de G-code está centralizado en el `ESP3DGcodeHandlerService`.

- Comandos: amplíe `sendGcode()` para admitir nuevos comandos personalizados.
- Análisis: modifique la lógica de análisis para gestionar nuevos campos en el informe de estado del controlador (por ejemplo, `MPos`, `WCO` o campos de firmware personalizados).

Para más detalles, consulte [Ampliar la compatibilidad con G-code](guide_extending_gcode.md).

Fuentes: [main/display/cnc/fluidnc/screens/files_screen.cpp#159-160](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L159-L160)

---

## Trabajar con las traducciones

El sistema de traducciones utiliza X-macros para compilar las traducciones directamente en el firmware y evitar dependencias de archivos externos en las cadenas principales de la interfaz.

- Etiquetas: añada nuevas entradas `ESP3D_TR_DEF` en `esp3d_translations_defs.inc`[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47).
- Respaldo en inglés: actualice la tabla en inglés de `esp3d_translations_init.cpp`[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37).
- Uso: obtenga las cadenas mediante `esp3dTranslationService.translate(ESP3DLabel::my_label)`.

Para más detalles, consulte [Trabajar con traducciones](guide_translations.md).

Fuentes: [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37), [main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47), [tools/language_packs/template.lng#11-122](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L122)

---

## Creación de componentes de UI personalizados

Los componentes reutilizables deben heredar los patrones estándar de ciclo de vida para garantizar la estabilidad.

- Ciclo de vida: implemente `prepareForDestruction()` para liberar los objetos y los temporizadores de LVGL [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145).
- Registro: utilice `ComponentType` para identificar el componente [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76).

Para más detalles, consulte [Creación de componentes de UI personalizados](guide_custom_ui_components.md).

Fuentes: [main/display/cnc/fluidnc/screens/files_screen.cpp#139-145](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L145), [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#64-76](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L64-L76)

---

## Depuración y pruebas

El firmware incluye varias herramientas para el desarrollo:

- Registro de mensajes: utilice `esp3d_log()` para los mensajes exclusivos de depuración [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187).
- Banderas de funciones: active y desactive funciones en `CMakeLists.txt` para aislar componentes [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79).
- Comprobaciones de seguridad: el script `cmake/sanity_check.cmake` evita combinaciones de hardware/software no válidas en tiempo de compilación [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77).

Para más detalles, consulte [Depuración y pruebas](guide_debugging.md).

Fuentes: [main/display/cnc/fluidnc/screens/files_screen.cpp#187](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L187-L187), [CMakeLists.txt#62-79](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L79), [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)

## Documentos de diseño (repositorio)

- [lua_interpreter](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/lua_interpreter.md)
- [lua_scripting](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/lua_scripting.md)
