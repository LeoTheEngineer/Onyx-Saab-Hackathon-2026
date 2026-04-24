# Feature 5 — Polish Pass

## What we're building

A batch of small, mostly-UI refinements that tie Features 1\u20134 together into a console that feels professional. None of these are individually large; together they're the difference between "hackathon demo" and "demo that doesn't embarrass us."

## Scope

All the small items I flagged in the original UX pass plus a couple that will reveal themselves after shipping 1\u20134:

1. **Live header clock** \u2014 updates every second instead of once per mount.
2. **Overview redesign** \u2014 stat cards reflect progress (best win rate, last training delta, hardest attack set) rather than raw artifact counts.
3. **Empty states** \u2014 replace `[ no X yet ]` flat text with centered CTA cards.
4. **Inline confirm pattern** \u2014 replace `window.confirm` calls with a reusable in-page confirm component.
5. **Knowledge page deprecation** \u2014 reduce /knowledge to a "raw inspector" of patterns + matches + doctrine; mark as advanced / optional.
6. **Workflow card rewrite** \u2014 update Overview's "TYPICAL WORKFLOWS" copy to match the post-Feature-3 flow (Brain + Set \u2192 new version).
7. **Evaluation page brain polish** \u2014 make brain the primary selector, playbook dropdown becomes advanced.
8. **Consistent loading skeletons** \u2014 tables and chart panels use the same `mil-panel` skeleton state while fetching.
9. **Destructive-action guard** \u2014 require typing the name to delete a brain (hackathon-safe, prevents accidents on demo).
10. **Stale-job cleanup** \u2014 surface failed/stuck training jobs in the Overview with a one-click archive button.

## Out of scope

- Theme system / dark vs light toggle.
- Mobile responsive design. Hackathon target is a desktop judge laptop.
- Keyboard shortcuts. Nice to have, not needed for demo.

## Files

| File | Purpose |
|---|---|
| `README.md` | this file |
| `01-header-and-overview.md` | header clock + overview stat redesign + workflow copy |
| `02-empty-states.md` | reusable `EmptyState` component and all usages |
| `03-inline-confirm.md` | reusable `ConfirmButton` component + replace all `window.confirm` |
| `04-knowledge-deprecation.md` | /knowledge becomes "Raw Inspector"; remove from primary nav |
| `05-evaluation-brain-first.md` | brain selector primary, playbook advanced |
| `06-loading-skeletons.md` | generic `Skeleton` component and usages |
| `07-destructive-guards.md` | name-typed delete for brains |
| `08-testing.md` | verification |

## Order of work

1. `01-header-and-overview.md` \u2014 most-visible first.
2. `02-empty-states.md` \u2014 applies to every new page we shipped in 1\u20134.
3. `03-inline-confirm.md` \u2014 also a usability win across all pages.
4. `06-loading-skeletons.md` \u2014 consistency.
5. `04-knowledge-deprecation.md` \u2014 reduces nav clutter.
6. `05-evaluation-brain-first.md` \u2014 matches the Brain-as-primary story.
7. `07-destructive-guards.md` \u2014 demo safety last.
8. `08-testing.md`.

## Done criteria

- [ ] Header timestamp ticks every second.
- [ ] Overview shows 4\u20135 meaningful stat cards, not raw counts.
- [ ] Every "[ empty ]" text is replaced with a styled empty state with a CTA.
- [ ] No remaining `window.confirm` calls in the frontend.
- [ ] /knowledge is linked only from a "Raw inspector" footer link, not top nav.
- [ ] /evaluation leads with brain selection; playbook picker is collapsed under "Advanced".
- [ ] Fetch states in every page use the same skeleton appearance.
- [ ] Deleting a brain requires typing its name.
- [ ] Stale/failed jobs surface on Overview and can be archived.
