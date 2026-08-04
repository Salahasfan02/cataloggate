/**
 * Retailer category taxonomies, and suggesting a mapping onto them.
 *
 * This is the task that actually eats a catalog operator's week. A brand
 * sends "Skincare > Serums"; Amazon wants a browse node, Walmart its own
 * category id, Target something else again. Nobody's category strings match
 * anybody else's, and until now this system simply accepted whatever string
 * arrived and validated everything else around it.
 *
 * The design point: suggestions are DETERMINISTIC and a human confirms them.
 * Once confirmed the mapping is stored and never asked again, so the work
 * shrinks every month rather than repeating. A model could propose the first
 * guess, but the value is in the stored decision, not the guess - and a
 * wrong category silently applied is worse than an unmapped one, because it
 * puts the product in front of the wrong shoppers.
 */

/**
 * Compact but realistic taxonomies. Real ones run to tens of thousands of
 * nodes; the shape is what matters here, not the size.
 */
export const TAXONOMIES = {
  amazon: [
    'Beauty > Makeup', 'Beauty > Skin Care', 'Beauty > Fragrance',
    'Health & Household > Vitamins & Supplements',
    'Grocery > Pantry Staples', 'Grocery > Snack Foods', 'Grocery > Beverages',
    'Home & Kitchen > Furniture', 'Home & Kitchen > Cookware',
    'Home & Kitchen > Kitchen Utensils', 'Home & Kitchen > Home Décor',
    'Electronics > Computers & Tablets', 'Electronics > Cell Phones & Accessories',
    'Electronics > Audio', 'Clothing > Men > Shirts', 'Clothing > Men > Shoes',
    'Clothing > Women > Dresses', 'Clothing > Women > Shoes',
    'Clothing > Women > Handbags', 'Clothing > Women > Jewelry',
    'Clothing > Accessories > Sunglasses', 'Clothing > Accessories > Watches',
    'Sports & Outdoors > Sports Equipment', 'Automotive > Motorcycle',
    'Automotive > Vehicles & Parts',
  ],
  walmart: [
    'Beauty > Cosmetics', 'Beauty > Skin Care', 'Beauty > Fragrances',
    'Health > Vitamins & Supplements',
    'Food > Pantry', 'Food > Snacks', 'Food > Drinks',
    'Home > Furniture', 'Home > Cookware', 'Home > Kitchen Tools', 'Home > Decor',
    'Electronics > Laptops & Tablets', 'Electronics > Phone Accessories',
    'Electronics > Speakers & Audio', 'Clothing > Mens Tops', 'Clothing > Mens Footwear',
    'Clothing > Womens Dresses', 'Clothing > Womens Footwear',
    'Clothing > Bags', 'Clothing > Jewelry',
    'Accessories > Eyewear', 'Accessories > Watches',
    'Sports > Equipment', 'Auto > Motorcycle', 'Auto > Vehicles',
  ],
  target: [
    'Beauty > Makeup', 'Beauty > Skincare', 'Beauty > Fragrance',
    'Grocery > Pantry', 'Grocery > Snacks', 'Grocery > Beverages',
    'Furniture > Living Room', 'Kitchen > Cookware', 'Kitchen > Utensils',
    'Home > Decor', 'Electronics > Computers', 'Electronics > Phone Accessories',
    'Electronics > Audio', 'Apparel > Mens Shirts', 'Apparel > Mens Shoes',
    'Apparel > Womens Dresses', 'Apparel > Womens Shoes',
    'Apparel > Handbags', 'Apparel > Jewelry',
    'Apparel > Sunglasses', 'Apparel > Watches',
    'Sports > Equipment', 'Auto > Motorsports',
  ],
};

/** Words that carry no signal when comparing category names. */
const STOPWORDS = new Set([
  'and', '&', 'the', 'of', 'for', 'all', 'other', 'general', 'misc',
  'miscellaneous', 'products', 'items', 'accessories', 'supplies',
]);

/** Terms that mean the same thing across retailer vocabularies. */
const EQUIVALENTS = {
  mens: 'men', womens: 'women', "men's": 'men', "women's": 'women',
  footwear: 'shoes', shoe: 'shoes', sneakers: 'shoes',
  cosmetics: 'makeup', skincare: 'skin', 'skin care': 'skin',
  fragrances: 'fragrance', perfume: 'fragrance', cologne: 'fragrance',
  supplements: 'supplement', vitamins: 'supplement', vitamin: 'supplement',
  laptops: 'computers', laptop: 'computers', tablet: 'computers', tablets: 'computers',
  smartphones: 'phone', smartphone: 'phone', mobile: 'phone', phones: 'phone',
  speakers: 'audio', speaker: 'audio', headphones: 'audio',
  decoration: 'decor', décor: 'decor',
  utensils: 'utensils', tools: 'utensils',
  handbags: 'bags', bag: 'bags', purse: 'bags',
  jewellery: 'jewelry',
  sunglasses: 'eyewear', glasses: 'eyewear',
  groceries: 'grocery', food: 'grocery',
  motorcycle: 'motorcycle', motorbike: 'motorcycle', motorsports: 'motorcycle',
  vehicle: 'vehicles', car: 'vehicles', automotive: 'auto',
  dress: 'dresses', shirt: 'shirts', top: 'shirts', tops: 'shirts',
  cookware: 'cookware', pan: 'cookware', pans: 'cookware', skillet: 'cookware',
};

function tokenise(text) {
  return String(text ?? '')
    .toLowerCase()
    .split(/[^a-z0-9']+/)
    .map((t) => EQUIVALENTS[t] ?? t)
    .filter((t) => t && t.length > 1 && !STOPWORDS.has(t));
}

/**
 * Tokens that split a category into audiences a shopper would not confuse.
 * A node carrying one of these that the source does not is not a near miss -
 * it is a different shelf.
 */
const DISCRIMINATORS = new Set(['men', 'women', 'kids', 'baby', 'girls', 'boys']);

/**
 * Similarity between a brand's category string and a taxonomy node.
 *
 * Weighted toward the LAST segment of the taxonomy path, because that is the
 * specific one: "Clothing > Women > Shoes" is about shoes, and matching
 * "Clothing" alone should not beat matching "Shoes".
 *
 * Then penalised when the NODE is more specific than the source. Scoring on
 * overlap alone rated "tops" against "Clothing > Men > Shirts" at 0.83 and
 * called it strong — the leaf matched perfectly and the source said nothing
 * about gender, so nothing pushed back. Those are women's tops. A confidently
 * wrong category is worse than an unmapped one: unmapped stops the line,
 * wrong puts the product in front of the wrong shoppers and looks fine.
 */
export function similarity(source, node) {
  const src = new Set(tokenise(source));
  if (src.size === 0) return 0;

  const segments = String(node).split('>').map((s) => s.trim());
  const leaf = new Set(tokenise(segments[segments.length - 1]));
  const all = new Set(tokenise(node));

  const overlap = (set) => [...set].filter((t) => src.has(t)).length;

  // Leaf agreement is worth far more than agreeing on a broad ancestor.
  const leafScore = leaf.size === 0 ? 0 : overlap(leaf) / leaf.size;
  const breadthScore = all.size === 0 ? 0 : overlap(all) / all.size;
  let score = leafScore * 0.75 + breadthScore * 0.25;

  // The node commits to an audience the source never mentions.
  const unclaimed = [...all].filter((t) => DISCRIMINATORS.has(t) && !src.has(t));
  if (unclaimed.length > 0) score *= 0.45;

  return Number(score.toFixed(3));
}

/**
 * Rank taxonomy nodes for a brand category.
 * @returns {{node: string, score: number}[]}
 */
export function suggest(sourceCategory, retailerId, { limit = 3 } = {}) {
  const taxonomy = TAXONOMIES[retailerId] ?? [];
  return taxonomy
    .map((node) => ({ node, score: similarity(sourceCategory, node) }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Confidence bands. Anything below `review` is shown without a preselected
 * answer, because a confidently wrong suggestion is the failure mode that
 * puts products in front of the wrong shoppers.
 */
export const CONFIDENCE = { strong: 0.6, review: 0.3 };

export function confidenceOf(score) {
  if (score >= CONFIDENCE.strong) return 'strong';
  if (score >= CONFIDENCE.review) return 'weak';
  return 'none';
}
