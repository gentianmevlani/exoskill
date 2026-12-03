---
name: copy
description: Clear, honest UI and product copywriting. Action verbs on buttons, specific headings, three-part error messages, useful empty and confirmation states, consistent terminology, sentence case and zero AI puffery. Use when writing or auditing interface text or landing copy.
---

# Copy

Interface copy is part of the control: if a person has to read twice to know what happens when they click, the label is broken. Write like a calm engineer explaining the product to a busy colleague.

## 1. Core rules

- **Say what the thing does, not how good it is.** Name the input, the action and the result ("Import CSV orders into Postgres", never "Seamlessly streamline your data workflow").
- **Sentence case everywhere:** headings, buttons, tabs, menu items, table headers and form labels. Capitalize only the first word and real proper nouns (`API keys`, `GitHub`, `CSV`).
- **One noun per concept across the whole product.** Do not call the same thing a *workspace* in nav, a *project* in settings, and a *team* in billing. Match the domain's real words.
- **Cut every word that carries no information:** *actually*, *simply*, *just*, *easily*, *seamlessly*, *quickly*, *please note that*, *in order to*.
- **Active voice, second person:** "You have no API keys yet" or "No API keys yet" — never "No API keys have been created by the user".

## 2. Banned AI copy habits

Delete and rewrite these on sight unless quoting a source verbatim:

- **AI buzzwords:** *elevate*, *unleash*, *unlock*, *supercharge*, *empower*, *harness*, *delve*, *tapestry*, *testament*, *landscape*, *pivotal*, *seamless*, *next-generation*, *cutting-edge*, *game-changing*, *craft* (as marketing hype), *bespoke*, *synergy*, *frictionless*.
- **Negative parallelisms and throat-clearing:** "Not just X — it's Y", "Built for X, designed for Y", "In today's fast-paced world", "Whether you're a startup or an enterprise".
- **Rule-of-three filler:** triads of near-synonyms ("fast, reliable, and scalable"; "plan, build, and ship with confidence") that could sit on any product on earth.
- **Em-dash and slogan addiction:** one-word dramatic fragments ("Simple. Powerful. Yours.") and strings of em dashes replacing plain periods or colons.
- **Fabricated proof:** invented customer names ("Acme", "John Doe"), unverified percentages ("99.99% uptime", "10x faster"), fake testimonials, or unowned company logos. When real numbers do not exist yet, describe the mechanism instead of inventing a metric, and list any sample records clearly for the owner.

## 3. Controls, menus and dialogs

- **Buttons start with a specific verb + object:** `Create webhook`, `Export 42 invoices`, `Send invite`, `Save changes`. Never `Submit`, `OK`, `Yes`, `Confirm` or `Click here`.
- **Destructive confirmations name the target and the consequence:**
  - Title: `Delete project "billing-api"?`
  - Body: `This permanently deletes 14 webhooks and their delivery logs. You cannot undo this.`
  - Buttons: `Delete project` (destructive) and `Cancel` ( never `Yes` / `No`, never `Delete` paired with `Close`).
- **Toggles and checkboxes describe the enabled state positively:** `Require two-factor sign-in` (never `Disable password-only login` where on = off).

## 4. Errors, empty states and loading

- **Errors answer three questions in one or two short sentences:** what failed, why (in user terms, never raw stack traces or enum codes like `ERR_INVALID_ARG`), and what to do next.
  - Bad: `Invalid request (422).`
  - Good: `That webhook URL must start with https://. Use an HTTPS endpoint or test locally with a tunnel.`
  - Never blame the person ("You entered an invalid email"); state the requirement ("Enter an email address like name@company.com").
- **Empty states explain what lives here and offer the one starting action:**
  - Heading: `No webhooks yet`
  - Line: `Webhooks send signed JSON events to your server when an order changes.`
  - Action: `Add webhook`
  - Filtered-empty states differ from first-run empty states: `No orders match "refunded"` + `Clear filters` (never tell a returning user they have zero orders when a filter hid them).
- **Loading and progress:** name what is happening when a wait exceeds a beat (`Checking 4 migrations…`, `Uploading invoice.pdf (2.1 MB)…`), and confirm completion quietly (`Saved`, `Copied API key`, `Sent invite to ada@company.com`).

## 5. Headings, forms and numbers

- **Landing and section headings make a concrete, falsifiable statement** under ~10 words ("Signed webhooks that never double-fire", not "Enterprise-grade event infrastructure"). Pair with one plain supporting sentence that explains how.
- **Helper text sits above or below the field, never inside `placeholder`.** Placeholders show format examples only (`https://example.com/webhooks`).
- **Numbers and time:** write numerals (`3 retries`, `15 minutes`, not `three retries`); include units (`5 MB max`, `UTC`); use unambiguous dates (`3 Dec 2026` or `Dec 3, 2026`, never `03/12/26`).

## 6. Copy review pass

1. Read every heading and button label in isolation: could a stranger tell what product this is and what each button will do?
2. Grep changed files for banned AI words, `Submit`, `Confirm`, `Click here`, `Lorem`, `Acme`, `John Doe`, raw error codes shown to users, and inconsistent nouns.
3. Check every async view for distinct first-run empty, filtered-empty, loading and actionable error text.
4. Report any placeholder sample data left for the owner to replace.
