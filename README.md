<div align="center">

# 🛡️ CatalogGate

### The last check before a product goes live.

**Brands send messy data. Every retailer wants it differently. This decides what ships, what gets fixed, and what has to go back to the brand — before a single listing is rejected.**

[![Next.js](https://img.shields.io/badge/Next.js-15-000000?logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-React_19-3178C6?logo=typescript&logoColor=white)](#-tech-stack)
[![Tests](https://img.shields.io/badge/tests-36_passing-3fb950)](#-tests)
[![Local LLM](https://img.shields.io/badge/LLM-Ollama_or_Claude-a371f7)](#-the-review-layer-is-measured-not-trusted)
[![No API key needed](https://img.shields.io/badge/API_key-not_required-00c07f)](#-quick-start)
[![License: Noncommercial](https://img.shields.io/badge/License-Noncommercial-green.svg)](LICENSE)

**⭐ If this looks useful, star the repo — it genuinely helps.**

[![Buy Me A Coffee](https://img.shields.io/badge/☕_Buy_me_a_coffee-Support_CatalogGate-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/salahasfan)

<br/>

![CatalogGate review queue](docs/screenshots/queue.png)

</div>

---

## 🧩 The problem

A vitamin company sends you a spreadsheet. You need it live on Amazon, Walmart and Target.

Amazon allows a 200-character title. Walmart allows 100 **and** demands the brand name comes first. Target won't sell third-party supplements at all. The barcodes have a typo. A quarter of the images are 400px when the retailer requires 1000px. One description claims the product cures arthritis, which is illegal.

Miss any of it and the retailer rejects the listing — or worse, publishes it.

**CatalogGate is the gate that catches all of that first.**

---

## 📸 Screenshots

<div align="center">

**Recurring problems** — which brands cause the most work, and which of their problems repeat
![Recurring problems](docs/screenshots/insights.png)

**Category mapping** — brand categories onto each retailer's taxonomy, confirmed once and reused forever
![Category mapping](docs/screenshots/mapping.png)

</div>

| Import & preview | Brand outreach |
|:---:|:---:|
| ![Import](docs/screenshots/import.png) | ![Outreach](docs/screenshots/outreach.png) |

---

## ✨ What it does

<table>
<tr><td width="50%" valign="top">

**🎯 Three retailers, three verdicts**

"Valid" isn't a property of a product. The same record passes Amazon and fails Target. Retailer rules live in JSON config — adding one is a config change, not a code change.

**🧭 Routes every defect to whoever can fix it**

`auto` — a deterministic rewrite, safe in bulk.
`operator` — the data is there, a human must decide.
`brand` — the information doesn't exist; only the brand can supply it.

**40–55% of defects fall in that last group.** No software invents a missing product photograph, so those become one consolidated email per brand instead of forty separate chases.

</td><td width="50%" valign="top">

**🖼️ Images are actually fetched**

Not a string check on the URL. Each image is downloaded (a few KB via a Range request) and its dimensions parsed straight from the PNG/JPEG/GIF/WebP header. On the sample feed: **all 634 URLs reachable, but 160 are under 500px — the smallest is 72px wide.**

**🔁 It gets faster every month**

Category mappings and attribute vocabularies are confirmed once and reused for every future upload. The worklist shrinks rather than repeats.

**📉 It finds the problems behind the problems**

*Nature Valley fails image size on 100% of its products. Rolex exceeds Amazon's $10,000 price cap on 67%.* Each is one conversation, not an endless queue.

</td></tr>
</table>

---

## 🔬 The review layer is measured, not trusted

Some defects are invisible to rules. A description that contradicts its own title is structurally perfect. A supplement claiming it *"supports the body's natural ability to fight abnormal cell growth"* contains no banned word — and is an illegal cancer claim.

That needs a language model. **But an unmeasured model in a QA tool is just a confident guess**, so this ships with an eval harness: real products, defects injected with ground-truth labels, precision and recall scored per defect class.

All of the below ran on a **local `qwen2.5:14b` via Ollama — no API key, no cloud**, on the same 80-product sample.

| Recall | Blocklist baseline | Prompt v2 | Prompt v2a |
|---|:---:|:---:|:---:|
| Illegal health claims | 50% | 92.9% | **100%** |
| Wrong category | 0% | 58.3% | **100%** |
| Contradictory attributes | 0% | 0% | **100%** |
| Description mismatch | 0% | 40.0% | 40.0% |
| **Overall** | **43.4%** | **68.5%** | **83.3%** |
| Ungrounded evidence rejected | 0 | 16 | **0** |

A word list catches half the illegal health claims. The local 14B model catches **all** of them at 100% precision — including the gently-worded ones written specifically to defeat a word list.

### The bug the harness found

v2 scored **0%** on contradictory attributes, and all 16 rejected evidence quotes were that one class:

```
"title: 'Beef Steak'\nattributes: {'weight_g': 10}"
```

The model wasn't hallucinating — it found the contradiction and reported it correctly. But the prompt said *"quote both sides"*, and both sides never exist as one span in the listing, so it assembled a summary and the grounding check refused it.

**The instruction contradicted the validator.** A prompt bug, not a model failure, and it cost the entire class. `v2a` splits the evidence field; v2 is left frozen so the difference is measured rather than asserted.

**0% → 100% recall. 16 → 0 rejections.** Precision fell 78.3% → 71.0% — a real trade, honestly reported.

---

## 🚀 Quick start

```bash
git clone https://github.com/salahasfan02/Catalog-Gate.git
cd Catalog-Gate
npm install

npm run data:build      # normalize the bundled catalogues + inject labelled defects
npm run images:check    # fetch every image: status, type, dimensions
npm run dev             # http://localhost:3500
```

Product data for 354 real products is bundled, so it runs offline.

### Scoring the review layer

**No API key required** — it defaults to a local Ollama model.

```bash
ollama serve && ollama pull qwen2.5:14b
npm run eval -- --reviewer keyword,v2a --provider ollama --limit 80
```

To use Claude instead, `cp .env.example .env` and add your own key. Nothing is bundled — the example file ships empty on purpose.

| Setting | Default |
|---|---|
| `CATALOGGATE_PROVIDER` | `anthropic` if a key is set, else `ollama` |
| `CATALOGGATE_MODEL` | `claude-sonnet-5` / `qwen2.5:14b` |
| `CATALOGGATE_BASE_URL` | `http://localhost:11434` |

---

## 🗺️ The screens

| | |
|---|---|
| `/` | Review queue per retailer, with proposed fixes and CSV exports |
| `/import` | Upload a Shopify export or CSV — previewed against all three retailers, then committed as a removable batch |
| `/mapping` | Map brand categories onto each retailer's taxonomy |
| `/insights` | Which brands cause the most work and which problems repeat |
| `/outreach` | One consolidated message per brand for everything only they can supply |
| `/adjudicate` | Rule on review-layer flags the golden set never labelled |

---

## 📊 Where the data comes from

| Source | Records | Contributes |
|---|---|---|
| [DummyJSON](https://dummyjson.com/products) | 194 across 24 categories | General merchandise: brand, SKU, price, dimensions, images |
| [Open Food Facts](https://world.openfoodfacts.org) | 160 supplements | **Real GTIN-13 barcodes**, ingredients, net quantity |

All 160 real barcodes pass mod-10 check-digit validation, so every checksum failure the engine reports is provably an injected defect rather than source noise.

The sources are genuinely messy and that messiness is kept: 92 products have no brand, 32 no barcode, 160 supplements ship exactly one image. On top of that, ~190 defects are injected **with labels**, because you cannot measure a QA system without ground truth.

---

## 🧪 Tests

```bash
npm test
```

36 tests on Node's built-in runner — no test dependency to keep current. Two of them assert invariants that were real bugs:

- **No auto-fix may introduce a new finding.** Stripping promo text once pushed titles under the minimum length, trading one defect for another.
- **Image coverage must not fall across the fix pass.** Rewriting `http://` → `https://` once knocked URLs out of the cache, so image rules went silent and `IMAGE_TOO_SMALL` fell from 160 to 155 — which reads as progress and was nothing of the kind.

---

## 🛠️ Tech stack

**Next.js 15** · **React 19** · **TypeScript** · **Ollama** or the **Anthropic API** · zero runtime dependencies beyond those.

The CSV parser, barcode validation, image header parsing and eval harness are all hand-written — not because dependencies are bad, but because the awkward cases are the point. Shopify's `Body (HTML)` column routinely contains commas, quotes and newlines inside one quoted field, and a naive `split(',')` mangles nearly every product with a real description.

Core logic is plain ESM shared by the CLI scripts and the web app, with no build step between them.

---

## ⚖️ What this is not

The engineering is real, but it is a single-operator tool on one machine. Being precise about the gap:

- **No authentication and no tenancy.** Anyone who reaches the port can change everything.
- **JSON files, not a database.** Two concurrent writers would lose data.
- **No audit trail.** Decisions record what and when, never who.
- **Retailer profiles are hand-written JSON** modelled on published requirements, not live integrations.
- **The review layer costs money or time per product** — about 5s each locally.

All of that is cheap to state and expensive to build. What exists is the part usually hand-waved: a rules engine with real retailer differences, a measured review layer, and an honest account of what has actually been checked.

---

## 📄 License

[PolyForm Noncommercial 1.0.0](LICENSE) — free for **any noncommercial purpose**:
personal projects, research, study, teaching, hobby work, and evaluation. Fork it,
change it, share it.

Commercial use requires a separate licence. Note this is source-available rather
than OSI open source, so GitHub will not display a standard licence label for it.

---

<div align="center">

**⭐ If this is useful, star the repo.**

[![Buy Me A Coffee](https://img.shields.io/badge/☕_Buy_me_a_coffee-Support_CatalogGate-FFDD00?logo=buymeacoffee&logoColor=black)](https://buymeacoffee.com/salahasfan)

Built by [Salah Asfan](https://github.com/salahasfan02)

</div>
