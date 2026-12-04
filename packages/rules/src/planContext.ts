import { classRecipeLookup as classRecipesFrom, type ClassRecipeLookup, type PlanConversionContext, type RecipeLookup } from '@satisfactories/model';
import { legacyNameToClass, type ReferenceDataset } from '@satisfactories/reference';

/** Names → classes for `planFromV10`, from the reference's legacy name map. */
export function planConversionContext(extra: Partial<PlanConversionContext> = {}): PlanConversionContext {
  return {
    itemClass: (name) => legacyNameToClass(name),
    recipeClass: (id) => legacyNameToClass(id, 'recipe'),
    ...extra,
  };
}

/** Per-machine rates at 100% clock from the class reference (D6: what plan rates will use). */
export function classRecipeLookup(reference: ReferenceDataset): ClassRecipeLookup {
  return classRecipesFrom(reference.recipes);
}

/** Today's app recipes (display names) in the shape `planParity` takes. */
export function appRecipeLookup(
  recipes: ReadonlyArray<{ id: string; inputs: { item: string; rate: number }[]; outputs: { item: string; rate: number }[] }>,
): RecipeLookup {
  const byId = new Map(recipes.map((r) => [r.id, r]));
  return (id) => byId.get(id);
}
