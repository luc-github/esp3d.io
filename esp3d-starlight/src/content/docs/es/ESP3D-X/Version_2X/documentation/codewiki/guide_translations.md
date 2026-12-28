---
title: "Trabajar con traducciones"
---

# Trabajar con traducciones
Archivos fuente relevantes

- [docs/architecture/gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md?plain=1)
- [docs/roadmap/grbl_no_sd_preparation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/grbl_no_sd_preparation.md?plain=1)
- [docs/ux_flows/grblhal/change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md?plain=1)
- [docs/ux_flows/grblhal/files_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md?plain=1)
- [docs/ux_flows/grblhal/settings_list_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md?plain=1)
- [main/core/commands/esp460.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp)
- [main/core/esp3d_hal.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/core/esp3d_hal.cpp)
- [main/core/includes/esp3d_hal.h](https://github.com/luc-github/ESP3D-X/blob/main/main/core/includes/esp3d_hal.h)
- [main/display/cnc/fluidnc/screens/change_tool_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/change_tool_screen.h)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/modules/translations/esp3d_translation_service.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp)
- [main/modules/translations/esp3d_translation_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

## Propósito y alcance

Esta página explica el sistema de internacionalización (i18n) que se utiliza en todo el firmware del PiBot CNC Pendant. Detalla cómo añadir nuevas cadenas traducibles mediante el patrón de X-macro, la estructura de los archivos de idioma, la arquitectura de `ESP3DTranslationService` y el proceso de cambio de idioma en tiempo de ejecución.

El sistema está diseñado para lograr una alta eficiencia de memoria: utiliza blobs `LNG1` mapeados en memoria para las traducciones activas y una tabla de respaldo en inglés residente en flash, lo que garantiza un uso nulo de DRAM para el almacenamiento de cadenas.

---

## Arquitectura del sistema de traducciones

El sistema de traducciones utiliza un patrón de X-macro con triple expansión. Una única definición de una cadena de traducción se emplea para generar la enumeración `ESP3DLabel`, un mapa de búsqueda de los IDs basados en archivo y los valores de las cadenas en inglés predeterminadas almacenadas en `.rodata` de flash.

### Flujo de datos de traducción

Sources:[main/display/esp3d_translations_list.h#36-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L36-L47)[main/display/esp3d_translations_init.cpp#26-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L26-L37)[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

---

## Detalles de implementación

### El patrón X-Macro

El sistema se basa en la macro `ESP3D_TR_DEF(label, id, text)`. Se expande en distintos contextos:

1. Generación del enum: en `esp3d_translations_list.h` crea la clase enum `ESP3DLabel` que se utiliza en el código C++. [main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
2. Tabla de respaldo en inglés: en `esp3d_translations_init.cpp` rellena `kEnglishTexts[]`, una matriz `const char* const` almacenada en flash. [main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)
3. Mapeo de IDs: en `esp3d_translations_id_map.h` crea una correspondencia entre el enum y el `file_id` estable (representado como `l_X`) que se utiliza en los paquetes de idioma. [main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)

### Rangos de ID fijos

Para evitar conflictos entre los elementos principales de la interfaz y las funciones específicas del firmware CNC, los IDs se particionan:

- 0-499: Etiquetas principales de la interfaz (Settings, Files, Info). [tools/language_packs/template.lng#7](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L7-L7)
- 500-999: Etiquetas del sistema CNC (Jogging, Probing, Tool Change). [tools/language_packs/template.lng#8](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L8-L8)
- 1000+: Etiquetas específicas del destino (funciones propias de FluidNC/grblHAL). [tools/language_packs/template.lng#9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L9-L9)

Sources:[main/display/esp3d_translations_init.cpp#31-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L31-L37)[tools/language_packs/template.lng#6-9](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L6-L9)

---

## Trabajar con archivos de idioma

Los archivos de idioma existen en dos formas: archivos de texto `.lng` sin procesar para el desarrollo y blobs binarios `LNG1` almacenados en la partición `ui_resources` para producción.

### Formato de archivo (.lng)

Los archivos fuente utilizan un formato estilo INI con las secciones `[translations]` e `[info]`. [tools/language_packs/template.lng#11-196](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L196)

```
[translations]
l_0=English
l_1=Settings
l_500=Change Tool
 
[info]
code=en
name=English (default)
```

- l_X: La clave representa el ID fijo definido en los archivos `.inc`. Los IDs son permanentes y nunca deben cambiarse una vez asignados. [tools/language_packs/template.lng#3](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L3)
- l_0: Por convención, el ID 0 es el nombre del propio idioma. [tools/language_packs/template.lng#14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L14-L14)

Sources:[tools/language_packs/template.lng#3-14](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L3-L14)[tools/language_packs/ui_fr-fr.lng#1-77](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng#L1-L77)

### Estructura del blob binario (LNG1)

Para el rendimiento en tiempo de ejecución, las traducciones se compilan en blobs binarios mediante `lang_packs.py`. La estructura consta de:

1. Cabecera: `LangBlobHeader` de 40 bytes que incluye la magia `'LNG1'`, el código de idioma y el número de entradas. [main/modules/translations/esp3d_translation_service.cpp#51-57](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L51-L57)
2. Índice: Matriz ordenada de `LangBlobEntry` que contiene el `file_id` y el desplazamiento de la cadena. [main/modules/translations/esp3d_translation_service.cpp#58-61](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L58-L61)
3. Pool: Cadenas UTF-8 terminadas con NUL. [main/modules/translations/esp3d_translation_service.cpp#48](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L48-L48)

Sources:[main/modules/translations/esp3d_translation_service.cpp#45-65](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L45-L65)

---

## Usar las traducciones en el código

### Acceso a las cadenas

La interfaz principal es `esp3dTranslationService.translate(ESP3DLabel label, ...)`. Admite formateo estilo `printf` y devuelve un puntero directamente a la flash mapeada en memoria o a `.rodata` cuando no se necesita formateo (zero-copy). [main/modules/translations/esp3d_translation_service.h#64-67](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L67)

```
// Example: Setting a label text with translation
lv_label_set_text(status_label, esp3dTranslationService.translate(ESP3DLabel::loading));
```

En las aplicaciones que requieren las cadenas sin procesar (p. ej., el comando `[ESP460]DUMP`), se utiliza `getRawTranslation()` para conservar los especificadores de formato. [main/modules/translations/esp3d_translation_service.h#71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L71-L71)[main/core/commands/esp460.cpp#61](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L61-L61)

### Gestión de idiomas

El singleton `ESP3DTranslationService` gestiona el ciclo de vida de los datos de traducción:

1. Exploración: `getLanguagesList()` explora las ranuras de partición (identificadas por `ESP3D_LANG_SLOT_IDS_INIT`) para encontrar los blobs `LNG1` disponibles. [main/modules/translations/esp3d_translation_service.h#81](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L81-L81)[main/modules/translations/esp3d_translation_service.cpp#67-68](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L67-L68)
2. Carga: `begin()` lee el ajuste de idioma (`ESP3DSettingIndex::esp3d_ui_language`) y mapea el blob de la partición de flash correspondiente. [main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)
3. Búsqueda: `lookup(label)` comprueba primero el blob binario activo mediante una búsqueda binaria; si falta la etiqueta o no hay ningún blob cargado, recurre a `esp3d_translations_english(label)`. [main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)

Sources:[main/modules/translations/esp3d_translation_service.cpp#180-205](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L180-L205)[main/modules/translations/esp3d_translation_service.h#64-71](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.h#L64-L71)

---

## Añadir nuevas cadenas traducibles

Para añadir una nueva cadena al firmware:

1. Identificar la categoría: elegir Core (0-499), System (500-999) o Target (1000+).
2. Editar el archivo .inc: añadir un nuevo `ESP3D_TR_DEF` al final de la sección correspondiente.

- Ejemplo: `ESP3D_TR_DEF(my_new_status, 550, "Status Active")`
3. Uso en la interfaz: hacer referencia al nuevo miembro del enum: `ESP3DLabel::my_new_status`.
4. Actualizar las traducciones: añadir `l_550=Status Actif` a los archivos `.lng`.

### Flujo de implementación para una nueva cadena

```mermaid
sequenceDiagram
    participant Dev as Desarrollador
    participant INC as Archivo de definición .inc
    participant SVC as ESP3DTranslationService
    participant UI as Componente de la interfaz
    Dev->>INC: Añadir ESP3D_TR_DEF(my_label | 200 | "Hello")
    Note over INC: La expansión genera ESP3DLabel::my_label
    UI->>SVC: translate(ESP3DLabel::my_label)
    SVC->>SVC: fileIdForLabel(my_label) -> 200
    SVC->>SVC: Búsqueda binaria del ID 200 en el blob LNG1
    SVC-->>UI: Devolver "Bonjour" (p. ej., paquete francés)
    SVC-->>UI: Devolver "Hello" (respaldo en inglés desde .rodata)
```

Sources:[main/modules/translations/esp3d_translation_service.cpp#132-139](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L132-L139)[main/modules/translations/esp3d_translation_service.cpp#278-305](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L278-L305)[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)

---

## Pruebas y depuración

- Validación: El servicio valida los blobs durante la inicialización y comprueba la cabecera mágica "LNG1", la ordenación de las entradas y la terminación de las cadenas. [main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)
- Etiquetas ausentes: Si un índice de etiqueta supera las tablas internas, el mecanismo de reserva devuelve `???`. [main/display/esp3d_translations_init.cpp#47-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L47-L49)
- Volcado: El comando `ESP460` permite volcar la tabla de traducción actual para su verificación. [main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)
- Selección de idioma: `languages_screen` (implementado mediante `ListMenuScreen`) permite cambiar de idioma en tiempo de ejecución explorando el sistema de archivos/las particiones en busca de los packs disponibles. [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)

Sources:[main/modules/translations/esp3d_translation_service.cpp#83-120](https://github.com/luc-github/ESP3D-X/blob/main/main/modules/translations/esp3d_translation_service.cpp#L83-L120)[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)[main/core/commands/esp460.cpp#51-77](https://github.com/luc-github/ESP3D-X/blob/main/main/core/commands/esp460.cpp#L51-L77)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#134-136](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L134-L136)
