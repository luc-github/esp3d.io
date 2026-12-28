---
title: "Módulo de archivo de configuración"
---

# Módulo de archivo de configuración

## Descripción general

El módulo **Config File** (`ESP3DConfigFile`) es un analizador ligero de archivos de configuración estilo INI para leer y, opcionalmente, revocar archivos de configuración almacenados en cualquier sistema de archivos expuesto por [`ESP3DGlobalFileSystem`](filesystem.md). Funciona íntegramente con búferes de pila de tamaño fijo, lo que lo hace seguro dentro de las limitaciones de memoria de este firmware de mando CNC basado en ESP32.

El módulo sirve a dos casos de uso distintos:

| Caso de uso | Constructor | Llamada a `processFile()` |
|---|---|---|
| **Análisis completo con callback** | Proporcionar un `processingFunction_t` | `processFile()` — visita cada triple `(section, key, value)` |
| **Búsqueda de una sola clave** | Sin callback (`fn = nullptr`) | `processFile(section, key, buf, size)` — se detiene en la primera coincidencia |

Tras el procesamiento, `revokeFile()` puede sustituir de forma atómica el archivo original por una copia saneada que oculta las claves protegidas designadas y después elimina el original. Esto evita que las credenciales se vuelvan a aplicar en los arranques posteriores.

---

## Archivos

| Archivo | Función |
|---|---|
| `main/modules/config_file/esp3d_config_file.h` | Declaración de la clase, typedef `processingFunction_t` |
| `main/modules/config_file/esp3d_config_file.cpp` | Implementación |

---

## Dependencias

| Dependencia | Propósito |
|---|---|
| [`ESP3DGlobalFileSystem`](filesystem.md) (`globalFs`) | Apertura / cierre / lectura / escritura / renombrado / eliminación / existencia de archivos |
| `esp3d_log` | Registro con nivel de error en fallos de análisis y de E/S |

---

## Formato INI

```ini
; This is a comment
# This is also a comment

[section_name]
KEY=value
Another Key = spaced value
```

**Reglas aplicadas por el analizador:**

- Las líneas que empiezan por `;` o `#` (tras recortar) se omiten silenciosamente.
- Una cabecera de sección es una línea cuyo primer carácter que no es un espacio es `[` y cuyo último carácter que no es un espacio es `]`.
- Un par clave/valor requiere que `=` aparezca en alguna posición entre 1 y `len-2` (es decir, tanto la clave como el valor deben ser no vacíos — no se acepta un `KEY=` a secas).
- Los espacios iniciales y finales se eliminan de las secciones, las claves y los valores.
- Las líneas que exceden `LINE_MAX_SIZE` (255) se truncan de forma forzada; los campos de sección/clave/valor se limitan individualmente (ver [Límites](#límites)).
- Un par clave/valor solo es válido si antes se ha visto al menos una cabecera de sección; las líneas `KEY=value` huérfanas anteriores a la primera `[section]` se ignoran.

---

## API

### Tipo: `processingFunction_t`

```cpp
typedef std::function<bool(const char*, const char*, const char*)> processingFunction_t;
```

Firma del callback: `(section, key, value) → bool`. Devuelva `false` para señalar un error de procesamiento; el analizador lo registra, pero continúa hasta el final del archivo. El valor de retorno final de `processFile()` refleja cualquier retorno `false` del callback.

---

### Constructor

```cpp
ESP3DConfigFile(const char* path,
                processingFunction_t fn = nullptr,
                const char* scrambledpath = nullptr,
                const char** protectedkeys = nullptr);
```

| Parámetro | Descripción |
|---|---|
| `path` | Ruta del sistema de archivos del archivo INI a leer. |
| `fn` | Callback invocado por cada par clave/valor. Pase `nullptr` para el modo de búsqueda de una sola clave. |
| `scrambledpath` | Ruta de destino utilizada por `revokeFile()`. Solo es necesaria si se requiere la revocación. |
| `protectedkeys` | Matriz de nombres de claves terminada en `nullptr` cuyos valores se sustituyen por `********` en el archivo revocado. Se ignora si `scrambledpath` es `nullptr`. |

---

### `processFile()`

```cpp
bool processFile(const char* section_request = nullptr,
                 const char* key_request    = nullptr,
                 char*       value_found    = nullptr,
                 size_t      max_size       = 0);
```

Abre el archivo, lo analiza línea por línea y actúa del siguiente modo:

- **Modo callback** (`_pfunction` definido): invoca el callback por cada triple `(section, key, value)` válido. Devuelve `false` si el archivo no se puede abrir o si alguna invocación del callback devolvió `false`.
- **Modo de búsqueda** (sin callback): recorre hasta que coinciden tanto `section_request` como `key_request`, copia el valor en `value_found` (terminado en NUL, limitado a `max_size`) y a continuación se detiene anticipadamente. Devuelve `false` solo si el archivo no se puede abrir.

En el modo de búsqueda, un resultado de «no encontrado» devuelve `true` con `value_found` sin modificar — quien llama debe inicializarlo con un valor predeterminado antes de invocar la función.

---

### `revokeFile()`

```cpp
bool revokeFile();
```

Requiere que se haya proporcionado `scrambledpath` en la construcción. Pasos:

1. Si `scrambledpath` ya existe, se renombra a `scrambledpath1`, `scrambledpath2`, … hasta encontrar un nombre libre.
2. Se abre `scrambledpath` para escritura y `path` para lectura.
3. Se copia cada línea no vacía. Si la clave de la línea coincide con alguna entrada de `protectedkeys` (sin distinguir mayúsculas), se escribe `KEY=********` en lugar del valor original.
4. Se cierran ambos archivos y después **se elimina el `path` original**.

Devuelve `false` y deja `path` intacto si algún paso falla.

**La coincidencia de claves protegidas** la realiza `isScrambleKey()`: la cadena de clave candidata debe coincidir con el principio de la línea sin procesar (sin distinguir mayúsculas), seguida de espacios opcionales y después `=`. Esto significa que `AP_Password = secret` coincide correctamente con la entrada de clave protegida `"AP_Password"`.

---

### Utilidades de inspección de líneas

Son `public`, pero están pensadas como utilidades internas que emplean `processFile()` y `revokeFile()`. Operan en el propio búfer proporcionado.

| Método | Firma | Descripción |
|---|---|---|
| `trimSpaces` | `char* trimSpaces(char* line, uint8_t maxsize=0)` | Elimina los espacios iniciales/finales; si `maxsize > 0`, trunca a esa longitud. Devuelve un puntero dentro de `line` (no una copia). |
| `isComment` | `bool isComment(char* line)` | Devuelve `true` si el primer carácter es `;` o `#`. |
| `isSection` | `bool isSection(char* line)` | Devuelve `true` si la línea empieza por `[` y termina por `]`. |
| `isValue` | `bool isValue(char* line)` | Devuelve `true` si `=` aparece en una posición distinta de la primera o la última (se requiere longitud ≥ 3). |
| `getSectionName` | `char* getSectionName(char* line)` | Elimina `[` y `]` de `line` en el propio búfer; devuelve un puntero interior recortado. |
| `getKeyName` | `char* getKeyName(char* line)` | Sustituye el primer `=` por `\0`; devuelve la clave recortada. Modifica `line`. |
| `getValue` | `char* getValue(char* line)` | Devuelve la subcadena recortada situada después del `\0` insertado por `getKeyName()`. Debe invocarse sobre el mismo búfer, después de `getKeyName()`. |

> **Advertencia:** `getSectionName`, `getKeyName` y `getValue` modifican el búfer que reciben como argumento. Solo deben invocarse sobre la copia de trabajo dentro de `processFile()` / `revokeFile()`.

---

## Límites

| Constante | Valor | Se aplica a |
|---|---|---|
| `LINE_MAX_SIZE` | 255 | Longitud de la línea sin procesar (bytes, excluyendo `\0`) |
| `SECTION_MAX_SIZE` | 30 | Nombre de la sección tras recortar |
| `KEY_MAX_SIZE` | 30 | Nombre de la clave tras recortar |
| `VALUE_MAX_SIZE` | 128 | Cadena de valor tras recortar |

Todos los búferes internos se asignan en la pila. No se produce ninguna asignación dinámica durante el análisis.

---

## Llamadores conocidos

### Servicio de actualización (`ESP3DUpdateService`)

```cpp
// main/modules/update/esp3d_update_service.cpp
ESP3DConfigFile updateConfiguration(
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE,          // e.g. /sd/esp3dcnf.ini
    ESP3DUpdateService::processingFileFunction,
    ESP3D_SD_FS_HEADER ESP3D_CONFIG_FILE_OK,       // e.g. /sd/esp3dcnf.ok
    ESP3DProtectedKeys);                            // nullptr-terminated

updateConfiguration.processFile();   // applies all settings to NVS
updateConfiguration.revokeFile();    // deletes .ini, writes .ok with secrets masked
```

`ESP3DProtectedKeys` se define en `esp3d_update_service.cpp`:

```cpp
const char* ESP3DProtectedKeys[] = {
    "NOTIF_TOKEN1", "NOTIF_TOKEN2",
    "AP_Password",
    /* ... */
    nullptr
};
```

Consulte [Servicio de actualización](update_service.md) para ver la lista completa y los ajustes a los que se aplica.

---

### Servicio de traducción (`ESP3DTranslationService`)

```cpp
// main/modules/translations/esp3d_translation_service.cpp
ESP3DConfigFile pack(fullPath.c_str(), lngPackIniCallback);
pack.processFile();   // callback mode — no revocation
```

Los archivos `.lng` de los paquetes de idiomas usan el mismo formato INI. Consulte [Traducciones](translations.md).

---

### Analizador de temas de la UI (`UIManager`)

```cpp
// main/display/esp3d_ui.cpp
ESP3DConfigFile themeFile(ESP3D_SD_FS_HEADER "/esp3dtheme.ini", s_parseThemeIniEntry);
themeFile.processFile();   // callback mode — no revocation
```

Archivos de personalización de temas cargados desde SD en el arranque. Consulte [Núcleo de la UI](ui_core.md).

---

### Gestor de macros

```cpp
// main/display/cnc/screens/macro_manager.cpp
ESP3DConfigFile configFile(MACRO_FILE_PATH, processMacroEntry);
configFile.processFile();   // callback mode — no revocation
```

Listas de macros almacenadas en el sistema de archivos flash interno.

---

## Patrones de uso

### Análisis completo con callback

```cpp
bool myCallback(const char* section, const char* key, const char* value) {
    // process each entry
    return true;  // return false to signal an error (parsing continues)
}

ESP3DConfigFile cfg("/sdcard/settings.ini", myCallback);
if (!cfg.processFile()) {
    // file open failure, or at least one callback returned false
}
```

### Búsqueda de una sola clave

```cpp
char value[32] = "default";
ESP3DConfigFile cfg("/sdcard/settings.ini");  // no callback
cfg.processFile("network", "ssid", value, sizeof(value));
// value holds the matched string, or "default" if not found
```

### Procesar y después revocar

```cpp
static const char* protected_keys[] = { "password", nullptr };

ESP3DConfigFile cfg(
    "/sdcard/esp3dcnf.ini",
    myCallback,
    "/sdcard/esp3dcnf.ok",
    protected_keys);

cfg.processFile();  // apply settings
cfg.revokeFile();   // delete .ini, write .ok with password=********
```

---

## Notas de diseño

- La clase es `final` — no está pensada como clase base.
- El bloque `extern "C"` de la cabecera permite incluirla desde unidades de traducción de C aunque `ESP3DConfigFile` sea una clase de C++.
- `getValue()` depende del `\0` escrito en el búfer por `getKeyName()`. Ambas llamadas se emparejan siempre dentro de `processFile()` / `revokeFile()` sobre el mismo array local `line[]`. Invocar `getValue()` sobre un búfer sin modificar es un comportamiento indefinido.
- El callback no lleva puntero a datos de usuario. Quienes lo llaman y necesitan estado (p. ej., el analizador de temas de la UI, el servicio de traducción) lo guardan en un puntero a nivel de módulo, que se establece antes de `processFile()` y se limpia después.
