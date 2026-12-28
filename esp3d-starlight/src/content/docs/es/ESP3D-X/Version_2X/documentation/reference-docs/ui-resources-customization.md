---
title: "Personalización de los iconos y las fuentes de la pantalla"
---

Esta guía explica cómo cambiar el logo, los iconos o las fuentes que se muestran en la pantalla del mando CNC — **sin reinstalar el firmware** — usando solo una tarjeta SD.

> ⚠️ Este método con tarjeta SD requiere un mando con ranura para tarjeta SD. Los modelos que no la tienen (p. ej. **DLC32 MAX LCD**) no admiten este flujo de trabajo para el usuario final: personalizar los iconos/las fuentes en ellos requiere volver a grabar la partición `ui_resources` desde un PC; consulte `docs/guides/ui_resources_guide.md`.

---

## ¿Qué necesito?

- El **kit de personalización** que se entrega con su firmware: una carpeta `ui_resources_kit/` que contiene un archivo `ui_resources_manifest_*_{transport}_{fw}.json`, scripts de Python y una carpeta `defaults/`. Un kit solo funciona para **una variante y una versión de firmware concretas** (ambas indicadas en el `README.md` del kit): el mando rechaza un archivo generado con otro kit. Después de actualizar el firmware, use el kit que se entrega con el nuevo firmware.
- [Python 3](https://www.python.org/downloads/) instalado en su equipo.
- Los paquetes de Python necesarios, listados en `requirements.txt` dentro del kit:
  ```bash
  pip install -r requirements.txt
  ```
- Sus imágenes personalizadas en formato PNG (y, si es necesario, fuentes personalizadas: consulte [Personalizar una fuente](#personalizar-una-fuente-avanzado), más avanzado).
- Una tarjeta SD compatible con su mando.

No necesita ninguna otra herramienta, ni clonar el código fuente del firmware: el kit contiene todo lo necesario.

---

## Paso 1 — Prepare sus imágenes personalizadas

Abra la carpeta `ui_resources_kit/defaults/`: contiene todas las imágenes y las fuentes que usa su firmware, con su nombre de archivo exacto (por ejemplo `logo.png`, `ok_b.png`, ...).

Para personalizar una imagen:

1. Cree una carpeta nueva, por ejemplo `my_images/`.
2. Copie en ella su imagen personalizada, con **exactamente el mismo nombre** que la imagen original que quiere reemplazar (p. ej. `logo.png`).
3. Su imagen debe tener **exactamente las mismas dimensiones** (ancho × alto) que la original. Puede comprobar estas dimensiones abriendo la imagen original de `defaults/` con cualquier visor de imágenes.

Puede personalizar una sola imagen (por ejemplo, solo el logo) o varias: no es necesario reemplazarlo todo. Lo que no proporcione se mantiene sin cambios (valor predeterminado).

---

## Paso 2 — Genere el archivo de actualización

Abra una terminal en la carpeta `ui_resources_kit/` y ejecute (sustituyendo `XXXXX` por el nombre exacto del archivo de manifiesto presente en la carpeta; solo hay uno):

```bash
python build_ui_resources_from_manifest.py --manifest ui_resources_manifest_XXXXX.json --defaults defaults/ --overrides my_images/ --out ui_resources.bin
```

El script comprueba automáticamente que cada imagen que ha proporcione coincide con lo esperado (dimensiones, formato). Si algo no coincide, se lo indica claramente y **no genera nada**: no hay riesgo de producir un archivo que mostraría basura en la pantalla.

Si todo va bien, obtiene un archivo `ui_resources.bin` en la carpeta.

> 💡 Para comprobar que todo es correcto sin generar nada, añada `--dry-run` al comando.
> 💡 Para volver a las imágenes originales, ejecute de nuevo el comando sin `--overrides`.

---

## Paso 3 — Copie el archivo a la tarjeta SD

1. Copie el archivo `ui_resources.bin` generado en el paso anterior.
2. Péguelo en la **raíz** (no en una subcarpeta) de su tarjeta SD.
3. El nombre del archivo debe seguir siendo exactamente `ui_resources.bin`.

---

## Paso 4 — Aplique la actualización

1. Apague el mando.
2. Inserte la tarjeta SD.
3. Encienda el mando.

Al arrancar, la pantalla muestra "Resources Update" con una barra de progreso. La actualización se aplica automáticamente y después el dispositivo se reinicia: sus nuevas imágenes/fuentes ya están activas.

El archivo de la tarjeta SD se renombra entonces automáticamente a:
- `ui_resources.ok` si todo fue bien,
- `ui_resources.bad` si hubo un problema (entonces puede volver a intentarlo renombrando el archivo original o generando un nuevo `ui_resources.bin`).

Este renombrado evita que la actualización se ejecute de nuevo en cada arranque.

---

## Personalizar una fuente (avanzado)

Las fuentes se personalizan igual que las imágenes: coloque su archivo de fuente personalizado (con el mismo nombre) en su carpeta de archivos personalizados.

El firmware usa tres archivos de fuente, uno por cada tamaño de texto de la interfaz:

| Función del tamaño | Archivo a reemplazar | Se usa para |
|---|---|---|
| Pequeño | `orbitron_10.c` | Texto pequeño |
| Mediano | `orbitron_14.c` | Texto del menú |
| Grande | `orbitron_22.c` | Texto de estado (posiciones). Solo dígitos, algunas letras y `°`: una fuente grande personalizada debe conservar al menos `-`, `.`, `0`-`9` y `°` (U+00B0) |

Puede personalizar una, dos o las tres: lo que no proporcione se mantiene sin cambios. Su fuente personalizada **no** necesita tener el mismo tamaño en bytes que la original: cada fuente tiene un hueco reservado generoso en la partición (~46 KB cada una, frente a ~5–11 KB de las fuentes de serie), por lo que una tipografía, un tamaño o un rango de caracteres distinto cabe sin problema.

Para generar un archivo de fuente compatible necesita la herramienta [lv_font_conv](https://github.com/lvgl/lv_font_conv) (requiere Node.js). Este es un paso más técnico, pensado para usuarios familiarizados con la línea de comandos: consulte las opciones ya utilizadas (indicadas como comentario al inicio de cada archivo `.c` en la carpeta `defaults/`) para reproducir los mismos ajustes (tamaño, formato de color).

**Alternativa, sin Node.js:** este kit también incluye `ttf_to_fnt.py`, un conversor en Python puro que pasa de un archivo de fuente `.ttf`/`.woff` a un blob de fuente `.fnt`, sin necesidad de instalar `lv_font_conv`/Node.js. Instale sus dependencias una sola vez (`pip install -r requirements_font_tools.txt`) y ejecútelo con las opciones `--size`/`--bpp`/`--range` que prefiera (las usadas para las fuentes de serie aparecen en el comentario del archivo `.c` existente), p. ej.:

```bash
python ttf_to_fnt.py --font MyFont-Bold.ttf --size 14 --bpp 4 \
    --range "32-126,176,192-253" --out orbitron_14.fnt
```

Nombre la salida igual que el archivo `.c` que sustituye (p. ej. `orbitron_14.fnt` para la fuente mediana) y colóquelo en su carpeta de archivos personalizados: el paso de regeneración ("Paso 2") lo toma igual que un reemplazo `.c`. Para desplegarlo como **parche de una sola fuente** en lugar de una regeneración completa, envuélvalo primero con `generate_single_resource.py font --name medium_font --font orbitron_14.fnt --manifest ...` (la salida sin procesar de `ttf_to_fnt.py` no es un parche desplegable: le falta la cabecera del parche) y continúe en el [paso 2 de "Updating a single icon or font"](#2-desplegar-en-la-tarjeta-sd) más abajo.

También se incluyen: `font_c_to_fnt.py`/`image_c_to_bin.py`, que convierten un archivo `.c` existente (fuente o imagen) directamente a `.fnt`/`.bin`; resultan útiles para verificar una conversión o si solo tiene el código fuente `.c` y no el `.ttf`/`.png` original.

---

## Paquetes de idioma

Las pantallas del mando se muestran **en inglés de forma predeterminada**: este idioma está siempre disponible, integrado en el firmware, y no se puede eliminar. Se pueden instalar hasta 3 idiomas adicionales a la vez (los idiomas que se entregan de serie son el francés, el español y el italiano), mediante el mismo tipo de actualización con tarjeta SD que la de los iconos/las fuentes/los colores del tema anteriores.

Consulte **[`language_packs.md`](language-packs.md)** para ver la guía completa: cambiar de idioma en el dispositivo, instalar/sustituir un paquete de idioma desde la tarjeta SD, escribir su propia traducción (restricciones del conjunto de caracteres, marcadores de posición) y solución de problemas.

## Personalizar los colores del tema

El mando tiene 4 temas ("Theme 1" a "Theme 4") y **cada uno es personalizable**: las paletas de colores se guardan junto con las imágenes y las fuentes.

**La forma más sencilla, sin herramientas en el PC:** cree un archivo de texto sin formato llamado `esp3dtheme.ini`, cópielo a la **raíz de la tarjeta SD**, inserte la tarjeta y encienda el mando. El firmware aplica los colores y se reinicia (el archivo se renombra `esp3dtheme.ok`, o `.bad` si hay un error).

El archivo contiene una sección por cada tema que quiera cambiar, y solo los colores que quiera cambiar: todo lo que no mencione conserva su valor actual:

```ini
[theme2]
accent_active = 0x00FF88
text_primary  = 0xDDDDDD

[theme4]
bg_main = 0x101020
```

La lista completa de los 26 nombres de color, con el valor predeterminado de cada tema, está en `defaults/themes_default.ini` de este kit: copie una sección de ahí como punto de partida. También existen preajustes preparados de las 4 paletas originales (`theme-1.ini` … `theme-4.ini` en el repositorio del firmware, `docs/ui_resources/`), por ejemplo para restaurar los colores predeterminados de un tema.

**Con el kit:** coloque su `esp3dtheme.ini` en su carpeta de archivos personalizados: el paso de regeneración ("Paso 2") integra los colores en `ui_resources.bin` junto con sus imágenes/fuentes personalizadas.

> Consejo: `text_on_*` (el texto dibujado sobre un botón de color, p. ej. `text_on_select`) es un color simple como cualquier otro: indíquelo explícitamente para lograr un buen contraste con el fondo `accent_*` correspondiente.

> Avanzado: los colores admiten una opacidad opcional como **último byte adicional** (`0xRRGGBBAA`, p. ej. `0x00FF004C` = verde al 30 %). Un valor `0xRRGGBB` simple significa opacidad total. La opacidad se aplica allí donde se dibuja el color (halos, velos, rellenos, bordes, texto).

---

## Personalizar los sonidos

En los mandos con zumbador, cada sonido (pulsación de tecla, clics del codificador, error, bloqueo, melodía de arranque, ...) se puede cambiar o silenciar de forma individual. El ajuste global de sonido activado/desactivado del dispositivo sigue aplicándose por encima.

**La forma más sencilla, sin herramientas en el PC:** cree un archivo de texto sin formato llamado `esp3dsound.ini`, cópielo a la **raíz de la tarjeta SD**, inserte la tarjeta y encienda el mando. El firmware aplica los sonidos y se reinicia (el archivo se renombra `esp3dsound.ok`, o `esp3dsound.bad` si hay un error; en ese caso no se cambia nada).

El archivo contiene una sección por cada sonido que quiera cambiar: cada sonido que no mencione conserva su valor actual:

```ini
# Triple beep on error
[error]
notes = 200:100, 0:50, 200:100, 0:50, 200:100

# Silent encoder in one direction
[forward]
notes = off

# New startup melody
[startup]
notes = C5:100, E5:100, G5:100, C6:300
```

Cómo escribir `notes`:

- Una lista de pares `frequency:duration` separados por comas; la duración está en milisegundos.
- La frecuencia está en Hz (de 100 a 5000) o es un nombre de nota de `C3` a `B8`, con `#` para los sostenidos (`C#5`). `0` es silencio.
- `notes = off` silencia ese sonido.
- Una línea admite como máximo 127 caracteres. Para una melodía larga, añada más líneas `notes =` en la misma sección: se concatenan con la primera.
- Los comentarios van siempre en su propia línea (`#` también es el sostenido).

Los sonidos y sus límites (lo que sea más largo lo recorta el firmware):

| Sección | Cuándo suena | Máx. |
|---|---|---|
| `forward`, `backward` | Paso del codificador, cada dirección | 1 nota, 40 ms |
| `selection` | Pulsación de botón / validación | 2 notas, 150 ms |
| `back` | Al salir de una pantalla | 2 notas, 150 ms |
| `active_item` | Valor elegido en una lista | 2 notas, 150 ms |
| `response_no` | "No" / cancelar en un diálogo | 2 notas, 150 ms |
| `error` | Error (comando rechazado, alarma, fallo) | 5 notas, 800 ms |
| `lock`, `unlock` | Bloqueo activado o acción bloqueada / bloqueo liberado | 5 notas, 800 ms |
| `wakeup` | Activación de la pantalla | 5 notas, 1 s |
| `success` | Actualización finalizada | 5 notas, 1 s |
| `startup` | Melodía de encendido | 16 notas, 3 s |

El valor predeterminado de cada sonido está en `defaults/sounds_default.ini` de este kit: copie una sección de ahí como punto de partida o para restaurar un sonido. Para probar una frecuencia antes de escribirla, envíe `[ESP250]F=<Hz> D=<ms>` al mando (una nota cada vez).

**Con el kit:** coloque su `esp3dsound.ini` en su carpeta de archivos personalizados: el paso de regeneración integra los sonidos en `ui_resources.bin` junto con sus imágenes/fuentes/colores personalizados.

---

## Referencia de las imágenes personalizables

La tabla siguiente lista todas las imágenes que puede reemplazar, su tamaño en píxeles para cada resolución de pantalla y una breve nota sobre dónde se usa. No es exhaustiva: en caso de duda, consulte la documentación de la pantalla correspondiente en `docs/` o abra simplemente la imagen original en `defaults/` para ver sus dimensiones reales.

> Los tamaños en píxeles dependen de la **resolución de pantalla** de su modelo de mando: 320×240 o 480×320. Su `ui_resources_kit/` solo contiene el `defaults/` de su propia resolución: use la columna que le corresponda.

| Imagen | 320×240 | 480×320 | Descripción |
|---|---|---|---|
| `logo.png` | 220×220 | 293×293 | Pantalla de inicio/logo |
| `read_only_s.png` | 24×24 | 32×32 | Indicador de modo de solo lectura (grblHAL) — solo blanco + transparente: el firmware lo tiñe (naranja) en la barra de estado y en la pantalla de Información |
| `take_token_b.png` | 24×24 | 32×32 | Pantalla de conexión: recuperar el control del MPG (grblHAL, modo serie + MPG) |
| `give_token_b.png` | 24×24 | 32×32 | Pantalla de conexión: ceder el control del MPG a otros emisores (grblHAL, modo serie + MPG) |
| `M3_b.png` | 40×20 | 53×27 | Botón del husillo en sentido horario (M3) |
| `M4_b.png` | 40×20 | 53×27 | Botón del husillo en sentido antihorario (M4) |
| `M5_b.png` | 40×20 | 53×27 | Botón del husillo apagado (M5) |
| `M7_b.png` | 40×20 | 53×27 | Botón de refrigerante en niebla (M7) |
| `M8_b.png` | 40×20 | 53×27 | Botón de refrigerante abundante (M8) |
| `M9_b.png` | 40×20 | 53×27 | Botón de refrigerante apagado (M9) |
| `alarm_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de alarma |
| `home_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de referenciado |
| `jog_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de jogging |
| `macros_m.png` | 24×24 | 32×32 | Menú principal: Macros |
| `remove_macro_b.png` | 24×24 | 32×32 | Pantalla de Archivos/Macros: eliminar macro |
| `changetool_m.png` | 24×24 | 32×32 | Menú principal: Cambio de herramienta |
| `change_b.png` | 24×24 | 32×32 | Pantalla de Estado/Cambio de herramienta: activar el cambio de herramienta |
| `check_s.png` | 24×24 | 32×32 | Pantalla de estado: estado del modo de comprobación |
| `door_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de puerta abierta |
| `hold_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de parada de avance |
| `idle_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de inactividad |
| `run_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de ejecución |
| `sleep_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de suspensión |
| `tools_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de cambio de herramienta |
| `alarm_off_b.png` | 24×24 | 32×32 | Pantalla de estado: botón de borrar alarma |
| `stop_jog_b.png` | 24×24 | 32×32 | Pantalla de estado: botón de detener el jogging |
| `hold_feed_b.png` | 24×24 | 32×32 | Pantalla de estado: botón de parada de avance |
| `soft_reset_b.png` | 24×24 | 32×32 | Pantalla de estado del firmware: botón de reinicio suave |
| `status_query_b.png` | 24×24 | 32×32 | Pantalla de estado del firmware: botón de consulta de estado (`?`) — de solo lectura, no actúa sobre la máquina |
| `home_b.png` | 24×24 | 32×32 | Pantalla de jogging: referenciar un eje |
| `home_all_b.png` | 24×24 | 32×32 | Pantalla de jogging: referenciar todos los ejes |
| `zero_b.png` | 24×24 | 32×32 | Pantalla de jogging/sondeo: cero del eje |
| `error_s.png` | 24×24 | 32×32 | Pantalla de estado: estado de error |
| `status_s.png` | 24×24 | 32×32 | Indicador de estado genérico |
| `settings_m.png` | 24×24 | 32×32 | Menú principal: Ajustes |
| `files_m.png` | 24×24 | 32×32 | Menú principal: Archivos |
| `jog_m.png` | 24×24 | 32×32 | Menú principal: Jogging |
| `probe_m.png` | 24×24 | 32×32 | Menú principal: Sondeo |
| `refresh_b.png` | 24×24 | 32×32 | Botón de actualizar / reenviar los comandos de inicialización |
| `information_m.png` | 24×24 | 32×32 | Menú principal: Información |
| `positions_m.png` | 24×24 | 32×32 | Menú principal: Posiciones |
| `back_b.png` | 24×24 | 32×32 | Botón de volver (varias pantallas) |
| `close_b.png` | 24×24 | 32×32 | Botón de cerrar diálogo |
| `lock_b.png` | 24×24 | 32×32 | Botón de bloqueo de la interfaz |
| `lock_s.png` | 24×24 | 32×32 | Indicador de estado de bloqueo |
| `unlock_b.png` | 24×24 | 32×32 | Botón de desbloqueo de la interfaz |
| `ok_b.png` | 24×24 | 32×32 | Botón de confirmar/Aceptar |
| `rotation_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: rotación de la pantalla |
| `palette_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: tema/paleta |
| `baud_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: velocidad de serie |
| `lock_disabled_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: ajuste de bloqueo de la interfaz |
| `scan_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: búsqueda de Bluetooth |
| `edit_b.png` | 24×24 | 32×32 | Botón de editar/modificar (varias pantallas) |
| `disconnect_serial_m.png` | 24×24 | 32×32 | Pantalla de conexión: desconectar serie |
| `serial_m.png` | 24×24 | 32×32 | Pantalla de conexión: transporte serie |
| `disconnect_ext_module_m.png` | 24×24 | 32×32 | Pantalla de conexión: desconectar módulo externo |
| `ext_module_m.png` | 24×24 | 32×32 | Pantalla de conexión: módulo externo |
| `language_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: idioma |
| `go_up.png` | 18×18 | 24×24 | Pantalla de jogging: mover hacia arriba |
| `go_down.png` | 18×18 | 24×24 | Pantalla de jogging: mover hacia abajo |
| `go_right.png` | 24×24 | 32×32 | Pantalla de jogging: mover a la derecha |
| `go_left.png` | 24×24 | 32×32 | Pantalla de jogging: mover a la izquierda |
| `go_right_cont.png` | 24×24 | 32×32 | Pantalla de jogging: movimiento continuo a la derecha |
| `go_left_cont.png` | 24×24 | 32×32 | Pantalla de jogging: movimiento continuo a la izquierda |
| `reset_b.png` | 24×24 | 32×32 | Pantalla de Ajustes: restablecer los ajustes |
| `factory_b.png` | 24×24 | 32×32 | Pantalla de Ajustes: reiniciar en la aplicación Factory |
| `generic_img.png` | 24×24 | 32×32 | Imagen de marcador de posición (también define el tamaño estándar de los iconos) |
| `play_b.png` | 24×24 | 32×32 | Pantalla de estado: reanudar/inicio de ciclo |
| `pause_b.png` | 24×24 | 32×32 | Pantalla de estado: parada de avance/pausa |
| `stop_b.png` | 24×24 | 32×32 | Pantalla de estado: detener |
| `up_down_b.png` | 24×24 | 32×32 | Botón de alternar/conmutar modo |
| `connect_telnet_b.png` | 24×24 | 32×32 | Pantalla de conexión: conectar telnet/servidor (WiFi) |
| `disconnect_telnet_b.png` | 24×24 | 32×32 | Pantalla de conexión: desconectar telnet/servidor (WiFi) |
| `wifi_s.png` | 24×24 | 32×32 | Pantalla de conexión: WiFi conectado |
| `no_wifi_s.png` | 24×24 | 32×32 | Pantalla de conexión: WiFi desconectado |
| `scan_wifi_b.png` | 24×24 | 32×32 | Pantalla de Ajustes: buscar redes WiFi |
| `scan_server_b.png` | 24×24 | 32×32 | Pantalla de Ajustes: buscar telnet/servidor |
| `bluetooth_m.png` | 24×24 | 32×32 | Pantalla de conexión: transporte Bluetooth |
| `bluetooth_ble_m.png` | 24×24 | 32×32 | Pantalla de conexión: transporte Bluetooth BLE |
| `connect_bt_b.png` | 24×24 | 32×32 | Pantalla de conexión: conectar Bluetooth |
| `disconnect_bt_b.png` | 24×24 | 32×32 | Pantalla de conexión: desconectar Bluetooth |
| `sound_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: sonido/pitido |
| `no_sound_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: sonido desactivado |
| `light_m.png` | 24×24 | 32×32 | Pantalla de Ajustes: retroiluminación/LED |
| `arrow_up_b.png` | 24×24 | 32×32 | Pantalla de estado del firmware: desplazar hacia arriba |
| `arrow_down_b.png` | 24×24 | 32×32 | Pantalla de estado del firmware: desplazar hacia abajo |
| `snowflake_mini_b.png` | 18×18 | 24×24 | Pantalla de estado: vista de anulación del husillo/refrigerante |
| `bar_progress_mini_b.png` | 18×18 | 24×24 | Pantalla de estado: vista del progreso del trabajo |
| `code_mini_b.png` | 18×18 | 24×24 | Pantalla de estado: vista de G-code/intérprete |
| `gauge_high_mini_b.png` | 18×18 | 24×24 | Pantalla de estado: vista de anulación de rápido |
| `sliders_mini_b.png` | 18×18 | 24×24 | Pantalla de estado: vista de anulación de avance/husillo |

Algunas imágenes solo existen para una combinación concreta de firmware y transporte (por ejemplo, `logo.png` difiere entre las compilaciones de grblHAL y FluidNC, las imágenes `bluetooth_*`/`connect_bt_b`/`disconnect_bt_b`/`scan_m` solo existen en las compilaciones de Bluetooth, `wifi_s`/`no_wifi_s`/`scan_wifi_b`/`connect_telnet_b` solo en las compilaciones de WiFi). Su carpeta `defaults/` solo contiene las imágenes que se aplican realmente a su compilación de firmware.

---

## Actualizar un solo icono o fuente (parche individual rápido)

Si solo necesita cambiar **una imagen** (por ejemplo, solo el logotipo) sin volver a compilar todo el `ui_resources.bin`, puede usar en su lugar un parche individual.

### 1. Generar el archivo del parche

Desde la carpeta `ui_resources_kit/`:

```bash
# For an image (e.g. logo.png → logo.bin)
python generate_single_resource.py image \
    --name logo \
    --png my_logo.png \
    --manifest ui_resources_manifest_*.json \
    --out logo.bin

# For a font (e.g. small font → small_font.fnt)
python generate_single_resource.py font \
    --name small_font \
    --c my_font.c \
    --manifest ui_resources_manifest_*.json \
    --out small_font.fnt
```

Para ver la lista de nombres de recursos disponibles: `python generate_single_resource.py list --manifest ui_resources_manifest_*.json`

### 2. Desplegar en la tarjeta SD

Cree una carpeta llamada `esp3dres` en la **raíz** de la tarjeta SD y copie el/los archivo(s) en su interior:

```
SD card:
└── esp3dres/
    └── logo.bin
```

Se pueden colocar varios archivos a la vez — todos se aplican en el mismo ciclo de arranque.

### 3. Inserte la tarjeta y encienda el equipo

El mando detecta los archivos del parche y muestra la pantalla de progreso, igual que en una actualización completa de recursos. Tras aplicarlos, cada archivo se renombra a `.ok` (éxito) o `.bad` (fallo). El mando se reinicia automáticamente.

> ⚠️ Los parches individuales tienen **menor prioridad** que una actualización completa de `ui_resources.bin`: si están presentes ambos, se ejecuta primero la actualización completa (requiere un reinicio completo por cada tipo de actualización).

---

## Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| El script se niega a generar el archivo, mensaje "dimension mismatch" | Su imagen no tiene las mismas dimensiones que la original | Redimensione su imagen para que coincidan exactamente |
| El script se niega, mensaje "bpp mismatch" | Su fuente personalizada no tiene el formato de color correcto | Vuelva a generar la fuente con las mismas opciones que la original |
| Tras reiniciar, el archivo pasó a llamarse `ui_resources.bad` | Se produjo un error al escribir (tarjeta SD defectuosa, archivo dañado) | Copie de nuevo el archivo `ui_resources.bin` a la tarjeta e inténtelo otra vez |
| Los iconos/fuentes no cambian en absoluto | El archivo `ui_resources.bin` no está en la raíz de la tarjeta SD o está mal nombrado | Compruebe la ubicación y el nombre exacto del archivo |
| El archivo pasó a llamarse `ui_resources.bad` y no cambió nada en la pantalla | El archivo se creó con un kit para otra variante o versión de firmware | Use el kit que se entrega con **su** firmware instalado actualmente (la variante y la versión aparecen en el `README.md` del kit) |
