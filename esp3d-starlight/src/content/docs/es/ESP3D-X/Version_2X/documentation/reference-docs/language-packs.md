---
title: "Paquetes de idioma"
---

Esta guía explica cómo cambiar el idioma de la pantalla del mando, instalar o sustituir un idioma mediante una tarjeta SD y escribir su propia traducción.

---

## Idiomas disponibles

Las pantallas del mando se muestran **en inglés de forma predeterminada** — esto está integrado en el firmware y siempre está disponible, incluso si se elimina o se daña cualquier otro idioma.

Se pueden instalar hasta **3 idiomas adicionales** a la vez. **Francés, español e italiano** se incluyen de forma predeterminada con el firmware.

---

## Cambio de idioma en el dispositivo

1. Vaya a **Settings → Language**.
2. La lista muestra el inglés y todos los idiomas instalados actualmente.
3. Seleccione un idioma y pulse el botón **Set/Select**.

El cambio se aplica de inmediato — no es necesario reiniciar. Si cambia de opinión, basta con volver a abrir la misma pantalla y elegir otro idioma (el inglés siempre está en la lista).

Un botón **Refresh** en esta pantalla vuelve a leer los idiomas instalados — resulta útil justo después de instalar un nuevo paquete desde la tarjeta SD, sin salir y volver a entrar.

---

## Instalación o sustitución de un idioma mediante la tarjeta SD

> ⚠️ Este método requiere un mando con ranura para tarjeta SD.

1. Consiga un archivo `ui_<code>.lng` para el idioma que desee — por ejemplo `ui_de.lng` para el alemán. Es un archivo de texto sin formato que lista los textos de los menús traducidos (vea [Cómo crear su propia traducción](#cómo-crear-su-propia-traducción) más abajo si va a escribir una).
2. Cópielo en la **raíz** de la tarjeta SD (no en una subcarpeta).
3. Inserte la tarjeta y encienda el mando. La pantalla muestra que hay una actualización en curso y después el dispositivo se reinicia automáticamente.
4. Tras el reinicio, el archivo se renombra:
   - `ui_de.ok` si todo ha ido bien,
   - `ui_de.bad` si había algún problema con el archivo (vea [Solución de problemas](#solución-de-problemas) más abajo).
5. Abra **Settings → Language** para seleccionar el idioma recién instalado.

**¿Qué ranura utiliza?** Cada archivo `.lng` apunta a una de las 3 ranuras de idioma (declarado dentro del propio archivo, vea `target_slot` más abajo). Instalar un nuevo paquete en una ranura **sustituye** al idioma que haya actualmente en ella — por ejemplo, instalar un paquete alemán en la misma ranura que el paquete francés predeterminado sustituye el francés por el alemán. El inglés nunca se ve afectado, ya que no se almacena en ninguna ranura.

**Instalar varios idiomas a la vez:** puede colocar hasta 3 archivos `.lng` en la tarjeta SD al mismo tiempo (uno por ranura) — todos se aplican durante el mismo reinicio.

---

## Cómo crear su propia traducción

Punto de partida: el archivo de plantilla `tools/language_packs/template.lng` del repositorio del firmware. Lista todos los textos traducibles (unas 170 entradas) con su valor predeterminado en inglés, listos para traducirse. También hay una referencia del formato completamente comentada en `docs/ui_resources/ui_lang.lng.example`.

### Estructura del archivo

```ini
[info]
code=de
name=Deutsch
target_slot=1

[translations]
l_0=Deutsch
l_1=Einstellungen
```

- **`[info]`**
  - `code` — un código de idioma corto (p. ej. `de`, `pt`, `nl`). Es lo que se escribe en el nombre del archivo (`ui_<code>.lng`) y lo que se guarda como idioma activo.
  - `name` — el nombre que se muestra en la lista de **Settings → Language** (p. ej. `Deutsch`).
  - `target_slot` — cuál de las 3 ranuras disponibles ocupa este paquete: **1, 2 o 3**. Elija una ranura que no la utilice ya un idioma que desee conservar (los valores predeterminados incluidos son francés = 1, español = 2, italiano = 3).
- **`[translations]`** — una línea por texto, `l_<id>=<texto traducido>`. No es obligatorio traducir todas las líneas: cualquier línea que se omita (o se elimine) vuelve al texto en inglés en el dispositivo — nunca se verá una etiqueta rota o en blanco.

### Reglas y restricciones

- **Conserve los marcadores de posición `%d`, `%s`, `%c` exactamente como aparecen** en el texto en inglés y en el mismo orden — el firmware los completa en tiempo de ejecución con un número, un texto o una letra (por ejemplo, un número de herramienta o un número de errores). Si una línea traducida no tiene exactamente los mismos marcadores de posición que el texto en inglés, el firmware la ignora y muestra el texto en inglés (así, un error nunca puede bloquear el mando, aunque esa línea se queda en inglés).
- **El conjunto de caracteres está limitado** a lo que admite la fuente en pantalla del mando: letras, dígitos y signos de puntuación estándar (ASCII), el signo de grado, la `¡` y la `¿` invertidas y las letras latinas acentuadas que se usan en francés/español/alemán/italiano/portugués (à, é, ü, ñ, ç, ...). Los caracteres que están fuera de este conjunto — como las ligaduras `œ`/`æ`, las comillas angulares «», las comillas curvas «inteligentes» o los sistemas de escritura no latinos (cirílico, chino, árabe, ...) — no tienen un símbolo equivalente en pantalla y no se mostrarán correctamente. Use comillas y apóstrofes rectos normales.
- **Las secuencias de escape** `\n` (salto de línea), `\t` (tabulador), `\r` y `\\` están admitidas en el texto traducido, igual que en el origen en inglés.
- **Mantenga las traducciones razonablemente cortas.** Los botones y las etiquetas tienen poco espacio en la pantalla pequeña del mando; una traducción mucho más larga que el original en inglés puede recortarse con `...`.
- **Los IDs (`l_<id>`) son fijos** — nunca los renumere ni los reutilice usted mismo. Si actualiza un paquete existente después de una actualización del firmware, vuelva a descargar el `template.lng` actual para ver los ids añadidos recientemente en lugar de adivinar números.

### Comprobar el resultado

Los tres paquetes incluidos — `resources/lang/ui_fr.lng`, `ui_es.lng`, `ui_it.lng` en el repositorio del firmware — son ejemplos completos y funcionales que puede abrir como referencia (formato, secuencias de escape, longitud de línea en la práctica).

---

## Solución de problemas

| Síntoma | Causa probable | Solución |
|---|---|---|
| El archivo pasa a ser `ui_<code>.bad` tras el reinicio | Falta `target_slot`, está fuera de rango (debe ser 1-3) o ya está usado incorrectamente; falta `code`/`name`; el archivo no tiene líneas de traducción válidas; o el archivo supera el tamaño fijo del paquete (8 KB) | Compruebe que la sección `[info]` esté completa y que `target_slot` sea 1, 2 o 3; elimine comentarios o entradas innecesarias si el archivo es demasiado grande |
| El nuevo idioma no aparece en **Settings → Language** | El archivo no se renombró a `.ok` (en su lugar es `.bad`) o el archivo no está en la raíz de la tarjeta SD | Compruebe el resultado del renombrado; asegúrese de que el archivo esté directamente en la raíz de la tarjeta, no en una subcarpeta |
| Algunas etiquetas siguen en inglés después de cambiar de idioma | El paquete instalado no incluye una traducción para ese texto concreto (falta una línea `l_<id>`) | Comportamiento esperado — un paquete parcial siempre vuelve al inglés para todo lo que no traduce; añada la(s) línea(s) que falten si quiere que se traduzca |
| El texto se ve mal o falta en pantalla (cajas en blanco, caracteres incorrectos) | La traducción usa un carácter que la fuente del mando no admite (vea [la restricción del conjunto de caracteres](#reglas-y-restricciones)) | Sustituya el carácter no admitido por un equivalente ASCII normal |
| El texto de un botón o una etiqueta se recorta con `...` | La traducción es visiblemente más larga que el original en inglés y no cabe en el espacio disponible | Acorte la traducción |

---

## Véase también

- [`ui_resources_customization.md`](ui-resources-customization.md) — personalización de iconos, fuentes y colores del tema (mismo mecanismo de actualización mediante tarjeta SD, misma partición `ui_resources`).
- `docs/ui_resources/ui_lang.lng.example` — referencia del formato `.lng` completamente comentada.
- `docs/ui_resources/development.md`, sección "Language packs (LNG1 blobs)" — referencia técnica/interna (distribución de la partición, mecanismo de asignación de ids) para desarrolladores de firmware.
