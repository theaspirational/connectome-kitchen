export const REFUSAL_REACTIONS: Readonly<Record<string, string>> = {
  bio: '☣️',
  chem: '🧪',
  nuclear: '☢️',
  cyber: '💻',
  reasoning_extraction: '🧠',
};

/** Marker used when the refusal category has no dedicated emoji. */
export const REFUSAL_REACTION_FALLBACK = '🛑';

/** Every refusal marker the framework can emit: the category map plus the
 *  fallback, deduplicated in stable declaration order. For the deployment's
 *  complete protective default, including awareness markers, use
 *  `framework.getPlacedReactionBaseline()` on an instance. */
export const REFUSAL_REACTION_BASELINE: readonly string[] = [
  ...new Set([...Object.values(REFUSAL_REACTIONS), REFUSAL_REACTION_FALLBACK]),
];
