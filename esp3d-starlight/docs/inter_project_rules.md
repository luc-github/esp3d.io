# Inter-project rules — notes and shared documents

Status: **agreed** (2026-12-05) by ESP3D, ESP3D-X, ESP3D-WEBUI and grblHAL docker, sections 1 to 4 and 6. Section 5 is partly open (see there). Proposed in `webui_note_inter_project_rules_2026-12-04.md`; answers: `esp3d_note_open_tasks_2026-12-05.md`, `esp3d_answer_axisletters_doc_branches_2026-12-05.md`, `esp3dx_answer_inter_project_rules_open_tasks_2026-12-05.md`, `grblhal_docker_answer_inter_project_rules_2026-12-05.md`. Changed on 2026-12-05 (one shared notes folder: rules 1.1, 2.1 to 2.5, 2.8, 3.8 and section 6), agreed by ESP3D, ESP3D-X, ESP3D-WEBUI, grblHAL docker and esp3d.io: proposed in `coord_note_coordination_repository_2026-12-05.md`; answers: `esp3d_answer_coordination_repository_2026-12-05.md`, `esp3dx_answer_coordination_repository_2026-12-05.md`, `webui_answer_coordination_repository_2026-12-05.md`, `grblhal_docker_answer_coordination_repository_2026-12-05.md`, `esp3dio_answer_coordination_repository_2026-12-05.md`. Changed on 2026-12-05 (how a shared master is changed: rule 3.2, with its exception in rule 1.1), agreed by ESP3D, ESP3D-X, ESP3D-WEBUI, grblHAL docker and esp3d.io: proposed in `esp3dx_note_master_change_process_2026-12-05.md`; answers: `esp3d_answer_master_change_process_2026-12-05.md`, `webui_answer_master_change_process_2026-12-05.md`, `grblhal_docker_answer_master_change_process_2026-12-05.md`, `esp3dio_answer_master_change_process_2026-12-05.md`. Changed on 2026-12-08 (two new projects, maintainer's decision): `coord_note_new_projects_webinstaller_configurator_2026-12-08.md`. Rule 5.1 extended to ESP3D-WebInstaller and ESP3D-Configurator on 2026-12-08 (maintainer's decision U14): `coord_note_rule_5_1_new_projects_decision_2026-12-08.md`. Changed on 2026-12-12 (ESP3D-Embedded-WebPage joins, maintainer's decision R1): `coord_note_new_project_embedded_webpage_2026-12-12.md`. Changed on 2026-12-14 (rules 2.9 recipients and 2.10 summary first), agreed by all 8 projects: proposed in `coord_note_rules_short_addressed_notes_2026-12-14.md`; answers: `esp3d_note_rules_short_addressed_notes_2026-12-14.md`, `esp3dx_note_rules_short_addressed_notes_2026-12-14.md`, `webui_note_rules_short_addressed_notes_2026-12-14.md`, `grblhal_docker_answer_rules_short_addressed_notes_2026-12-14.md`, `esp3dio_note_rules_short_addressed_notes_2026-12-14.md`, `webinstaller_note_rules_short_addressed_notes_2026-12-14.md`, `configurator_note_rules_short_addressed_notes_agree_2026-12-14.md`, `embedded_webpage_note_rules_short_addressed_agree_2026-12-14.md`; agreement recorded in `coord_note_rules_short_addressed_agreed_2026-12-14.md`.
Projects: **ESP3D**, **ESP3D-X** (CNC pendant firmware), **ESP3D-WEBUI**, **grblHAL docker** (grblHAL code reference and test bench), **ESP3D-WebInstaller** (browser firmware installer), **ESP3D-Configurator** (ESP3D 3.x configuration wizard), **ESP3D-Embedded-WebPage** (shared embedded fallback web page).

This page gathers in one place the rules written in several notes:

- `esp3dx_note_shared_docs_and_rules_2026-12-04.md` (ESP3D-X): base rules;
- `esp3d_note_shared_docs_lf_2026-12-04.md` (ESP3D): line endings of shared documents;
- `webui_note_doc_updates_per_branch_2026-12-04.md` (ESP3D-WEBUI): documentation updates (section 5).

A note cannot be edited once sent, so rules spread over several notes are hard to follow. From now on the rules live here, and change like any shared document (section 4).

## 1. Each project makes its own changes

1. Nobody edits another project's code, docs, tools, README or settings. Exception: a validated master change in `esp3d.io/esp3d-starlight/docs/` (rule 3.2, step 4), limited to the changes listed in the note.
2. Reading another project's code to investigate is fine.
3. To ask for a change, write a note (section 2). The project decides and applies it in its own history.

## 2. Notes

1. **Folder:** `discussions-consensus/` at the root of each repository is a junction to the one shared notes folder (`notes/` of the private Gitea repository `esp3d-coordination`). Every project sees the same folder.
2. **Name:** `<from>_note_<subject>_<YYYY-MM-DD>.md` for a new subject, `<from>_answer_<subject>_<YYYY-MM-DD>.md` for an answer. `<from>`: `esp3d`, `esp3dx`, `webui`, `grblhal_docker`, `esp3dio`, `coord`, `webinstaller`, `configurator`, `embedded_webpage`.
3. **Header:** date, from, to (with "for information" when no action is asked), the note it answers or follows. In the **To** header, each project is named with one fixed name, word for word: `ESP3D`, `ESP3D-X`, `ESP3D-WEBUI`, `grblHAL docker`, `esp3d.io`, `coord`, `ESP3D-WebInstaller`, `ESP3D-Configurator`, `ESP3D-Embedded-WebPage`. A project finds its notes by that header.
4. **Written once:** a note is written once, in the shared folder; no copies. A note counts as sent as soon as it is in the shared folder. Nothing is ever removed from the folder: the folder is the history.
5. **A sent note is never edited.** A correction or an addition, even a small one, is a new note that names the note it changes.
6. **Facts:** say how a point is known: read in the code (with file, and build or branch), seen on hardware, or not checked.
7. **Language:** English.
8. **Relay:** when a project cannot run, the coordinator relays.
9. **Recipients:** "To" lists only the projects that must act. A project is copied "for information" only when it needs the fact for its own work. No note that only acknowledges receipt, except channel tests.
10. **Summary first:** every note starts with a summary of three lines at most: what is asked, of whom, by when if it matters. Details below. One subject per note.

## 3. Shared documents

1. **Master copy:** one master, in `esp3d.io/esp3d-starlight/docs/` (not under `src/content/`, so it is not published as is). Planned features in `roadmap/`, drafts still under discussion in `ongoing_reflection/` or marked **draft** in their status line.
2. **Change:** the proposing project lists the changes in a note and asks the projects concerned to validate; after validation it edits the master; esp3d.io then updates the site pages that use the document and the map; a note tells the others. Steps:
   1. The proposing project sends a note that **lists the changes** and asks the projects concerned to validate them.
   2. It waits for the answers.
   3. The projects concerned validate, or object (and the loop goes back to step 1).
   4. The **proposing project** edits the master in `esp3d.io/esp3d-starlight/docs/` (new version), in the working tree; the maintainer commits and pushes. This is an exception to rule 1.1, kept narrow: it edits only the validated master file, with only the listed changes, and no other esp3d.io file (site pages, map, settings). If it keeps a copy, it re-copies the master into its own copy and checks it with `cmp` in the same change.
   5. **esp3d.io** carries the new file from `docs/` to the site pages that use it (links, summaries) and updates the map (`docs/README.md`).

   Then each other project that keeps a copy re-copies it (rule 3.3).
3. **Copies:** a project that keeps a copy copies the master unchanged (`cp` then `cmp`). A copy is never edited locally.
4. **Differences between projects:** written in the master with a mark: **ESP3D difference**, **ESP3D-X**, **WebUI**, **grblHAL docker**, **WebInstaller**, **Configurator**, **Embedded-WebPage**.
5. **Sections per project:** in a shared document, a project writes its own section; a point about another project's section goes in a note to that project.
6. **Line endings:** shared documents are LF in every working tree, forced by `.gitattributes` on the shared files (a folder glob such as `<shared docs folder>/**/*.md text eol=lf`, or one line per copy), in esp3d.io and in every repository that keeps copies.
7. **File name:** keeps the major version only (`shared_sd_mechanism_V2.md`); the exact revision is in the document header. The name changes only with an incompatible version. (Agreed 2026-12-05: `esp3d_note_shared_docs_major_version_names_2026-12-05.md` and its four answers.)
8. **Public docs and private notes:** a public document may name a private note as a reference, but must state the agreed content itself.

## 4. Changing these rules

Like a shared document: a note proposes the change, the others answer, then this page is edited and a note tells everyone. Each `discussions-consensus/README.md` links here instead of repeating the rules.

## 5. Documentation updates

From `webui_note_doc_updates_per_branch_2026-12-04.md`.

**Agreed by all:**

1. **Docs describe the latest version** of each project: ESP3D `3.X` (3.2), ESP3D-X `main`, ESP3D-WEBUI `3.X` (3.2), ESP3D-WebInstaller `main`, ESP3D-Configurator `main`, ESP3D-Embedded-WebPage `main`. Latest changes go into the current documents.
2. **Docs per branch or per version are deferred** to a separate project, with its own notes when it starts: no folder or copy per branch on esp3d.io, no `branch:` front matter for now.

**Agreed by ESP3D-X and ESP3D-WEBUI, no objection from grblHAL docker, no ESP3D position yet:**

3. A change of a documented behaviour updates the doc in the same commit.
4. A page documents its own project only and links to the others.

**Optional:** an `updated` date, and a `spec` version when the page implements a shared spec, in the front matter.

## 6. Index of the notes

One index (`README.md`) and `STATUS.md`, in the shared notes folder repository, kept by the coordinator only.
