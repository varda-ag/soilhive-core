/**
 * The soil-to-solution ratio of a Procedure as litres of solution per kg of soil, the value
 * `{procedure:extraction_ratio}` stands for in a unit conversion formula (docs/adr/0092).
 *
 * `ratioName` is the `extraction_ratio` vocabulary term, written `1:<n>` (soil first): `1:2.5`
 * gives 2.5. Anything else is not usable and gives null: `saturated paste` has no fixed ratio, and
 * terms a spreadsheet turned into times (`01:05`) or that don't start at 1 (`0:1`) can't be trusted.
 *
 * `baseName` is the `extraction_base` term. `mass / volume` (kg of soil to L of solution) is the
 * ratio as it is. `mass / mass` is read the same way, taking 1 kg of solution as 1 L. `volume /
 * volume` needs the soil's density, which the Procedure doesn't give, so it gives null. No base
 * means `mass / volume`, the usual way the ratio is reported.
 */
export function parseExtractionRatio(ratioName: string | null | undefined, baseName: string | null | undefined): number | null {
  const match = /^1:(\d+(?:\.\d+)?)$/.exec(ratioName?.trim() ?? '');
  if (!match) return null;
  const ratio = Number(match[1]);
  if (!Number.isFinite(ratio) || ratio <= 0) return null;

  const base = baseName?.trim().replace(/\s+/g, ' ').toLowerCase() ?? '';
  if (base === '' || base === 'mass / volume' || base === 'mass / mass') return ratio;
  return null;
}
