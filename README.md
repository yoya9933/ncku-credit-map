<div align="center">

# NCKU Credit Map

**成大水利及海洋工程學系學分規劃與畢業決策支援系統**<br />
*Rule-based academic planning and graduation decision-support system for NCKU Hydraulic and Ocean Engineering.*

[![Live Demo](https://img.shields.io/badge/Portfolio%20Demo-GitHub%20Pages-0ea5e9?style=for-the-badge&logo=githubpages&logoColor=white)](https://yoya9933.github.io/ncku-credit-map/demo.html)
[![verify](https://github.com/yoya9933/ncku-credit-map/actions/workflows/verify.yml/badge.svg)](https://github.com/yoya9933/ncku-credit-map/actions/workflows/verify.yml)
![Version](https://img.shields.io/badge/version-1.2.0-6366f1?style=flat-square)
![JavaScript](https://img.shields.io/badge/JavaScript-ES%20Modules-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![License](https://img.shields.io/badge/License-MIT-22c55e?style=flat-square)

</div>

---

## Why This Project Exists

Degree planning combines credit totals with interacting graduation rules. A feasible semester depends on official required-course identity, general-education subrules, prerequisites, recognition caps, timetable conflicts, department-elective minimums, GPA risk, and course-load limits. **NCKU Credit Map** turns those interacting rules into explicit, testable decisions — running entirely as a zero-build static web app.

---

## Official 114-Entry Graduation Model

The `v1.2` engine follows the department's official 114-entry checklist and required-course table (official sources are encoded in `curriculum.js` under `OFFICIAL_RULE_SOURCES`):

| Requirement | Official Rule |
| --- | --- |
| **Total Graduation Credits** | **135** credits |
| **Professional Required** | **71** credits across the 30 canonical professional-required courses |
| **Design Required** | **4** credits from 2 of the 4 official design courses (extra completed design credits roll into electives) |
| **Department Intro** | **1** credit — Hydraulic and Ocean Engineering Introduction (required-elective with required course record) |
| **General Education** | **28** credits: 4 Basic Chinese + 4 Foreign Language + 1 Exploring Tainan; ≥ 3 of 5 domains (domain credits capped at 18); Natural & Engineering Science max 1 course recognized; Fusion GE ≥ 1 credit (capped at 15); Life Practice capped at 4 credits |
| **Open Electives** | **31** credits, including **≥ 10** department-elective credits |
| **Non-Credit Gates** | PE completed for 4 semesters + English graduation gate (department-recognized B2 / remedial-English path) |

> **Manual Review Note:** The department states that the first attempt of department-required courses must be offered by the department. The app surfaces this as an explicit manual check in the graduation review.

---

## Core Capabilities

- **Official Graduation Engine**: Matches professional requirements by canonical course ID and enforces general-education credits, domain diversity, and recognition caps.
- **Prerequisites & Conflict Detection**: Structured `AND`/`OR` prerequisite eligibility, official 114-entry score thresholds, and automatic timetable conflict checks.
- **Explainable Automatic Planner**: Filters candidate schedules by credit limits, prerequisites, timetable conflicts, and risk thresholds; ranks valid schedules by course necessity, user priorities, downstream prerequisite unlock value, and target load fit before applying to Plan A/B/C.
- **GPA & Data Portability**: NCKU 4.3 GPA projection scoped to incomplete courses in the selected semester, full local course CRUD, JSON backup, CSV import/export with `generalSubarea` preservation, and 5-step LocalStorage undo snapshots.
- **Accessible & Print-Ready**: Responsive mobile layout and print-friendly graduation progress view.

---

## Project Structure

```text
ncku-credit-map/
├── curriculum.js                   # Official/stable curriculum facts + OFFICIAL_RULE_SOURCES
├── term-data.js                    # Semester-specific offerings, teachers, rooms, and time slots
├── app-core.js                     # Graduation rules, prerequisites, conflicts, GPA, and imports
├── auto-planner.js                 # Deterministic constraint search and plan ranking
├── app-ui.js                       # LocalStorage state, undo snapshots, CRUD, and UI rendering
├── auto-planner-ui.js              # Planner controls and recommendation application
├── quality-ui.js                   # UI quality and diagnostic helpers
├── index.html                      # Main application shell
├── demo.html                       # Sanitized portfolio-demo bootstrap
├── demo-state.json                 # Non-personal demo state overrides
├── docs/
│   ├── architecture.md             # Detailed architecture notes
│   └── case-study.md               # Portfolio case study
├── *.test.mjs                      # Rule, E2E graduation, planner, demo, and accessibility tests
└── .github/workflows/
    ├── verify.yml                  # CI syntax, lint, format, and test verification
    └── pages.yml                   # GitHub Pages automatic deployment
```

---

## Quick Start & Verification

### Run Locally
The app runs directly as static files with no build step required. Serve the repository root with any local HTTP server (e.g. `npx serve .` or `python -m http.server`) and open:
- `index.html` — full local workspace
- `demo.html` — sanitized portfolio demo state

### Verify & Test

```bash
npm install
npm run verify   # Runs check + ESLint + Prettier check + all 9 Node.js test suites
```

Individual scripts:
- `npm run check` — Node.js syntax checks across all JS modules
- `npm run lint` — ESLint check
- `npm run format:check` — Prettier formatting check
- `npm test` — Legacy regressions, official 114-entry rule tests, complete 135-credit graduation E2E test, auto-planner constraints, demo state, hardening and curriculum data-integrity tests, accessibility, and quality tests

---

## Deployment & Privacy Model

- **GitHub Pages**: `.github/workflows/pages.yml` automatically publishes the static site on pushes to `main` (select **GitHub Actions** under **Settings → Pages → Build and deployment** for first-time setup).
- **Privacy by Design**: The repository ships only with sanitized curriculum and demo data. Personal grades, course progress, recognition decisions, and schedules remain strictly in browser `LocalStorage` or ignored local export folders. `courseCode` identifies records in the app; `officialCourseCode` records verified course codes.

---

## Version & License

- **Version**: `1.2.0` — official 114 graduation-rule hardening. See [`CHANGELOG.md`](./CHANGELOG.md).
- **License**: [MIT License](./LICENSE).
