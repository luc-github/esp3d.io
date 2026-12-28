---
title: "UI Studio — herramienta de personalización para desarrolladores"
---

# UI Studio — herramienta de personalización para desarrolladores

`tools/ui_studio/` es una **aplicación web Flask local** que ofrece a desarrolladores y usuarios
finales una GUI basada en navegador para personalizar los tres tipos de recursos de UI integrados
en la partición flash `ui_resources` del mando: **colores de tema**, **imágenes** y **fuentes**.

Se ejecuta íntegramente en el equipo del desarrollador: no se necesita la nube ni la conexión con
el dispositivo. Tras la edición, genera los artefactos que consume el [pipeline de recursos de
UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md):

| Artefacto de salida | Dónde se ubica |
|---|---|
| `esp3dtheme.ini` | Raíz de la tarjeta SD → se aplica al arrancar; o se guarda en el kit para una reconstrucción completa |
| `<name>.bin` | Tarjeta SD para un parche de imagen individual |
| `<name>.fnt` | Tarjeta SD para un parche de fuente individual |
| `ui_resources.bin` | Grabación vía USB (reconstrucción completa que incluye todas las personalizaciones) |

> **Documentación relacionada**
> - [Referencia de desarrollo de los recursos de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — formato binario, distribución de la partición, mecanismos de actualización
> - [Referencia de la paleta de temas](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — los 26 tokens semánticos, valores por tema, formato RGBA
> - [Guía de estilo de la UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles` de LVGL, funciones `apply*`, inventario por pantalla
> - [Personalización de los recursos de UI (documento de usuario)](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md) — guía para el usuario final sobre el kit de SD

---

## Descripción general de la arquitectura

```mermaid
graph TB
    subgraph Browser["Navegador (localhost:5000)"]
        direction TB
        TabColors["Pestaña Colores<br/>(main.js)"]
        TabImages["Pestaña Imágenes<br/>(images.js)"]
        TabFonts["Pestaña Fuentes<br/>(fonts.js)"]
        KitBar["Barra del kit<br/>(kit.js - compartido)"]
    end

    subgraph Server["Servidor Flask (app.py + kit_api.py)"]
        direction TB
        AppPy["app.py<br/>API de colores + renderizado de la página"]
        KitApi["Blueprint de kit_api.py<br/>/api/kit/*"]
    end

    subgraph Filesystem["Equipo del desarrollador"]
        RepoResources["repo/resources/<br/>(fuentes TTF para la vista previa)"]
        ThemeIniFiles["docs/ui_resources/theme-*.ini<br/>(paletas predeterminadas)"]
        StandaloneDir["tools/ui_studio/standalone/<br/>(esp3d_ui_simulator.html)"]
        KitDir["ui_resources_kit/<br/>(proporcionado por el usuario)"]
        CustomDir["kit/custom/<br/>(sustituciones preparadas)"]
        DefaultsDir["kit/defaults/<br/>(recursos originales)"]
        ManifestJSON["kit/ui_resources_manifest_*.json"]
        KitScripts["kit/*.py<br/>(scripts incluidos)"]
    end

    subgraph Outputs["Artefactos generados"]
        ThemeIni["esp3dtheme.ini"]
        PatchBin["name.bin (parche de imagen)"]
        PatchFnt["name.fnt (parche de fuente)"]
        FullBin["ui_resources.bin (reconstrucción completa)"]
    end

    TabColors -- "POST /api/colors/import<br/>POST /api/export" --> AppPy
    TabImages -- "GET|POST|DELETE /api/kit/override<br/>POST /api/kit/generate_one" --> KitApi
    TabFonts -- "POST /api/kit/convert_font<br/>POST /api/kit/generate_one" --> KitApi
    KitBar -- "GET /api/kit/resources<br/>POST /api/kit/generate_all" --> KitApi

    AppPy --> ThemeIniFiles
    AppPy --> StandaloneDir
    AppPy --> RepoResources

    KitApi --> KitDir
    KitDir --> ManifestJSON
    KitDir --> DefaultsDir
    KitDir --> KitScripts
    KitDir --> CustomDir

    AppPy -- "export" --> ThemeIni
    KitApi -- "generate_one" --> PatchBin
    KitApi -- "generate_one" --> PatchFnt
    KitApi -- "generate_all<br/>(subprocess)" --> FullBin
    KitApi -- "convert_font<br/>(subprocess)" --> PatchFnt
```

---

## Estructura del módulo

```
tools/ui_studio/
├── app.py                    ← Flask entry point + Colors tab backend
├── kit_api.py                ← Blueprint: Images & Fonts tab backend (/api/kit/*)
├── templates/
│   └── index.html            ← Jinja2 template: three-tab layout
├── static/
│   └── js/
│       ├── main.js           ← Colors tab: token editing, import/export, live preview
│       ├── kit.js            ← Shared: kit path selection, "Generate all" button
│       ├── images.js         ← Images tab: grid rendering, override upload, patch gen
│       └── fonts.js          ← Fonts tab: grid rendering, TTF conversion, patch gen
└── standalone/
    └── esp3d_ui_simulator.html ← Embedded live preview iframe (Colors tab)
```

---

## Detalles de los componentes

### `app.py` — Aplicación principal + backend de colores

La raíz de la aplicación Flask. Gestiona:

1. **Renderizado de páginas** (`GET /`) — Lee `docs/ui_resources/theme-1.ini` como paleta
   predeterminada y pasa las 26 definiciones de tokens y sus valores predeterminados a la
   plantilla Jinja2.

2. **Servicio de recursos estáticos** para la vista previa en vivo:
   - `GET /preview/<filename>` → `tools/ui_studio/standalone/` (aloja `esp3d_ui_simulator.html`)
   - `GET /resources/<filename>` → `repo/resources/` (los recursos TTF del repositorio que utiliza el simulador)

3. **API de colores**:
   - `POST /api/colors/import` — Acepta un `esp3dtheme.ini` subido, lo analiza con
     `configparser` y devuelve el diccionario de tokens y el número de tema detectado como JSON.
   - `POST /api/export` — Acepta un cuerpo JSON `{ tokens: {...}, theme: 1..4 }`, valida los 26
     tokens, normaliza cada uno al formato `0xRRGGBBAA` y devuelve un archivo `esp3dtheme.ini`
     como descarga adjunta.

4. **Filtros de Jinja2**: `csshex` (→ `#rrggbb`) y `alphapct` (→ `0-100`) para su uso en plantillas.

#### Grupos de tokens

Los 26 tokens semánticos se organizan en 8 grupos con nombre que coinciden con `esp3dtheme.ini.example`:

```mermaid
graph LR
    subgraph Tokens["26 tokens de color semánticos"]
        G1["Fondos (4)<br/>bg_main · bg_panel · bg_overlay · bg_disabled"]
        G2["Texto (3)<br/>text_primary · text_secondary · text_disabled"]
        G3["Iconos (1)<br/>icon_idle"]
        G4["Bordes (2)<br/>border_idle · border_focus"]
        G5["Fondo de acento (4)<br/>accent_select · accent_active · accent_alert · accent_action"]
        G6["Texto sobre acento (4)<br/>text_on_select · text_on_active · text_on_alert · text_on_action"]
        G7["Brillos (4)<br/>glow_select · glow_active · glow_alert · glow_action"]
        G8["Indicadores de estado (4)<br/>indicator_success · indicator_info · indicator_error · indicator_warning"]
    end
```

Consulte [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) para ver la referencia completa de tokens con los valores por tema y las convenciones de diseño.

---

### `kit_api.py` — Plano del kit de imágenes y fuentes

Registrado en `/api/kit`. Funciona sobre una **carpeta `ui_resources_kit/` proporcionada por el usuario** (el
kit independiente que se distribuye junto a cada versión del firmware; consulte
[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) para conocer el proceso de empaquetado del kit).

El contrato de la carpeta del kit:

| Ruta | Rol |
|---|---|
| `ui_resources_manifest_*.json` | Exactamente un manifest (lista de imágenes y fuentes, dimensiones, tamaños de ranuras) |
| `defaults/` | Directorio plano con las imágenes PNG predeterminadas y los archivos `.c` de lv_font_conv |
| `custom/` | Creada por la herramienta; anulación preparadas (PNG, `.c`, `.fnt`, `esp3dtheme.ini`) |
| `generate_single_resource.py` | Script incluido en el kit: recurso único → blob de parche |
| `build_ui_resources_from_manifest.py` | Script incluido en el kit: reconstrucción completa de `ui_resources.bin` |
| `ttf_to_fnt.py` | Script incluido en el kit: TTF/OTF/WOFF → blob `.fnt` |

> **Principio de diseño**: `kit_api.py` es un envoltorio ligero de orquestación. Prepara los archivos y
> lanza como subprocesos los scripts incluidos en el propio kit para toda la lógica de conversión y validación.
> Nunca duplica la lógica de formatos binarios ni de renderizado de fuentes: los scripts del kit fallan de forma
> evidente ante cualquier discrepancia, y ese fallo se muestra al usuario de forma literal.

#### Funciones auxiliares internas

| Función auxiliar | Propósito |
|---|---|
| `_resolve_kit(path_str)` | Valida la carpeta del kit, localiza el manifest único y devuelve `(kit_dir, manifest, manifest_path)` |
| `_entries(manifest, kind)` | Devuelve `manifest["images"]` o `manifest["fonts"]` |
| `_font_fit(entry, blob_size)` | Calcula la información de tamaño entre parche y ranura: booleano `patchable` + tamaños en bytes |
| `_parse_font_opts(kit_dir, source_file)` | Analiza el comentario `Opts:` de un archivo `.c` predeterminado para recuperar el `size`/`bpp`/fuentes originales |
| `_extra_bundled_fonts(defaults_dir, used)` | Detecta archivos de fuente adicionales en `defaults/` que no utiliza ya ninguna entrada de fuente (p. ej. fuentes de iconos) |
| `_font_override_paths(custom_dir, source_file)` | Devuelve `[stem.fnt, source_file]`: el `.fnt` tiene prioridad cuando existen ambos |
| `_remember_kit_path(kit_dir)` | Guarda la última ruta del kit en `.work/last_kit_path.txt` |
| `_script_error(result)` | Extrae las líneas `ERROR` de la salida del subproceso para obtener mensajes de error legibles |

---

### `static/js/kit.js` — Estado compartido del kit

Define el singleton compartido `kitState = { path, manifest }` y la lista de
suscriptores `kitListeners` que utilizan tanto `images.js` como `fonts.js`.

```mermaid
sequenceDiagram
    participant User
    participant KitBar as kit.js (initKitBar)
    participant Server as /api/kit/*
    participant ImgTab as images.js
    participant FntTab as fonts.js

    User->>KitBar: Introducir/explorar la ruta del kit → "Cargar"
    KitBar->>Server: GET /api/kit/resources?path=…
    Server-->>KitBar: { variant, fw, transport, resolution, images[], fonts[] }
    KitBar->>KitBar: Actualizar kitState.manifest
    KitBar->>ImgTab: notifyKitChange() → renderImageGrid()
    KitBar->>FntTab: notifyKitChange() → renderFontGrid()

    User->>KitBar: "Generar todo"
    KitBar->>Server: POST /api/kit/generate_all { path }
    Server->>Server: subproceso: build_ui_resources_from_manifest.py
    Server-->>KitBar: ui_resources.bin (octet-stream)
    KitBar->>User: Descarga desde el navegador
```

**Comportamiento de inicio**: Al cargar la página, `initKitBar()` llama a `GET /api/kit/last`. Si existe una ruta recordada, la carga automáticamente de forma silenciosa (los errores se registran, no se muestran como alerta: la ruta recordada puede haberse eliminado o movido desde la última sesión).

---

### `static/js/main.js` — Pestaña de colores

Gestiona el editor de colores de 26 tokens. Tres controles sincronizados por token:

```
[color picker]  ↔  [alpha % input]  ↔  [hex input (0xRRGGBBAA)]
                                              ↑ source of truth on export
```

#### Funciones de conversión de formato de color

| Función | Propósito |
|---|---|
| `iniHexToCssHex(iniHex)` | `0xRRGGBB[AA]` → `#rrggbb` para `<input type=color>` |
| `cssHexToIniHex(cssHex)` | `#rrggbb` → `0xRRGGBB` (solo la parte RGB) |
| `alphaPercentFromIniHex(iniHex)` | Extrae el byte alfa como 0–100% |
| `setHexAlphaPercent(hexInput, percent)` | Sobrescribe el byte alfa en un campo hexadecimal |
| `buildIniHex(rgb6, alpha)` | Combina RGB + byte alfa → `0xRRGGBBAA` |
| `parseIniHex(iniHex)` | Analiza a `{ rgb, alpha }`; tolera la ausencia de alfa (la trata como FF) |

#### Vista previa en vivo

Un `<iframe>` incrusta `esp3d_ui_simulator.html` desde `tools/ui_studio/standalone/`. Los cambios de token se envían al iframe mediante `postMessage`:

```javascript
previewFrame.contentWindow.postMessage({ type: "esp3d-preview-update", tokens }, "*");
```

El script del iframe escucha este mensaje y vuelve a dibujar la interfaz del mando simulado con la paleta
suministrada, sin necesidad de recargar la página.

#### Integración del kit (Guardar en el kit)

El botón "Save to kit" (`save-theme-kit-btn`) llama a `POST /api/kit/theme_ini` para preparar la
paleta actual como `custom/esp3dtheme.ini` dentro de la carpeta del kit cargado. A continuación, este
archivo es detectado automáticamente por "Generate all" y se integra en `ui_resources.bin`.

Se pueden acumular varios temas: cada `POST` combina la nueva sección `[themeN]` con el archivo
existente, de modo que los temas 1–4 pueden personalizarse cada uno en sesiones de edición separadas.

---

### `static/js/images.js` — Pestaña de imágenes

Genera una cuadrícula de tarjetas, una tarjeta por cada entrada de imagen en `kitState.manifest.images`.

Cada tarjeta muestra:
- Una miniatura cargada desde `GET /api/kit/default_file?kind=image&source_file=…`
- El nombre de la imagen, sus dimensiones y su formato
- Un campo de carga de archivos (solo `.png`)
- El estado de sustitución (`Default` / `Custom`)
- **"Generate patch (.bin)"** — invoca `POST /api/kit/generate_one` y desencadena la descarga en el
  navegador del archivo `.bin` resultante

Al subir el archivo, la miniatura de vista previa se sustituye de inmediato mediante `URL.createObjectURL()` para que el usuario vea el cambio antes de generar el parche.

---

### `static/js/fonts.js` — Pestaña de fuentes

Renderiza una cuadrícula de tarjetas, una tarjeta por cada entrada de fuente en `kitState.manifest.fonts`. Es más complejo que en el caso de las imágenes porque las fuentes pueden proporcionarse de tres formas:

1. **Sustitución del `.c` de lv_font_conv** — suba el archivo C sin procesar generado por `lv_font_conv`
2. **Blob `.fnt` pre-serializado** — suba un archivo `.fnt` procedente de `ttf_to_fnt.py` / `font_c_to_fnt.py`
3. **Convertir desde TTF/WOFF/OTF en el navegador** — rellene el panel "Convert from TTF/WOFF…" y pulse **Convert & stage**

#### Retroalimentación del tamaño de la ranura (`fontFitLabel`)

Para los parches mediante SD, el blob `.fnt` generado debe caber dentro de la ranura reservada en la partición **ya grabada**. Si no cabe, el parche no se puede aplicar mediante la tarjeta SD — solo funcionará una reconstrucción completa de `ui_resources.bin` (mediante "Generate all"), ya que recalcula los tamaños de las ranuras. La función `fontFitLabel()` muestra esta distinción de forma visual:

```
orbitron_14 — 18.3 KB / 24.0 KB slot (SD patch OK)
orbitron_14 — 26.1 KB exceeds the 24.0 KB slot: use Generate all (full rebuild)
```

#### Panel de conversión TTF

Rellenado previamente con los parámetros de generación originales (el comentario `Opts:` en el `.c` predeterminado), el panel expone:

- **Tamaño (px)** — se puede ajustar libremente; la herramienta indicará el tamaño del blob en comparación con el espacio disponible tras la conversión
- **bpp** — 1 / 2 / 4 / 8
- Hasta **2 filas de origen**, cada una con:
  - Una casilla "Mantener la fuente `<font>` incluida" (para las fuentes que ya se distribuyen en `defaults/`)
  - Una carga de archivo para un TTF/OTF/WOFF de reemplazo
  - Un campo de intervalos Unicode (p. ej., `32-126,176,192-253`)

Se ofrece una segunda fila opcional para cualquier archivo de fuente adicional detectado en `defaults/` (p. ej., una fuente de iconos), lo que permite a los usuarios combinar glifos de símbolos en cualquier fuente.

---

## Diagramas de flujo de datos

### Pestaña de colores: Editar → Exportar / Aplicar

```mermaid
flowchart TD
    A([Abrir UI Studio]) --> B[Load theme-1.ini defaults\nfrom docs/ui_resources/]
    B --> C[Render 26 token rows\ncolor picker + alpha + hex]
    C --> D{Acción del usuario}

    D -- Importar .ini --> E[POST /api/colors/import\nparse configparser]
    E --> F[Rellenar todos los campos de tokens]
    F --> C

    D -- Editar token --> G[Sync color picker + alpha% + hex\npostMessage to preview iframe]
    G --> C

    D -- Exportar .ini --> H[POST /api/export\nnormalize to 0xRRGGBBAA]
    H --> I([Descargar esp3dtheme.ini])

    D -- Guardar en kit --> J[POST /api/kit/theme_ini\nmerge into custom/esp3dtheme.ini]
    J --> K([Paleta preparada para Generate all])
```

### Pestaña de imágenes: Sobrescribir → Parchear

```mermaid
flowchart TD
    A([Seleccionar la carpeta del kit]) --> B[GET /api/kit/resources\nanalizar el manifiesto JSON]
    B --> C[Renderizar la cuadrícula de imágenes\ncargar las miniaturas predeterminadas]
    C --> D{Acción del usuario}

    D -- Subir .png --> E[POST /api/kit/override\nguardado en kit/custom/source_file.png]
    E --> F[Actualizar la vista previa de la miniatura\nestado: Custom]

    D -- Generar el parche --> G[POST /api/kit/generate_one\nsubproceso: generate_single_resource.py image]
    G --> H([Descargar name.bin])

    D -- Borrar la anulación --> I[DELETE /api/kit/override\neliminar kit/custom/source_file.png]
    I --> J[estado: Predeterminado]
```

### Pestaña de fuentes: Convertir → Parchear

```mermaid
flowchart TD
    A([Seleccionar carpeta del kit]) --> B[GET /api/kit/resources\nparse font Opts: comments]
    B --> C[Render font grid\npre-fill size/bpp/ranges]
    C --> D{Acción del usuario}

    D -- Subir .c o .fnt --> E[POST /api/kit/override\ncheck slot fit if .fnt]
    E --> F[estado: Custom + etiqueta de ajuste de ranura]

    D -- Convertir desde TTF --> G[POST /api/kit/convert_font\nsubprocess: ttf_to_fnt.py]
    G --> H[Guardado como custom/stem.fnt]
    H --> I[Devolver la respuesta sobre el ajuste de la ranura + el final del registro]

    D -- Generar parche --> J[POST /api/kit/generate_one\nsubprocess: generate_single_resource.py font]
    J --> K([Descargar name.fnt])

    D -- Borrar anulación --> L[DELETE /api/kit/override\ndelete .fnt and/or .c]
    L --> M[estado: Predeterminado]
```

### Flujo de reconstrucción completa

```mermaid
flowchart TD
    Start([Todas las personalizaciones preparadas en kit/custom/]) --> A

    A["POST /api/kit/generate_all"] --> B{custom/ dir\nnon-empty?}

    B -- Sí --> C["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/\n--overrides kit/custom/"]
    B -- No --> D["subprocess: build_ui_resources_from_manifest.py\n--manifest ...\n--defaults kit/defaults/"]

    C --> E{Exit code 0\nand output exists?}
    D --> E

    E -- Sí --> F([Descargar ui_resources.bin])
    E -- No --> G([Devolver error: stdout/stderr del script])
```

---

## Referencia de la API REST

### Endpoints de colores (app.py)

| Método | Ruta | Solicitud | Respuesta |
|---|---|---|---|
| `GET` | `/` | — | Página HTML (index.html con valores de tokens predeterminados) |
| `GET` | `/preview/<filename>` | — | Archivo estático de `standalone/` |
| `GET` | `/resources/<filename>` | — | Archivo estático del repositorio `resources/` |
| `POST` | `/api/colors/import` | multipart `file` (`.ini`) | `{ tokens: {…}, theme: 1..4 }` |
| `POST` | `/api/export` | `{ tokens: {…}, theme: 1..4 }` | Adjunto `esp3dtheme.ini` |

### Endpoints del kit (kit_api.py — prefijo `/api/kit`)

| Método | Ruta | Solicitud | Respuesta |
|---|---|---|---|
| `GET` | `/last` | — | `{ path: string\|null }` |
| `POST` | `/browse` | — | `{ path: string\|null }` (selector de carpetas nativo del SO) |
| `GET` | `/resources?path=…` | — | `{ variant, fw, transport, resolution, images[], fonts[] }` |
| `GET` | `/default_file?path=…&kind=…&source_file=…` | — | Archivo sin procesar (PNG o texto `.c`) |
| `POST` | `/override` | multipart `path`, `kind`, `source_file`, `file` | `{ ok, fit? }` |
| `DELETE` | `/override?path=…&source_file=…` | — | `{ ok }` |
| `POST` | `/generate_one` | `{ path, kind, name }` | Adjunto `.bin` o `.fnt` |
| `POST` | `/convert_font` | multipart `path`, `source_file`, `size`, `bpp`, `file0/1`, `ranges0/1`, `default_font0/1` | `{ ok, stored_as, fit, log[] }` |
| `GET` | `/theme_ini?path=…` | — | `{ sections: ["themeN", …] }` |
| `POST` | `/theme_ini` | `{ path, theme: 1..4, tokens: {…} }` | `{ ok, sections }` |
| `DELETE` | `/theme_ini?path=…` | — | `{ ok }` |
| `POST` | `/generate_all` | `{ path }` | Adjunto `ui_resources.bin` |

---

## Formato de los valores de color

Todos los valores de color usan el formato `0xRRGGBBAA` definido en [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md):

```
0xRRGGBBAA
  ^^^^^^^^
  ||||||||
  ||||++++── Alpha: last byte = LVGL opacity (0x00 = transparent, 0xFF = opaque)
  ++++────── RGB: standard 6-digit hex
```

Las entradas de color de la herramienta (`<input type=color>`) solo exponen la parte RGB. Un
deslizador independiente de porcentaje de alfa controla el byte `AA`. La entrada `hex`
acepta la cadena completa `0xRRGGBBAA` y es la única fuente de verdad que se utiliza al
exportar.

**Cadena de conversión** (bidireccional):

```
<input type=color>  "#3ca0ff"
       ↕  cssHexToIniHex / iniHexToCssHex
hex input           "0x3CA0FFCC"
       ↕  alphaPercentFromIniHex / setHexAlphaPercent
alpha input         "80"  (percent)
```

---

## Tamaño del espacio de fuente y compatibilidad de parches

Los parches individuales de SD se aplican a un `ui_resources.bin` **ya grabado** cuyos
tamaños de espacio reservado están fijos. Un bloque `.fnt` de fuente que exceda el espacio
reservado para él no se puede aplicar como parche, pero sigue siendo válido para una
reconstrucción completa (en la que los espacios se recalculan a partir de los tamaños
reales).

```mermaid
graph LR
    A["Blob .fnt generado"] --> B{¿blob_size le slot_size?}
    B -- Sí --> C["Parche SD OK\nCopie name.fnt en la raíz de la tarjeta SD"]
    B -- No --> D["Demasiado grande para el parche SD\nUse Generate all → grabe ui_resources.bin"]
    B -- "slot_size = 0" --> E["Manifiesto previo a la ranura:\nse requiere una coincidencia exacta"]
```

El campo `slot_size` procede del manifiesto JSON. Un valor de `0` indica que el kit se generó
antes de que se introdujera la capacidad de parcheo basada en slots; en ese caso, el blob debe
coincidir exactamente con el `data_size` almacenado.

---

## Ejecutar UI Studio

```bash
# From the repo root
cd tools/ui_studio
python app.py
# Serving on http://127.0.0.1:5000
```

**Dependencias**: Flask (servidor), tkinter (opcional — selector de carpetas nativo del SO para la barra del kit de Images/Fonts).

Para la conversión de fuentes mediante la pestaña Fonts, las dependencias
`requirements_font_tools.txt` del kit también deben estar instaladas en este entorno de Python
(`freetype-py`, `fonttools`). No se necesita Node.js ni `lv_font_conv`.

---

## Relación con los módulos relacionados

```mermaid
graph TD
    Studio["tools_ui_studio\n(this module)"]

    BuildScripts["tools_build_scripts\n(generate_resources.py,\nbuild_ui_resources_from_manifest.py,\nresources_config.py)"]

    ResourceGen["tools_resource_generation\n(ttf_to_fnt.py, font_c_to_fnt.py,\nimage_c_to_bin.py)"]

    UiResourcesDocs["docs/ui_resources/\ndevelopment.md - binary format\ntheme_palette.md - token reference\nui_style_guide.md - LVGL usage"]

    UICore["UI_Framework_Screens\n(esp3d_resources.cpp - partition reader\nesp3d_ui.cpp - ThemeStyles/ThemeColors)"]

    Studio -- "ejecuta mediante shell las copias de kit de" --> BuildScripts
    Studio -- "ejecuta mediante shell las copias de kit de" --> ResourceGen
    Studio -- "lee los valores predeterminados de" --> UiResourcesDocs
    Studio -- "genera artefactos consumidos por" --> UICore

    BuildScripts -- "empaqueta los scripts en kit/" --> Studio
    ResourceGen -- "empaqueta los scripts en kit/" --> Studio
```

Los scripts incluidos dentro de cada `ui_resources_kit/` son copias (empaquetadas en el momento
de la construcción del kit por `package_user_resources_kit.py` en
[tools_build_scripts](tools_build_scripts.md)) de los scripts `tools/build_scripts/` y
`tools/fonts|images/` del repositorio. UI Studio siempre llama a **las copias propias del kit**,
nunca a los originales del repositorio, por lo que la herramienta sigue siendo autónoma y
funciona sin una clonación completa del repositorio en el equipo del usuario final.

---

## Decisiones de diseño clave

| Decisión | Justificación |
|---|---|
| Servidor Flask local (no una aplicación de escritorio) | Funciona en cualquier SO sin un framework GUI nativo; el navegador proporciona una interfaz rica sin dependencias adicionales de escritorio |
| Centrado en el kit para Images/Fonts | El kit resuelve todas las rutas específicas de cada variante e incluye todos los scripts; UI Studio no necesita conocer las configuraciones de placas ni los sistemas de compilación |
| `custom/` reside dentro del directorio del kit del usuario | Las personalizaciones persisten entre sesiones y son visibles y gestionables fuera de la herramienta; no hay ningún estado oculto de la aplicación |
| Subproceso para toda la conversión | Evita duplicar la lógica de formatos binarios o de renderizado de fuentes; los errores de los scripts del kit se muestran de forma literal |
| La pestaña Colors lee directamente `docs/ui_resources/` del repositorio | Los valores predeterminados del repositorio son los canónicos; no hay duplicación en la propia herramienta |
| `postMessage` para la vista previa en vivo | El iframe carga el mismo HTML del simulador que se utiliza para la validación del diseño; los cambios de tokens se envían sin recargar la página |
| La anulación `.fnt` tiene prioridad sobre `.c` | Coherente con `build_ui_resources_from_manifest.py`; un blob pre-serializado evita volver a analizar el código fuente C, siguiendo la misma regla de prioridad del canal de grabación |
| `theme_ini` combina las secciones | Permite al usuario personalizar los temas 1–4 en sesiones de edición separadas y reunirlos en un único `custom/esp3dtheme.ini` que "Generate all" recogerá |
