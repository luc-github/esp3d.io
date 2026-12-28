---
title: "Módulo de servicio de traducción"
---

# Módulo de servicio de traducción

El **servicio de traducción** ofrece compatibilidad multilingüe en tiempo de ejecución para el firmware del mando ESP3D-X. Sirve las cadenas traducidas desde bloques LNG1 mapeados en memoria almacenados en la partición flash `ui_resources`, con un respaldo por etiqueta a las cadenas en inglés compiladas directamente en `.rodata` del firmware. Durante el funcionamiento normal nunca se realiza ninguna copia en el heap de ninguna cadena.

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Archivos clave](#archivos-clave)
3. [Formato de blob binario LNG1](#formato-del-blob-binario-lng1)
4. [Sistema de mapa de ID](#sistema-de-mapa-de-id)
5. [Ciclo de vida del servicio](#ciclo-de-vida-del-servicio)
6. [Flujo de búsqueda de traducciones](#flujo-de-búsqueda-de-traducciones)
7. [Gestión de la lista de idiomas](#gestión-de-la-lista-de-idiomas)
8. [Actualización del paquete de idiomas en la tarjeta SD](#actualización-del-paquete-de-idiomas-desde-la-tarjeta-sd)
9. [Estructuras de datos](#estructuras-de-datos)
10. [Referencia de la API pública](#referencia-de-la-api-pública)
11. [Constantes de configuración](#constantes-de-configuración)
12. [Consideraciones de memoria](#consideraciones-de-memoria)
13. [Creación de un paquete de idiomas](#creación-de-un-paquete-de-idiomas)
14. [Módulos relacionados](#módulos-relacionados)

---

## Descripción general de la arquitectura

El sistema de traducción funciona en tres capas:

```mermaid
graph TD
    subgraph FW["Firmware (integrado en compilación)"]
        EN["esp3d_translations_english()\n.rodata - cero DRAM"]
        DEFS["esp3d_translations_defs.inc\nesp3d_system_translations_defs.inc\nesp3d_target_translations_defs.inc\n(definiciones de X-macro)"]
        IDMAP["ESP3DTranslationIdMap[]\nfile_id ↔ ESP3DLabel\n(memoria flash, no DRAM)"]
    end

    subgraph PART["Partición ui_resources (flash mapeada en memoria)"]
        SLOT1["blob lang1\n(formato LNG1)"]
        SLOT2["blob lang2\n(formato LNG1)"]
        SLOT3["blob lang3\n(formato LNG1)"]
    end

    subgraph SVC["ESP3DTranslationService"]
        BEGIN["begin()\nleer ajuste → explorar ranuras → fijar el blob"]
        LOOKUP["lookup()\nbúsqueda binaria en el blob\nrespaldo → english()"]
        TRANSLATE["translate(label, ...)\nformatear la cadena o devolver el puntero"]
        LIST["getLanguagesList()\nescanear cabeceras de ranura"]
    end

    subgraph SETTINGS["ESP3DSettings (NVS)"]
        LANG_SETTING["esp3d_ui_language\n(cadena de código de idioma)"]
    end

    subgraph SD["Tarjeta SD (opcional)"]
        LNG_FILE["archivos INI ui_*.lng"]
    end

    subgraph UPDATE["Ruta de actualización SD"]
        PARSE["lngPackIniCallback()"]
        BUILD["búfer de LngPackBuild\n(~9 KB de heap, asignación única)"]
        WRITE["esp3d_resources_write_blob()"]
    end

    subgraph UI["Pantallas de la interfaz"]
        LANG_SCR["languages_screen.cpp\n(seleccionar + aplicar)"]
        ALL_SCR["Todas las demás pantallas\n(esp3dTranslationService.translate)"]
    end

    DEFS --> EN
    DEFS --> IDMAP
    LANG_SETTING --> BEGIN
    SLOT1 & SLOT2 & SLOT3 --> BEGIN
    BEGIN --> LOOKUP
    EN --> LOOKUP
    LOOKUP --> TRANSLATE
    SLOT1 & SLOT2 & SLOT3 --> LIST
    LIST --> LANG_SCR
    TRANSLATE --> ALL_SCR
    LANG_SCR --> LANG_SETTING

    LNG_FILE --> PARSE --> BUILD --> WRITE
    WRITE --> SLOT1
```

Al iniciarse, `begin()` lee el código de idioma persistido desde NVS, recorre las tres ranuras de partición y fija el puntero del blob correspondiente. Todas las llamadas posteriores a `translate()` realizan una búsqueda binaria en ese blob; las etiquetas que no están presentes en el blob recurren a la tabla en inglés compilada. Los datos de cadenas nunca se copian a DRAM.

---

## Archivos clave

| Archivo | Propósito |
|---|---|
| `main/modules/translations/esp3d_translation_service.h` | Declaración de la clase `ESP3DTranslationService` |
| `main/modules/translations/esp3d_translation_service.cpp` | Implementación del servicio, validación del blob, ruta de actualización desde SD |
| `main/display/esp3d_translations_id_map.h` | `ESP3DTranslationIdEntry`, `ESP3DTranslationIdMap[]`, funciones auxiliares de búsqueda |
| `main/display/esp3d_lang_packs.h` | Constantes generadas de número de ranuras e ID djb2 (`ESP3D_LANG_SLOT_*`) |
| `main/display/esp3d_translations_list.h` | enum `ESP3DLabel` (un valor por cadena traducible) |

Los archivos `.inc` incluidos por `esp3d_translations_id_map.h` son tablas de macros X generadas por el sistema de compilación:

| Archivo `.inc` | Alcance |
|---|---|
| `esp3d_translations_defs.inc` | Etiquetas comunes de la interfaz de usuario |
| `esp3d_system_translations_defs.inc` | Etiquetas del sistema y la comunicación |
| `esp3d_target_translations_defs.inc` | Etiquetas específicas del destino CNC |

---

## Formato del blob binario LNG1

Cada ranura de idioma en la partición `ui_resources` almacena exactamente un blob LNG1. El formato es little-endian y debe coincidir con `tools/build_scripts/lang_packs.py`.

### Distribución de bytes

```
┌─────────────────────────────────────────────┐  offset 0
│  LangBlobHeader  (40 bytes, packed)          │
│    magic[4]   = "LNG1"                       │
│    code[8]    = language code, NUL-padded    │
│    name[24]   = display name UTF-8, NUL-pad  │
│    count      = uint16_t  number of entries  │
│    reserved   = uint16_t  (must be 0)        │
├─────────────────────────────────────────────┤  offset 40
│  LangBlobEntry × count  (4 bytes each)       │
│    file_id   = uint16_t  (sorted ascending)  │
│    offset    = uint16_t  → string in blob    │
│  …                                           │
├─────────────────────────────────────────────┤  offset 40 + count×4
│  String pool                                 │
│  NUL-terminated UTF-8 strings               │
│  Last byte of blob MUST be NUL              │
└─────────────────────────────────────────────┘  offset blobSize-1
```

### Definiciones de estructuras

```cpp
#pragma pack(push, 1)
struct LangBlobHeader {
    char magic[4];      // 'LNG1'
    char code[8];       // language code, NUL-padded (e.g. "fr")
    char name[24];      // display name, NUL-padded UTF-8
    uint16_t count;     // number of entries
    uint16_t reserved;
};
struct LangBlobEntry {
    uint16_t file_id;   // l_X numeric id
    uint16_t offset;    // byte offset from blob start to NUL-terminated string
};
#pragma pack(pop)

static_assert(sizeof(LangBlobHeader) == 40, "LNG1 header must be 40 bytes");
static_assert(sizeof(LangBlobEntry)  ==  4, "LNG1 entry must be 4 bytes");
```

### Reglas de validación (aplicadas por `validateLangBlob()`)

| Regla | Detalle |
|---|---|
| Tamaño mínimo | ≥ `sizeof(LangBlobHeader)` (40 bytes) |
| Magic | `hdr->magic == "LNG1"` |
| No vacío | `hdr->count > 0` |
| Las entradas caben | `40 + count × 4 ≤ blobSize` |
| Terminado en NUL | `blob[blobSize - 1] == 0` |
| Ordenado | `entries[i].file_id > entries[i-1].file_id` (ascendente estricto) |
| Desplazamientos válidos | Cada `entry.offset` ≥ entriesEnd y < blobSize |

---

## Sistema de mapa de ID

Cada cadena traducible tiene dos identificadores que deben permanecer sincronizados:

| Identificador | Tipo | Se usa en |
|---|---|---|
| `ESP3DLabel` | valor de enum de C++ | código fuente — se pasa a `translate()` |
| `file_id` (l_X) | `uint16_t` | archivos `.lng` en la SD, entradas del blob LNG1 |

El mapeo se mantiene en `ESP3DTranslationIdMap[]`, una tabla generada en tiempo de compilación a partir de X-macros:

```cpp
// X-macro definition format (in .inc files)
// ESP3D_TR_DEF(label_name, file_id, english_text)
ESP3D_TR_DEF(language, 0, "Language")
ESP3D_TR_DEF(yes,      1, "Yes")
...

// Expanded into:
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[] = {
    {0, ESP3DLabel::language},
    {1, ESP3DLabel::yes},
    ...
};
```

El servicio utiliza una ruta rápida O(1): `fileIdForLabel()` comprueba si `ESP3DTranslationIdMap[idx].label == label` (cierto cuando la tabla se genera en orden de enum) y recurre a un barrido lineal solo si esa suposición no se cumple.

```cpp
static uint16_t fileIdForLabel(ESP3DLabel label) {
    uint16_t idx = static_cast<uint16_t>(label);
    if (idx < ESP3DTranslationIdMapSize &&
        ESP3DTranslationIdMap[idx].label == label) {
        return ESP3DTranslationIdMap[idx].file_id;   // O(1)
    }
    return getFileIdFromLabel(label);                // O(n) fallback
}
```

---

## Ciclo de vida del servicio

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / ESP3DX::begin()
    participant SVC  as ESP3DTranslationService
    participant NVS  as ESP3DSettings (NVS)
    participant RES  as esp3d_resources (memoria flash mapeada)

    MAIN->>SVC: begin()
    SVC->>NVS: readString(esp3d_ui_language)
    NVS-->>SVC: "fr" (o "default" / "")

    alt code == "default" o vacío
        SVC-->>MAIN: _started=true, _blob=nullptr (inglés)
    else idioma solicitado
        loop ranura 0..2
            SVC->>RES: esp3d_resources_get_blob(kLangSlotIds[i], &size)
            RES-->>SVC: puntero al blob + tamaño
            SVC->>SVC: validateLangBlob()
            SVC->>SVC: comparar el código (strcasecmp)
            alt coincidencia encontrada
                SVC->>SVC: _blob = blob, _blobSize, _blobCount
            end
        end
        SVC-->>MAIN: _started=true
    end

    MAIN->>SVC: translate(label, ...)
    SVC-->>MAIN: const char* (reside en flash, sin copia)

    MAIN->>SVC: end()
    SVC->>SVC: _blob=nullptr, _blobSize=0
```

### Pasos de `begin()`

1. Borrar todo el estado (`_blob = nullptr`, `_blobSize = 0`, `_blobCount = 0`).
2. Leer `ESP3DSettingIndex::esp3d_ui_language` de NVS.
3. Si el código almacenado está vacío o es `"default"`: marcar como iniciado y salir — se usa el inglés.
4. Iterar las tres particiones (`lang1`, `lang2`, `lang3`):
   - Obtener el puntero del blob mediante `esp3d_resources_get_blob()`.
   - Validarlo con `validateLangBlob()`.
   - Comparar el campo `code` del blob (sin distinguir mayúsculas) con el código solicitado.
   - Si hay coincidencia: almacenar `_blob`, `_blobSize`, `_blobCount` y salir.
5. Si ninguna partición coincide: registrar un error y recurrir al inglés (`_blob` sigue siendo `nullptr`).
6. Establecer `_started = true`.

### Pasos de `end()`

Borra `_blob`, `_blobSize`, `_blobCount`. No toca NVS; la preferencia de idioma se conserva entre reinicios.

---

## Flujo de búsqueda de traducciones

```mermaid
flowchart TD
    A["translate(label, ...)"] --> B{_started?}
    B -- No --> Z["return '???'"]
    B -- Sí --> C{¿Etiqueta válida?}
    C -- No --> Z
    C -- Sí --> D["fileIdForLabel(label)\n→ file_id"]
    D --> E{_blob != nullptr?}

    E -- Sí --> F["Búsqueda binaria en LangBlobEntry[]\npor file_id"]
    F --> G{¿Encontrado?}
    G -- Sí --> CHK{"¿Las mismas conversiones printf\nque en inglés? (a14)"}
    CHK -- Sí --> H["Devolver blob + entry.offset\n(puntero a memoria flash mapeada)"]
    CHK -- No --> I
    G -- No --> I["esp3d_translations_english(label)\n(puntero .rodata del firmware)"]
    E -- No --> I

    H --> J{¿Contiene '%'?}
    I --> J
    J -- No --> K["Devolver el puntero directamente\n(cero copias)"]
    J -- Sí --> L["vsnprintf en localBuffer[64]\no malloc si es más grande"]
    L --> M["Almacenar en un std::string estático\n(bajo el mutex de formato)\nDevolver c_str()"]
```

La búsqueda binaria se ejecuta sobre el array ordenado `LangBlobEntry` en O(log n). Las etiquetas presentes en el blob devuelven un puntero directo a la memoria flash mapeada. Las etiquetas ausentes del blob (por ejemplo, añadidas al firmware después de compilar el paquete) recaen de forma transparente en el inglés.

**Reglas de seguridad a14:**

- **Comprobación de formato.** Una cadena del paquete solo se utiliza si tiene exactamente las mismas conversiones `printf`, en el mismo orden, que la referencia en inglés (`%%` se omite; un `%` suelto al final cuenta como conversión). De lo contrario, `translate()` leería varargs ausentes o incorrectos y podría fallar: en su lugar se utiliza la cadena en inglés, con un registro de error que indica el id de la cadena. Las cadenas sin `%` en cualquiera de los dos lados siguen una ruta rápida sin comprobación. Así, un paquete de idioma nunca puede alterar un formato; los mensajes que necesitan números usan un formato fijo alrededor de una etiqueta sin especificadores.
- **Mutex de formato.** `translate()` y `getEntry()` se llaman desde la tarea de LVGL y desde la tarea del host de gcode; los búferes estáticos compartidos de formato (`std::string`, `char[]`) se escriben ahora bajo un mutex, ya que las escrituras concurrentes sin sincronización constituían una condición de carrera de datos (riesgo de corrupción del montículo). El puntero devuelto sigue siendo un búfer compartido: los llamantes que lo conservan (títulos, etiquetas de unidades) lo copian primero.
- **Memoria agotada.** Al almacenar una traducción formateada, o al enumerar los paquetes de idioma (`getLanguagesList()`), se captura `std::bad_alloc`: se registra un error con el montículo libre y el bloque más grande, y se devuelve lo recogido hasta el momento, en lugar de reiniciar la placa.

---

## Gestión de la lista de idiomas

`getLanguagesList()` escanea las tres ranuras de partición para construir las listas devueltas por `getLanguagesLabels()` y `getLanguagesValues()`. La entrada "English (default)" se inserta siempre en primer lugar con el valor `"default"`.

```
_values = ["default", "fr", "de"]
_labels = ["English (default)", "Français", "Deutsch"]
```

Estos vectores los consume `languages_screen.cpp` para poblar la interfaz de selección de idioma. Después de que el usuario confirme una opción, la pantalla escribe el código seleccionado en NVS (`esp3d_ui_language`) y provoca un reinicio. `begin()` en el siguiente arranque deja fijado el nuevo blob.

---

## Actualización del paquete de idiomas desde la tarjeta SD

Cuando el servicio de actualización encuentra archivos `.lng` en la tarjeta SD, llama a `esp3d_lang_packs_update_from_sd()` (compilado solo cuando `ESP3D_SD_CARD_FEATURE` está habilitado). Esto convierte los paquetes en formato INI en blobs LNG1 y los escribe en la ranura de partición correspondiente.

### Formato de archivo .lng

```ini
[info]
code        = fr
name        = Français
target_slot = 1          ; 1, 2, or 3 — must not be 0

[translations]
l_0  = Langue
l_1  = Oui
l_2  = Non
...
```

- Los nombres de sección y de clave no distinguen entre mayúsculas y minúsculas.
- Los valores de cadena admiten secuencias de escape: `\n`, `\t`, `\r`, `\\`.
- Los IDs `l_X` desconocidos (no presentes en esta compilación del firmware) se omiten silenciosamente.
- Los IDs duplicados conservan la primera aparición.
- El código `"default"` está reservado y se rechaza.

### Secuencia de actualización

```mermaid
flowchart TD
    A["esp3d_lang_packs_update_from_sd()"] --> B["Escanear la raíz de SD en busca de /ui_*.lng"]
    B --> C{¿Archivos encontrados?}
    C -- No --> Z["Devolver 0"]
    C -- Sí --> D["malloc LngPackBuild\n(~9 KB heap, single block)"]
    D --> E{¿Asignación correcta?}
    E -- No --> Z
    E -- Sí --> F["Para cada archivo ui_*.lng"]

    F --> G["lngBuildAndWritePack(path)"]
    G --> G1["Parse INI via ESP3DConfigFile\n+ lngPackIniCallback()"]
    G1 --> G2["Validar: ranura, código, nombre, cantidad"]
    G2 --> G3["Sort entries by file_id\n(insertion sort)"]
    G3 --> G4["Compact pool:\nmove strings after real entries"]
    G4 --> G5["Ensamblar LangBlobHeader + entradas en el propio sitio"]
    G5 --> G6["esp3d_resources_write_blob()\n→ partition slot"]
    G6 --> H{¿Éxito?}
    H -- Sí --> I["Renombrar /ui_x.lng → /ui_x.ok"]
    H -- No --> J["Renombrar /ui_x.lng → /ui_x.bad"]
    I & J --> K["Archivo siguiente"]
    K --> F
    F --> L["liberar LngPackBuild"]
    L --> M["Devolver el recuento escrito"]
```

### Compactación del pool

`LngPackBuild` preasigna el pool a partir de `kLngPoolStart` (región de entradas en el peor caso = `40 + ESP3DTranslationIdMapSize × 4`). Tras el análisis, se conoce el número real de entradas y el pool se desplaza a la izquierda mediante `memmove` para eliminar el hueco no utilizado. Esto evita cualquier asignación secundaria.

```
Before compaction:
[header 40B][entries×MAX][unused gap][pool strings]
                         ↑ kLngPoolStart

After compaction:
[header 40B][entries×actual][pool strings]
```

Los desplazamientos de las cadenas se ajustan con la cantidad de desplazamiento antes de escribirse en el blob final.

### Nombre de archivo tras la actualización

| Resultado | Renombrado como |
|---|---|
| Éxito | `/ui_x.ok` |
| Error | `/ui_x.bad` |

Si el nombre de destino ya existe, se desplaza a una variante numerada (`/ui_x.ok1`, `/ui_x.ok2`, …) antes de renombrar, usando el mismo patrón que el servicio de actualización principal.

---

## Estructuras de datos

### `LangBlobHeader` (interna, `esp3d_translation_service.cpp`)

| Campo | Tipo | Tamaño | Descripción |
|---|---|---|---|
| `magic` | `char[4]` | 4 B | Debe ser `"LNG1"` |
| `code` | `char[8]` | 8 B | Código de idioma, con relleno NUL (p. ej. `"fr"`) |
| `name` | `char[24]` | 24 B | Nombre para mostrar, UTF-8 con relleno NUL |
| `count` | `uint16_t` | 2 B | Número de registros `LangBlobEntry` |
| `reserved` | `uint16_t` | 2 B | Reservado, debe ser 0 |
| **Total** | | **40 B** | Verificado mediante `static_assert` |

### `LangBlobEntry` (interna, `esp3d_translation_service.cpp`)

| Campo | Tipo | Tamaño | Descripción |
|---|---|---|---|
| `file_id` | `uint16_t` | 2 B | Id numérico l_X; la matriz está ordenada de forma ascendente |
| `offset` | `uint16_t` | 2 B | Desplazamiento en bytes desde el inicio del blob hasta la cadena NUL |
| **Total** | | **4 B** | Verificado mediante `static_assert` |

### `ESP3DTranslationIdEntry` (`esp3d_translations_id_map.h`)

| Campo | Tipo | Descripción |
|---|---|---|
| `file_id` | `uint16_t` | Id numérico l_X usado en los archivos `.lng` y en los blobs LNG1 |
| `label` | `ESP3DLabel` | Valor de enumeración interno usado en el código fuente |

### `LngPackBuild` (espacio de nombres anónimo interno, solo para la actualización por SD)

| Campo | Tipo | Descripción |
|---|---|---|
| `entries[]` | `LangBlobEntry[ESP3DTranslationIdMapSize]` | Acumula las entradas analizadas |
| `blob[]` | `uint8_t[ESP3D_LANG_SLOT_SIZE]` | Búfer de trabajo (8 192 B); se convierte en el blob final |
| `poolPos` | `uint32_t` | Cursor de escritura en `blob` (empieza en `kLngPoolStart`) |
| `count` | `uint16_t` | Número de entradas válidas acumuladas |
| `slot` | `int` | Ranura de destino (1–3) según `target_slot` de `[info]` |
| `code[9]` | `char` | Código de idioma de `[info]` |
| `name[25]` | `char` | Nombre para mostrar de `[info]` |

Se asigna con una única llamada a `malloc(sizeof(LngPackBuild))` (~9 KB) para toda la pasada de actualización y se libera inmediatamente después.

---

## Referencia de la API pública

### `ESP3DTranslationService`

#### Ciclo de vida

| Método | Devuelve | Descripción |
|---|---|---|
| `begin()` | `bool` | Lee el ajuste de idioma de NVS, recorre las ranuras de partición y fija el blob activo. Devuelve `true` en caso de éxito (incluida la alternativa en inglés). |
| `handle()` | `void` | No hace nada; existe por coherencia con los demás módulos de servicio. |
| `end()` | `void` | Libera la referencia al blob (`_blob = nullptr`). El ajuste de NVS se conserva. |

#### Acceso a las traducciones

| Método | Devuelve | Descripción |
|---|---|---|
| `translate(ESP3DLabel label, ...)` | `const char*` | Traduce `label` con un formato opcional de estilo `printf`. En las cadenas sin `%` se devuelve directamente el puntero obtenido con mmap (copia cero). |
| `getRawTranslation(ESP3DLabel label)` | `const char*` | Devuelve la cadena de traducción sin aplicar formato. Los especificadores `%d`/`%s` se conservan tal cual (los usa el volcado del comando `[ESP460]`). |
| `getEntry(ESP3DLabel label)` | `const char*` | Devuelve la cadena de clave l_X de una etiqueta (p. ej. `"l_0"`). La usan los manejadores de comandos de WebUI/ESP3D. |

#### Gestión de idiomas

| Método | Devuelve | Descripción |
|---|---|---|
| `getLanguagesList()` | `uint16_t` | Recorre todas las ranuras de partición y rellena los vectores internos de etiqueta/valor. Devuelve el total, incluida la entrada inglesa integrada. |
| `getLanguagesLabels()` | `std::vector<std::string>` | Nombres para mostrar (p. ej. `"Français"`). Llame primero a `getLanguagesList()`. |
| `getLanguagesValues()` | `std::vector<std::string>` | Valores de código almacenados en NVS (p. ej. `"fr"`). Llame primero a `getLanguagesList()`. |
| `getLanguageCode()` | `const char*` | Código de idioma activo en ese momento (`"default"` cuando es inglés). |

#### Estado

| Método | Devuelve | Descripción |
|---|---|---|
| `started()` | `bool` | `true` tras una llamada a `begin()` con éxito. |

### Instancia global

```cpp
extern ESP3DTranslationService esp3dTranslationService;
```

Todas las pantallas llaman directamente a `esp3dTranslationService.translate(ESP3DLabel::some_label)`.

### Ayudante C (actualización de SD)

```cpp
// Defined in esp3d_translation_service.cpp, guarded by ESP3D_SD_CARD_FEATURE
uint8_t esp3d_lang_packs_update_from_sd();
```

Busca en la raíz de la SD los archivos `/ui_*.lng`, convierte cada uno en un blob LNG1, lo escribe en la ranura indicada por `target_slot` en la sección `[info]` del archivo y renombra el archivo a `.ok` o `.bad`. Devuelve el número de paquetes escritos correctamente.

### Respaldo en inglés C

```cpp
// Defined in esp3d_translations_init.cpp (generated from X-macros)
const char* esp3d_translations_english(ESP3DLabel label);
```

Devuelve un puntero a la sección `.rodata` del firmware para cualquier etiqueta. Se llama desde `lookup()` cuando el blob activo no tiene entrada para esa etiqueta, o cuando no hay ningún blob cargado (modo inglés).

---

## Constantes de configuración

Todas las constantes de `main/display/esp3d_lang_packs.h` se generan automáticamente con `tools/build_scripts/generate_resources.py` y no deben editarse manualmente.

| Constante | Valor | Descripción |
|---|---|---|
| `ESP3D_LANG_SLOT_COUNT` | `3` | Número de ranuras de idioma en la partición `ui_resources` |
| `ESP3D_LANG_SLOT_SIZE` | `8192` | Tamaño máximo del blob por ranura, en bytes |
| `ESP3D_LANG_SLOT_ID_LANG1` | `0x68B8` | ID de recurso djb2 para la ranura 1 |
| `ESP3D_LANG_SLOT_ID_LANG2` | `0x68B9` | ID de recurso djb2 para la ranura 2 |
| `ESP3D_LANG_SLOT_ID_LANG3` | `0x68BA` | ID de recurso djb2 para la ranura 3 |
| `ESP3D_LANG_SLOT_IDS_INIT` | `{0x68B8, 0x68B9, 0x68BA}` | Inicializador de la matriz `kLangSlotIds[]` |

El servicio asigna el índice de ranura al ID de recurso mediante:

```cpp
static const uint16_t kLangSlotIds[ESP3D_LANG_SLOT_COUNT] = ESP3D_LANG_SLOT_IDS_INIT;
```

La clave NVS del idioma activo es `ESP3DSettingIndex::esp3d_ui_language` (una cadena corta, p. ej. `"fr"` o `"default"`).

---

## Consideraciones de memoria

El servicio de traducción está diseñado para funcionar dentro de las severas restricciones de memoria heap del ESP32 (tan pocas como ~10 KB libres en modo Bluetooth).

| Aspecto | Estrategia |
|---|---|
| Almacenamiento de cadenas | Punteros directamente en la flash mapeada o en `.rodata` — sin copias en DRAM |
| Tabla del mapa de ID | Almacenada en flash (no en DRAM) como una matriz `static const` |
| Listas de idiomas | `std::vector<std::string>` construido solo durante las llamadas a `getLanguagesList()` |
| Formateo de `translate()` | Utiliza un `char localBuffer[64]` en la pila para cadenas cortas; recurre a `malloc` solo cuando el resultado formateado supera los 63 bytes (se libera inmediatamente después de copiarlo en un `static std::string`) |
| Búfer de actualización de SD | Un único `malloc(sizeof(LngPackBuild))` ≈ 9 KB; se asigna solo durante la actualización y se libera inmediatamente después |
| Validación de ranura | `validateLangBlob()` valida íntegramente dentro de la región mapeada; no se copian datos a la DRAM |

**Crítico**: `translate()` devuelve un puntero `static std::string::c_str()` cuando se necesita formateo. Este puntero queda invalidado por la siguiente llamada a `translate()` con un especificador de formato. Quien llama debe usar el resultado inmediatamente o copiarlo antes de realizar otra llamada de traducción con formato.

---

## Creación de un paquete de idiomas

1. **Obtener la lista de cadenas** — ejecute `tools/language_packs/build_template.py` para generar una plantilla `.lng` que contenga todas las claves `l_X` con sus valores predeterminados en inglés.

2. **Rellenar las traducciones** — edite la sección `[translations]`. Secuencias de escape admitidas: `\n`, `\t`, `\r`, `\\`. Conserve todos los `%d` / `%s` / `%lu`… del texto en inglés, en el mismo orden: una cadena cuyas conversiones difieran se ignora y se muestra en inglés (a14).

3. **Definir los metadatos** en la sección `[info]`:
   ```ini
   [info]
   code        = fr           ; short language code (≤7 chars, not "default")
   name        = Français     ; display name shown in the language picker (≤23 chars)
   target_slot = 1            ; 1, 2, or 3 — which slot to write
   ```

4. **Auditoría** con `tools/language_packs/audit_translations.py` para detectar claves faltantes o desconocidas.

5. **Implementación mediante tarjeta SD** — copie el archivo como `/ui_mypack.lng` en la raíz de la tarjeta SD (el nombre debe empezar por `ui_` y terminar en `.lng`). En el siguiente arranque, el servicio de actualización lo convertirá y lo renombrará a `/ui_mypack.ok`. A continuación, el código de idioma escrito en esta posición podrá seleccionarse en **Settings → Language**.

6. **Implementación mediante el sistema de compilación** — coloque el archivo `.lng` en el manifiesto de recursos para que `generate_resources.py` lo incluya en tiempo de compilación. Consulte `docs/ui_resources/development.md` para conocer el flujo completo.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [`esp3d_core`](esp3d_core.md) | `ESP3DSettings` (NVS) almacena el código de idioma activo; `ESP3DX::begin()` llama a `esp3dTranslationService.begin()` |
| [`values`](values.md) | El sistema observable `ESP3DValues` provoca la actualización de la interfaz tras un cambio de idioma |
| [`Build,_Resource_&_Development_Toolchain`](Build_and_Development_Tools.md) | `generate_resources.py` genera `esp3d_lang_packs.h`; `build_template.py` y `audit_translations.py` admiten la creación de paquetes |
| [`Storage_&_Configuration`](Storage_and_Configuration.md) (mediante el módulo `config_file`) | `ESP3DConfigFile` analiza los archivos INI `.lng` desde la SD; `esp3d_sd` proporciona la iteración de directorios para el escaneo de actualización |


## Documentos de diseño (repositorio)

- [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [language_packs](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/language_packs.md)
