import { describe, test } from "node:test";
import { strict as assert } from "node:assert";
import { analyzeText, deriveStatusFromHits, hasNonVegetarianEvidence, type IngredientHit } from "./analyzer";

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