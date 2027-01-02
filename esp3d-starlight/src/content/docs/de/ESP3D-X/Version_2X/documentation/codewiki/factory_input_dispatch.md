---
title: "factory_input_dispatch"
---

# factory_input_dispatch

## Einführung

Das Modul `factory_input_dispatch` ist das **vereinheitlichte Eingangs-Gateway** für die Factory-Recovery-Anwendung. Es stellt eine dünne Abstraktionsschicht bereit, die alle physischen und virtuellen Eingabeereignisse — Hardware-Tasten, Drehgeber und Touchscreen-Tipps — in einen einzigen, auf `button_id_t` basierenden Aktionsstrom normalisiert, der vom Menüsystem verarbeitet wird.

Zwei Funktionen bilden das gesamte Modul:

| Funktion | Rolle |
|---|---|
| `dispatch_button(button_id_t)` | Bildet eine logische Tasten-ID auf eine Menüoperation ab |
| `touch_hint_hit_test(int x, int y)` | Bildet rohe Touch-Koordinaten auf eine logische Tasten-ID ab |

Das Modul ist zustandslos; es hält keine eigenen Daten und ist direkt in der `Factory/main/main.c` jedes Boards implementiert. Es ist in allen 11 unterstützten Boards der Factory-Anwendung vorhanden.

---

## Position in der Factory-Anwendung

Die Factory-Recovery-Anwendung ist eine eigenständige ESP-IDF-Anwendung, die in der Partition `factory` liegt. Sie hat keine Abhängigkeit von LVGL, FreeRTOS-Tasks oder dem Haupt-Firmware-Stack. Die gesamte Benutzeroberfläche wird direkt über das Modul `gfx` mit rohen Pixeloperationen gezeichnet.

```mermaid
graph TD
    subgraph Factory-Anwendung
        APP[app_main]
        DISP[factory_input_dispatch<br/>dispatch_button · touch_hint_hit_test]
        MENU[factory_menu_system<br/>menu_move · menu_select]
        ACTIONS[factory_update_actions<br/>execute_selected_action]
        GFX[factory_graphics<br/>gfx_* · draw_*]
        VFB[factory_visual_feedback<br/>draw_button_hint_pressed<br/>draw_button_hints]
    end

    subgraph Hardware-Treiber
        BTN[factory_buttons<br/>button_wait_press]
        ENC[factory_encoder<br/>encoder_read]
        TCH[factory_touch<br/>touch_read]
        BUZ[factory_buzzer<br/>buzzer_beep_short]
    end

    APP -->|Encoder-Delta| MENU
    APP -->|button_id_t| DISP
    APP -->|Touch-Koordinaten| DISP
    DISP -->|menu_move| MENU
    DISP -->|ausführen| ACTIONS
    ACTIONS --> GFX
    MENU --> GFX
    APP --> VFB
    BTN --> APP
    ENC --> APP
    TCH --> APP
    VFB --> BUZ

    style DISP fill:#2a4a7f,color:#fff,stroke:#4a7abf
```

Für den weiteren Kontext der Factory-Anwendung — einschließlich OTA-Update-Aktionen, der Prüfung von SD-Dateien und der Menü-Zeichen-Pipeline — siehe [factory_app_entry.md](factory_app_entry.md).

---

## Architektur

### Multiplexing der Eingaben

Die Factory-Hauptschleife fragt in jedem Durchlauf drei Eingabequellen ab. Sie laufen in `dispatch_button()` zusammen:

```mermaid
graph LR
    ENC["Drehgeber<br/>encoder_read()"]
    BTN["Physische Tasten<br/>button_wait_press(100ms)"]
    TCH["Touchscreen<br/>touch_read()"]

    subgraph factory_input_dispatch
        HIT["touch_hint_hit_test(x,y)"]
        DISP["dispatch_button(btn)"]
    end

    MENU["menu_move(±1)"]
    ACT["execute_selected_action()"]

    ENC -- "CW → -1<br/>CCW → +1" --> MENU
    BTN -- "button_id_t" --> DISP
    TCH -- "x, y" --> HIT
    HIT -- "button_id_t oder BTN_NONE" --> DISP
    DISP -- "BTN_1 / BTN_2" --> MENU
    DISP -- "BTN_3" --> ACT
```

> **Warum umgeht der Encoder `dispatch_button()`?**
> Der Encoder gibt ein vorzeichenbehaftetes Delta zurück (positiv = CW, negativ = CCW), das die Richtung bereits kodiert. Eine Umrechnung über einen `button_id_t` würde eine zweistufige Übersetzung erfordern, ohne einen Nutzen zu bringen. `menu_move()` wird direkt aufgerufen und erreicht dieselbe Aufrufstelle, die `dispatch_button()` erreichen würde.

---

## Funktionen

### `dispatch_button`

```c
static void dispatch_button(button_id_t btn);
```

Ordnet eine logische Button-Kennung einem Menüvorgang zu. Dies ist die einzige Aufrufstelle, die `menu_move()` und `execute_selected_action()` aus den Pfaden der physischen und virtuellen Buttons erreicht.

**Parameter**

| Parameter | Typ | Beschreibung |
|---|---|---|
| `btn` | `button_id_t` | Logische Button-Kennung. Werte: `BTN_1`, `BTN_2`, `BTN_3`, `BTN_NONE` |

**Zuordnungstabelle**

| Wert von `btn` | Vorgang | Wirkung |
|---|---|---|
| `BTN_1` | `menu_move(-1)` | Auswahl nach oben bewegen (springt zum letzten Eintrag) |
| `BTN_2` | `menu_move(+1)` | Auswahl nach unten bewegen (springt zum ersten Eintrag) |
| `BTN_3` | `execute_selected_action()` | Aktuelle Auswahl bestätigen |
| `BTN_NONE` | *(keine Aktion)* | Wird stillschweigend ignoriert |

**Implementierung (identisch auf allen Boards)**

```c
static void dispatch_button(button_id_t btn)
{
    switch (btn) {
        case BTN_1:
            menu_move(-1);  /* Up */
            break;
        case BTN_2:
            menu_move(+1);  /* Down */
            break;
        case BTN_3:
            execute_selected_action();
            break;
        default:
            break;
    }
}
```

**Aufrufstellen**

1. **Physischer Button-Pfad** — wird einmal pro Durchlauf der Hauptschleife mit einem Timeout von 100 ms aufgerufen:
   ```c
   dispatch_button(button_wait_press(100));
   ```
2. **Touch-Pfad** — wird nach dem Hit-Test und der visuellen/akustischen Rückmeldung aufgerufen:
   ```c
   button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
   if (vbtn != BTN_NONE) {
       draw_button_hint_pressed(vbtn);
       buzzer_beep_short();
       vTaskDelay(pdMS_TO_TICKS(80));
       draw_button_hints();
       dispatch_button(vbtn);
   }
   ```

---

### `touch_hint_hit_test`

```c
static button_id_t touch_hint_hit_test(int x, int y);
```

Wandelt ein rohes Touchscreen-Koordinatenpaar in eine logische `button_id_t` um, indem geprüft wird, ob der Tipp in eine der drei virtuellen Button-Zonen am unteren Rand des Bildschirms liegt.

**Parameter**

| Parameter | Typ | Beschreibung |
|---|---|---|
| `x` | `int` | Horizontale Touch-Koordinate in logischen Canvas-Pixeln |
| `y` | `int` | Vertikale Touch-Koordinate in logischen Canvas-Pixeln |

**Rückgabewerte**

| Rückgabewert | Bedingung |
|---|---|
| `BTN_NONE` | `y < BTN_HINT_BASE_Y` — der Tipp liegt über der Hinweisleiste für Buttons |
| `BTN_1` | Der Tipp liegt in der Zone des linken Buttons |
| `BTN_2` | Der Tipp liegt in der Zone des mittleren Buttons |
| `BTN_3` | Der Tipp liegt in der Zone des rechten Buttons |

Die Trefferzonen erstrecken sich absichtlich über die **volle Höhe der Hinweisleiste** und nicht nur über den gezeichneten Kreis, um auf kleinen Displays zuverlässige Touch-Ziele zu erhalten.

---

## Hit-Test-Algorithmus: zwei Varianten

Die Funktion `touch_hint_hit_test` hat zwei unterschiedliche Strategien zur Berechnung der Grenzen, die zur Compile-Zeit anhand der Bildschirmgeometrie des jeweiligen Boards ausgewählt werden. Beide nutzen dasselbe `BTN_HINT_BASE_Y`-Tor für die Y-Achse.

### Variante A — Aufteilung in gleiche Drittel (Hochformat / schmale Bildschirme)

Wird auf Boards verwendet, deren Display-Canvas **≤ 320 px breit** ist (Hochformat).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    int col_w = SCREEN_WIDTH / 3;
    if (x < col_w)          { return BTN_1; }
    else if (x < 2 * col_w) { return BTN_2; }
    else                    { return BTN_3; }
}
```

Auf einer 320 px breiten Leinwand liegen die drei Symbolmitten (`BTN_HINT_CX1/2/3`) bei x = 60, 160, 260 px. Die gleich großen Drittel-Spalten (0–106, 107–213, 214–320) umschließen jedes Symbol eng — die einfache Teilung ist genau genug.

### Variante B — Aufteilung am Mittelpunkt zwischen den Mitten (breite / Querformat-Bildschirme)

Wird auf Boards verwendet, deren Anzeigeleinwand **> 400 px breit** ist (Querformat-Display oder breites gedrehtes Panel).

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    /* Column boundaries are the midpoints between the actual button centres.
     * On wide landscape canvases the icons cluster around screen centre
     * (BTN_HINT_CX1/2/3), so splitting the full screen width into thirds
     * maps BTN_1 and BTN_3 into the wrong (middle) column. */
    int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
    int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
    if (x < boundary_1_2)       { return BTN_1; }
    else if (x < boundary_2_3)  { return BTN_2; }
    else                        { return BTN_3; }
}
```

Auf einer 800 px breiten Leinwand liegen die Symbolmitten bei x = 300, 400, 500 px — alle im mittleren 25 % des Bildschirms. Eine naive 1/3-Teilung (Grenzen bei 267 und 533 px) würde BTN_1 und BTN_3 in der mittleren Spalte zusammendrücken. Mittelpunktgrenzen (350 und 450 px) halten jede Zone mittig auf ihrem Symbol.

### Warum der feste Versatz von ±100 px die Wahl des Algorithmus bestimmt

Alle Boards definieren die Symbolmitten mit derselben Formel:

```c
#define BTN_HINT_CX1  (SCREEN_WIDTH / 2 - 100)
#define BTN_HINT_CX2  (SCREEN_WIDTH / 2)
#define BTN_HINT_CX3  (SCREEN_WIDTH / 2 + 100)
```

Die gesamte Ausdehnung von 200 px ist unabhängig von der Bildschirmbreite fest. Auf einem Hochkant-Canvas mit 272 px (Boards der Variante A) erstrecken sich die Symbole über fast die gesamte Breite; auf einem Querformat-Canvas mit 800 px (Boards der Variante B) nehmen sie nur die mittleren 25 % ein, wodurch die Aufteilung in 1/3 geometrisch falsch ist.

### Variantenauswahl nach Board

```mermaid
graph TD
    W{Bildschirmbreite}
    W -->|"≤ 320 px (Hochformat)"| VA["Variante A<br/>SCREEN_WIDTH / 3"]
    W -->|"> 400 px (breit/Querformat)"| VB["Variante B<br/>Mitte zwischen den Symbolmittelpunkten"]

    VA --> BA[esp32_3248s035c<br/>320 × 480]
    VA --> BB[esp32_3248s035r<br/>320 × 480]
    VA --> BC[esp32s3_4827s043c<br/>272 × 480]

    VB --> BD[esp32s3_8048s043c]
    VB --> BE[esp32s3_8048s050c]
    VB --> BF[esp32s3_8048_touch_lcd_7]
    VB --> BG[esp32s3_8048s070c]
    VB --> BH[esp32s3_bzm_tft35_gt911]
    VB --> BI[esp32s3_hmi43v3]
    VB --> BJ[esp32s3_zx3d50ce02s_usrc_4832]
    VB --> BK[pibot_pendant_v1_0]
```

---

## Geometrie der Button-Hinweisleiste

Die drei virtuellen Button-Zonen teilen sich ein gemeinsames Layout. Die Konstanten werden nach dem Board skaliert (Kreisradius und Schriftgröße unterscheiden sich), aber die topologischen Beziehungen sind über alle Boards hinweg identisch.

```
┌─────────────────────────────────────────────┐  ← y = 0 (screen top)
│                                             │
│               Menu items                   │
│                                             │
├─────────────────────────────────────────────┤  ← STATUS_Y - 7 (separator)
│              Status message                 │
├─────────────────────────────────────────────┤  ← BTN_HINT_BASE_Y (separator)
│                                             │
│   [↑ BTN_1]       [↓ BTN_2]       [✓ BTN_3]│
│                                             │
└─────────────────────────────────────────────┘  ← y = SCREEN_HEIGHT
      CX1               CX2              CX3
 (WIDTH/2 - 100)    (WIDTH/2)     (WIDTH/2 + 100)
```

| Konstante | Formel | Beschreibung |
|---|---|---|
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Y-Koordinate der Trennlinie |
| `BTN_HINT_H` | `2 * BTN_CIRCLE_R + 9` | Gesamthöhe der Hinweisleiste |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | Vertikaler Mittelpunkt aller drei Symbolkreise |
| `BTN_HINT_CX1` | `SCREEN_WIDTH / 2 - 100` | Mittelpunkt-X von BTN_1 (Pfeil nach oben) |
| `BTN_HINT_CX2` | `SCREEN_WIDTH / 2` | Mittelpunkt-X von BTN_2 (Pfeil nach unten) |
| `BTN_HINT_CX3` | `SCREEN_WIDTH / 2 + 100` | Mittelpunkt-X von BTN_3 (Häkchen) |

**Board-spezifischer Kreisradius (`BTN_CIRCLE_R`)**

| Board-Gruppe | `BTN_CIRCLE_R` | `FONT_WIDTH` × `FONT_HEIGHT` |
|---|---|---|
| esp32_3248s035c / esp32_3248s035r | 27 px | 11 × 21 |
| esp32s3_4827s043c | 22 px | 8 × 16 |
| esp32s3_8048* / pibot_pendant_v1_0 | 30 px | 12 × 24 |

---

## Datenfluss

### Vollständige Eingabe-Pipeline

```mermaid
sequenceDiagram
    participant HW as Hardware (Encoder/Tasten/Touch)
    participant MAIN as app_main-Abfragezyklus
    participant HIT as touch_hint_hit_test
    participant DISP as dispatch_button
    participant NAV as menu_move
    participant ACT as execute_selected_action
    participant VFB as Visuelles + akustisches Feedback

    Note over MAIN: Jede Abfrageiteration

    HW->>MAIN: encoder_read() gibt vorzeichenbehaftete Differenz zurück
    alt delta != 0
        MAIN->>NAV: menu_move(±1) - direkt, umgeht dispatch_button
    end

    HW->>MAIN: button_wait_press(100ms) gibt btn zurück
    MAIN->>DISP: dispatch_button(btn)
    alt BTN_1 oder BTN_2
        DISP->>NAV: menu_move(±1)
    else BTN_3
        DISP->>ACT: execute_selected_action()
    end

    HW->>MAIN: touch_read() gibt (x, y, pressed) zurück
    alt pressed and not touch_was_pressed
        MAIN->>HIT: touch_hint_hit_test(x, y)
        HIT-->>MAIN: button_id_t
        alt vbtn != BTN_NONE
            MAIN->>VFB: draw_button_hint_pressed(vbtn)
            MAIN->>VFB: buzzer_beep_short()
            MAIN->>MAIN: vTaskDelay(80ms)
            MAIN->>VFB: draw_button_hints()
            MAIN->>DISP: dispatch_button(vbtn)
        end
    end
    MAIN->>MAIN: touch_was_pressed = touch.pressed
```

### Sequenz der Rückmeldung bei Touch-Betätigung

Wenn ein Touch-Ereignis eine gültige `button_id_t` erzeugt, fügt die Hauptschleife vor dem Dispatch eine visuelle und akustische Rückmeldung ein. Dies stellt sicher, dass der Benutzer die Bestätigung sieht und hört, auch wenn die anschließende Aktion (z. B. das Flashen der Firmware) mehrere Sekunden dauert.

```mermaid
sequenceDiagram
    participant APP as Hauptschleife
    participant VFB as Visuell + Buzzer
    participant DISP as dispatch_button

    APP->>VFB: draw_button_hint_pressed(vbtn)
    Note right of VFB: Kreis auf BTN_PRESSED_COLOR umfärben
    APP->>VFB: buzzer_beep_short()
    Note right of VFB: kurzes hörbares Klickgeräusch
    APP->>APP: vTaskDelay(80ms)
    Note right of APP: gedrückte Farbe sichtbar halten
    APP->>VFB: draw_button_hints()
    Note right of VFB: normalen Farben wiederherstellen
    APP->>DISP: dispatch_button(vbtn)
    Note right of DISP: Aktion ausführen
```

---

## Board-Fähigkeitsmatrix

Nicht alle Boards sind mit allen Eingabeperipherie-Geräten bestückt. Der Code zur Eingabe-Dispatch ist überall identisch; nicht bestückte Peripheriegeräte erhalten in `hw_config.h` den Wert `GPIO_NUM_NC` und werden auf Treiberebene zu stillen No-ops.

| Board | Physische Tasten | Encoder | Buzzer | Touch | Hit-Test-Variante |
|---|---|---|---|---|---|
| `esp32_3248s035c` | — | — | — | ✓ XPT2046 | A |
| `esp32_3248s035r` | — | — | — | ✓ XPT2046 | A |
| `esp32s3_4827s043c` | — | — | — | ✓ | A |
| `esp32s3_8048s043c` | — | — | — | ✓ | B |
| `esp32s3_8048s050c` | — | — | — | ✓ | B |
| `esp32s3_8048_touch_lcd_7` | — | — | — | ✓ | B |
| `esp32s3_8048s070c` | — | — | — | ✓ | B |
| `esp32s3_bzm_tft35_gt911` | — | — | — | ✓ GT911 | B |
| `esp32s3_hmi43v3` | — | — | — | ✓ | B |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | ✓ | B |
| `pibot_pendant_v1_0` | ✓ GPIO | ✓ GPIO | ✓ GPIO | ✓ | B |

`pibot_pendant_v1_0` ist das einzige Board, das mit allen Eingabeperipherie-Geräten bestückt ausgeliefert wird. Auf allen anderen Boards sind die virtuellen Touch-Tasten die einzige Navigationsmethode.

---

## Touch-Entprellung

Die Hauptschleife verwaltet eine einzige Zustandsvariable `bool touch_was_pressed`. `dispatch_button()` wird nur bei der **steigenden Flanke** des Touch-Signals ausgelöst — dem Übergang von nicht-gedrückt zu gedrückt — und verhindert so einen wiederholten Dispatch bei gehaltener oder verharrter Berührung.

```c
bool touch_was_pressed = false;

while (1) {
    /* ... encoder and button polling ... */

    touch_point_t touch = touch_read();
    if (touch.pressed && !touch_was_pressed) {
        button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
        if (vbtn != BTN_NONE) {
            /* feedback + dispatch */
        }
    }
    touch_was_pressed = touch.pressed;  /* update edge-detect state */
}
```

## Integration mit benachbarten Modulen

`factory_input_dispatch` ist eine reine **Brücke**. Sie enthält keine Geschäftslogik jenseits der Dispatch-Tabelle und der Hit-Test-Geometrie. Die gesamte Arbeit wird an die folgenden Module delegiert.

| Aufgerufene Funktion | Modul | Zweck |
|---|---|---|
| `menu_move(direction)` | [factory_menu_system.md](factory_menu_system.md) | Auswahlcursor vor- oder zurückbewegen und neu zeichnen |
| `execute_selected_action()` | [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | Die Aktion für den aktuell ausgewählten Menüpunkt ausführen |
| `draw_button_hint_pressed(btn)` | [factory_visual_feedback.md](factory_visual_feedback.md) | Die Farbe eines virtuellen Button-Kreises ändern, um einen Druck anzuzeigen |
| `draw_button_hints()` | [factory_visual_feedback.md](factory_visual_feedback.md) | Alle drei virtuellen Button-Kreise in den normalen Farben neu zeichnen |
| `buzzer_beep_short()` | [factory_snapshot.md](factory_snapshot.md) | Einen kurzen Bestätigungston ausgeben |
| `button_wait_press(ms)` | [physical_inputs.md](physical_inputs.md) | Kurz blockieren und `button_id_t` von den physischen GPIO-Buttons zurückgeben |
| `encoder_read()` | [physical_inputs.md](physical_inputs.md) | Nicht blockierendes Lesen der Positionsänderung des Drehgebers |
| `touch_read()` | [bsp_touch_controllers.md](bsp_touch_controllers.md) | Nicht blockierendes Lesen des aktuellen Touchpunkts |

---

## Design-Vorgaben

- **Single-Threaded**: Die gesamte Factory-Anwendung läuft in `app_main` in einem einzigen FreeRTOS-Task. Es gibt keine ISRs und keine Hintergrund-Tasks, die Eingaben dispatchen; alles wird in der Hauptschleife abgefragt.
- **Abfragefenster von 100 ms für Buttons**: `button_wait_press(100)` blockiert pro Iteration für bis zu 100 ms. Auf diese Weise werden physische Buttons entprellt, ohne dass das Abfragen von Encoder und Touch träge wird.
- **Touch-Erkennung an der steigenden Flanke**: `dispatch_button()` wird nur beim Beginn des Drucks aufgerufen, nicht während des Gedrückthalten, und zwar über die Edge-Detect-Variable `touch_was_pressed`.
- **Keine LVGL-Abhängigkeit**: Die Factory-App zeichnet direkt über `gfx_*`-Primitive. Es gibt keine LVGL-Event-Callbacks, keine Synchronisationsanforderungen für Tasks und keine Timer-Vorgaben.
- **Zustandloses Modul**: Weder `dispatch_button` noch `touch_hint_hit_test` halten statische Variablen. Der gesamte Menüstatus gehört zu `factory_menu_system`.
- **Feedback vor der Aktion**: Visuelles und akustisches Feedback werden ausgegeben und die Verzögerung von 80 ms läuft ab, bevor `dispatch_button()` aufgerufen wird. So ist sichergestellt, dass der Benutzer eine Bestätigung erhält, selbst wenn die anschließende Aktion länger blockiert.
