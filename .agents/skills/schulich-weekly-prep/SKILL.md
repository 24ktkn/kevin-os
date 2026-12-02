---
name: schulich-weekly-prep
description: Run Kevin Nguyen's selective Schulich Medicine weekly study prep ("plan my week"), pre-write editable lecture notebooks from slides & Panopto captions, draft DSSG/ISGL study prep in Kevin's exact formatting with verified live web source links, parse Schulich QBanks with errata checks, and audit in-house Schulich Anki decks (CLim, Daniel Li, Cadaver) into Kevin-OS's 1-Click Approval Inbox.
---

# Schulich Medicine Weekly Prep & Study Engine Skill (Kevin-OS)

Use this skill whenever Kevin asks to **"plan my week"**, prepare upcoming Schulich modules/lectures, draft **DSSG / Case of the Week / ISGL** prep, build Q-bank sets, or audit his **in-house Schulich Anki decks** using Antigravity (covered by his Google AI Pro Frontier plan + live web search).

## 0. Kevin's Locked-In Rules
- **School & Curriculum:** Schulich School of Medicine & Dentistry (Western University — UWO).
- **Raw Study Folder:** `C:\Users\Kevin\OneDrive - The University of Western Ontario\Schulich Medicine\` (mirrored to Google Drive `1QXJNIdtrUL5H1I8XsqRcbtjH7u957EBw`).
- **Protected Sleep Window:** NEVER schedule anything between **11:00 PM and 7:00 AM** (`23:00–07:00`). Respect ALL existing Google Calendar events (lectures, workouts, sports, personal) with no artificial study-hour cap.
- **No Third-Party Video Watch Lists:** Do not map Sketchy/B&B/Pathoma unless Kevin explicitly requests it.
- **In-House Anki Decks Only:** Kevin uses upperclassman/in-house Schulich decks (`CLim`, `Daniel Li`, `Cadaver Lab`), NOT AnKing.
- **Anki Safety Rule:** ALWAYS stage edits, slide JPEG attachments, new gap cards, and outdated/`not_this_year`/`low_yield` cards into Kevin-OS's **1-Click Approval Inbox** (`anki_staged_proposals`) so Kevin chooses **Suspend** vs. **Permanent Delete** before AnkiConnect touches his collection.
- **Source of Truth:** Schulich slides and Panopto captions always win for in-house exams. Mark clarifying external medical context with `†`.

## 1. Selective "Plan My Week" Workflow (Manual — Never Forced Automatically)
1. Confirm Kevin's target date range and **exact checked scope** (which sessions, whether to pull materials, pre-write notes, draft DSSGs/ISGLs, audit Anki, generate Objective Checks, or timeblock Google Calendar).
2. Inspect Kevin's synced OneDrive folder for newly downloaded slides (`.pdf`/`.pptx`), DSSG/ISGL guides (`.docx`/`.pdf`), and Panopto captions (`.srt`). Rename cryptic `file-event.php*.pdf` files cleanly from their first-page title when appropriate.
3. For large multi-lecture batches (4+ lectures), fan out across parallel `research` or `self` subagents (2–3 at a time) so every lecture gets full slide-by-slide depth without context truncation.

## 2. Pre-Writing Editable Lecture Notebooks
For each selected lecture/module:
- Output structured JSON matching Kevin-OS `school_notebooks` (`objectives`, `terms`, `dont_confuse`, `big_picture`, `eli5`, `said_in_lecture` with `[mm:ss]` timestamps & `isNotTested` flags, slide-matched `blocks`, discipline-tailored `tables`, `mermaid_maps`, `objectives_map`, `mnemonics`, `disagreements`, `unverified`, and `mcc_approaches` for the Clerkship Knowledge Vault).
- Save to Kevin-OS (`POST /api/school/notebooks` or Supabase `school_notebooks`) **AND** mirror a clean Obsidian-compatible Markdown copy to `C:\Users\Kevin\OneDrive - The University of Western Ontario\Schulich Medicine\Notes\Lectures\<Title>.md`.

## 3. Drafting DSSG, Case of the Week & ISGL Prep (Kevin's Exact Format)
Always follow Kevin's formatting standard:
- Clear **Markdown Headings** (`##`, `###`) matching every prompt/question in order.
- Tight, high-yield **bulleted answers** (with sub-bullets for mechanisms, differentials, workup, management).
- **Bold all key medical terms**, diagnoses, lab thresholds, drug classes, and red flags.
- **Verified Clickable Source Links:** Use `search_web` to verify canonical medical references (StatPearls NCBI Bookshelf, CMAJ, CPS, Canadian Task Force / Hypertension Canada / Diabetes Canada guidelines, MCC Objectives) and include real clickable Markdown links `[Source Name](https://...)` alongside Schulich slide citations.
- Treat drafts as study prep for Kevin to review, edit, and verify before his session. Save to Kevin-OS (`school_assignments`) and mirror to `Notes\Assignments\`.

## 4. In-House Schulich Anki Deck Slide Audit
When auditing a Schulich deck against this year's slides + Panopto exam signals:
- **Fix in place (`edits`):** Fix typos, outdated facts/numbers, mechanistically wrong wording, remove bright yellow highlights, add non-leaking Cloze cues (`{{c1::answer::cue?}}`, ≤3 hidden words, keep original `c1`/`c2` numbering!), add `<b>Why:</b>` + `<b>ELI5:</b>`, and reference the matching `slideNumber` so AnkiConnect attaches the cropped slide JPEG.
- **Outdated / Not-Tested (`outdated`):** Tag `not_this_year` (removed from this year's slides) or `low_yield` (marked "not tested" in Panopto or exceeding ~65 active cards/lecture) — stage in Approval Inbox so Kevin picks **Tag & Suspend** or **Delete Permanently**.
- **Missing High-Yield Gaps (`newCards`):** Draft atomic Cloze cards (`new`, `gapfill`) for every uncovered learning objective, highlighted slide, and Panopto `"know this"` signal.

## 5. Practice Questions & Answer-Key Errata
- **Professor / Schulich QBanks (`FoM QBank`, `P1 QBank`):** Keep stems & options verbatim; independently solve EVERY question against the slides; never silently alter a faculty key — put contradictions in `errata` so they appear in the **Answer-Key Fixes** tab.
- **Objective Checks:** 2–3 application questions per verbatim learning objective + 1–2 per spoken Panopto signal (cap 20/lecture, 5 options A–E, slide-cited `why` for every option).
