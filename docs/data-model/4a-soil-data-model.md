# Soil Data Model

## Conceptual Data Model and Standards Alignment

Significant effort has gone into aligning the data model with established soil data standards, to avoid reinvention and strengthen interoperability with institutional and research-grade soil information systems.

**ISO 28258 (Digital Exchange of Soil Data)** provides the conceptual backbone of the model, covering the explicit linkage between site, profile, horizon, and observation; harmonised sample and depth representation; a dedicated procedure entity; and horizon classification using WRB.

**MODUS** informed the design of the procedure entity, with particular attention to defining the minimum metadata required to describe a laboratory method meaningfully. The goal is that every reported value carries enough methodological context to be reusable by other scientists, laying the groundwork for future integration with analytical laboratories and guided interfaces where the system suggests compatible procedures based on the property being mapped.

**ANSIS** (Australian National Soil Information System) was reviewed as part of the broader standards landscape. While not directly adopted, it remains a valuable reference for future expansion, particularly for horizon-level descriptors such as soil colour, structural features, and field observations.

## Physical Data Model

This section describes the tables that hold soil data and what is needed to interpret it, in three groups: dataset metadata, the soil data itself (vector and raster), and the controlled vocabularies its values refer to.

Tables that run the platform rather than describe soil data, such as uploaded files and field mappings, users and access, data requests, map-based filters and platform settings, are not covered here. Their design is recorded in the [architecture decision records](../adr/) and their structure in the entities under `backend/src/entities/`.

**Dataset metadata** follows a schema designed to satisfy the requirements of multiple well-established standards simultaneously: DataCite, Schema.org, Dublin Core, and the NORAD metadata specification. See [Metadata Schema](1-metadata-schema.md).

**Soil data entities** form the core of the schema, structured to represent the hierarchical complexity of soil observations and maps:

- **Features** store spatial information from sampling sites, supporting both point and polygon geometries. A geometry hash column ensures uniqueness of each spatial location.
- **Layers** store attributes of each soil layer: minimum and maximum depth, license, horizon code, and sampling date, where available. A unique constraint across all these properties allows nulls while preventing duplicate records.
- **Dataset layers** act as a join table linking a feature and a layer to one or more datasets, and carry information on the soil property measured.
- **Observations** store one or more sample values per dataset layer in the standard unit of measurement, together with procedure metadata where available. An Entity-Attribute-Value (EAV) pattern is used to accommodate the wide variety of soil properties without a fixed column schema.
- **Raster layers** store one row per loaded band of a raster file: a single-band GeoTIFF gives one layer, a multiband file one layer per mapped band. The pixel values themselves are not copied into the database: they stay in the file, a Cloud Optimized GeoTIFF in the standard unit of measurement (see [Loading raster data](../loading-data/1b-loading-raster-data.md#what-the-load-does-to-your-raster)), and are read from it when queried or downloaded. Each layer records what its band mapping declares — the dataset, the soil property measured, the minimum and maximum depth, the reference period, an optional description and a procedure for the laboratory method — together with what the load reads from the file: the spatial resolution in metres, the nodata value, and a WGS 84 (EPSG:4326) bounding box. A categorical flag, set when the soil property has class codes (e.g. USDA texture), decides how the layer is resampled and whether its download carries a class legend. Where the layer actually has data is stored in its footprints (below).
- **Raster layer assets** link a raster layer to the supporting files uploaded with it, such as a methodology note, a technical manual or a legend, with an optional description. Assets are not loaded as soil data: they are added to the layer's `assets/` folder when the layer is downloaded (see [Downloading data](../user-guides/downloading-data.md)). A file that supports several layers has one asset per layer.
- **Raster footprints** store the outline of the area where a raster layer has data, as WGS 84 (EPSG:4326) multipolygons traced at load time. Large outlines are split into smaller pieces so that spatial searches stay fast. As with features, a geometry hash keeps each outline unique, so an outline shared by several layers is stored once; the `raster_layer_footprints` join table links footprints to the layers that use them. Footprints are how the platform finds which raster layers have data inside an area of interest.

**Fixed vocabularies** are mostly static dimension tables that provide the controlled lists used throughout the platform:

- **Soil property categories** group properties into four classes: physical, chemical, biological, and derived.
- **Soil properties** contains a curated list of widely used properties drawn primarily from GloSIS, AGROVOC, ChEBI, and ENVO, each with an acronym and standard unit. The table supports a two-level hierarchy through a self-referencing parent property ID; child properties are collapsed under their parent in the platform interface. See [Soil Property Vocabulary](4b-soil-property-vocabulary.md). Categorical soil properties (e.g. USDA texture) have mappings that match a numerical value with their corresponding text label, maintained in [Soil Property Classes](../../backend/docs/data-model/soil-property-classes-table.csv).
- **Vocabulary** stores classified analytical methodology concepts used to populate the procedures table. See [Analytical Methodology Vocabulary](4c-analytical-methodology-vocabulary.md).
- **Procedures** stores the analytical methodology (a combination of concepts from the vocabulary table) for each soil property measurement.
- **Licenses** holds the list of supported licenses (short name, full name, and URL). See [License Options](../../backend/docs/data-model/license_options.csv).
- **Unit conversions** stores conversion rules for the most widely used units across supported soil properties, supporting the data loading pipeline. See [Unit Conversion Reference](5-unit-conversion-reference.md).

**Entity identifiers** follow a dual-key approach: all entities are identified internally by a UUID, and exposed externally via a human-readable slug derived from representative text properties. If the underlying properties change, the slug is regenerated and the old slug is stored in a slug history table, enabling proper redirect handling for outdated references. This applies to datasets, files, licenses, procedures, vocabularies, soil property categories, soil properties, and unit conversions.

Backend implementation uses TypeORM for standard database interactions, supplemented by GDAL and raw queries for bulk data loading and extraction. Schema versioning is managed through TypeORM migrations, which handle both schema updates and vocabulary seeding across platform releases.
