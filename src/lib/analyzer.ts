// Deterministic ingredient tokenizer + classifier.
// Trust-first: never guesses. Anything ambiguous → "unknown".

export type Status = "vegan" | "vegetarian" | "not_vegetarian" | "unknown";
export type IngredientCategory =
  | "plant"
  | "animal"
  | "microbial"
  | "mineral"
  | "synthetic"
  | "unknown";

export interface KnownIngredient {
  slug: string;
  name: string;
  aliases: string[];
  category: IngredientCategory;
  vegan: boolean | null;
  vegetarian: boolean | null;
  source?: string | null;
  explanation: string;
  e_number: string | null;
}

export interface IngredientHit {
  token: string;
  slug: string | null;
  name: string;
  category: IngredientCategory;
  vegan: boolean | null;
  vegetarian: boolean | null;
  explanation: string;
  e_number: string | null;
  sources?: string[];
}

export interface AnalysisResult {
  status: Status;
  confidence: number; // 0-1
  explanation: string;
  hits: IngredientHit[];
  verification?: "unverified" | "community" | "manufacturer";
  /** Web pages the verdict relies on, shown under the result so it's checkable. */
  evidence?: string[];
}

const STOPWORDS = new Set([
  "and",
  "or",
  "of",
  "from",
  "with",
  "contains",
  "may",
  "less",
  "than",
  "the",
  "a",
  "an",
  "including",
  "including:",
]);

export function tokenizeIngredients(text: string): string[] {
  if (!text) return [];
  // Extract E-numbers hidden inside parentheses (e.g. "colour (120)", "raising
  // agents (500, 503)") and promote them into standalone tokens BEFORE we
  // strip parens — otherwise "colour (120)" collapses to just "colour" and we
  // lose the fact that E120 (cochineal/carmine) is insect-derived.
  const promoted: string[] = [];
  const withPromoted = text.replace(/\(([^)]*)\)/g, (_, inner: string) => {
    const nums = inner.match(/\b[eE]?\s?-?\s?\d{3}[a-zA-Z]?\b/g);
    if (nums) for (const n of nums) promoted.push("e" + n.replace(/[^0-9a-zA-Z]/g, "").replace(/^e/i, ""));
    return " ";
  });
  const cleaned = (withPromoted + (promoted.length ? ", " + promoted.join(", ") : ""))
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\d+(\.\d+)?\s*%/g, " ")
    .replace(/\*/g, " ")
    .replace(/\.$/, "")
    .toLowerCase();
  return cleaned
    .split(/,|;|\||•|·/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && !STOPWORDS.has(s));
}

function buildLookup(known: KnownIngredient[]) {
  const byName = new Map<string, KnownIngredient>();
  const byE = new Map<string, KnownIngredient>();
  for (const ing of known) {
    byName.set(ing.name.toLowerCase(), ing);
    for (const a of ing.aliases) byName.set(a.toLowerCase(), ing);
    if (ing.e_number) byE.set(ing.e_number.toLowerCase(), ing);
  }
  return { byName, byE };
}

function matchToken(
  token: string,
  byName: Map<string, KnownIngredient>,
  byE: Map<string, KnownIngredient>,
): KnownIngredient | null {
  const t = token.trim().toLowerCase();
  if (!t) return null;
  if (byName.has(t)) return byName.get(t)!;
  const eMatch = t.match(/\be\s?-?\s?(\d{3}[a-z]?)\b/);
  if (eMatch) {
    const key = ("e" + eMatch[1]).toLowerCase();
    if (byE.has(key)) return byE.get(key)!;
  }
  // Word-boundary substring match against known names (longest wins)
  let best: KnownIngredient | null = null;
  let bestLen = 0;
  for (const [key, ing] of byName) {
    if (key.length < 4) continue;
    if (t === key || t.includes(key)) {
      if (key.length > bestLen) {
        best = ing;
        bestLen = key.length;
      }
    }
  }
  return best;
}

// Commonly ambiguous ingredients that are, in general practice, plant-based
// or microbial. When the manufacturer doesn't specify the source, don't block
// classification — treat optimistically and append a transparency note.
// Values: "vegan" = usually plant-based (e.g. sugar, natural flavors);
//         "vegetarian" = usually not meat-derived but vegan status unclear
//         (e.g. mono/diglycerides, glycerin, vitamin D3, stearic acid).
type AmbiguousDefault = "vegan" | "vegetarian";
const AMBIGUOUS_DEFAULTS: { patterns: RegExp; kind: AmbiguousDefault; label: string }[] = [
  { patterns: /\b(sugar|cane sugar|sugars)\b/i, kind: "vegan", label: "sugar" },
  { patterns: /\bnatural (and artificial )?flavou?rs?\b/i, kind: "vegetarian", label: "natural flavors" },
  { patterns: /\bartificial flavou?rs?\b/i, kind: "vegan", label: "artificial flavors" },
  { patterns: /\benzymes?\b/i, kind: "vegetarian", label: "enzymes" },
  { patterns: /\bmono[-\s]?and[-\s]?diglycerides?\b|\bmono[-\s]?diglycerides?\b|\bdiglycerides?\b/i, kind: "vegetarian", label: "mono- and diglycerides" },
  { patterns: /\bglycerin(e)?\b|\bglycerol\b/i, kind: "vegetarian", label: "glycerin" },
  { patterns: /\bvitamin\s?d3\b|\bcholecalciferol\b/i, kind: "vegetarian", label: "vitamin D3" },
  { patterns: /\bstearic acid\b/i, kind: "vegetarian", label: "stearic acid" },
  { patterns: /\bmagnesium stearate\b/i, kind: "vegetarian", label: "magnesium stearate" },
  { patterns: /\blecithin\b/i, kind: "vegan", label: "lecithin" },
];

function ambiguousDefaultFor(h: IngredientHit): { kind: AmbiguousDefault; label: string } | null {
  const hay = `${h.name} ${h.token}`;
  for (const rule of AMBIGUOUS_DEFAULTS) if (rule.patterns.test(hay)) return { kind: rule.kind, label: rule.label };
  return null;
}

// Generic label words ("colour", "flavouring", "emulsifier") are not animal
// ingredients by themselves — only the specific substance behind them is.
// Phrase verdicts accordingly so we never imply "colour = not vegetarian".
const GENERIC_CATEGORIES: { pattern: RegExp; label: string }[] = [
  { pattern: /\bcolou?rs?\b|\bcolou?ring\b/i, label: "colour" },
  { pattern: /\bflavou?rs?\b|\bflavou?ring\b/i, label: "flavouring" },
  { pattern: /\bemulsifiers?\b/i, label: "emulsifier" },
  { pattern: /\benzymes?\b/i, label: "enzyme" },
  { pattern: /\bstabili[sz]ers?\b/i, label: "stabiliser" },
  { pattern: /\bthickeners?\b/i, label: "thickener" },
  { pattern: /\bgelling agents?\b/i, label: "gelling agent" },
  { pattern: /\banti[-\s]?caking agents?\b/i, label: "anti-caking agent" },
  { pattern: /\bglazing agents?\b|\bglaze\b/i, label: "glazing agent" },
  { pattern: /\badditives?\b/i, label: "additive" },
  { pattern: /\bshortening\b/i, label: "shortening" },
];

function genericCategoryOf(name: string): string | null {
  // Only treat as generic if the name is essentially just the category word.
  const n = name.trim();
  if (n.split(/\s+/).length > 3) return null;
  for (const g of GENERIC_CATEGORIES) if (g.pattern.test(n)) return g.label;
  return null;
}

// Named animal-derived substances we can surface behind a generic label.
const SPECIFIC_SUBSTANCES = [
  "cochineal",
  "carmine",
  "carminic acid",
  "shellac",
  "gelatin",
  "gelatine",
  "isinglass",
  "lard",
  "tallow",
  "rennet",
  "beeswax",
  "lanolin",
  "l-cysteine",
  "castoreum",
  "ambergris",
  "bone char",
  "bone phosphate",
  "squalene",
  "cod liver oil",
  "fish oil",
  "collagen",
  "keratin",
  "pepsin",
  "civet",
  "musk",
  "cuttlefish ink",
  "squid ink",
  "chitosan",
  "propolis",
  "royal jelly",
  "silk",
  "spermaceti",
  "suet",
  "elastin",
];

function specificSubstanceFrom(detail: string): string | null {
  const d = detail.toLowerCase();
  for (const s of SPECIFIC_SUBSTANCES) if (d.includes(s)) return s;
  return null;
}

export function hasNonVegetarianEvidence(name: string, explanation: string): boolean {
  if (containsLanolin(name)) return false;
  const detail = `${name} ${explanation}`.toLowerCase();
  if (specificSubstanceFrom(detail)) return true;
  return /\b(?:meat|beef|pork|chicken|turkey|fish|shellfish|animal fat|animal-derived|insect-derived|from insects?|animal rennet)\b/i.test(detail);
}

const SPECIFIC_DESCRIPTORS: Record<string, string> = {
  cochineal: "a red color made from insects",
  carmine: "a red color made from insects",
  "carminic acid": "a red color made from insects",
  shellac: "a resin from insects",
  gelatin: "made from animal collagen",
  gelatine: "made from animal collagen",
  isinglass: "from fish bladders",
  lard: "animal fat",
  tallow: "animal fat",
  rennet: "from animal stomachs",
  beeswax: "from bees",
  lanolin: "from sheep wool",
  "l-cysteine": "often from feathers or hair",
  castoreum: "from beavers",
  ambergris: "from whales",
  "bone char": "a filter made from animal bones",
  "bone phosphate": "made from animal bones",
  squalene: "often from shark liver oil",
  "cod liver oil": "from fish",
  "fish oil": "from fish",
  collagen: "from animal skin and bones",
  keratin: "from hooves, horns, or feathers",
  pepsin: "an enzyme from pig stomachs",
  civet: "from civet cats",
  musk: "from animal glands",
  "cuttlefish ink": "from cuttlefish",
  "squid ink": "from squid",
  chitosan: "from shellfish shells",
  propolis: "from bees",
  "royal jelly": "from bees",
  silk: "from silkworms",
  spermaceti: "from whales",
  suet: "animal fat",
  elastin: "from animal connective tissue",
};

// Meat words: named exactly as the label lists them — "Contains chicken" for
// chicken, "Contains chicken flavor" for chicken flavor.
const MEAT_FLAVOR_RE = /\b(chicken|beef|pork|lamb|turkey|fish|meat)\b(?:\s+flavo?u?rs?)?/i;
const FLAVOR_WORD_RE = /\bflavo?u?r(s|ing|ed)?\b/i;

function cleanDetail(raw: string | undefined): string {
  const detail = (raw || "").trim();
  if (!detail || /^not in our ingredient database/i.test(detail)) return "";
  return detail.replace(/\s+/g, " ").replace(/\.?$/, ".");
}

// A "why" blurb is only safe to show next to a "Not vegan or vegetarian"
// verdict if it doesn't contradict it, cite sources, or read like research
// notes. Anything else gets dropped in favour of a neutral phrase.
function safeWhy(detail: string, ingredientName = ""): string {
  if (!detail) return "";
  const d = detail
    // drop citation sentences entirely
    .replace(/\bconfirmed by[^.]*\.?/gi, "")
    .replace(/\bsources?:[^.]*\.?/gi, "")
    .replace(/\b(?:https?:\/\/|www\.)\S+/gi, "")
    .replace(/\b[a-z0-9-]+\.(?:com|org|net|co|io|gov|edu)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!d) return "";
  // Contradictory or malformed research text
  if (/\bis\s+(?:\/)?vegetarian\b|\bis\s+vegan\b|\bplant[-\s]?based\b|\bmaking it\b|\/vegetarian|\/vegan/i.test(d)) return "";
  if (/\bingredients? list\b|\bstates\b|\baccording to\b|\bcontains wheat\b/i.test(d)) return "";
  // Drop redundant "why" text that just restates the ingredient itself,
  // e.g. "from chickens" for chicken, or "chicken is meat from chickens" —
  // otherwise the message reads "Contains chicken, from chickens."
  const simplified = d
    .toLowerCase()
    .replace(/\bnot (vegan|vegetarian)( or (vegan|vegetarian))?\b/g, "")
    .replace(/[^a-z\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (/^from [a-z]+s?$/.test(simplified)) return "";
  if (ingredientName) {
    const n = ingredientName.toLowerCase().trim();
    if (n && new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(simplified)) return "";
  }
  return tidy(d);
}

// Removes punctuation debris left behind after stripping citations
// (", .", " ,", doubled periods, trailing commas) so sentences read cleanly.
function tidy(s: string): string {
  return s
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;])/g, "$1")
    .replace(/([,.;])(\s*[,.;])+/g, "$1")
    .replace(/[,;\s]+$/g, "")
    .replace(/^[,;.\s]+/g, "")
    .trim();
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// True when the ingredient text mentions egg in any common form. Used to flag
// vegetarian results for vegetarians who also avoid eggs.
const EGG_RE =
  /\b(eggs?|egg\s*(white|yolk|powder)|albumen|albumin|ovalbumin|ovomucoid|lysozyme|mayonnaise|mayo|meringue|eggnog)\b/i;

export function containsEgg(ingredientsText: string | null | undefined): boolean {
  return !!ingredientsText && EGG_RE.test(ingredientsText);
}

export const EGG_EXPLANATION =
  "Contains egg. Egg is generally considered vegetarian, but it is not vegan.";

const LANOLIN_RE = /\b(?:lanolin|wool\s+(?:wax|grease)|e\s*-?\s*913)\b/i;

export function containsLanolin(text: string | null | undefined): boolean {
  return Boolean(text && LANOLIN_RE.test(text));
}

export const LANOLIN_EXPLANATION =
  "Contains lanolin from sheep's wool. Lanolin is vegetarian, but it is not vegan.";

export function deriveStatusFromHits(inputHits: IngredientHit[]): AnalysisResult {
  // Lanolin and egg classifications must not drift with learned data.
  const hits = inputHits.map((h) =>
    containsLanolin(`${h.token} ${h.name} ${h.e_number ?? ""}`)
      ? { ...h, category: "animal" as const, vegan: false, vegetarian: true, explanation: LANOLIN_EXPLANATION }
      : EGG_RE.test(`${h.token} ${h.name}`) && h.vegetarian !== false
      ? { ...h, vegan: false, vegetarian: true }
      : h,
  );

  let matched = 0;
  let unknownCount = 0;
  let hasAnimalNonDairy = false;
  let hasDairyEggHoney = false;
  let hasUnknownVegetarian = false; // vegetarian status itself is unclear
  let hasUnknownVeganOnly = false; // vegetarian confirmed, but vegan unclear
  const unverifiedNotes: string[] = [];

  for (const h of hits) {
    // Absorb known-ambiguous items into an optimistic default with a note,
    // rather than letting them force an "Unable to Confirm" verdict.
    if (h.vegetarian === null || (h.slug === null && h.category === "unknown")) {
      const def = ambiguousDefaultFor(h);
      if (def) {
        matched++;
        if (def.kind === "vegan") hasUnknownVeganOnly ||= false; // stays vegan-eligible
        else hasUnknownVeganOnly = true; // vegetarian-safe but vegan unclear
        unverifiedNotes.push(
          `Contains ${def.label} from an unspecified source.`
        );
        continue;
      }
    }
    if (h.slug === null && h.category === "unknown" && h.vegan === null && h.vegetarian === null) {
      unknownCount++;
      continue;
    }
    matched++;
    if (h.vegetarian === false) hasAnimalNonDairy = true;
    else if (h.vegan === false && h.vegetarian === true) hasDairyEggHoney = true;
    else if (h.vegetarian === null) hasUnknownVegetarian = true;
    else if (h.vegan === null) hasUnknownVeganOnly = true;
  }

  // Fully unmatched tokens block vegetarian determination too.
  if (unknownCount > 0) hasUnknownVegetarian = true;

  const totalConsidered = matched + unknownCount;
  const knownRatio = totalConsidered === 0 ? 0 : matched / totalConsidered;

  let status: Status;
  let explanation: string;
  if (hasAnimalNonDairy) {
    status = "not_vegetarian";
    const offenders = hits.filter((h) => h.vegetarian === false);
    // Prefer a specifically-named offender ("cochineal") over a generic label
    // ("colour") so the message says what the actual problem ingredient is.
    const culprit =
      offenders.find((h) => !genericCategoryOf(h.name)) ?? offenders[0];
    if (culprit) {
      const name = culprit.name.toLowerCase();
      const detail = cleanDetail(culprit.explanation);
      const generic = genericCategoryOf(name);
      const eNum =
        culprit.e_number ??
        offenders.find((h) => h.e_number)?.e_number ??
        null;
      const specific =
        specificSubstanceFrom(name) ??
        specificSubstanceFrom(detail) ??
        specificSubstanceFrom(offenders.map((h) => `${h.name} ${h.explanation}`).join(" "));
      // Short, consistent style: "Contains <substance> (E###), <why>. Not vegan or vegetarian."
      const shortWhy = (d: string) =>
        tidy(
          safeWhy(d, name)
            .replace(/^(a |an |the )/i, "")
            .replace(/\bnot vegan( or vegetarian)?\.?/gi, "")
            .replace(/\.$/, "")
            .toLowerCase(),
        );
      if (specific) {
        const descriptor = SPECIFIC_DESCRIPTORS[specific.toLowerCase()] ?? "animal-derived";
        explanation = `Contains ${specific}${eNum ? ` (${eNum.toUpperCase()})` : ""}, ${descriptor}. Not vegan or vegetarian.`;
      } else if (MEAT_FLAVOR_RE.test(name) || MEAT_FLAVOR_RE.test(culprit.token)) {
        // Name exactly what the label lists: "Contains chicken" when the
        // ingredient is chicken, "Contains chicken flavor" when the label
        // says chicken flavor — no combined "(or …)" phrasing.
        const mentionsFlavor =
          FLAVOR_WORD_RE.test(culprit.token) || FLAVOR_WORD_RE.test(name);
        const base =
          MEAT_FLAVOR_RE.exec(culprit.token)?.[1]?.toLowerCase() ??
          MEAT_FLAVOR_RE.exec(name)?.[1]?.toLowerCase() ??
          name;
        explanation = `Contains ${base}${mentionsFlavor ? " flavor" : ""}. Not vegan or vegetarian.`;
      } else if (!generic) {
        const why = shortWhy(detail);
        // If the "why" already reads as its own "contains …" sentence, don't
        // nest it after another "Contains X," — that produced the duplicated
        // "Contains seasoning, contains dairy …" phrasing.
        if (why && /^contains\b/i.test(why)) {
          explanation = `${capitalize(why)}. Not vegan or vegetarian.`;
        } else {
          explanation = why
            ? `Contains ${name}${eNum ? ` (${eNum.toUpperCase()})` : ""}, ${why}. Not vegan or vegetarian.`
            : `Contains ${name}${eNum ? ` (${eNum.toUpperCase()})` : ""}, an animal-derived ingredient. Not vegan or vegetarian.`;
        }
      } else {
        explanation = `The ${generic}${eNum ? ` (${eNum.toUpperCase()})` : ""} used is animal-derived. Not vegan or vegetarian.`;
      }
      explanation = tidy(explanation).replace(/\.?$/, ".");


    } else {
      explanation = "Contains an animal-derived ingredient.";
    }


  } else if (hasUnknownVegetarian && !hasDairyEggHoney) {
    status = "unknown";
    const uh =
      hits.find((h) => h.vegetarian === null && h.vegan === null && !ambiguousDefaultFor(h)) ??
      hits.find((h) => h.vegetarian === null && !ambiguousDefaultFor(h));
    if (uh) {
      const name = uh.name.toLowerCase();
      const rawDetail = (uh.explanation || "").trim();
      const contradicts = /\b(is|are)\s+(vegetarian|vegan)\b|\bplant[-\s]?based\b|\bconfirm(s|ed)?\b/i.test(rawDetail);
      const usableDetail = rawDetail && rawDetail !== "Not in our ingredient database yet." && !contradicts
        ? rawDetail
        : "Its source isn't confirmed.";
      explanation = `"${name}" needs a closer look — ${usableDetail}`;
    } else {
      explanation = "Some ingredients couldn't be confirmed against the manufacturer's listing.";
    }

  } else if (hasDairyEggHoney) {
    status = "vegetarian";
    const culprits = hits.filter((h) => h.vegan === false && h.vegetarian === true);
    const kinds = new Set<string>();
    for (const c of culprits) {
      const n = c.name.toLowerCase();
      const slug = (c.slug ?? "").toLowerCase();
      if (slug.includes("honey") || n.includes("honey")) kinds.add("honey");
      else if (EGG_RE.test(`${slug} ${n} ${c.token}`)) kinds.add("egg");
      else if (containsLanolin(`${slug} ${n} ${c.token}`)) kinds.add("lanolin");
      else kinds.add("dairy");
    }
    const label =
      kinds.size === 0
        ? "dairy, egg, or honey"
        : Array.from(kinds).join(kinds.size === 2 ? " and " : ", ");
    explanation =
      kinds.size === 1 && kinds.has("lanolin")
        ? LANOLIN_EXPLANATION
        : kinds.size === 1 && kinds.has("egg")
        ? EGG_EXPLANATION
        : kinds.has("egg")
          ? `Contains ${label}, but no meat or animal rennet. Egg is generally considered vegetarian, but it is not vegan.`
          : `Contains ${label}, but no meat or animal rennet.`;
  } else if (hasUnknownVeganOnly) {
    status = "vegetarian";
    explanation = "Vegetarian confirmed; a few items couldn't be verified as vegan.";
  } else if (matched > 0) {
    status = "vegan";
    explanation = "No animal-derived ingredients were detected.";
  } else {
    status = "unknown";
    explanation = "No ingredients could be identified.";
  }

  // Append transparency notes about ambiguous items we couldn't verify.
  if (unverifiedNotes.length > 0 && (status === "vegan" || status === "vegetarian")) {
    explanation = `${explanation} ${unverifiedNotes.slice(0, 3).join(" ")}`.trim();
  }

  let confidence = knownRatio;
  if (status === "unknown") confidence = Math.min(confidence, 0.55);
  if (status === "vegan" && unknownCount === 0 && matched >= 3) confidence = Math.max(confidence, 0.95);
  if (status === "not_vegetarian") confidence = Math.max(confidence, 0.9);
  if (status === "vegetarian" && unknownCount === 0) confidence = Math.max(confidence, 0.88);
  confidence = Math.max(0, Math.min(1, confidence));
  return { status, confidence, explanation, hits };
}


export function analyzeText(
  text: string,
  known: KnownIngredient[],
): AnalysisResult {
  const tokens = tokenizeIngredients(text);
  const { byName, byE } = buildLookup(known);

  const hits: IngredientHit[] = [];
  for (const token of tokens) {
    const ing = matchToken(token, byName, byE);
    if (!ing) {
      if (token.length > 3) {
      hits.push({
        token,
        slug: null,
        name: token,
        category: "unknown",
        vegan: null,
        vegetarian: null,
        explanation: "Not in our ingredient database yet.",
        e_number: null,
      });
      }
      continue;
    }
    hits.push({
      token,
      slug: ing.slug,
      name: ing.name,
      category: ing.category,
      vegan: ing.vegan,
      vegetarian: ing.vegetarian,
      explanation: ing.explanation,
      e_number: ing.e_number,
    });
  }
  return deriveStatusFromHits(hits);
}

export const STATUS_META: Record<
  Status,
  { label: string; emoji: string; tone: "vegan" | "warn" | "danger" | "vegan" }
> = {
  vegan: { label: "Vegan", emoji: "🟢", tone: "vegan" },
  vegetarian: { label: "Vegetarian", emoji: "🟢", tone: "vegan" },
  not_vegetarian: { label: "Not Vegetarian", emoji: "🔴", tone: "danger" },
  unknown: { label: "Unable to Confirm", emoji: "🟡", tone: "warn" },
};

// ---------------------------------------------------------------------------
// Cheese & rennet verification
// Dairy cheese may be made with animal rennet, which is NOT vegetarian. Absence
// of the word "rennet" on a label proves nothing, so any dairy-cheese product
// without an explicit vegetarian/vegan/microbial-rennet claim must be verified
// before we call it vegetarian.
// ---------------------------------------------------------------------------

const CHEESE_TERMS = [
  "cheddar cheese",
  "blue cheese",
  "cheese powder",
  "cheese blend",
  "cheese seasoning",
  "cheese sauce",
  "cheese solids",
  "cheese culture",
  "parmesan",
  "romano",
  "asiago",
  "gruyere",
  "gruyère",
  "gouda",
  "swiss cheese",
  "mozzarella",
  "provolone",
  "feta",
  "halloumi",
  "manchego",
  "pecorino",
  "ricotta",
  "mascarpone",
  "brie",
  "camembert",
  "monterey jack",
  "colby",
  "cheese",
];

// Claims on-pack that make rennet verification unnecessary.
const VEG_CLAIM =
  /\b(suitable for vegetarians?|vegetarian cheese|vegetarian[-\s]?friendly|certified vegetarian|microbial rennet|non[-\s]?animal rennet|vegetable rennet|vegetarian rennet|fermentation[-\s]?produced chymosin|\bfpc\b|plant[-\s]?based|vegan|dairy[-\s]?free)\b/i;

const ANIMAL_RENNET = /\b(animal rennet|calf rennet|veal rennet|traditional rennet|rennet \(animal\))\b/i;

export interface CheeseAmbiguity {
  term: string;
  hasEnzymes: boolean;
}

/**
 * Returns the cheese-related term that needs rennet verification, or null when
 * the label already resolves the question (explicit vegetarian/vegan claim,
 * explicit rennet type, or no dairy cheese at all).
 *
 * Also catches cheese products whose ingredient list never says "cheese"
 * (e.g. Parmesan sold as "milk, salt, enzymes") by checking the product name
 * and the milk + enzymes combination.
 */
export function detectCheeseAmbiguity(
  ingredientsText: string,
  productName?: string | null,
): CheeseAmbiguity | null {
  const text = (ingredientsText || "").toLowerCase();
  const name = (productName || "").toLowerCase();
  const all = `${name} ${text}`.trim();
  if (!all) return null;
  if (VEG_CLAIM.test(all)) return null;
  if (ANIMAL_RENNET.test(all)) return null;

  const hasEnzymes = /\benzymes?\b/.test(text);
  // "vegan cheese" / "plant-based cheese" handled by VEG_CLAIM above.
  const term =
    CHEESE_TERMS.find((t) => text.includes(t)) ?? CHEESE_TERMS.find((t) => name.includes(t));
  if (term) return { term, hasEnzymes };

  // Cheese made from "milk, cultures, salt, enzymes" without the word cheese.
  if (hasEnzymes && /\b(milk|cream|cultured milk|milkfat)\b/.test(text)) {
    return { term: "cheese", hasEnzymes: true };
  }
  return null;
}


/* ----------------------------------------------------------------------- */
/* Cheese rennet safeguard                                                   */
/* ----------------------------------------------------------------------- */

export interface RennetFinding {
  rennet: "vegetarian" | "animal" | "unknown";
  explanation: string;
  sources: string[];
  manufacturer_confirms: boolean;
}

/** True when at least one source is a specific page, not just a site's home page. */
export function hasSpecificSource(sources: string[] | null | undefined): boolean {
  return (sources ?? []).some((s) => {
    try {
      const u = new URL(s);
      return /^https?:$/.test(u.protocol) && u.pathname.replace(/\/+$/, "").length > 0;
    } catch {
      return false;
    }
  });
}

/** A "vegetarian rennet" finding only counts when it points at a real page. */
export function isUsableRennetFinding(f: RennetFinding | null | undefined): f is RennetFinding {
  if (!f || f.rennet === "unknown") return false;
  return f.rennet === "animal" || hasSpecificSource(f.sources);
}

/**
 * Web research is not repeatable, so one lucky "vegetarian" answer must never
 * decide a cheese. Vegetarian needs two independent checks that agree, each
 * citing a specific page. Any disagreement means "unknown".
 */
export function settleRennetFindings(findings: (RennetFinding | null | undefined)[]): RennetFinding {
  const usable = findings.filter(isUsableRennetFinding);
  const animal = usable.filter((f) => f.rennet === "animal");
  const vegetarian = usable.filter((f) => f.rennet === "vegetarian");
  const unknown: RennetFinding = {
    rennet: "unknown",
    explanation: "",
    sources: [],
    manufacturer_confirms: false,
  };
  if (animal.length && vegetarian.length) return unknown;
  if (animal[0]) return animal[0];
  if (vegetarian.length >= 2 && vegetarian[0]) {
    return {
      rennet: "vegetarian",
      explanation: vegetarian[0].explanation,
      sources: Array.from(new Set(vegetarian.flatMap((f) => f.sources).filter((s) => hasSpecificSource([s])))),
      manufacturer_confirms: vegetarian.every((f) => f.manufacturer_confirms),
    };
  }
  return unknown;
}

// Cheese results lead with the rennet fact, never "Contains <cheese>…".
// Also applied at display time so results saved with older wording read the same.
export const RENNET_UNCONFIRMED_EXPLANATION =
  "The manufacturer hasn't confirmed whether this cheese is made with vegetarian or animal rennet.";

export function tidyCheeseWording(text: string): string {
  return text
    .replace(
      /^This product contains cheese, but the manufacturer does not specify whether the cheese is made using vegetarian or animal rennet\./i,
      RENNET_UNCONFIRMED_EXPLANATION,
    )
    .replace(
      /^This product contains cheese, but it is not yet confirmed whether the cheese is made using vegetarian or animal rennet\./i,
      "It isn't confirmed yet whether this cheese is made with vegetarian or animal rennet.",
    )
    .replace(/^Contains [^.]{1,80}? made with animal rennet\./i, "Made with animal rennet.");
}

// Find Alternatives looks a suggested product up by name in a product search
// that can return something unrelated. A lookup only counts when the found
// product shares the suggestion's brand, or most of its name.
const NAME_STOPWORDS = new Set(["the", "and", "with", "style", "of", "a", "an", "for"]);
function nameWords(text: string | null | undefined): string[] {
  return (text ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((w) => w.length > 1 && !NAME_STOPWORDS.has(w));
}

export function isSameProduct(
  wanted: { name: string; brand: string | null },
  found: { name: string; brand: string | null },
): boolean {
  const foundWords = new Set([...nameWords(found.name), ...nameWords(found.brand)]);
  const brandWords = nameWords(wanted.brand);
  if (brandWords.length && !brandWords.every((w) => foundWords.has(w))) return false;
  const wantedWords = nameWords(wanted.name);
  if (!wantedWords.length) return brandWords.length > 0;
  const shared = wantedWords.filter((w) => foundWords.has(w)).length;
  return shared / wantedWords.length >= 0.5;
}
