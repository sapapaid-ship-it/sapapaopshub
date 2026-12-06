# SAPAPA OPS HUB — Design System

Synthesized from the 3 installed web design skills in `.agents/skills/`:
1. **UI/UX Pro Max** (`nextlevelbuilder/ui-ux-pro-max-skill`) — Design intelligence, typography pairing, color tokens, data-dense operational dashboard layout.
2. **Web Design Guidelines** (`vercel-labs/agent-skills`) — Accessibility, keyboard focus, semantic controls, reduced motion, hydration safety, and touch ergonomics.
3. **Impeccable** (`pbakaus/impeccable`) — Operate-mode craft floor, visual hierarchy, browser surface polish, and restraint.

## Surface Mode
- **Mode:** `Operate` (Fashion Multi-Channel Seller Operations Center).
- **Principle:** Scanability, numeric precision, and task velocity outrank ornament. Brand character lives in typography, warm stone neutrals, obsidian contrast, and crisp hairline structure.

## Palette — Fashion Atelier Obsidian & Warm Stone
| Token | Hex | Role |
|---|---|---|
| `--background` | `#FAF9F7` | Warm alabaster stone canvas ground |
| `--surface` | `#FFFFFF` | Primary elevated card & table surface |
| `--surface-subtle` | `#F4F2ED` | Subtle headers, muted chips, inset KPI groups |
| `--border-soft` | `#E6E3DC` | 1px hairline card & divider borders |
| `--shell-dark` | `#121211` | Tailored obsidian sidebar & mobile topbar |
| `--ink-primary` | `#141413` | Primary typography & obsidian primary CTA |
| `--ink-secondary` | `#524F48` | Secondary labels (WCAG AAA on white) |
| `--ink-muted` | `#6B675E` | Helper text & timestamps (WCAG AA on white) |
| Semantic Success | `#047857` / `#ECFDF5` | Profit, paid settlement, healthy ROAS, active store |
| Semantic Warning | `#B45309` / `#FFFBEB` | Pending returns, due invoices, near-target pace |
| Semantic Critical | `#BE123C` / `#FFF1F2` | Low stock critical, negative settlement, rejected SKU |

## Typography
- **UI & Headings:** `Plus Jakarta Sans` via `next/font/google` (`--font-sans`), `text-wrap: balance`, `-0.02em` heading tracking.
- **Data, SKUs, Resi & Codes:** `JetBrains Mono` via `next/font/google` (`--font-mono`).
- **Numerals:** `font-variant-numeric: tabular-nums` enforced on all KPI figures, financial totals, ROAS, and tables.

## Craft & Accessibility Rules
- Skip link (`#main-content`) and `aria-current="page"` on active navigation.
- Visible `:focus-visible` obsidian ring across all controls (never remove outline without replacement).
- Semantic `<button>` / `<Link>` for interactive actions (no clickable `<div>` without keyboard parity).
- Full keyboard navigation (`Ctrl+K`, `ArrowUp`/`ArrowDown`, `Enter`, `Escape`) in Global Search.
- Single elevation declaration (clean hairline border, avoiding ghost-card double shadows).
- No one-sided colored accent bars (`border-l-4`) on rounded cards.
- Explicit transition properties (no `transition-all`) + `@media (prefers-reduced-motion: reduce)`.
- Safe-area bottom padding on mobile bottom navigation (`env(safe-area-inset-bottom)`).
