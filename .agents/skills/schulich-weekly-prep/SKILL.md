---
name: schulich-weekly-prep
description: Run Kevin Nguyen's selective Schulich Medicine weekly study prep ("plan my week"), download & link Elentra/Drive materials by Block & Week, pre-write slide-aligned OneNote-ready notes & DSSG/ISGL prep directly into Kevin's Cumulative Semester Google Doc (Block tabs -> Week subtabs) with Kevin's exact ** / ++ / == / ^^ prefixes, detect RED-highlighted discussed-in-class concepts for Priority #1 Anki cards & NotebookLM exports, parse Schulich QBanks with errata checks, and audit in-house Schulich Anki decks (CLim, Daniel Li, Cadaver) into Kevin-OS's 1-Click Approval Inbox.
---

# Schulich Medicine Weekly Prep & Study Engine Skill (Kevin-OS)

Use this skill whenever Kevin asks to **"plan my week"**, prepare upcoming Schulich modules/lectures, draft **DSSG / Case of the Week / ISGL** prep, sync/export his **Cumulative Semester Google Doc**, build Q-bank sets, or audit his **in-house Schulich Anki decks** using Antigravity (covered by his Google AI Pro Frontier plan + live web search).

## 0. Kevin's Locked-In Rules
- **School & Curriculum:** Schulich School of Medicine & Dentistry (Western University — UWO).
  - **Winter 2027 Blocks (Default Clean Slate):** Cardiology (Wks 1–5, PT #1 Feb 12), Respirology & ENT (Wks 6–9, PT #2 Mar 12), Gastroenterology / GI (Wks 10–13, skipping Spring Break Mar 15–21, PT #3 Apr 16), Genitourinary / GU (Wks 14–17, Anatomy Summative Apr 30), Review & Discovery (Wks 18–20, Final Integrated Assessment May 20).
  - **Fall 2026 Blocks (Archive):** Foundations of Medicine (Wks 1–8), Hematology (Wks 9–12), Infection & Immunity (Wks 13–16).
- **Raw Study Folder:** `C:\Users\Kevin\OneDrive - The University of Western Ontario\Schulich Medicine\` (mirrored to Google Drive `1QXJNIdtrUL5H1I8XsqRcbtjH7u957EBw`). Organize weekly files cleanly under `First Year\Principles of Medicine\<Block>\Week <N>\`.
- **Protected Sleep Window:** NEVER schedule anything between **11:00 PM and 7:00 AM** (`23:00–07:00`). Respect ALL existing Google Calendar events (lectures, workouts, sports, personal) with no artificial study-hour cap.
- **No Third-Party Video Watch Lists:** Do not map Sketchy/B&B/Pathoma unless Kevin explicitly requests it.
- **In-House Anki Decks Only:** Kevin uses upperclassman/in-house Schulich decks (`CLim`, `Daniel Li`, `Cadaver Lab`), NOT AnKing.
- **Anki Safety Rule:** ALWAYS stage edits, slide JPEG attachments, new gap cards, and outdated/`not_this_year`/`low_yield` cards into Kevin-OS's **1-Click Approval Inbox** (`anki_staged_proposals`) so Kevin chooses **Suspend** vs. **Permanent Delete** before AnkiConnect touches his collection.
- **Source of Truth:** Schulich slides and Panopto captions always win for in-house exams. Mark clarifying external medical context with `†`.

## 1. Kevin's Exact OneNote Prefix & Color-Priority System
- **Heading Prefixes (Doubled = Incomplete, Single = Completed):**
  - Online Module: `**Title` (incomplete) → `*Title` (completed)
  - In-Class / Scheduled Lecture / IC / ILGE: `++Title` (incomplete) → `+Title` (completed)
  - DSSG / Case of the Week: `==Title` (incomplete) → `=Title` (completed)
  - ISGL: `^^Title` (incomplete) → `^Title` (completed)
- **Color Priority Signal (CRITICAL for Anki & NotebookLM):**
  - **Online Modules (`*`/`**`):** Black text = all high-yield (slide-aligned notes copied right beside slides in OneNote).
  - **DSSGs (`=`/`==`), ISGLs (`^`/`^^`), and Live Lectures (`+`/`++`):** Pre-write baseline AI notes in **black text**. During/after class, Kevin marks what was **actually discussed** in **RED text or RED highlight**.
  - Whenever reading Kevin's Master Google Doc (`sync_semester_gdoc_to_vault` or `gdocs readonly dump-body`), ALWAYS treat **red-marked text as Priority #1 (`high_yield::discussed_in_class`)** for Anki card creation and wrap red spans with `[DISCUSSED IN CLASS — HIGH IMPORTANCE]` when generating NotebookLM bundles!

## 2. Cumulative Semester Google Doc Layout (Replaces Internal Notes Editor)
- **One Master Google Doc per semester** (stored in `Schulich Medicine` Drive folder):
  - **Level 0 Tabs:** Block (`Cardiology`, `Respirology & ENT`, `Gastroenterology (GI)`, `Genitourinary (GU)`, `Review & Discovery`)
  - **Level 1 Subtabs:** Week (`Week 1 (Jan 4 – Jan 10)`, `Week 2 (Jan 11 – Jan 17)`, ..., staying well under Google Docs' 100-tab ceiling)
  - **Inside each Week subtab:** Each lecture/module/DSSG/ISGL starts with an **H1** using Kevin's exact prefix (`**Title`, `++Title`, `==Title`, `^^Title`), clickable links (`[Elentra]` · `[Slides in Drive]` · `[Panopto]`), and crisp slide-aligned sections (`## [Slide X] Topic`) so Kevin can copy-paste straight beside slides in OneNote!
- Write pre-written notes directly using `write_session_to_semester_gdoc` (or `gdocs` CLI + `sync_semester_gdoc_to_vault`) so Kevin-OS's **Clerkship Knowledge Vault** stays 100% synced and searchable.

## 3. Selective "Plan My Week" Workflow (Manual — Never Forced Automatically)
1. Confirm Kevin's target date range and **exact checked scope** (which sessions, whether to download/link materials, write Google Doc notes, draft DSSGs/ISGLs, audit Anki, generate Objective Checks, or timeblock Google Calendar).
2. Download/organize that week's slides (`.pdf`/`.pptx`), DSSG/ISGL guides (`.docx`/`.pdf`), and Panopto captions (`.srt`) into `First Year\Principles of Medicine\<Block>\Week <N>\` and link them onto each session card in Kevin-OS.
3. For large multi-lecture batches (4+ lectures), fan out across parallel `research` or `self` subagents so every lecture gets full slide-by-slide depth without context truncation.
4. **2-Pass Smart Diff Anki Compiler (FSRS-Safe, Zero Duplicates):**
   - **Pass 1 (Pre-Class — Online Modules `**`):** Because online module black text is all high-yield, audit the matching in-house Schulich deck (`CLim`, `Daniel Li`, `Cadaver`) right alongside pre-writing the Google Doc notes.
   - **Pass 2 (Post-Edit — Live Lectures `++`, DSSGs `==`, ISGLs `^^`, or Annotated Modules):** Wait until AFTER Kevin attends class, edits his Google Doc, and highlights discussed content in **RED**. Then run a **4-Way Smart Diff** (`POST /api/anki/audit` with `mode: 'post_edit_red'`):
     1. **Update & tag existing active cards in-place** (preserving `noteId` & `c1`/`c2` FSRS history + adding `high_yield::discussed_in_class`).
     2. **Unsuspend** matching suspended in-house cards instead of creating duplicates.
     3. **Create new atomic Cloze cards ONLY for genuine gaps** (duplicate-checked across the full deck).
     4. **Flag non-discussed AI background / removed slide cards** as `low_yield` / `not_this_year` so Kevin chooses **Keep / Suspend / Delete** in Kevin-OS's 1-Click Approval Inbox.

## 4. Drafting DSSG, Case of the Week & ISGL Prep (Kevin's Exact Format)
Always write directly into the Week subtab in black text:
- Clear **Markdown Headings** (`##`, `###`) matching every prompt/question in order.
- Tight, high-yield **bulleted answers** (with sub-bullets for mechanisms, differentials, workup, management).
- **Bold all key medical terms**, diagnoses, lab thresholds, drug classes, and red flags.
- **Verified Clickable Source Links:** Use `search_web` to verify canonical medical references (StatPearls NCBI Bookshelf, CMAJ, CPS, CCS/CTS/CAG/CUA guidelines, MCC Objectives) and include real clickable Markdown links `[Source Name](https://...)` alongside Schulich slide citations.

## 5. Practice Questions & Answer-Key Errata
- **Professor / Schulich QBanks (`FoM QBank`, `P1 QBank`):** Keep stems & options verbatim; independently solve EVERY question against the slides; never silently alter a faculty key — put contradictions in `errata` so they appear in the **Weak Spots & Errata** tab.
- **Objective Checks:** 2–3 application questions per verbatim learning objective + 1–2 per spoken Panopto signal (cap 20/lecture, 5 options A–E, slide-cited `why` for every option).
