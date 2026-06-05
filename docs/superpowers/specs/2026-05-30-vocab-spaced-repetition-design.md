# Spaced Repetition Vocabulary Review — Design Spec

## Overview

Add spaced-repetition memory review to the VocabLibrary, using SM-2 adaptive algorithm and flashcard-based UI. Daily reminders on Dashboard and Navbar badge show how many words are due for review.

## User Requirements (Confirmed)

| # | Decision | Choice |
|---|----------|--------|
| 1 | Entry point | Dashboard card + Navbar badge |
| 2 | Interaction | Classic flip card + self-assessment |
| 3 | Algorithm | SM-2 adaptive |
| 4 | Word enrollment | Auto-enroll on save + can pause/resume |
| 5 | Session pacing | Batches of ~10 words |
| 6 | First learning | Same-day first look, next-day review starts |
| 7 | Statistics | Progress-type: streak, completion rate, total reviews |
| 8 | Self-rating | 3 levels: forgot / fuzzy / remembered |
| 9 | Card front | Word + optional context hint |

## Architecture

Server-driven (Approach A). SM-2 logic lives on the Express backend. New SQLite tables persist review state. Frontend reads via REST API.

## Data Model

### New table: `review_schedule`

| Column | Type | Description |
|--------|------|-------------|
| `vocab_id` | TEXT PK | FK → vocab_entries.id |
| `easiness_factor` | REAL | SM-2 EF, default 2.5, min 1.3 |
| `interval` | INTEGER | Current interval in days |
| `repetitions` | INTEGER | Consecutive correct count |
| `next_review_date` | TEXT | ISO date for next review |
| `last_review_date` | TEXT | ISO timestamp of last review |
| `last_quality` | INTEGER | Last quality score (0/3/5) |
| `status` | TEXT | `'active'` or `'paused'`, default `'active'` |
| `created_at` | TEXT | ISO timestamp when first enrolled |

### New table: `review_log`

| Column | Type | Description |
|--------|------|-------------|
| `id` | INTEGER PK | Auto-increment |
| `vocab_id` | TEXT | FK → vocab_entries.id |
| `reviewed_at` | TEXT | ISO timestamp |
| `quality` | INTEGER | Score (0/3/5) |
| `interval_before` | INTEGER | Interval before this review |
| `interval_after` | INTEGER | Interval after SM-2 update |
| `easiness_factor` | REAL | EF after this review |

### SM-2 Algorithm (server-side)

Rating → quality mapping:
- **Forgot** → q=0 → reset interval to 1 day, repetitions = 0
- **Fuzzy** → q=3 → moderate interval growth
- **Remembered** → q=5 → full interval growth with EF multiplier

Initial state on word save: EF=2.5, interval=0, next_review_date=tomorrow, repetitions=0.

### Migration for existing words

When the feature is first deployed, existing `vocab_entries` have no `review_schedule` rows. On startup, the server creates a `review_schedule` row for every vocab entry that doesn't yet have one, with `next_review_date = today` (so they appear in the review queue immediately). This is a one-time backfill, not a recurring check.

## API Endpoints

All under `/api/review`:

### `GET /api/review/due`
- **Query**: `?limit=10`
- **Logic**: SELECT vocab_entries joined with review_schedule WHERE status='active' AND next_review_date <= today, ORDER BY interval ASC, LIMIT N
- **Response**: `{ words: VocabEntry[], total: number, batchSize: number }`
  - Each word carries SM-2 fields: `ef`, `interval`, `repetitions`

### `POST /api/review/submit`
- **Body**: `{ results: [{ vocabId: string, quality: 0|3|5 }] }`
- **Logic**: For each result, run SM-2 calculation, update review_schedule, insert review_log
- **Response**: `{ processed: number, stats: { todayDone, todayTotal, streak } }`

### `GET /api/review/stats`
- **Response**: `{ todayDue, todayDone, todayRemaining, streak, totalReviewed }`
- **Streak logic**: consecutive days completing all due reviews. Days with zero due words do not break the streak.

### `PUT /api/review/:vocabId/toggle-pause`
- **Logic**: Toggle `review_schedule.status` between `'active'` and `'paused'`
- **Response**: `{ vocabId, status }`

## Frontend Components

### Route addition
- `/review` → ReviewSession page (new)

### Modified files

**Dashboard** (`src/pages/Dashboard.tsx`):
- Add ReviewDashboardCard to the 3-column stat grid: shows todayDue, "Start Review" button if >0, or completed checkmark
- Reads `reviewStats` from AppContext
- Card style: same as existing stat cards (`bg-surface p-6 rounded-2xl border shadow-sm`)

**Navbar** (`src/components/layout/Navbar.tsx`):
- Add red badge on Vocabulary icon when `reviewStats.todayDue > 0`
- Badge style: `bg-red-500 text-white text-[9px] font-bold rounded-full w-4 h-4 absolute -top-1 -right-1`

**VocabLibrary** (`src/pages/VocabLibrary.tsx`):
- Top banner: `bg-accent-light border border-accent/20 rounded-2xl p-4` with "Start Review" button (shown when todayDue > 0)
- Per-word pause/resume button: small icon toggle, paused words shown with reduced opacity
- Calls `PUT /api/review/:vocabId/toggle-pause`

**AppContext** (`src/context/AppContext.tsx`):
- New field: `reviewStats: { todayDue, todayDone, streak }`
- New action: `SET_REVIEW_STATS`
- Fetch stats on app load alongside existing `/api/state`

### New files

**ReviewSession** (`src/pages/ReviewSession.tsx`):
- Full-page route at `/review`, wrapped in PageWrapper
- Fetches `GET /api/review/due?limit=10` on mount
- Manages review queue locally (transient, not in global state)
- Renders ReviewFlipCard, ReviewBatchProgress, ReviewBatchComplete
- Batch complete → POST results, then option for next batch or exit
- All done → navigate to ReviewComplete state (in-page)

**ReviewFlipCard** (`src/pages/ReviewSession.tsx` or `src/components/review/ReviewFlipCard.tsx`):
- Front: word in `font-serif font-bold text-accent text-3xl` + language badge (EN/FR) + "Show hint" button that reveals `context` if available
- Click to flip: CSS 3D `rotateY(180deg)` with `transform-style: preserve-3d`
- Back: definition, example (italic), example translation
- Three self-rate buttons at bottom:
  - Forgot: `bg-bg border border-border text-text-secondary rounded-full`
  - Fuzzy: `bg-[#F5E6D3] text-[#B86E1B] rounded-full`
  - Remembered: `bg-accent-light text-accent rounded-full`
- After rating: card slides out (motion.div), next card slides in

**ReviewBatchProgress**: horizontal dot indicators, current/total count

**ReviewBatchComplete**: batch summary ("7/10 correct"), "Next Batch" / "Finish Later" buttons

**ReviewComplete**: final summary, streak animation, "Back to Dashboard" button

## Design System Compliance

- All colors use CSS custom properties (`var(--color-*)`) for dark mode
- Typography: Inter for UI, Lora for words/headings
- Cards: `rounded-3xl` / `rounded-2xl` with `border border-border shadow-sm`
- Buttons: `rounded-full` with accent colors
- Labels: `text-[10px] font-bold uppercase tracking-[0.16em]`
- Animations: `motion/react` with opacity + y-axis transitions
- Icons: Lucide React
- Layout: `md:ml-20 min-h-screen` matching all pages

## Data Flow

```
App start
  → AppProvider fetches /api/review/stats + /api/state
  → dispatch SET_REVIEW_STATS
  → Dashboard reads reviewStats.todayDue
  → Navbar reads reviewStats.todayDue

User clicks "Start Review"
  → navigate to /review
  → ReviewSession fetches GET /api/review/due?limit=10
  → User flips cards, rates each
  → Batch complete → POST /api/review/submit
  → Response updates reviewStats
  → Option: next batch or exit

Pausing a word
  → VocabLibrary → PUT /api/review/:id/toggle-pause
  → Locally adjust reviewStats.todayDue by ±1
```

## Edge Cases

- **Zero words due**: Dashboard card shows "No reviews due today"; Navbar badge hidden; VocabLibrary banner hidden
- **All words paused**: Same as zero due
- **Mid-review exit**: User clicks "Finish Later" → already-rated cards in the current batch are submitted immediately (POST /api/review/submit with partial results). Unrated cards remain in the due queue and will appear on next fetch. Closing the page without clicking "Finish Later" also triggers the same partial submit via a cleanup effect or beforeunload handler.
- **Word deleted from vocab**: `review_schedule` and `review_log` rows for that vocab_id are deleted in the same transaction.
