# What the evidence supports

Read before writing advice or a report. Last checked: 31 December 2026.

## What we may and may not claim

| Statement | Status | Source |
|---|---|---|
| A page must be indexed and eligible for a snippet to appear in Google's AI features | Google says so | [AI optimization guide](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) |
| llms.txt, splitting text into chunks, rewriting for AI and special markup are not needed for Google's AI features | Google says so | same guide |
| Markup must describe what readers can see | Google policy | [Structured data policies](https://developers.google.com/search/docs/appearance/structured-data/sd-policies) |
| A business's own star rating about itself earns no stars | Google policy | [Review snippet](https://developers.google.com/search/docs/appearance/structured-data/review-snippet) |
| Doorway pages, hidden text and attempts to manipulate AI answers are spam | Google policy | [Spam policies](https://developers.google.com/search/docs/essentials/spam-policies) |
| A higher readiness score brings more AI citations | **Not proven.** One pre-registered study of a comparable score found no link with Perplexity citations (odds ratio 0.96, 95% interval 0.78 to 1.18) | [Auriti Labs](https://github.com/auriti-labs/geo-optimizer-skill) |
| Being cited means being recommended | **False.** They are separate results | [marketingskills, ai-seo](https://github.com/coreyhaines31/marketingskills) |
| An exact answer length or keyword density wins citations | **Not proven.** Our 40-60 words is a readability guide | none found |

So: the score measures readiness of the site's own pages. Only the separate visibility test says anything about AI answers, and it is a sample on one day.

## Which bot supports which claim

| To say this | Look at | Do not use |
|---|---|---|
| "Google's AI features can use the page" | Googlebot access, indexing, snippet rules | Google-Extended, which covers Gemini training and grounding, not Search |
| "ChatGPT search can find the page" | OAI-SearchBot | GPTBot, which is for training |
| "ChatGPT can open the page for a user" | ChatGPT-User | GPTBot |
| "Claude can find or open the page" | Claude-SearchBot, Claude-User | ClaudeBot, which is for training |
| "Perplexity can find the page" | PerplexityBot | any other bot |

Blocking a training bot is the owner's choice and never lowers AI search access.

## Four levels of AI visibility

Report the level that was seen, and no higher: **retrieved** (the page was read), **cited** (linked), **mentioned** (named), **recommended** (suggested as a choice). Note separately when the business is described wrongly or advised against.

## Sources reviewed and credits

Reviewed in December 2026 to choose the checks added in v1.1.0 of the skills. Ideas only: no code or text was copied, and none of these programs is run by our audits.

| Project | Licence |
|---|---|
| AgriciDaniel/claude-seo | MIT |
| auriti-labs/geo-optimizer-skill | MIT |
| zubair-trabzada/geo-seo-claude | MIT |
| seo-skills/seo-audit-skill | MIT |
| coreyhaines31/marketingskills | MIT |
| mykpono/ultimate-seo-geo | MIT |
| aaron-he-zhu/seo-geo-claude-skills | Apache-2.0 |
| anthropics/knowledge-work-plugins | Apache-2.0 |
