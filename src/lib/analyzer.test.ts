import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import {
  analyzeText, deriveStatusFromHits, hasNonVegetarianEvidence, hasSpecificSource, settleRennetFindings,
  tidyCheeseWording, RENNET_UNCONFIRMED_EXPLANATION, isSameProduct,
  type IngredientHit,
} from "./analyzer";

describe("lanolin dietary classification", () => {
  for (const label of ["lanolin", "lanolin oil", "wool wax", "wool grease", "E913", "E 913"]) {
    test(`${label} is vegetarian and not vegan even without a learned entry`, () => {
      const result = analyzeText(label, []);
      assert.equal(result.status, "vegetarian");
      assert.equal(result.hits[0]?.vegetarian, true);
      assert.equal(result.hits[0]?.vegan, false);
    });
  }

  const lanolin: IngredientHit = {
    token: "lanolin", slug: "lanolin", name: "Lanolin", category: "animal",
    vegan: true, vegetarian: false, explanation: "Animal-derived ingredient", e_number: "E913",
  };

  test("incorrect learned classifications cannot override the lanolin rule", () => {
    const result = deriveStatusFromHits([lanolin]);
    assert.equal(result.status, "vegetarian");
    assert.equal(result.hits[0]?.vegan, false);
    assert.equal(result.hits[0]?.vegetarian, true);
    assert.equal(hasNonVegetarianEvidence("lanolin", "Animal-derived wax from sheep's wool"), false);
  });

  test("lanolin does not make a separate meat ingredient vegetarian", () => {
    const chicken: IngredientHit = { ...lanolin, token: "chicken", slug: "chicken", name: "Chicken", vegan: false, vegetarian: false, e_number: null };
    assert.equal(deriveStatusFromHits([lanolin, chicken]).status, "not_vegetarian");
  });
});
describe("cheese rennet safeguard", () => {
  const veg = (sources: string[], manufacturer_confirms = true) => ({
    rennet: "vegetarian" as const, explanation: "Microbial rennet.", sources, manufacturer_confirms,
  });
  const animal = {
    rennet: "animal" as const, explanation: "Animal enzymes.", sources: [], manufacturer_confirms: true,
  };
  const page = "https://www.galbani.com/us/products/ricotta/part-skim-ricotta-cheese";

  test("one vegetarian answer alone is not enough", () => {
    assert.equal(settleRennetFindings([veg([page]), null]).rennet, "unknown");
  });

  test("a home page is not evidence of vegetarian rennet", () => {
    const home = veg(["https://www.kraftheinzcompany.com"]);
    assert.equal(hasSpecificSource(home.sources), false);
    assert.equal(settleRennetFindings([home, home, home]).rennet, "unknown");
  });

  test("two agreeing checks with real pages confirm vegetarian rennet", () => {
    const result = settleRennetFindings([veg([page]), veg([page, "https://www.galbani.com/"])]);
    assert.equal(result.rennet, "vegetarian");
    assert.deepEqual(result.sources, [page]);
  });

  test("checks that disagree leave the cheese unconfirmed", () => {
    assert.equal(settleRennetFindings([veg([page]), animal, veg([page])]).rennet, "unknown");
  });

  test("an animal rennet answer is kept", () => {
    assert.equal(settleRennetFindings([animal, null]).rennet, "animal");
  });
});

describe("cheese wording", () => {
  test("animal rennet results lead with the rennet, not the cheese name", () => {
    assert.equal(
      tidyCheeseWording("Contains cheddar cheese made with animal rennet. Not vegetarian. Confirmed by kraftheinz.com."),
      "Made with animal rennet. Not vegetarian. Confirmed by kraftheinz.com.",
    );
  });
  test("unconfirmed rennet never says the product contains cheese", () => {
    for (const old of [
      "This product contains cheese, but the manufacturer does not specify whether the cheese is made using vegetarian or animal rennet.",
      "This product contains cheese, but it is not yet confirmed whether the cheese is made using vegetarian or animal rennet.",
    ]) {
      assert.doesNotMatch(tidyCheeseWording(old), /contains/i);
    }
    assert.doesNotMatch(RENNET_UNCONFIRMED_EXPLANATION, /contains/i);
  });
  test("other results are left alone", () => {
    assert.equal(tidyCheeseWording("Contains chicken. Not vegan or vegetarian."), "Contains chicken. Not vegan or vegetarian.");
  });
});

describe("alternative suggestions must be the product that was looked up", () => {
  const wanted = { name: "American Style Slices", brand: "Daiya" };
  test("an unrelated product from the search is rejected", () => {
    assert.equal(isSameProduct(wanted, { name: "Fromage Blanc Nature", brand: "Milky Food Professional" }), false);
  });
  test("the same brand with a different product is rejected", () => {
    assert.equal(isSameProduct(wanted, { name: "Chocolate Cheezecake", brand: "Daiya" }), false);
  });
  test("the real product is accepted", () => {
    assert.equal(isSameProduct(wanted, { name: "Dairy-Free American Style Slices", brand: "Daiya Foods" }), true);
  });
});
