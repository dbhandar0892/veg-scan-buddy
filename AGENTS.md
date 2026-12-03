<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.
<!-- LOVABLE:END -->

- Keep ingredient classification safeguards in the shared analyzer, with regression tests beside it, so learned data cannot override dietary rules.
- Web research calls use `streamChatCompletion` from `@lovable.dev/ai-gateway` with `tools: [{ type: "google_search" }]` (see `webResearch` in `src/lib/learn.server.ts`); the old `plugins: web` path returns empty answers.
- A product found by name search must pass `isSameProduct` before it stands in for a suggested alternative, because the search can return unrelated products.
- Keep scan speed-ups outcome-neutral: start checks early or side by side (rennet tiebreak, sugar check, web ingredient lookup), cap searches per call, and let `webResearch` start one backup call for a slow lookup; never shorten a check by skipping a dietary safeguard.
- `verifyCandidate` reuses a saved product (`findSavedCandidate`) before researching a suggested alternative again.
