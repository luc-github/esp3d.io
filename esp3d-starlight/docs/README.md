# Shared documents: index and map

This folder holds the **master copy** of every document shared by the ESP3D projects (`inter_project_rules.md`, section 3). It is not published as is: the site pages are under `src/content/`.

- **Owner of this map:** esp3d.io. Only esp3d.io edits it (rule 1.1). A project that adds, moves or drops a copy says so in a note; esp3d.io updates the row.
- **What the map says:** where each master is, its status and revision, and where each copy **should** be. It does not say whether a copy is up to date: `cmp` checks that.
- **Citing:** notes and site pages cite the master path (`esp3d.io/esp3d-starlight/docs/<folder>/<file>`), never a project copy. Links to a master point to the esp3d.io branch `starlight-astro-porting`.
- **Copy roots:** a copy keeps the master's relative path under one copy root per project. ESP3D: `docs/`. ESP3D-X: `docs/shared/`. ESP3D-WEBUI and grblHAL docker keep no copies.
- **Line endings:** LF, forced by `.gitattributes` (`esp3d-starlight/docs/**/*.md text eol=lf`).

## Tree

| Folder | Holds |
|---|---|
| `docs/` (root) | This map and the rules page `inter_project_rules.md` |
| `specs/` | Agreed specifications |
| `references/` | Reference documents (status in each file's header, may be **draft**) |
| `roadmap/` | Planned features |
| `ongoing_reflection/` | Drafts still under discussion (status line **draft**; an agreed draft moves to `specs/`, same name) |

## Map

| Master | Status | Revision | Domain | Projects | Copies (project: path) | Moved from |
|---|---|---|---|---|---|---|
| `inter_project_rules.md` | agreed (section 5 partly open) | see its status line | Rules between projects | ESP3D, ESP3D-X, ESP3D-WEBUI, grblHAL docker, esp3d.io | none (link only) | not moved |
| `specs/shared_sd_mechanism_V2.md` | agreed | V2.4 | SD card shared between the ESP and the main board | ESP3D, ESP3D-X | ESP3D: `docs/specs/shared_sd_mechanism_V2.md`; ESP3D-X: `docs/shared/specs/shared_sd_mechanism_V2.md` | `docs/shared_sd_mechanism_V2.0.md` |
| `specs/websockets_protocol_V1.md` | agreed | V1.0 | WebSocket protocol (`esp3d-v1`) | ESP3D, ESP3D-X (servers), ESP3D-WEBUI (client) | ESP3D: `docs/specs/websockets_protocol_V1.md`; ESP3D-X: `docs/shared/specs/websockets_protocol_V1.md` | `docs/websockets_protocol_V1_0.md` |
| `references/cnc_units_reference.md` | draft, not tested on hardware | 2026-12-04 (no version) | CNC units (inch, mm, degrees) | ESP3D-X, ESP3D-WEBUI, grblHAL docker; ESP3D for information | none | `docs/cnc_units_reference.md` |
| `references/grblHAL_MPG_reference.md` | draft, not tested on hardware | 2026-12-04 (no version) | grblHAL MPG mode | ESP3D-WEBUI, ESP3D-X, ESP3D, grblHAL docker | none | `docs/grblHAL_MPG_reference.md` |
| `ongoing_reflection/esp3d_test_units_V1.md` | draft (validation by ESP3D and ESP3D-X, rule 3.2) | V1.0-draft2 (2026-12-07) | Embedded unit tests, command `[ESP001]` (test builds) | ESP3D, ESP3D-X | none while draft (ESP3D-X: `docs/shared/specs/` once agreed) | not moved (new, from `esp3dx_note_test_units_spec_draft_2026-12-07.md`) |
| `roadmap/ESP3D API Key Authentication — Design Spec.md` | planned | no version (dated 2026-10-27) | API key authentication | ESP3D-X (target `2.0.0a15`), ESP3D | ESP3D: `docs/roadmap/ESP3D API Key Authentication — Design Spec.md`; ESP3D-X: `docs/shared/roadmap/ESP3D API Key Authentication — Design Spec.md` | not moved |
| `roadmap/multilingual_i18n_plan.md` | in progress (step 5, rollout: 5 of 12 languages delivered, `fr`, `zh-tw`, `zh-cn`, `es`, `it`; 14 pages left in `fr`, `zh-cn`, `zh-tw`; tracking files `roadmap/i18n_translation_<lang>.md`) | no version (updated 2027-01-01) | Site i18n: 12 additional locales (Starlight i18n) | esp3d.io | none | not moved (new) |
| `roadmap/i18n_translation_fr.md` | in progress (919 / 933 pages) | revision 1 (2026-12-13) | French translation tracking (i18n plan step 3.1) | esp3d.io | none | not moved (new) |

The copy paths are the agreed targets. Until each project's step 3 change (`esp3dio_note_doc_sync_step2_done_2026-12-05.md`), the copies are still at their old paths: ESP3D `docs/shared_sd_mechanism_V2.0.md` and `docs/websockets_protocol_V1_0.md`; ESP3D-X `docs/architecture/shared_sd_mechanism_V2.0.md`, `docs/architecture/websockets_protocol_V1_0.md` and `docs/roadmap/ESP3D API Key Authentication — Design Spec.md`.

## Removed from this folder

On 2026-12-05 the ESP3D 3.x files were removed from this folder (maintainer's decision, `esp3dx_note_doc_sync_esp3d_3x_files_decision_2026-12-05.md`): `authentication.md`, `Commands.md`, `Handlers.md`, `Module-client.md`, `espXXX.md`, `esp3dcnf.ini`, `pagespliter.py`, `Files/`. They are not shared documents; their master is ESP3D `docs/` on branch `3.X`.

## History

- 2026-12-05: tree by status, map created, two renames to the major version only (rule 3.7). Agreed in `esp3dx_answer_multiproject_doc_sync_consolidated_2026-12-05.md` and `esp3d_note_shared_docs_major_version_names_2026-12-05.md` with their answers.
- 2026-12-07: first draft in `ongoing_reflection/`: `esp3d_test_units_V1.md` (decisions U1–U7), placed by esp3d.io from `esp3dx_note_test_units_spec_draft_2026-12-07.md`.
- 2026-12-07: `esp3d_test_units_V1.md` V1.0-draft2: changes C1–C3 from the rule 3.2 validation (`esp3d_answer_test_units_draft_validation_2026-12-07.md`, `esp3dx_answer_test_units_draft_validation_2026-12-07.md`).
- 2026-12-12: first draft in `roadmap/`: `multilingual_i18n_plan.md` (site multilingual migration plan, 12 locales), placed by esp3d.io; site-internal, no copies.
- 2026-12-13: new in `roadmap/`: `i18n_translation_fr.md` (French translation tracking, plan step 3.1), by esp3d.io; site-internal, no copies.
