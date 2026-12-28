---
title: "embedded_webui"
---

# embedded_webui

## Descripción general

El módulo **embedded_webui** (`embedded/`) es la página web integrada mínima que sirve directamente desde la memoria flash del ESP32 el [http_service](http_service.md). Proporciona una interfaz alternativa sin instalación —consola de terminal, explorador de archivos y actualización de firmware/recursos— cuando el paquete completo ESP3D-WEBUI 3.0 no está instalado en el dispositivo.

Es un proyecto JavaScript/webpack sencillo (sin framework) mantenido deliberadamente diminuto: la compilación de producción produce un **único `index.html` con gzip** que debe permanecer **por debajo de 15 KB**, funciona **totalmente sin conexión** y **no carga ningún recurso externo**. Versión actual de la página: `3.0.0.a6`.

> **Módulo principal:** [Network_&_Web_Services](Network_and_Web_Services.md) — la página la sirve el servidor HTTP del firmware desde `main/embedded/index.html.gz` y consume sus endpoints REST/WebSocket.

---

## Descripción general de la arquitectura

```mermaid
flowchart LR
    subgraph Browser["Navegador"]
        PAGE["index.html + index.js\n(paquete monolítico)"]
    end

    subgraph Firmware["firmware ESP32"]
        HTTP["http_service\nservidor HTTP"]
        CMD["esp3d_commands\n[ESP800] / /command"]
        FS["sistema de archivos\nFS flash / SD"]
        UPD["update_service\nOTA + ui_resources"]
        WSS["websocket_server\nendpoint /ws"]
        AUTH["authentication\n/login"]
    end

    PAGE -->|"GET /command?cmd=[ESP800]"| CMD
    PAGE -->|"GET/POST /files · /sdfiles"| FS
    PAGE -->|"POST /updatefw"| UPD
    PAGE -->|"ws://host/ws (asíncrono)"| WSS
    PAGE -->|"POST /login"| AUTH
    HTTP -->|"sirve index.html.gz"| PAGE
```

---

## Estructura del código fuente

| Ruta | Función |
|------|------|
| `embedded/src/index.html` | Shell HTML — paneles, modal de inicio de sesión, IDs de elementos usados por el JS |
| `embedded/src/index.js` | **Todo el comportamiento en tiempo de ejecución** (987 líneas, empaquetado con webpack) |
| `embedded/src/menu.js` | Enlaces externos del menú superior (repositorio del firmware, repositorio de WebUI, wiki) |
| `embedded/src/style.css` | Estilos, extraídos e integrados en línea durante la compilación |
| `embedded/config/webpack.prod.js` | Compilación de producción → un único HTML integrado en línea → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | Configuración del servidor de desarrollo (`npm run dev`) |
| `embedded/config/server.js` | Backend local de desarrollo (express + express-ws, simula la API del firmware) |
| `embedded/config/buildassets.js` | Posterior a la compilación: comprime con gzip el favicon, copia `index.html.gz` en `main/embedded/` |
| `embedded/tools/format_sources.py` | Ayudante de formateo del código fuente |

---

## Secuencia de arranque (descubrimiento de `[ESP800]`)

1. `window.onload` asocia todos los event listeners y luego llama a `getFWData()`.
2. `getFWData()` issues `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` valida el sobre `{status, cmd, data}` y luego configura la interfaz a partir de `json.data`:
   - `Authentication == "Enabled"` → mostrar el enlace de inicio de sesión
   - `FWVersion` → etiqueta de versión (al hacer clic se abre `/config`)
   - `FlashFileSystem` / `SDConnection` → mostrar el panel de archivos (recurre a `/sdfiles` cuando no hay sistema de archivos flash)
   - `WebUpdate` → mostrar el panel de actualización del firmware; `WebUpdateResources` → mostrar el selector de destino de recursos de la interfaz
   - `HostPath`, `Hostname` (→ `document.title`), `RadioMode` (detección de portal cautivo → advertencia de "entorno limitado")
4. Arranque de WebSocket (ver más abajo) y luego `SendFileCommand("list", "all")` rellena el explorador de archivos.

---

## Áreas de funcionalidad

### Consola de terminal
- Panel plegable; entrada `GET /command?cmd=<text>`; la respuesta se representa mediante `processCmdJson` (JSON con formato legible, texto sin procesar en caso contrario; se filtra `ESP3D says: command forwarded`).
- Búfer circular de las últimas **300 líneas**, desplazamiento automático opcional.

### Explorador de archivos
- Punto final: `GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...` donde `fspath` es `/files` (flash) o `/sdfiles` (alternativa SD).
- Muestra la barra de estado (medidor de total/uso/ocupación), los directorios (tamaño `-1`) y después los archivos, ordenados sin distinguir mayúsculas; la navegación se realiza mediante `currentPath`, la entrada "Up.." y la eliminación por elemento con confirmación.
- Al hacer clic en un archivo, se abre en una pestaña nueva. Si se detecta `index.html(.gz)` en `HostPath`, se muestra el **enlace a WebUI** (puerta de entrada a ESP3D-WEBUI completo).
- Carga de varios archivos: `POST <fspath>` con `FormData`; cada archivo va precedido de un campo `<path><name>S` con su tamaño para que el firmware pueda verificar que la carga esté completa; la barra de progreso se muestra mediante `upload.progress`.

### Actualización del firmware y de los recursos de la UI
- `POST /updatefw` (firmware OTA) o `POST /updatefw?partition=ui_resources` (partición de recursos), con el mismo contrato `FormData` con prefijo de tamaño.
- Si el firmware se actualiza correctamente → cuenta atrás (40 s) y después se recarga la página; si los recursos se actualizan correctamente → "Please restart device".

### Authentication
- Inicio de sesión modal: `POST /login` con los campos de formulario `USER` / `PASSWORD` / `SUBMIT=yes`; un HTTP **401** en cualquier punto activa `handle401()` (vuelve a mostrar el modal y oculta todos los paneles). Véase [autenticación](authentication.md).

### WebSocket channel
- **Modo asíncrono** (predeterminado): `ws(s)://<same host>/ws`, subprotocolo `webui-v3`; se gestiona en [websocket_server](websocket_server.md).
- **Modo síncrono (antiguo)**: `ws://<WebSocketIP>:<WebSocketPort>` a partir de los campos `[ESP800]`.
- Los frames binarios se decodifican a texto y se añaden a la consola; mensajes de control de texto: `currentID` (id de sesión), `activeID` (descarta la página si otro cliente ha tomado el control), `ERROR` (cancela una carga en curso).
- Cierre no limpio / error → `finalizeServerDisconnect()` (oculta la interfaz, marca el título "(disconnected)"); cierre limpio → intento de reconexión tras 3 s.

### Detección de portal cautivo
`isLimitedEnvironment()` comprueba el host de la página frente a los dominios conocidos de comprobación de conectividad (Android/Apple/Microsoft) cuando `RadioMode == "AP"` y advierte al usuario de que acceda a la IP real de la placa en su lugar.

---

## Pipeline de compilación

```bash
npm run build   # = npm run pack && npm run convert-assets
```

1. **`pack`** — webpack en producción: Babel (`preset-env` + core-js), extracción de CSS, `HtmlWebpackPlugin` + complementos inline de script/css → un archivo HTML, minificado, y después `CompressionPlugin` → `dist/index.html.gz`.
2. **`convert-assets`** — `buildassets.js` comprime con gzip el favicon y copia `index.html.gz` en **`main/embedded/index.html.gz`**, donde el servidor HTTP del firmware lo recoge.

Desarrollo: `npm run dev` ejecuta webpack-dev-server junto con el backend simulado de express (`config/server.js`).

---

## Dependencias

| Consume | Proporcionado por |
|---|---|
| Capacidades JSON `[ESP800]`, `/command` | [esp3d_commands](esp3d_commands.md), [gcode_host](gcode_host.md) |
| Servidor HTTP, servicio de archivos estáticos | [http_service](http_service.md) |
| `/ws` WebSocket asíncrono | [websocket_server](websocket_server.md) |
| `/login`, flujo 401 | [authentication](authentication.md) |
| Acciones `/files`, `/sdfiles` | [filesystem](filesystem.md) |
| `/updatefw` OTA + partición de recursos | [update_service](update_service.md) |

## Documentos de diseño relacionados (repositorio)

- [Embedded WebUI — inventario de funciones](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_function_inventory.md)
- [Embedded WebUI — flujo de compilación y contrato JSON/API](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_build_and_json_flow.md)
- [Embedded WebUI — riesgos de reescritura y antipatrones](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_rewrite_risks_and_antipatterns.md)
- [docs/embedded README](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/README.md)


## Documentos de diseño (repositorio)

- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
