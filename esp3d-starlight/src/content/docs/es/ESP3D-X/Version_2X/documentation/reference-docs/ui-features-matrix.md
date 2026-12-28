---
title: "Características de la interfaz × SKU"
---

> Última actualización: 2026-03-22  
> Complemento de **[features.md](features-matrix.md)** (silicio, periféricos, conectividad, red, almacenamiento).

Este documento trata sobre **LVGL**: cómo las pantallas y la navegación **se adaptan** a las **entradas disponibles** y a la **máquina de destino** (CNC frente a 3D). El comportamiento de **serie / Bluetooth / WiFi** se describe en `features.md`; el **canal de G-code** es compartido — solo difieren la presentación y algunos flujos.

**Hoja de ruta del firmware (HTTPS, WSS, hora, Lua, …):** la **tabla única de backlog** está en **[features.md §9 Backlog de implementación](features-matrix.md#9-implementation-backlog)**. Cuando un elemento necesite **pantallas de ajustes nuevas**, **toasts** o **asistentes**, añada una viñeta en **§4** más abajo o amplíe **§10 TODO** en `features.md`.

---

## CNC frente a 3D: el mismo hardware, una interfaz distinta

**La diferenciación es sobre todo de interfaz**, no un requisito de placas ESP32 distintas:

| Opción | CMake / código | Efecto |
|--------|--------------|--------|
| Mando orientado a CNC | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBL`, `TARGET_FW_GRBLHAL`, … | Interfaz bajo **`main/display/cnc/…`** (p. ej. jog, sonda y macros de FluidNC ajustadas para controladores CNC). |
| Mando orientado a impresora 3D | `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE` | Interfaz bajo **`main/display/3dprinter/…`** (temperaturas, cama y flujos orientados al filamento). |

La **misma** PCB (TFT + táctil, con o sin codificador/botones) puede ejecutar **cualquiera** de las dos variantes recompilando con otro **`TARGET_FW_*`**. Las matrices de hardware de [features.md](features-matrix.md) siguen siendo válidas; este archivo describe **lo que ve el operador**.

---

## Hardware de entrada y navegación por la interfaz

**La conectividad** (UART / BT / WiFi con la máquina) y **los dispositivos de entrada** (codificador, teclas, zumbador) son **ortogonales**:

- Dos mandos pueden usar ambos **serie + IP CNC por WiFi opcional**, mientras uno tiene **solo táctil** y otro tiene **codificador + 3 botones + zumbador**.
- El código activa los controladores físicos mediante las banderas **`board_config.cmake`** de la placa: `HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER` → `ESP3D_HARDWARE_*_FEATURE` en `cmake/features.cmake`.
- Si faltan algunas entradas, **`ESP3D_EMULATE_HARDWARE`** se define cuando cualquiera de codificador / interruptor / potenciómetro está desactivado: la interfaz puede exponer controles **virtuales** (p. ej. espejos en pantalla de las teclas físicas, jog solo táctil).

| Perfil de entrada (ejemplo) | Navegación principal | Jog / ajuste típico | Retroalimentación sonora |
|-------------------------|-------------------|----------------------|----------------|
| **Mando completo** (ref. PiBot V1) | Codificador + botones + interruptor + potenciómetro + táctil | Codificador + hold-to-run | Zumbador |
| **Minimalista** (solo TFT + táctil) | Listas / pads táctiles | Paso táctil + continuo | Zumbador opcional si está cableado |

**Regla de producto:** entregue un **archivo de placa** que coincida con la BOM; no suponga el teclado completo de PiBot en un producto solo táctil sin activar la emulación o sin simplificar las pantallas.

---

## Columnas de SKU (conectividad)

| Columna | Significado |
|--------|---------|
| **PiBot-WiFi** | `WIFI_SERVICE=ON`, `BT_SERVICE=OFF` (imagen de mando predeterminada). |
| **PiBot-BT** | `WIFI_SERVICE=OFF`, `BT_SERVICE=ON` (misma PCB, CNC por Bluetooth). |
| **S3-PSRAM** | Placa futura prevista; la pila de la interfaz no cambia salvo que difiera el BSP. |

## Leyenda

| Celda | Significado |
|:----:|---------|
| **✓** | Pantalla o comportamiento disponible para este SKU. |
| **N/A** | No aplicable (pila ausente, p. ej. sin WiFi → sin búsqueda de WiFi). |
| **opt** | Compilación opcional (`TFT_UI_SERVICE`, firmware de destino, etc.). |
| **—** | No implementado. |
| **🚧** | Parcial / en progreso. |

---

## 1. Paquetes de capacidades de la interfaz (matriz)

| Capacidad | PiBot-WiFi | PiBot-BT | S3-PSRAM | Necesita / depende de |
|------------|:----------:|:--------:|:--------:|-----------------|
| Shell del mando completo (`TFT_UI_SERVICE`): menús, estado, jog, archivos, ajustes | ✓ | ✓ | opt | **`TARGET_FW_*`** elige el subárbol **CNC frente a 3D** |
| **Selección de salida** — serie, BT¹, **IP CNC** (TCP / WebSocket) | ✓ | ✓² | opt | ¹**PiBot-WiFi:** salidas BT **N/A**. ²**PiBot-BT:** IP CNC **N/A** (sin WiFi) |
| Pantalla de **búsqueda de WiFi** (+ *Entrada manual*: SSID oculto) | ✓ | N/A | opt | Pila WiFi |
| Pantalla de **búsqueda de Bluetooth** (+ *Entrada manual*: dirección del host) | N/A | ✓ | opt | Pila BT |
| **Búsqueda de servidor** (descubrimiento de CNC por mDNS, + *Entrada manual*: servidor sin mDNS) | ✓ | N/A | opt | Función WiFi + cliente IP |
| Ajuste de **ruta WebSocket** (cliente WS de CNC) | ✓ | N/A | opt | `WS_CLIENT_SERVICE` |
| **Bloqueo de la interfaz**, temas, paquetes de idiomas (SD), tiempo de espera de la retroiluminación, orientación | ✓ | ✓ | opt | Ajustes en NVS / SD |
| Detección de **cambios** de LVGL y transiciones de pantalla **basadas en temporizador** | ✓ | ✓ | opt | `CLAUDE.md` |
| Botones **virtuales** en pantalla (replican o sustituyen a los físicos) | ✓ | ✓ | opt | Más importantes en perfiles de entrada **minimalistas** |

---

## 2. Pantallas y componentes compartidos (detalle)

Implementación: **`main/display/`** — **`cnc/`** frente a **`3dprinter/`** según **`TARGET_FW_*`**. La tabla siguiente lista los nombres orientados a **CNC**; las compilaciones 3D exponen un conjunto equivalente con diseños distintos.

| Pantalla / componente | PiBot-WiFi | PiBot-BT | Notas |
|--------------------|:----------:|:--------:|-------|
| Splash | ✓ | ✓ | |
| Pantalla de actualización desde SD (arranque) | ✓ | ✓ | |
| Principal (menú circular) | ✓ | ✓ | El árbol difiere entre CNC y 3D |
| Estado de la conexión | ✓ | ✓ | Refleja los transportes disponibles |
| Estado del firmware / de la máquina | ✓ | ✓ | |
| Información (versión, compilación) | ✓ | ✓ | |
| Estado en vivo (posición, overrides, trabajo) | ✓ | ✓ | Los campos de CNC y 3D difieren |
| Jog | ✓ | ✓ | Codificador frente a uso intensivo de táctil |
| Explorador de archivos SD | ✓ | ✓ | |
| Macros | ✓ | ✓ | Nomenclatura centrada en CNC en FluidNC |
| Sonda / cambio de herramienta | ✓ | ✓ | SKU típico de CNC |
| Ajustes (centro) | ✓ | ✓ | |
| Idiomas | ✓ | ✓ | Paquetes en SD |
| Tema | ✓ | ✓ | |
| Nivel de retroiluminación | ✓ | ✓ | |
| Orientación de la pantalla | ✓ | ✓ | |
| Sonido (silenciar / activar) | ✓ | ✓ | |
| Visibilidad del botón de bloqueo | ✓ | ✓ | |
| Selector de salida | ✓ | ✓ | Entradas IP **N/A** en PiBot-BT |
| Velocidad de serie (UART) | ✓ | ✓ | |
| Búsqueda de WiFi | ✓ | N/A | |
| Búsqueda de Bluetooth | N/A | ✓ | |
| Búsqueda de servidor (CNC por IP) | ✓ | N/A | `_telnet._tcp` / `_ws._tcp` según la compilación |
| Lista de ajustes (extendida) | ✓ | ✓ | |
| Intervalo de sondeo | ✓ | ✓ | |
| Tiempo de espera de la pantalla | ✓ | ✓ | |
| Filtro de extensiones de archivo | ✓ | ✓ | |
| Editores de pasos de jog / velocidad de avance | ✓ | ✓ | |
| Mostrar/ocultar Macros, Sonda, Cambio de herramienta | ✓ | ✓ | |
| Omitir el foco de seguridad | ✓ | ✓ | |
| Intercambio RX/TX | ✓ | ✓ | |
| Ruta WebSocket de CNC | ✓ | N/A | Solo `WS_CLIENT_SERVICE` |
| Restablecer ajustes | ✓ | ✓ | |
| Cuadro de mensajes (compartido) | ✓ | ✓ | |
| Editor de entrada (numérico, decimal, lista, PIN, texto) | ✓ | ✓ | |

---

## 3. Documentos relacionados

- [features.md](features-matrix.md) — perfiles de hardware, matriz de conectividad, `HARDWARE_*`.  
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — LVGL / heap.  
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — cadenas de estado del transporte.  
- `CLAUDE.md` (raíz del repositorio) — reglas del hilo de LVGL y del redibujado.

---

## 4. Trabajo de interfaz ligado al backlog del firmware

Use esta lista para los seguimientos **solo de LVGL**; la épica sigue perteneciendo a [features.md §9](features-matrix.md#9-implementation-backlog).

| Épica del backlog (ver `features.md` §9) | Trabajo típico de interfaz |
|-------------------------------------|-----------------|
| HTTPS / WSS | Interfaz de subida de certificados, iconos de bloqueo, visualización de errores |
| Hora / NTP / RTC | Interfaz de zona horaria, ajuste manual, “sincronizar ahora”, indicador de RTC si hay hardware |
| Autenticación WebSocket | UX de inicio de sesión / sesión — ver [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) y el borrador `esp3d-v2` [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) |
| Lua / scripting | Pantalla opcional de editor de scripts — **riesgo alto de RAM**; puede quedarse solo en el host |

---

## TODO (documento de interfaz)

- [ ] Regenerar **§2** desde `main/display` si se reorganiza la estructura de carpetas.  
- [ ] Si **TFT_UI_SERVICE** puede estar en OFF en una compilación headless, añada una fila para el SKU **headless**.  
- [ ] Añadir una captura o una lista de cables **lado a lado** en una página: principal de FluidNC frente a principal de Marlin (opcional).  
- [ ] Cuando un elemento de §9 se **lance**, actualice las pantallas en **§2** y elimine las filas obsoletas de **§4**.
