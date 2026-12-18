# Unit Conversion Reference

The Conversion Rules Registry is the component of SoilHive that determines, for every soil property and original unit encountered during upload, which mathematical transformation is needed to express the reported value in SoilHive's standard unit. It acts as a lookup registry: each supported unit is linked to a specific rule describing how to move from the original measurement to the harmonised one. This is what makes the automatic conversion step described in [Field Mapping](../loading-data/1a-loading-vector-data.md#field-mapping--match-your-data) possible — once a property and its original unit are mapped, the registry already holds the formula that applies.

## Design Principles

Standardising units is as important as standardising vocabulary. The SoilHive unit conversion framework was built to make this process transparent, reproducible, and as automatic as possible.

## Conversion Rule Types

All conversion rules are classified into four types:

**IDENTITY**

The original unit is numerically identical to the standard unit — no arithmetic required.

- Formula: `x` (returned as-is)
- Factor: `1`
- Examples: `ppm = mg/kg`, `meq/100g = cmolc/kg`

**SIMPLE**

Multiply the original value by a fixed numeric factor to obtain the standard value.

- Formula: `x * factor`
- Examples: `g/kg × 1000 = mg/kg`; `% × 10 = g/kg`

**COMPLEX**

A formula of the value alone that is more than a multiplication: powers, logarithms or exponentials.

- Example: saturated hydraulic conductivity reported as `log10(cm/day)` becomes `10^x * 0.041667` cm/h.

**CONDITIONAL**

The conversion needs more than the measured value. The platform fills in what it needs; you are never asked for it. Each input has its own reference in the formula (see [Writing a formula](#writing-a-formula)):

- **Sampling depth** (`{metadata:depth}`): the layer's thickness in cm, from the row's upper and lower depth.
- **Area** (`{metadata:area}`): a polygon's area in m². A point has none, so its value can't be converted.
- **Extraction ratio** (`{procedure:extraction_ratio}`): from the analytical methodology mapped to the column, written as `1:n` (litres of solution per kg of soil).
- **Another soil property** (`{soil_properties:<code>}`), such as bulk density, called a **Reference value**. When your file has a column for that property, and its value in the row passes cleaning, that value is used. Otherwise the value is read at the row's location from a public map of that property published on SoilHive: the map of the finest resolution that has a value there and covers the row's depth range, and among maps of the same resolution the one whose period is closest to the row's sampling date. The maps are read when the file is staged, so the preview shows the values that will be loaded.

When something the formula needs has no value, the cell is discarded as *Could not be converted to the standard unit*. The preview summary says, for each converted column, how many values took their Reference value from your file and how many from each map.

**In a raster file**, a band takes each Reference value from **one** public map, chosen for the whole band:

1. Only maps of that property whose depth range is the band's, and that have a value over at least part of the band, are considered.
2. A map that has values for less than 95% as many of the band's pixels as the best map is dropped, so a finer map never wins by leaving more of the band empty.
3. Of the rest: the finest resolution; then the map that lies most within the band's extent (a national map over a national band beats a global one); then the one whose period is closest to the band's (the latest when the band has none); then the oldest.

Where the chosen map has no value, the pixel becomes no data: no second map fills it. The load records, for the file, how many pixels were converted, which map each Reference value came from, and about how many pixels lost their value. If no map is found for the band, the load fails with a message that names the property.

> **Current limitation:** raster files can't use area (`{metadata:area}`): a raster band whose conversion needs it fails to load.

### Writing a formula

This section is for anyone who adds or changes a row of the [Conversion Rules Table](../../backend/docs/data-model/5b-conversion-rules-table.csv). The `formula` column holds the formula. It is checked when the vocabularies are synced at startup. A row with a problem is not written (the database keeps what it had before), and every problem is logged with the row's `subproperty_code` and `original_unit`.

#### The value: `x`

`x` is the value being converted, in the **original unit** of the row. The result of the formula must be in the row's **standard unit**. The formula is used for every value of the column, row by row.

#### Numbers, operators and functions

| You write | Meaning | Notes |
|---|---|---|
| `2`, `0.5`, `.5`, `1e-3` | a number | A dot for decimals. No thousands separators, no units. |
| `+` `-` `*` `/` | add, subtract, multiply, divide | Write every multiplication: `2 * x`, never `2x` or `2 x`. `×` and `÷` are not read. |
| `^` | power | `10^x`. A root is a power: write `x^0.5`, as there is no `sqrt`. |
| `-` in front | minus | `-x`, `-(x + 1)` |
| `( )` | grouping | Use them whenever in doubt. |
| `log10( )` | base-10 logarithm | |
| `ln( )` | natural logarithm | |
| `exp( )` | e to the power of | |

Order, from first to last: parentheses and functions; `^`; minus in front; `*` and `/`; `+` and `-`. Operators of the same level work left to right, except `^`, which works right to left. So:

- `x / {soil_properties:BulDfine} * 10` is `(x / BD) * 10`, not `x / (BD * 10)`. Write `x / ({soil_properties:BulDfine} * 10)` for the second.
- `-x^2` is `-(x^2)`.
- `2^3^2` is `2^(3^2)`, which is 512.

Spaces are ignored everywhere, including inside a reference.

#### References: `{namespace:name}`

Anything the formula needs besides `x` and numbers is written as a reference: a namespace and a name in braces, separated by a colon. The namespace says where the platform finds the value:

| Namespace | What it names | Where the value comes from |
|---|---|---|
| `soil_properties` | another soil property, called a **Reference value** | the file's own column for that property, else a public SoilHive map of it |
| `metadata` | a fact about the sample | the row's depths or geometry |
| `procedure` | a field of the analytical methodology | the methodology mapped to the column being converted |

Every name you can use:

| Reference | Value | Unit | Has no value when |
|---|---|---|---|
| `{soil_properties:<code>}`, e.g. `{soil_properties:BulDfine}` | that soil property at the row's location and depth | the **standard unit** of that property (BulDfine: g/cm³; CECpot and ECEC: cmolc/kg; cfvo: %v) | neither the file nor a map has a value for the row. Raster files: the map chosen for the band has no value at the pixel |
| `{metadata:depth}` | the layer's thickness: lower depth minus upper depth | cm | a depth is missing, or the lower depth is not below the upper one |
| `{metadata:area}` | the polygon's area, measured on the sphere | m² | the row is a point. Raster files: always, for now |
| `{procedure:extraction_ratio}` | the soil-to-solution ratio of the extraction | L of solution per kg of soil | the column has no methodology, or its ratio is not usable (see below) |

Rules for the names:

- **Namespaces** are lower case and spelled exactly as above: `soil_properties`, `metadata`, `procedure`.
- **A soil property is named by its `subproperty_code`** from the [Soil Property Vocabulary](../../backend/docs/data-model/4c-soil-property-vocabulary-table.csv), matched exactly, capitals included: `BulDfine`, not `buldfine` or `BD`. A code may only hold letters, digits and `_`. One code never stands in for another: a formula that names `BulDfine` never gets `BulDwhole`, even when the file has only that.
- **Reference values are followed one level only.** A file's column can supply a Reference value only when its own conversion needs none. So a formula can use `{soil_properties:BulDfine}`, but if the file's bulk density column itself needed a Reference value to be converted, that column is skipped and the value comes from a map.
- **The extraction ratio** is read from the methodology's `extraction_ratio` term, which must be written `1:n` (`1:2.5` gives 2.5), and its `extraction_base`. A mass/volume or mass/mass base, or no base, is usable. Volume/volume and anything else is not. See [Analytical Methodology Vocabulary](4d-analytical-methodology-vocabulary.md).

#### The type follows from the formula

The `conversion_type` column must agree with the formula, or the row is not written:

| Formula | Type |
|---|---|
| `x` | IDENTITY |
| `x * <number>` or `<number> * x` | SIMPLE |
| any other formula with no reference | COMPLEX |
| any formula with a reference | CONDITIONAL |
| empty | only on a COMPLEX or CONDITIONAL row whose formula is not known yet. That unit is never offered in the mapping step. |

CATEGORY_MAPPING rows are not checked.

#### When the result can't be computed

In a vector file, a formula never stops the file from loading. When it can't give a number for a value, that one cell is discarded as *Could not be converted to the standard unit*. This happens when:

- a reference has no value (see the table above);
- the formula divides by zero;
- it takes `log10` or `ln` of zero or of a negative number;
- it raises a negative number to a fractional power (`(-8)^0.5`);
- the result is too large to hold (`exp(1000)`).

In a raster file, such a pixel becomes no data. But a reference with no value for the whole band (no depth, no usable extraction ratio, an area, which rasters can't use yet, or a Reference value no map has for the band) fails the band's load before anything is converted.

The other checks (negative, zero, out of range) look at the converted value, in the standard unit. So a value that is negative in its original unit is kept when its conversion is positive: a `log10` value of `-2` becomes `10^-2 * 0.041667`.

#### Examples from the table

| Conversion | Formula | Why |
|---|---|---|
| Ksat, `log10(cm/day)` → cm/h | `10^x * 0.041667` | undo the logarithm, then 1 cm/day = 0.041667 cm/h |
| Calcium exchangeable, cmolc/dm³ → cmolc/kg | `x / {soil_properties:BulDfine}` | per volume to per mass: divide by bulk density in g/cm³ (= kg/dm³) |
| Calcium exchangeable, mmolc/dm³ → cmolc/kg | `x / ({soil_properties:BulDfine} * 10)` | the same, and 10 mmolc = 1 cmolc. The parentheses matter. |
| Sodium saturation, cmolc/dm³ → % | `(x / {soil_properties:CECpot}) * 100` | sodium as a share of the potential CEC |
| Available water capacity, mm → cm³/cm³ | `x / ({metadata:depth} * 10)` | water depth over the layer's thickness, which is in cm |
| Calcium soluble, mg/L → mg/kg | `x * {procedure:extraction_ratio}` | a 1:2.5 extraction holds 2.5 L of solution per kg of soil |
| Calcium carbonate, kg/m² → g/kg | `x * 100 / ({soil_properties:BulDfine} * {metadata:depth})` | a stock over the layer, divided by the soil mass the layer holds per m² |

#### Common mistakes

| Written | Problem | Write instead |
|---|---|---|
| `x / BD` | a name outside braces is not read | `x / {soil_properties:BulDfine}` |
| `x / {soil_property:BulDfine}` | unknown namespace | `{soil_properties:BulDfine}` |
| `x / {soil_properties:buldfine}` | no soil property has that code (codes are case-sensitive) | `{soil_properties:BulDfine}` |
| `x / {metadata:thickness}` | unknown metadata name | `{metadata:depth}` |
| `x * {procedure:ratio}` | unknown procedure field | `{procedure:extraction_ratio}` |
| `x / {soil_properties:BulDfine} * 10` | divides by BD, then multiplies by 10 | `x / ({soil_properties:BulDfine} * 10)` |
| `2x`, `x × 10` | multiplication must be written with `*` | `2 * x`, `x * 10` |
| `sqrt(x)`, `log(x)` | unknown function | `x^0.5`; `log10(x)` or `ln(x)` |
| `x > 0 ? x : 0`, `if(…)` | no comparisons or conditions | not possible: a value the formula can't convert is discarded instead |

See [Conversion Rules Table](../../backend/docs/data-model/conversion-rules-table.csv) for the full conversion rules table.
