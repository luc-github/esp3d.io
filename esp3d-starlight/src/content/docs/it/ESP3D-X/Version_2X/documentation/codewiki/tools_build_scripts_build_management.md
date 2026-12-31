---
title: "Gestione della build — Script di build"
---

# Gestione della build — Script di build

## Introduzione

Il modulo `tools_build_scripts_build_management` è il livello di orchestrazione centrale per la build, la pulizia, la convalida e la segnalazione di tutte le varianti di firmware specifiche delle schede nel progetto Pibot CNC Pendant. Fornisce sia un'interfaccia a riga di comando sia un'interfaccia terminale interattiva per gestire build di firmware ESP-IDF multi-scheda e multi-variante, imporre la coerenza delle opzioni CMake in tutti gli script di build delle schede e raccogliere report su memoria e dimensioni della flash dopo la build.

Questo modulo fa parte del toolkit più ampio [`tools_build_scripts`](tools_build_scripts.md). Per la generazione delle risorse dell'interfaccia vedi [`tools_build_scripts_ui_resources`](tools_build_scripts_ui_resources.md). Per le altre utility di build vedi [`tools_build_scripts_utilities`](tools_build_scripts_utilities.md).

---

## Architettura

Il modulo è composto da quattro script Python che lavorano insieme come una pipeline:

```mermaid
graph TD
    A["build_mgr.py\nOrchestratore"] -->|"Valida prima di ogni build"| B["validate_build_scripts.py\nControllo opzioni CMake"]
    A -->|"Distribuisce per variante"| C["boards/&lt;board&gt;/build_scripts/build_one.py\nBuilder per scheda"]
    A -->|"Analisi post-build"| D["size_report.py\nAusiliario metriche dimensioni"]
    A -->|"Dopo il completamento di tutte le build"| E["aggregate_size_summary.py\nAggregatore di riepilogo"]
    D -->|"Scrive"| F["installer/&lt;variant&gt;/size_report.txt"]
    E -->|"Legge e unisce"| F
    E -->|"Scritture"| G["installer/size_summary.txt"]
```

### Ruoli dei componenti

| Script | Ruolo |
|---|---|
| `build_mgr.py` | Orchestratore di primo livello: CLI e modalità interattiva, individuazione delle varianti, invio delle build, generazione del riepilogo |
| `validate_build_scripts.py` | Controllo preventivo della build: verifica che `ROOT_CMAKE_OPTIONS` in `variants.py` di ogni scheda sia coerente con il `CMakeLists.txt` principale |
| `size_report.py` | Helper post-build: esegue `idf.py size`, analizza i risultati (JSON con fallback testuale), scrive report per ogni variante |
| `aggregate_size_summary.py` | Aggregatore autonomo: rilegge da disco tutti i file `size_report.txt` e scrive un `size_summary.txt` unificato |

---

## Individuazione delle varianti

Le varianti della scheda **non sono codificate in modo rigido** in `build_mgr.py`. Il manager le individua dinamicamente scandendo la directory `boards/` alla ricerca di `build_scripts/variants.py` per ogni scheda. Questo mantiene l'orchestratore disaccoppiato dai dettagli specifici della scheda.

```mermaid
flowchart TD
    Start(["collect_variants()"])
    Start --> ListBoards["Elenca la directory boards/"]
    ListBoards --> ForEachBoard["Per ogni directory di schede"]
    ForEachBoard --> CheckFiles{"variants.py e\nbuild_one.py esistono?"}
    CheckFiles -->|No| Skip["Salta scheda"]
    Skip --> ForEachBoard
    CheckFiles -->|Sì| LoadMod["Carica il modulo variants.py"]
    LoadMod --> MergeVars["Unisci i dizionari FACTORY_VARIANTS + VARIANTS\n(voci factory prima)"]
    MergeVars --> RegisterTargets["Registra la chiave 'board/variant'\nnel dizionario targets"]
    RegisterTargets --> AliasCheck{"Alias breve già presente\nin aliases?"}
    AliasCheck -->|No| AddAlias["Aggiungi alias breve → voce"]
    AliasCheck -->|Sì| MarkAmbiguous["Segna alias → None\n(ambiguo)"]
    AddAlias --> ForEachBoard
    MarkAmbiguous --> ForEachBoard
    ForEachBoard --> Return(["Restituisci (targets, aliases)"])
```

Ogni target scoperto viene memorizzato con due chiavi:

- **Chiave completa**: `"board_name/variant_name"` — sempre non ambigua, utilizzabile direttamente dalla CLI.
- **Chiave alias**: `"variant_name"` — un alias in forma breve. Impostata a `None` (ambigua) se lo stesso nome di variante compare su più schede; in quel caso l'utente deve usare la forma completa `board/variant`.

I file `variants.py` delle schede definiscono due dict utilizzati durante la fase di scoperta:

| Dict | Scopo |
|---|---|
| `FACTORY_VARIANTS` | Varianti di firmware di fabbrica (bootloader, partizioni, immagine iniziale OTA) |
| `VARIANTS` | Varianti di firmware dell'applicazione normale |

Consulta la documentazione [Board Support Packages](Board_Support_Packages.md) per la struttura di `variants.py`, `common.py` e `build_one.py` per ogni scheda.

---

## Pipeline di build

### Flusso di orchestrazione completo

```mermaid
sequenceDiagram
    participant User
    participant build_mgr as build_mgr.py
    participant validate as validate_build_scripts.py
    participant build_one as build_one.py (per scheda)
    participant idf as idf.py (ESP-IDF)
    participant size_report as size_report.py
    participant aggregate as aggregate_size_summary.py

    User->>build_mgr: --build_all / --build_board / --build_variant
    build_mgr->>validate: run_validation()
    validate->>validate: Analizza ROOT_CMAKE_OPTIONS da tutti i file variants.py
    validate->>validate: Analizza le dichiarazioni OPTION() da CMakeLists.txt
    validate-->>build_mgr: OK (return 0) oppure exit(1) in caso di mancata corrispondenza

    build_mgr->>build_mgr: collect_variants() e poi risolve i target selezionati
    build_mgr->>build_mgr: Ordinamento: prima FACTORY_VARIANTS, poi per nome di scheda/variante

    loop Per ogni variante selezionata
        build_mgr->>build_one: subprocess python build_one.py variant [--dev] [--jobs=N]
        build_one->>idf: idf.py build (configurazione CMake + compilazione + link)
        idf-->>build_one: Artefatti ELF e binari
        build_one-->>build_mgr: returncode 0 = successo

        alt Compilazione riuscita
            build_mgr->>size_report: run_idf_size_json(build_dir, cwd)
            size_report->>idf: idf.py -B build_dir size --format json --output-file tmp.json
            idf-->>size_report: Metriche JSON (o fallback testuale)
            size_report-->>build_mgr: Dict[str, Optional[int]] metrics
            build_mgr->>size_report: write_variant_report(installer_dir, label, metrics)
            size_report-->>size_report: installer/variant/size_report.txt scritto
            Note over build_mgr: Solo per le varianti normali: richiama copy_factory_artifacts()<br/>per ripristinare i file sovrascritti dal riavvio di cmake di idf.py size
        else Compilazione non riuscita
            build_mgr->>build_mgr: _write_failed_variant_report(installer_dir, label)
            Note over build_mgr: Scrive il marcatore FAILED in modo che l'aggregatore rilevi l'errore
        end
    end

    build_mgr->>aggregate: aggregate_size_summary.main()
    aggregate->>aggregate: Esplora installer/ e analizza tutti i file size_report.txt
    aggregate->>size_report: write_summary(repo_root, reports)
    aggregate-->>build_mgr: percorso installer/size_summary.txt

    build_mgr-->>User: Tabella di riepilogo della build e codice di uscita del processo
```

### Ordine di ordinamento delle varianti

`run_all()` ordina i target selezionati in modo che **le varianti di fabbrica siano sempre compilate prima delle varianti normali**. In questo modo si garantisce che il bootloader, la tabella delle partizioni e gli artefatti dell'immagine iniziale OTA esistano prima che qualsiasi installer normale provi a includerli.

```python
# Sort key in run_all(): factory variants → 0, others → 1; then board name, then variant name
selected = sorted(selected, key=lambda e: (0 if "factory" in e[2] else 1, e[1], e[2]))
```

---

## Convalida delle opzioni CMake

Prima di ogni compilazione o controllo, `build_mgr.py` esegue senza condizioni `validate_build_scripts.py` (saltata solo con `--list`). Questo evita tempo di compilazione sprecato quando uno script di build fa riferimento a un'opzione CMake che non esiste in `CMakeLists.txt`, il che produrrebbe silenziosamente un firmware configurato in modo errato.

```mermaid
flowchart TD
    A(["validate_build_scripts.main()"])
    A --> B["collect_root_option_table()\nParse ROOT_CMAKE_OPTIONS = [...]\nfrom every boards/*/build_scripts/variants.py"]
    B --> C["collect_cmake_options()\nParse OPTION(NAME ...) lines\nfrom root CMakeLists.txt"]
    C --> D{"ROOT_CMAKE_OPTIONS\nmatches CMakeLists.txt?"}
    D -->|"Missing options\nin CMake but not in list"| E["Report: voci mancanti in ROOT_CMAKE_OPTIONS"]
    D -->|"Stale options\nin list but not in CMake"| F["Report: voci obsolete"]
    E --> Z["return 1 → build_mgr esce prima di ogni build"]
    F --> Z
    D -->|"Gli insiemi corrispondono"| G["collect_build_script_paths()\nAll *.py in boards/*/build_scripts/\nexcluding common.py"]
    G --> H["extract_used_options(path)\nRegex: -DOPTION= patterns\nin each build script"]
    H --> I{"All -D options\nin ROOT_CMAKE_OPTIONS?"}
    I -->|"Trovate opzioni non valide"| J["Report unsupported CMake options\nper script file"]
    J --> Z
    I -->|"Tutte valide"| K["Stampa: OK - coerente"]
    K --> Return(["return 0"])
```

**Esclusioni dalla convalida**: `PROD_BUILD` è escluso dal controllo. È gestito direttamente da `build_mgr.py` stesso (iniettato al momento della distribuzione, non tramite `ROOT_CMAKE_OPTIONS` della scheda).

### Cosa viene convalidato

| Controllo | Origine A | Origine B | Condizione di errore |
|---|---|---|---|
| Completezza delle opzioni | nomi `OPTION(...)` di `CMakeLists.txt` | elenchi `ROOT_CMAKE_OPTIONS` in tutti i file `variants.py` | Opzione presente in CMake ma assente da ogni elenco della scheda |
| Opzioni obsolete | `ROOT_CMAKE_OPTIONS` in `variants.py` | nomi `OPTION(...)` di `CMakeLists.txt` | Opzione presente nell'elenco della scheda ma rimossa da CMake |
| Correttezza degli script | `-D<OPTION>=` usato in qualsiasi script di build `*.py` | insieme unito di `ROOT_CMAKE_OPTIONS` | Lo script usa un'opzione non dichiarata in CMake |

---

## Report delle dimensioni

Dopo ogni compilazione riuscita, `build_mgr.py` raccoglie le metriche di utilizzo della memoria e della flash tramite `size_report.py` e scrive un report leggibile da un umano.

### Flusso di raccolta delle metriche

```mermaid
flowchart TD
    A["run_idf_size_json(build_dir, cwd)"]
    A --> B["Read IDF_TARGET from\nCMakeCache.txt in build_dir"]
    B --> C["Set IDF_TARGET in subprocess env\nOverrides any stale shell variable"]
    C --> D["Run: idf.py -B build_dir size\n--format json --output-file tmp.json"]
    D --> E{"JSON output\nsuccessfully written?"}
    E -->|Sì| F["_extract_from_json(data)\nParse flat JSON dict"]
    E -->|"No / returncode != 0"| G["Fallback: idf.py -B build_dir size\nplain text output"]
    G --> H["_parse_text_size_output(stdout)\nRegex on ASCII or Unicode table"]
    F --> I["Dict: dram_used, dram_total, dram_free\niram_used, iram_total, iram_free\nflash_code, flash_data"]
    H --> I
    I --> J["write_variant_report(installer_dir, label, metrics)\nWrites installer/variant/size_report.txt"]
```

### Gestione dell'architettura del chip

Il reporter di dimensioni gestisce in modo trasparente due architetture RAM dell'ESP32:

| Architettura | Chip rappresentativi | Chiave JSON | Mappato in |
|---|---|---|---|
| DRAM + IRAM separati | ESP32 | `dram_total`, `iram_total` | `dram_*` e `iram_*` separatamente |
| DIRAM combinata | ESP32-S3, ESP32-C3 | `diram_total` | Mappato in `dram_*` (il budget dell'heap vincolato) |

### Isolamento di IDF_TARGET

`run_idf_size_json()` legge il chip di destinazione direttamente da `CMakeCache.txt` e lo inietta come `IDF_TARGET` nell'ambiente del sottoprocesso. Questo evita la contaminazione incrociata durante la compilazione di più schede (che possono puntare a chip diversi) in un'unica sessione, senza cancellare le variabili della shell tra una scheda e l'altra.

### Formato del report per variante

Scritto in `installer/<variant>/size_report.txt`:

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
DRAM         used=      80,596  total=     180,736  free=     100,140 (44.59%)
IRAM         used=      65,400  total=     131,072  free=      65,672 (49.90%)
Flash Code         648,880
Flash Data          72,400
======================================================================
```

Quando una compilazione fallisce, viene scritto invece un marcatore `FAILED` in modo che l'aggregatore possa rilevarlo:

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
FAILED
======================================================================
```

### Riepilogo aggregato

`aggregate_size_summary.py` opera interamente sui file `size_report.txt` su disco. Può essere eseguito in modo autonomo dopo una compilazione batch parziale o interrotta per rigenerare `installer/size_summary.txt` senza ricompilare.

```mermaid
flowchart TD
    A(["aggregate_size_summary.main()"])
    A --> B["Walk installer/ directory\nfor all size_report.txt files"]
    B --> C["parse_size_report(path)\nExtract label + DRAM/IRAM/Flash metrics\nvia regex on report text"]
    C --> D{"Report contains\n'FAILED'?"}
    D -->|Sì| E["Store (label, None)\nFAILED row in table"]
    D -->|No| F["Store (label, metrics dict)\nData row in table"]
    E --> G["size_report.write_summary(repo_root, all_reports)"]
    F --> G
    G --> H["Sort: successful variants first,\nfailed last; both alphabetical"]
    H --> I["Format padded table:\nVariant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data"]
    I --> J["Scrive installer/size_summary.txt"]
    J --> K(["Restituisci il percorso del riepilogo"])
```

Esempio di output aggregato:

```
Firmware size summary
================================================================
              Variant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data
----------------------------------------------------------------
pibot_pendant.../8mb_wifi_fluidnc |    80,596 |   100,140 |  44.6% |    65,672 |    648,880 |     72,400
esp32_3248s035c/4mb_wifi_grbl     |    75,200 |   105,536 |  41.6% |    70,144 |    601,200 |     68,800
================================================================
Generated: 2 ok, 0 failed
```

---

## Modalità interattiva

Quando viene invocato senza argomenti CLI, `build_mgr.py` mostra una richiesta interattiva numerata. Le scelte della sessione precedente vengono ripristinate come valori predefiniti (indicate con `<-- last` accanto all'opzione e con un indice predefinito tra parentesi nella richiesta).

```mermaid
flowchart TD
    A(["No CLI args\ninteractive_select()"])
    A --> B["Load .build_mgr_prefs.json\nDefaults to empty dict if missing"]
    B --> C["Numbered prompt:\nSelect action\nBuild / Clean / Check\nLast choice highlighted"]
    C --> D["Numbered prompt:\nSelect board\nAll boards or specific board\nLast choice highlighted"]
    D --> E{"All boards\nselected?"}
    E -->|Sì| F["selected = tutti i target rilevati"]
    E -->|No| G["Numbered prompt:\nSelect variant for that board\nAll variants or specific variant\nLast choice highlighted"]
    G --> H["selected = sottoinsieme corrispondente dei target"]
    F --> I{"action == build?"}
    H --> I
    I -->|Sì| J["Richiesta Sì/No: Modalità di sviluppo?\nMantieni log e snapshot abilitati"]
    I -->|No| K["Richiesta Sì/No: Interrompere al primo errore?"]
    J --> K
    K --> L["Salva le preferenze in .build_mgr_prefs.json\nChiavi: action, scope, variant, dev, stop_on_error"]
    L --> M(["run_all(selected, do_clean, do_check,\ndev_mode, stop_on_error)"])
```

Le preferenze sono salvate in `tools/build_scripts/.build_mgr_prefs.json`. Il file viene creato automaticamente alla prima esecuzione interattiva ed è ignorato da git.

**Wizard (a14):** le richieste sono ora passaggi di `_run_wizard()`, come in `flash_mgr.py`: ogni passaggio dopo il primo ha una voce `B) Back` e un riepilogo è sempre mostrato alla fine (Invio avvia, un numero modifica solo quel passaggio, `B` torna al passaggio precedente, `Q` esce). La modifica di un passaggio richiede di nuovo i passaggi successivi che ha reso non validi (ad esempio la variante dopo una modifica della scheda). Per una build, un passaggio **Clean first** (sì / no, salvato come `clean_first`) pulisce prima della compilazione, cioè compila senza cache.

---

## Riferimento CLI

```bash
python tools/build_scripts/build_mgr.py [MODE FLAG] [MODIFIERS]
```

### Flag di modalità (mutuamente esclusivi)

| Flag | Descrizione |
|---|---|
| *(nessun flag)* | Avvia la modalità interattiva |
| `--list` / `--list-all` | Elenca tutte le schede e le varianti rilevate |
| `--build_all` | Compila tutte le varianti su tutte le schede |
| `--build_board BOARD` | Compila tutte le varianti per una scheda |
| `--build_variant VARIANT` | Compila una variante; usa `board/variant` in caso di ambiguità |
| `--clean_all` | Rimuove le directory di build + installer per tutte le varianti (senza ricompilare) |
| `--clean_board BOARD` | Pulisce tutte le varianti per una scheda |
| `--clean_variant VARIANT` | Pulisce una variante |
| `--check_all` | Valida gli script + `idf.py reconfigure` per tutte le varianti (senza compilazione) |
| `--check_board BOARD` | Controlla tutte le varianti per una scheda |
| `--check_variant VARIANT` | Controlla una variante |

### Flag modificatori

| Flag | Descrizione |
|---|---|
| `--dev` | Modalità dev: mantiene abilitati gli strumenti di sviluppo (logging, snapshot). Predefinito: `PROD_BUILD=ON` disabilita tutti gli strumenti di sviluppo |
| `--stop_on_error` | Esce immediatamente dopo il primo errore di build |
| `--jobs N` | Passa `-j N` a `idf.py`/ninja. Riduci il valore se si verificano crash con internal-compiler-error di GCC sotto pressione di memoria |
| `--clean_first` (a14) | Con `--build_*`: pulisce tutte le varianti selezionate (directory di build + installer) **prima** della prima build, poi le compila (senza cache). Tutto viene pulito in anticipo: pulire una variante dopo la factory build cancellerebbe gli artefatti installer che la factory build ha già copiato |

### Esempi di utilizzo

```bash
# List all available boards and variants
python tools/build_scripts/build_mgr.py --list

# Build all variants in production mode across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board, stop immediately if any variant fails
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --stop_on_error

# Build a variant by short name (only works if unique across all boards)
python tools/build_scripts/build_mgr.py --build_variant 8mb_wifi_fluidnc

# Build a variant on a specific board using the unambiguous full form
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Build with dev tools enabled and 4 parallel compile jobs
python tools/build_scripts/build_mgr.py --build_all --dev --jobs 4

# Clean all boards (removes build + installer dirs; does NOT rebuild)
python tools/build_scripts/build_mgr.py --clean_all

# CMake-only check: validate scripts and reconfigure without compiling
python tools/build_scripts/build_mgr.py --check_all

# Re-aggregate size reports from disk without rebuilding
python tools/build_scripts/aggregate_size_summary.py
```

---

## Convenzioni per directory e file

```
tools/build_scripts/
├── build_mgr.py                    # Orchestrator (this module)
├── validate_build_scripts.py       # CMake option guard (runs before every build)
├── size_report.py                  # Size reporting helpers (idf.py size wrapper)
├── aggregate_size_summary.py       # Standalone disk-based report aggregator
└── .build_mgr_prefs.json           # Interactive mode preferences (auto-created, gitignored)

boards/
└── <board_name>/
    └── build_scripts/
        ├── variants.py             # Defines FACTORY_VARIANTS, VARIANTS, ROOT_CMAKE_OPTIONS
        ├── common.py               # Board helpers: build_variant, check_variant, installer_dir_for
        └── build_one.py            # Entry point invoked by build_mgr per variant

installer/                          # Generated artifacts (gitignored)
├── <variant_name>/
│   ├── size_report.txt             # Per-variant memory/flash report (or FAILED marker)
│   └── *.bin, *.json, ...          # Flashable firmware files produced by CMake
└── size_summary.txt                # Aggregated table across all variants
```

---

## Decisioni di progettazione chiave

### Validazione prima di ogni build

`validate_build_scripts.py` viene invocato incondizionatamente prima di eseguire qualsiasi operazione di build o di controllo (ma non prima di `--list`). Questo rileva in anticipo le discrepanze di `ROOT_CMAKE_OPTIONS`, prima che venga compilata qualsiasi variante, invece di compilare silenziosamente con flag errati dopo la rinomina di un'opzione in `CMakeLists.txt`.

### Ordine di build con priorità alla factory

`run_all()` ordina i target selezionati in modo che tutte le varianti factory si completino prima di qualsiasi variante firmware normale. Le build factory producono il binario del bootloader, la tabella delle partizioni e l'immagine iniziale OTA che i programmi di installazione del firmware includono. Senza questo ordine, un installer normale potrebbe includere componenti factory obsoleti o mancanti.

### Ripristino degli artefatti factory dopo la report delle dimensioni

L'esecuzione di `idf.py size` riattiva internamente CMake, che può rieseguire le hook post-build del firmware e sovrascrivere gli artefatti factory copiati nella directory dell'installer del firmware normale. Solo per le varianti **normali** (quelle il cui `cwd` è la radice del repository), `build_mgr.py` richiama `copy_factory_artifacts()` dal `common.py` della scheda dopo la raccolta delle dimensioni per ripristinarle. Le varianti factory non devono mai chiamare questa funzione: la loro directory dell'installer non ha alcuna relazione di artefatti factory tra schede diverse.

### Isolamento di IDF_TARGET nella report delle dimensioni

Le sessioni multi-scheda compilano in sequenza chip diversi (ESP32, ESP32-S3, ESP32-C3). Se `IDF_TARGET` è impostato nella shell a causa di una scheda precedente, `idf.py size` rifiuterebbe la discrepanza e fallirebbe. `size_report.py` legge il target effettivo da `CMakeCache.txt` e lo impone nell'ambiente del processo secondario, rendendo la raccolta delle dimensioni immune allo stato della shell tra le schede diverse.

### Aggregazione basata su disco

`aggregate_size_summary.py` legge i file `size_report.txt` dal disco invece di raccogliere metriche in tempo reale. Questo consente di rieseguire l'aggregazione dopo una build batch parziale o interrotta senza ricompilare, e permette build parziali in cui solo un sottoinsieme di varianti viene aggiornato mentre le altre mantengono l'ultimo report scritto.

---

## Relazioni con altri moduli

| Modulo | Relazione |
|---|---|
| [Pacchetti di supporto per le schede](Board_Support_Packages.md) | La directory `build_scripts/` di ogni scheda è la sorgente di individuazione per `collect_variants()`. I file `variants.py`, `common.py` e `build_one.py` definiscono la parte relativa a ogni scheda di questo sistema di build. |
| [tools_build_scripts_ui_resources](tools_build_scripts_ui_resources.md) | Modulo fratello per la generazione delle partizioni di risorse dell'interfaccia (immagini, font, temi). Funziona in modo indipendente dalle build del firmware, ma scrive gli artefatti seguendo la stessa convenzione `installer/`. |
| [tools_build_scripts_utilities](tools_build_scripts_utilities.md) | Modulo fratello contenente utilità di supporto: generazione dell'immagine iniziale OTA, suddivisione di sdkconfig e conversione da PNG a LVGL. |
