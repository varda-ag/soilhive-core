# SoilHive

SoilHive is a platform for discovering, filtering, and visualising soil datasets from multiple providers on a spatial map.

## Language

**Public identifier** (`id`):
The only identifier that crosses the API boundary: an entity's **slug** when it has one, its primary key when it has none. Always carried in a key named `id` (or `<entity>_id` when referencing another entity), never accompanied by a separate `slug` key — so a client cannot tell from a payload which of the two kinds it holds, and must never parse or infer it. A database UUID is never exposed for an entity that has a slug; entities without one (data mappings, dataset-file mappings, filters, user geometries, raster layers, raster layer assets, jobs) expose their UUID as `id` because there is nothing better to expose.
_Avoid_: UUID, primary key, internal ID (all internal-only concepts), slug (the *kind of value* an id holds, not the name of the field)

**Dataset**:
A collection of soil features ingested from a single data provider. Has a `gis_datatype` of `point`, `polygonal`, or `raster`.
_Avoid_: Data source, layer (overloaded)

**Feature**:
A physical sampling location: a single spatial geometry (point, polygon, or multipolygon), identified **by that geometry alone** and therefore shared — two Datasets that sample the exact same location reference one Feature, not one each. A Feature belongs to no Dataset; the association runs through **DatasetLayers**, which is why deleting a Dataset only removes a Feature once no other Dataset still references it.
_Avoid_: Sample, location, site, "the dataset's features" (a Dataset references Features, it does not own them)

**Data Type** (`gis_datatype`):
The spatial modality of a Dataset: `point`, `polygonal`, or `raster`. Every Dataset has exactly one. Data Type is coarser than Geometry Type: `polygonal` covers both Polygon and MultiPolygon geometries.
_Avoid_: Geometry type (the finer PostGIS-level concept), format, "access" (the UI label for Visibility)

**Geometry Type**:
The PostGIS-level type of a single Feature's geometry (`ST_Point`, `ST_Polygon`, `ST_MultiPolygon`). A property of one Feature, not of a Dataset. Two Features with different Geometry Types can share the same Data Type.
_Avoid_: Data type (the Dataset-level modality), shape

**Layer**:
A depth/date slice — `min_depth`, `max_depth`, `horizon`, `sampling_date` and license — identified **by that combination alone** and therefore shared, exactly like a **Feature**: every Dataset sampling 0–30 cm on the same date under the same license references one Layer. A Layer belongs to no Feature and no Dataset; a **DatasetLayer** is what ties it to both.
_Avoid_: Measurement, record, "the feature's layers" (a Layer is not owned by a Feature)

**Partial date**:
A sampling date or reference-period bound given only to the year (`2015`) or month (`2015-06`). It stands for the whole year or month it names: as a start it begins on that period's first day, as a stop or a sampling date it reaches that period's last day. So a Layer sampled in `2015` and a Raster Layer whose reference period stops at `2015` both overlap a date range starting in March 2015. A **Scored Geometry**'s year is a Partial date too.
_Avoid_: Approximate date, truncated date, year-only date (one kind of Partial date, not the concept)

**DatasetLayer**:
The join record that links a Feature to a Layer within a Dataset and associates it with a soil property. The atomic unit that a soil property measurement is attached to.
_Avoid_: Measurement record, join

**Dataset fallback**:
For matching a **Filter** and summarising what matched (never for the dates and depths on rows or in **Soil Statistics**), a **DatasetLayer** whose **Layer** records no sampling date, depth bound or license takes its **Dataset**'s reference period, matching depth bound or licenses in its place (each depth bound separately). It matches by overlap, as a **Raster Layer** does: a fallback period matches any date range it overlaps, and fallback licenses match when any one of them is selected. It applies per DatasetLayer, so in a Dataset where only some Layers are dated, the undated ones take the period the dated ones were summarised into.
_Avoid_: Layer default, inherited date (a Layer is shared across Datasets and inherits nothing — the fallback belongs to the DatasetLayer)

**License**:
The terms under which soil data may be used, with a name and a link to its full text. A **Layer** records at most one and a **Dataset** lists any number; a **Filter**'s licenses keep the DatasetLayers under any one of them (see **Dataset fallback**).
_Avoid_: Licence (the code and the UI spell it "license"), terms of use, rights, "data license"

**Observation**:
A single numeric measurement value. Each Observation belongs to exactly one DatasetLayer (and thus one soil property + one Layer).
_Avoid_: Measurement, value, data point

**Soil Property**:
A measurable characteristic of soil (e.g., pH, organic carbon). Identified by a `slug`.
_Avoid_: Attribute, variable, parameter

**Filter**:
A persisted combination of one or more AOI geometries and parameter criteria (date range, depth range, soil properties, data types, licenses, visibility, raster filters). Used to scope all data queries. Filters are deduplicated per **Subject** by **content identity**: submitting an equivalent combination reuses the existing Filter rather than creating a new one, so a client may receive back a Filter whose stored raw form differs byte-wise from what it submitted.
_Avoid_: Query, search, selection

**Raster Filter**:
A catalog entry describing a raster-backed classification layer (e.g. land cover, soil groups) that a Filter's `raster_filters` criterion can reference by table name. Distinct from a Filter itself — a Raster Filter is a thing that *can be selected*, not a stored query. Carries two independent status flags: `active` (admin-controlled — whether this Raster Filter is offered to users at all) and `enabled` (computed — whether its backing raster table exists and has value mappings). A Raster Filter can be enabled but inactive (functional but hidden), or active but not enabled (offered but not yet backed by data). Its labels name pixel values: each value has at most one label, several values may share one, and selecting a label selects all of its values. It says what kind of place an area is (its soil, cover, climate or zone), not where it is: that is the **AOI**'s job. A **Run** may also take its **Aggregation Units** from a Raster Filter, splitting the AOI by kind of place into **Raster Filter Units**; it never widens the AOI. In user-facing text, every Raster Filter offered to users sits under "Land & environment"; the admin portal calls them "map-based filters".
_Avoid_: Filter (a persisted query scope; a Raster Filter is a catalog entry a Filter can reference), "active filter" in the query sense (see Flagged ambiguities — unrelated to the `active` column), map layer (a **Raster Layer** of soil data), geographic or location filter (the **AOI** says where)

**Raster Filter Installation**:
The operation that builds a Raster Filter's backing raster table from an uploaded File, after which the Raster Filter is shown as "Installed". It happens at most once per Raster Filter: a new version of the data is a new Raster Filter, never a reinstall. Recording its value mappings is a separate step, so an installed Raster Filter is enabled only once it also has mappings, and offered to users only when it is also active.
_Avoid_: import (a Bulk Load's avoided term), load (Raster Load is the Dataset operation), upload (the earlier step that puts the file on the server)

**Raster Filter Kind** (`kind`):
What a Raster Filter's source raster holds: `categorical` (each pixel value is already a class) or `continuous` (a measured quantity that Installation would reclassify into classes by breaks). A property of the source, not the installed table, which is always categorical. Only `categorical` can be installed for now.
_Avoid_: data type (that is a Dataset's `gis_datatype`), pixel type (the storage format of a band)

**Content identity** (of a Filter):
What makes two Filter submissions "the same Filter": the same owner, the same *set* of canonical UserGeometries (order and duplicates irrelevant), and equivalent parameter criteria (list-valued criteria compare as sets; an explicitly null criterion is **not** the same as an absent one). Byte equality of the submission is neither necessary nor sufficient.
_Avoid_: Hash, checksum (mechanisms, not the concept), equality (too generic)

**AOI (Area of Interest)**:
The effective spatial geometry used for a query. For the DAI, this is the intersection of the Filter's geometries with the current map viewport bounding box.
_Avoid_: Geometry, polygon, bounding box (when referring to the combined effective area)

**UserGeometry**:
A user-supplied Polygon or MultiPolygon stored in PostGIS format, representing one spatial boundary within a Filter's AOI definition. Persisted in the `user_geometries` table. What is stored is the **canonical form** of the submitted geometry — validity-normalised at write time — so the stored bytes may differ from what the client submitted. UserGeometries are deduplicated by canonical content identity: submitting an equivalent geometry reuses the existing stored row unchanged. Distinct from a Feature, which is a soil sampling location within a Dataset.
_Avoid_: Feature, AOI (a UserGeometry is one component of the AOI, not the AOI itself), geometry (too generic)

**Canonical form** (of a UserGeometry):
The validity-normalised representation of a submitted geometry, produced once at write time. Content identity (and therefore deduplication) is defined over the canonical form, not the raw submission. A stored canonical form is immutable — resubmitting an equivalent geometry never rewrites it.
_Avoid_: Normalised geometry, cleaned geometry, validated geometry

**Visibility**:
A Dataset attribute: `public` or `private`. Private Datasets are still discoverable by everyone — visibility governs which capabilities (preview, download) require an entitlement, not whether the Dataset appears in results. As a Filter criterion, visibility matches Datasets by this attribute alone; it is entitlement-agnostic: filtering on `private` returns *all* private Datasets, not "private Datasets I can access". Absent means unconstrained; there is no null form (every Dataset has a visibility).
_Avoid_: Access level, permission, "my datasets" (entitlement concepts — a different axis)

**Subject**:
The identity a caller acts under, and what **Entitlements** are keyed by and every `created_by`/`updated_by` record holds — a job's included, so a job resolves the same Entitlements its submitter had. For a person it is the access token's `email` claim, else their **Sign-in email**, else their `sub`; for a **Machine caller** it is the client the caller authenticated as, and an email is never consulted even if one is present. Not a synonym for the token's `sub` claim, which is only a fallback and in general is a different string. Where access tokens carry no `email`, a person who has never signed in to the app (a script holding their token, say) acts under their `sub`, apart from their records made in the app. A Subject that contains `@` is held trimmed and in lowercase, whichever claim supplied it, so two spellings of one email are one Subject; any other Subject is held exactly as the token spells it.
_Avoid_: sub, user, user id, owner, caller (the requester; the Subject is the resolved value it acts under)

**Machine caller**:
A caller acting as itself, with no person behind it — it authenticated *as a client* rather than logging in as a user. Its **Subject** is the client it authenticated as, never an email, and it is a property of how the token was obtained rather than of who holds it: the same client can back both a **Machine caller** and an interactive login. A caller whose kind cannot be established is treated as a person, so two people are never merged into one Subject by mistake — the cost being that a Machine caller the platform cannot recognise falls back to an opaque Subject and loses grants made to its client.
_Avoid_: Service account (the identity provider's own record for it), bot, API user, client (overloaded — the interactive app is also a client), **Privileged caller** (an unrelated axis: privilege comes from scopes, and a Machine caller is not privileged by being one)

**Signed-in user**:
A person using the frontend with a live session. A deployment with no identity system has none, so every visitor there is anonymous.
_Avoid_: Authenticated (also names the deployment's auth mode), logged in, auth

**Sign-in account**:
A person's account at the identity provider, which holds their name, email and password. The platform never changes or deletes one, and deleting it leaves everything the platform holds under the person's **Subject**.
_Avoid_: Account on its own (also read as what the platform holds about the person), user account, Keycloak account, profile (the frontend's id_token profile)

**Sign-in email**:
The email a person's identity provider gave the app the last time they signed in to it, stored against their `sub`. If the provider gave none, that `sub` has no Sign-in email. Several `sub`s may share one Sign-in email. Taken only from a sign-in, never from an access token. If the provider's email changes, the new one replaces the old, and nothing held under the old email moves.
_Avoid_: Registration, registered email (registration is the identity provider's sign-up), user, user table, profile (the frontend's id_token profile)

**Preference**:
Something a person chooses for themselves and can change at any time, such as whether they get the **Notification Emails** about their own requests. Held under their **Subject**. One they never set has a default. Data that points at other records, such as a **Saved Search**, is not one.
_Avoid_: Setting, option, profile (the frontend's id_token profile)

**Password-grant token**:
The access token the platform issues itself to a person who signs in with a password, on a deployment in password auth mode — the only platform-issued token other systems verify as a person's own, its key published apart from the **Plugin token**'s.
_Avoid_: Self-signed token (also covers the platform's internal and download tokens, which are never published), login token (an OIDC sign-in yields a token too, issued by the identity provider), internal token

**Plugin token**:
A short-lived token the platform issues, in every mode with sign-in, for one **Plugin** and one **Signed-in user**: the host sends it to that Plugin's **Plugin Backend** instead of the user's own token. It names the Plugin as its audience and the user's **Subject** as its `sub`, and expires within minutes. Never issued for a **Restricted** Plugin to a user it does not admit. The core accepts it only to read, as that Subject, and never as a **Privileged caller** unless the deployment lists the Plugin; its key is published apart from the **Password-grant token**'s, so no Plugin Backend can accept a user's own token.
_Avoid_: Plugin JWT, core token, exchange token, plugin key (the key that signs it)

**Entitlement**:
A **Capability** (`preview`, `download`, `obfuscate_as_points`, `obfuscate_as_polygons`, `read`, `write`) granted to one **Subject** or to `everyone`, over one of three scopes: a Dataset, a config item (`PUT /configs/{configId}`, keyed by its freeform id rather than a slug), or a **Plugin** (keyed by its pluginId). Consulted only for private Datasets — a public Dataset needs none; a config item has no Visibility and is always consulted; a Plugin's are consulted by the Plugin itself, and by the core only when it issues a **Plugin token**. Datasets draw from two independent sources: rows held locally, and an external entitlements endpoint reachable only while the caller's own raw token exists, never with a **Plugin token** — config items and Plugins are local-only, the external endpoint has no notion of them. Entitlements are the access axis; **Visibility** is the attribute axis (Datasets only), and neither substitutes for the other. Whoever first saves a plugin-owned (`plugin:{pluginId}:{id}`) config item, a **Privileged caller** included, gains `write` on it — never on a Dataset (see ADR 0035). A Dataset Entitlement's lifetime is bound to the Dataset's *data*, not its record: it survives an **Archive** and is destroyed by a **Purge**, and only the locally held rows are, since the external endpoint's answers are outside the system's reach. Reading a config item of the `dashboards` **Config Kind** also needs `preview` on each private Dataset in its `datasets` list, and each of those Datasets must exist for the caller (ADR-0079); the refusal names only the Datasets that take **Access Requests**.
_Avoid_: Permission, access right, grant, role

**Invite**:
A set of **Entitlements** held back until someone redeems it, then granted to the redeemer's own **Subject**; it may name a recipient by email, and then only the person with that email can redeem it.
_Avoid_: Share link, invitation

**User Request**:
Something a person using the platform asks of its admins, of one of four kinds: access, more data, wrong data or suggestion.
_Avoid_: Ticket, feedback, issue, request (bare: an HTTP request), **Data Request** (a Run's answer)

**Access Request**:
A **User Request** of the access kind: a signed-in **Subject**'s request for **Entitlements** on one or more **Datasets**, decided by a **Privileged caller**; approving it grants them to that Subject directly.
_Avoid_: **Data Request** (a Run's answer), **Invite** (offered by someone who could grant, not asked for), permission request

**Notification Email**:
An email the platform sends by itself when an **Email Event** happens. Never one a person writes.
_Avoid_: Notification on its own (also the Notification Banner, the admin-written strip across the app, and the toasts Plugins show), alert

**Email Event**:
A kind of happening, such as a **Bulk Load** finishing, that the platform can send a **Notification Email** about. The kinds are fixed in the core, so a deployment or **Plugin** cannot add one.
_Avoid_: Notification type, trigger

**Admin Recipient**:
An address on the list admins keep, with the **Email Events** it gets. It names no account and no **Subject**, so a shared mailbox can be one.
_Avoid_: Subscriber, admin (an Admin Recipient need not be one)

**Email Layout**:
The frame every **Notification Email** shares, with a header showing the deployment's logo and colours and a footer of fixed text saying why the recipient got the email.
_Avoid_: Email Template (what goes inside it)

**Email Template**:
The subject line and body for one **Email Event**, with that event's placeholders. The core ships a default for each, and admins may edit it.
_Avoid_: Email Layout (the frame around it)

**Data Availability Index (DAI)**:
A composite score that quantifies the richness of soil data within an H3 cell. Computed on-demand per filter + viewport. Only point and polygonal features contribute; raster datasets are excluded from scoring.
_Avoid_: Data density, coverage score, heatmap score

**Coverage map**:
The map visualisation of the DAI — the hexagonal heat layer users see in the UI (widget title: "Coverage map"). The map is the picture; the DAI is the number it colours by. Use "Coverage map" in user-facing text and "DAI" for the underlying score.
_Avoid_: Heatmap (rendering detail), coverage score (conflates map and score), density map

**H3 Cell**:
A hexagonal grid cell from Uber's H3 library, identified by an H3 index string. The spatial unit of aggregation for the DAI.
_Avoid_: Hex, hexagon, grid cell

**File**:
An uploaded blob plus its bookkeeping record. Every File is either **Spatial** or **Non-spatial**, decided once at upload time and never afterwards. A Spatial File is one the backend probes for metadata on upload and that may go on to be ingested as soil data; being spatial does not require the file to contain geometry — a table with no geometry column is still a Spatial File. An uploaded ZIP makes one Spatial File per source in it: each raster, each shapefile with its parts, each file geodatabase. The ZIP is only a way to carry them, but when it holds a single vector source that can be read without unpacking, the ZIP is itself the File.
_Avoid_: Dataset (a File is raw input; a Dataset is what ingestion produces), upload, document

**Non-spatial File**:
A File uploaded as explicitly non-spatial — documentation, attachments, anything not intended as soil data. Carries no metadata and therefore no CRS, and has no ingestion path. Its contents are never inspected, so they are never rejected either. A Non-spatial File appears in no listing: whoever uploads it must retain the returned slug, which is the only way to reach it again.
_Avoid_: Tabular file (a geometry-less table is a Spatial File), attachment (fine informally, but it names one use rather than the category), invalid file (a Non-spatial File is not a failed upload)

**CRS (Coordinate Reference System)**:
The spatial reference system of a soil data file, expressed as an EPSG code in the form `EPSG:<number>`. Every Spatial File must have one, either inferred or supplied by the data admin; a Non-spatial File has none and never acquires one. The set of accepted codes is the EPSG registry subset served by the `/epsg` endpoint.
_Avoid_: Projection (a CRS component, not the whole), SRID (database-level identifier)

**Inferred CRS**:
The CRS detected by the backend from an uploaded file's own metadata during upload. When present it is authoritative: the data admin cannot override it. Distinct from a **Supplied CRS**, which is required only when inference fails. Only Spatial Files have an Inferred CRS — for a Non-spatial File no inference is attempted, which is not the same as inference failing.
_Avoid_: Default CRS, detected projection

**Supplied CRS**:
The CRS a data admin chooses for a Spatial File whose CRS could not be inferred. Unlike an Inferred CRS it stays the data admin's to change until the File is loaded: saving it does not make it authoritative.
_Avoid_: Manual CRS, custom CRS (a raster's CRS that has no EPSG code)

**Georeference**:
The four corner points that place a Spatial File on the ground, in the File's own CRS: a raster's four pixel-grid corners, or the corners of a vector file's extent. A File either has one or does not; a raster with no geotransform has none, whatever its pixel dimensions. A File is **georeferenced** only when it has both a Georeference and a CRS.
_Avoid_: Extent (a Dataset's **Spatial extent**), bbox (a **Bounding box**: two points in EPSG:4326, not four in the File's CRS), footprint (a Raster Layer's valid-data outline)

**Spatial extent** (`spatial_extent`):
The rectangle on a flat longitude/latitude plane that a **Dataset**'s data lies within, and what a query tests the Dataset's location against. Never narrower than the data, so for data crossing the antimeridian it spans the whole band of longitude between its south and north edges.
_Avoid_: Bounding box (the edges on the globe), geographical extent (a free-text field), coverage, footprint

**Bounding box** (`bbox`):
The narrowest west, south, east and north edges on the globe around a **Dataset**'s data or a georeferenced raster **File**, west greater than east when that box crosses the antimeridian, even if no single File does. What a map shows; never used to select data.
_Avoid_: Spatial extent (what queries test), Georeference (four corners in the File's own CRS), bounds, envelope

**Viewport**:
The area the map shows on screen. With nothing selected on the map it is the **AOI**; with a selection it only says where the map is looking.
_Avoid_: Bounding box (a **Dataset**'s or **File**'s own edges), bounds, map extent

**Dataset Version** (`version_of`):
A Dataset row of its own that holds data being added to a PUBLISHED Dataset until an admin publishes it (ADR 0077). It is private, never PUBLISHED, and its name and descriptive metadata are its Dataset's, read-only. It goes through the usual ingestion steps by its own slug. **Publishing** it moves its rows into its Dataset in one transaction and deletes it; the Dataset keeps its id, slug and grants, and takes the next **Revision**. **Resetting** it removes everything loaded into it and puts its Files back to PENDING. **Discarding** it removes it with its Files and data, as a bulk delete removes a Dataset. A Dataset has at most one open Dataset Version, and a published one never has its data loaded into directly.
_Avoid_: Draft, copy, staging dataset, Load Buffer (a rejected design), version (bare — see Flagged ambiguities)

**Revision** (`version_number`):
How many times a Dataset has had data published into it, starting at 1. A Dataset Version carries the Revision its Dataset takes when the Version is published. Read-only; shown on the metadata page as "Revision".
_Avoid_: Version (the free-text `version` metadata field — see Flagged ambiguities)

**Data update date** (`data_updated_at`):
When a Dataset's published data last changed: a publish, a Dataset Version published into it, or a Raster Load that removed layers from it. Unlike `updated_at`, which any metadata or settings edit moves.
_Avoid_: Last update (that's `updated_at`)

**Bulk Load**:
The Dataset-scoped operation that turns a Dataset's staged files into Features, Layers, DatasetLayers and Observations. Operates on point and polygonal Datasets. Scoped to exactly one Dataset; the files it consumes are whichever staged files that Dataset has.
_Avoid_: Import, upload (a separate earlier step), ingest (reserved for the per-file raster operation)

**Raster Load**:
The Dataset-scoped counterpart to Bulk Load for raster Datasets: it walks the Dataset's raster files and performs a Raster Ingest on each. Like Bulk Load it is scoped to one Dataset and named for the Dataset, not for any single file. A Raster Load produces no Features, Layers or Observations — raster data is not modelled as those — and therefore never contributes to the DAI. Unlike a Bulk Load, a Raster Load never consumes its source files: after a Bulk Load the file's contents live in the soil tables and the file is disposable, whereas after a Raster Load the file *is* the raster layer's data and must survive. What a Raster Load may discard, when asked to (`delete_source_files`), is the original upload of a file it normalized: the converted copy is then the layer's data.
_Avoid_: Raster ingest (the per-file operation Raster Load invokes), raster upload (the earlier step that puts files in storage), bulk load (the point/polygonal counterpart)

**Raster Ingest**:
The operation that takes one Band of a *single* Cloud Optimized GeoTIFF and registers it as one Raster Layer with its footprints. One Band in, one Raster Layer out — a multiband file is ingested by one Raster Ingest per mapped Band, each carrying its own soil property. A Raster Ingest is reached only through a Raster Load: it presumes the Dataset and the File already exist and never creates either, and it never records Dataset-level metadata.
_Avoid_: Raster load (the Dataset-scoped orchestration above it), conversion or normalization (a Raster Load step: a deviating file is normalized once, before any of its Bands is ingested — ADR 0025), "ingesting a file" (a Raster Ingest consumes a Band, not a whole file)

**Raster Layer**:
The catalog record for one Band of one raster File within a Dataset, carrying that Band's soil property, depth range, reference period, resolution, nodata marker, **Spatial extent** and footprints. The raster counterpart of a DatasetLayer, and identified by the pair (File, Band) — a File and Band together have at most one Raster Layer. Unlike a Layer, a Raster Layer holds no Observations: its measurements stay in the File's pixels, which is why the File must survive the Raster Load.
_Avoid_: Layer (the soil data depth/date slice), Band (the pixel plane a Raster Layer points at), raster dataset (a Dataset, not a Raster Layer)

**Filter Layer**:
What `/data-filters/{id}/layers` lists and the map draws: one Raster Layer, or one vector Dataset's Soil Property and procedure inside the Filter. Not a **Layer**. A vector Filter Layer is stored nowhere: its id is `<dataset slug>:<soil property slug>:<procedure slug>`, or `<dataset slug>:<soil property slug>` for the Observations that have no procedure, and its depth and dates are facets of the matching data, not part of its identity (ADR 0091).
_Avoid_: Layer (the soil data depth/date slice), map layer, dataset layer

**Long File**:
A vector **File** with one row per measured value, where a wide File has one column per **Soil Property**. Which columns hold the property code, the value, the unit and the procedure fields is set in its column mapping; a Long File that names no property gets one **Soil Property** for the whole File. It is staged as it is and pivoted into the same staging table a wide File gets, so cleaning, the Preview table and the **Bulk Load** treat both alike (ADR 0081). For a categorical Soil Property its value column holds the class code, as the loader stores it; a column of class labels next to it is not loaded.
_Avoid_: Tall file, narrow file, export format (an Export Bundle is one kind of Long File, not the definition)

**Measurement Type**:
One combination of local property code, unit, method code and procedure values found in a **Long File**: what one column of a wide File holds. The user maps each to a **Soil Property**, a unit conversion and a Procedure; one left unmapped is not loaded.
_Avoid_: Series (reads as a time series), parameter, variable, property code (only one part of it)

**Reference value**:
The value of another **Soil Property** at the same sample that a unit conversion needs besides the value it converts, such as bulk density to turn mg/dm³ into mg/kg. Taken from the same row of the File being loaded when that row has it and it survives its own cleaning (the first such column, where several are mapped to that Soil Property), otherwise from a **Raster Layer** of that Soil Property. A column whose own unit conversion needs a Reference value never supplies one: the Raster Layers supply it instead. The **Cleaning Report** says, for each converted Soil Property, how many of its values took each Reference value from the File itself and how many from each Dataset's Raster Layer, nothing being refused or flagged while mapping. The Raster Layers that overlap the data are ranked finest resolution first; among equally fine ones a sample prefers a reference period that overlaps its sampling date, then the nearest one, and with no sampling date the latest, the oldest Raster Layer breaking what is left. Each sample takes its value from the first one with a valid pixel at its location (a point reads the pixel that holds it, a polygon the mean of the valid pixels it touches) whose depth midpoint falls in the same **Standard Depth Range** as the sample's, and a sample with no depth only from a Raster Layer with no depth. A sample no Raster Layer has a value for has its value rejected rather than converted. A Raster Layer being loaded takes all its Reference values from a single Raster Layer of the needed Soil Property: of those whose depth midpoint falls in its own Standard Depth Range and that declare a no-data value, the ones leaving it nearly as many valid pixels as the best of them are ranked finest resolution first, then by how much of each lies within its extent, so that a national map outranks a global one as fine, then by reference period as for a sample, the oldest Raster Layer breaking what is left, and the first one supplies them all. A pixel it has no value for becomes no data, and the pixels lost that way are counted in the raster File's **Cleaning Report**, per Soil Property, as a vector File counts its rejected cells. Reference values are fixed when the File is staged, so the **Bulk Load** converts with exactly the values its **Cleaning Report** counted; it refuses a File whose Reference values came from a Raster Layer that is no longer in a public **Published** Dataset, and a newer map is used only once the File is staged again. Only a **Published** Dataset with public **Visibility** supplies Reference values to other Datasets, whoever loads the data: a value from a private Dataset could be worked back out of the converted values. Always in its Soil Property's standard unit, and chosen by the platform, never by the person loading the data. A conversion may also need facts about the sample itself, such as its **Layer**'s thickness, its area (a polygon's, or a pixel's) or its procedure's extraction ratio: those are read from the sample, and are not Reference values. A value whose sample lacks such a fact, or whose procedure's extraction ratio is no number (a saturated paste has none) or is taken volume to volume, is rejected and counted in the **Cleaning Report** like one with no Reference value, except that a Raster Layer whose procedure gives no usable extraction ratio is not loaded at all; a procedure that names no extraction base is taken as soil mass to solution volume.
_Avoid_: Parameter, variable (both avoided for **Soil Property**), extra param (the conversion table's column), auxiliary data

**Dataset File Mapping**:
The link that puts one File's declaration — a **Band Mapping** for a raster File, a column mapping for a point or polygonal one — into force for one Dataset. The declaration itself is shared and deduplicated, so the same declaration may be linked by several Files and several Datasets; the link is what is specific to the pair. A File may carry more than one Dataset File Mapping within a Dataset, of which exactly one is **Current**.
_Avoid_: Data mapping (the shared declaration the link points at — see Flagged ambiguities), "the file's mapping" bare (ambiguous between Current and Superseded), join, association

**Current** / **Superseded** (of a Dataset File Mapping):
Which of a File's Dataset File Mappings governs a load. The **Current** one is the most recently touched; every earlier one is **Superseded** — deliberately retained history, not a data defect. A Bulk Load or Raster Load reads only the Current one and never falls back to a Superseded one, so re-declaring a File's mapping changes what the next load ingests without erasing what the last load used. A property of the link alone: the same declaration can be Current for one File and Superseded for another.
_Avoid_: Active (already means an admin flag on a Raster Filter — see Flagged ambiguities), latest (says how it is found, not that it holds authority), obsolete/stale/orphaned (a Superseded mapping is intentional history), draft, version

**Band Mapping**:
The per-Band declaration of what a Band measures: its soil property, depth range, and optionally its procedure, unit conversion, reference period, prose description and Raster Layer Assets. A Raster Load ingests exactly the Bands a Band Mapping names — Bands left unmapped are not ingested, which is how uncertainty or count Bands are excluded. The raster counterpart of the column mapping used for point and polygonal Files.
_Avoid_: Column mapping (the tabular counterpart), data mapping (the shared container — see Flagged ambiguities), band metadata (what the file itself reports, not what an admin declares)

**Raster Layer Asset**:
An auxiliary File attached to one Raster Layer — a technical manual, a prediction layer, anything shipped alongside the pixels — declared per Band in the Band Mapping and identified by the pair (Raster Layer, File). Never soil data: an asset File is attached, never ingested, and nothing about it is probed or validated beyond its existence. A Raster Layer holds the mean or median of its Soil Property; quantiles, uncertainty and other statistics of the same prediction are its Raster Layer Assets, never Raster Layers of their own.
_Avoid_: Related Resources (the Dataset-level list of external URLs — see Flagged ambiguities), attachment, additional resource (the mapping key's name, not the entity's)

**Aggregation Unit**:
One spatial bucket that soil statistics are reported for — always exactly one **UserGeometry**. When a source file supplies the spatial scope, each geometry in that file becomes one Aggregation Unit; when a **Raster Filter** does, each of its pixel values found in the **AOI** becomes one **Raster Filter Unit**; otherwise each UserGeometry of the **Filter** is one. Distinct from a **Feature**: an Aggregation Unit is a boundary that statistics are computed *over*, while a Feature is a sampling location whose Observations are computed *into* one. A **Feature** overlapped by two Aggregation Units belongs to both, except between Raster Filter Units, which split the AOI.
_Avoid_: Feature (a sampling location), AOI (the whole spatial scope, not one bucket), parcel/field/polygon (naming one use rather than the concept), subdivision piece (an internal fragment of a UserGeometry, never a reporting unit)

**Raster Filter Unit**:
An **Aggregation Unit** made from one pixel value of a **Raster Filter**: the pixels holding that value inside the **AOI**, read at one overview level and made into polygons when the **Run** resolves its Units, and never simplified, so a map drawing them shows exactly what was counted. Keyed by pixel value, never by label: its label is the value's label when the Run resolved it, so two Raster Filter Units of one Run may share a label, a value with no label makes none, and later changes to the mappings change neither. The Raster Filter Units of a Run split its AOI, so a **Feature** or **Scored Geometry** belongs to exactly one of them: on an edge, to the lower pixel value; a polygon, to the Unit it overlaps most (ADR 0086). A larger or more spread-out AOI reads a coarser level, so the same point can fall in different Raster Filter Units in two Runs.
_Avoid_: Class (a **Class Distribution**'s interval), label unit (several Units may share a label), land-cover unit (one use, not the concept), mask (a Raster Filter as a criterion hides Features; as a source of Units it sorts them)

**Soil Statistics**:
Count, extremes, mean, spread, percentiles (p05–p95) and **Outliers** of one variable's values (a **Soil Property**'s Observations or a **Soil Index** **Run**'s scores), with no histogram, reported per **Aggregation Unit**, **Dataset**, **Year Window** and **Standard Depth Range**, like a **Class Distribution**. Raster **Datasets** never contribute, because their measurements are pixels rather than Observations. This is the `descriptive` **Statistics Type**, and it is not the only product computed over Aggregation Units — so "Soil Statistics" names *this* product, never whatever a **Run** happens to have produced. It is a *payload*, not a record: what persists it is the **Data Request** the Run answers.
_Avoid_: Soil data stats (already means the ingest **Cleaning Report** — see Flagged ambiguities), summary, metrics, aggregates, **Data Request** (the record that carries this payload, and carries the other Statistics Types too), "the data-requests output" (which Statistics Type?)

**Outlier**:
A value beyond the Tukey fences of its row: below p25 - 1.5·IQR or above p75 + 1.5·IQR. Counted, never dropped; the whiskers are the most extreme values inside the fences.
_Avoid_: Anomaly, error (an outlier may be a real measurement), extreme (the min and max)

**Class**:
A named numeric interval `[min, max)` that a **Class Distribution** sorts values into, supplied by the caller or generated by a **Class Method**. Classes belong to one request, never overlap and may be open-ended; a value in no Class is **unclassified** and still counts toward the whole.
_Avoid_: Bin (a histogram term; a Class is named and may be open-ended), category, range, bucket, texture class (one use, not the concept)

**Class Method** (`class_method`):
How Classes are generated when the caller gives only their number: `equal-interval` (equal widths over the 1st–99th percentile range, open end Classes beyond) or `quantile` (about equal counts per Class). Generated once per request from every Observation counted once; equal edges merge, so fewer Classes than asked may come back.
_Avoid_: Optimal classes (optimal for which chart?), binning, auto-classes, classification scheme

**Class Distribution**:
The share or number of a variable's values in each **Class**, per **Aggregation Unit**, **Dataset**, **Year Window** and **Standard Depth Range**: the `class-distribution` **Statistics Type**. The variable is a **Soil Property**'s Observations (counted, not weighted by **Feature** or area) or one **Soil Index** **Run**'s scores, each belonging to the units containing its representative point.
_Avoid_: Histogram (system-chosen bins, not caller-named Classes), classification, breakdown, variable distribution ("variable" is the parameter's name, not a domain term)

**Year Window**:
N consecutive sampling years aligned to multiples of N (for N = 3: 2016–2018, 2019–2021), so a year always falls in the same window. Observations with no recorded year get their own bucket. `time_aggregation: "none"` pools every year, the no-year bucket included, into one. A vector record of `/data-filters/{filterId}/layers` lists single years instead: every year a matching Layer was sampled in, so a Layer with no sampling date adds none.
_Avoid_: Period, epoch, time bucket, time aggregation (the parameter that sets N, not the window)

**Standard Depth Range**:
One range of a **Depth Range Set**; the starting set is 0–30, 30–100, 100–200 cm and deeper than 200. A **Layer** or **Raster Layer** takes at most one range: the one holding more than half of its depth interval; failing that, when its midpoint is on an edge, the range below that edge; otherwise none (a spread Layer). A Layer with zero thickness takes the range holding its depth. So a 0–30 cm composite is reported at 0–30, a 0–60 at 30–100, and a 0–300 at none. Worked out when a query runs, from the edges of the set it uses, and stored on no Layer. A **DatasetLayer** takes the range of its effective depths: each bound the Layer's, or its **Dataset**'s `soil_depth` bound when the Layer recorded none (the **Dataset fallback**, bound by bound), in matching and in grouping alike; a Layer that has a depth but no range stays without one, and so does one whose bounds cross (a Layer from 50 cm in a 0–30 cm Dataset). A Filter's `depth_ranges` match the Layers that take one of its ranges, and its `null` matches Layers with no recorded depth: a bound missing on the Layer and on its Dataset; so `depth_ranges` never pick a spread Layer (`min_depth`/`max_depth` still do, by overlap). A vector record of `/data-filters/{filterId}/layers` lists the range each matched Layer takes under the active set (ADR 0096). A **Data Request** with `depth_ranges: standard` groups by the ranges of the set active when it runs, and records no set: its rows carry `depth_start` and `depth_end`.
_Avoid_: Depth interval (a Layer's own `min_depth`–`max_depth`), horizon (a pedological layer, not a fixed range), depth bucket, depth aggregation

**Depth Range Set**:
One version of the **Standard Depth Ranges**, kept as its edges in cm: `{0,30,100,200}` is 0–30, 30–100, 100–200 and deeper than 200, each range ending at the next edge and the last one open. Exactly one set is active, and a super-admin changes the ranges by making a new set active. A set is never changed or deleted. A **Filter** stores no set: a range matches the same Layers under any set, so a saved search keeps its ranges, and its meaning, after another set becomes active, and may hold the ranges of an older set. Responses label ranges under the active set, and a **Data Request** groups by the set active when it runs. Shown as "version N".
_Avoid_: Depth range config (a set is never edited), scheme

**Value Range**:
How many values of one variable match, at how many **Features**, and their lowest and highest: the `value-range` **Statistics Type**. Reported request-wide across all years (each value counted once), per **Year Window**, and per **Dataset** and Year Window; over a **Soil Index** **Run**'s scores, without Datasets.
_Avoid_: Summary (already an alias for **Soil Statistics**), extent (spatial), bounds, stats

**Statistics Type** (`statistics_type`):
Which analytical product is computed over a run's **Aggregation Units**. Every type resolves the same Aggregation Units from the same **Filter**, and differs only in what it computes for them and in the shape of what it returns — so a type is a choice of *product*, never a choice of area, criteria or entitlement. `descriptive` yields **Soil Statistics**, `class-distribution` a **Class Distribution** and `value-range` a **Value Range**; the parameters a type does not use are rejected rather than ignored, so a type is answerable for exactly the inputs it names. Always named explicitly and never defaulted, as a **Soil Index** type is — a Run that could not say which product it computed would be answerable for nothing. A **Soil Index** is *not* a Statistics Type — it is the same kind of choice made on a different queue, for a reason that is operational rather than conceptual (see ADR 0036).
_Avoid_: Mode, algorithm, variant, "generic" (says nothing about what is computed), stat kind

**Soil Index**:
A set of scores computed from soil data by one **Model** — CREA's Physical Chemical model is one — each held as a **Scored Geometry** attached to the **Run** that produced it, rather than as a payload. A Run's **Aggregation Units** bound where it scores; they are not what it scores, so one Unit may hold thousands of Scored Geometries. Choosing a Model is never a choice of area, criteria or entitlement, exactly as with a **Statistics Type**: the **Aggregation Units** are resolved identically either way, and only the score differs. Not the **DAI**, which is also an index but scores how much *data* covers a cell rather than what the soil there is like.
_Avoid_: Index bare (the **DAI**, an H3 index and a Postgres index all answer to it), score/rating (says nothing about what is scored), **Soil Statistics** (a distribution summary over **Observations**, not a single value), metric, "the crea index" for the concept (CREA has three **Models**, and none of them is the family)

**Scored Geometry**:
One **Soil Index** score: a sampling point or polygon, its value, its year and its **Model**'s metadata, belonging to exactly one **Run** and numbered within it, so a Run id and that number identify it for good. It carries its own geometry and is never a **Feature**, because a Model's sampling locations are in general not ones any **Dataset** sampled.
_Avoid_: Index point (it may be a polygon), Feature (a Dataset's sampling location), score bare, row

**Model**:
A named computation over soil data, such as CREA's Physical Chemical model, whose output is a **Soil Index** typed by the Model's id; a **Model Runner** runs it outside the core, except the built-in `crea-index` mock, which the core still computes itself.
_Avoid_: Variant, methodology (alone), algorithm, "the index" (that is the Model's output), provider

**Model Runner**:
A service that registers itself with the core and, once an operator approves it, runs one or more **Models**, as one or more instances, by pulling their **Runs** from the core.
_Avoid_: Soil Index Provider, provider, model server, **Plugin Backend** (a Plugin's own API), worker (one instance of a Model Runner)

**Manifest**:
What a **Model Runner** publishes to the core about the **Models** it runs — their ids, versions, the soil properties each requires, and their outputs — which the core checks submissions against and hands on to plugins.
_Avoid_: Catalog, registration (how a Model Runner first introduces itself to the core), descriptor

**Provenance**:
What a **Model** reports about how it produced a **Run**'s scores — its version, the **Datasets** it read and the samples it skipped — kept with the Run's record as the Model's own account.
_Avoid_: Metadata (that belongs to each **Scored Geometry**), audit log, lineage

**Run**:
One execution of a job that resolves **Aggregation Units** and computes something over them — a `data-requests` job or a `soil-indexes` one — identified by that job's id. A Run has exactly one set of Aggregation Units and exactly one product: either a **Statistics Type** or a **Soil Index**, never both, and it is the unit that results are attributed to and discarded by: two Runs of an identical request are two Runs, and neither supersedes the other. A Run's id outlives the job record it came from, so a Run may be readable long after there is anything left to ask about its progress. A **Soil Index** Run's id is also the whole permission to read its scores, as statistics or as map tiles alike (docs/adr/0039). A Soil Index Run may be **attached** to one plugin config item, which then governs its record and its destruction — reading the record takes `read`, destroying the Run takes `write` — but never its scores, which any holder of the id can still read. A Soil Index Run keeps a record of its outcome — completed, or failed with the reason and no scores — until it is destroyed, and destroying it takes its record, its **Scored Geometries** and its map tiles together — as housekeeping, not revocation: tiles already fetched outlive it; a cancelled one leaves nothing.
_Avoid_: Job (the queue record, which is deleted on retention while the Run's results are not), request, execution, batch, "the statistics" (which Run, which **Statistics Type**?), "the data-requests run" (a Run may come from either queue)

**Derived Filter**:
A **Filter** created by the system rather than submitted by a user, whose UserGeometries come from a source file or a **Raster Filter**. It carries the criteria of the Filter it was derived from and is a fully usable Filter, but it is deliberately outside Filter **content identity**: it never deduplicates against a user's submission, and its stored raw form holds no geometries at all — the only way to read its geometries is to ask for them.
_Avoid_: System filter, temporary filter, virtual filter (it is persisted and permanent), copy (its geometries differ from the Filter it derives from)

**Data Request**:
One request and the outcome its **Run** reached, kept together so the outcome survives the disappearance of the Run that produced it. Both outcomes are recorded: an answer, or the reason there is none — a Data Request therefore says what happened, not only what was computed, and a Run that was cancelled leaves none at all, because cancelling is how a Data Request is destroyed. It is what a `data-requests` **Run** exists to produce: the answer computed — **Soil Statistics** for the `descriptive` **Statistics Type** — is the `data` half of one Data Request, which is why that queue is named for the record rather than for any one product; a failed Run fills the other half instead, and has no `data`. A **Soil Index** is *not* a Data Request and never becomes one: its scores are held as **Scored Geometries** attached to their own **Run**, because a Soil Index Run's output grows with its Scored Geometry count and would breach the payload ceiling a Data Request lives under (docs/adr/0021). A Data Request is identified by the id of the **Run** that produced it, so a single identifier addresses the answer for its whole life — the job record while it survives, the Data Request afterwards. Distinct from a **Filter** in every direction: a Filter is a reusable, owned, deduplicated *scope* that queries are run against, while a Data Request is a single historical fact that is never reused and belongs to nobody. It has no owner at all. Unless it is **attached**, possession of its identifier is the whole of the permission both to read it and to destroy it, so passing that identifier on is passing on the data and the power to erase it. An attached Data Request is bound at submission to one plugin config item, which governs it without owning it: reading it takes `read` on that item, destroying it takes `write`, and it is destroyed with the item.
_Avoid_: Filter (a persisted scope, deduplicated per owner), query, job (the queue record that computes an answer, not the record of one), **Soil Statistics** (one Statistics Type's payload, not the record carrying it), **Soil Index** (a Run's product, held as **Scored Geometries** and never a Data Request), cache entry (an identical request is never answered from an earlier one), export

**Export**:
One execution of a download request: a **Filter** and a set of **Datasets** resolved into files in the caller's chosen formats. Identified by the id of the job that runs it, and the unit that progress, failure and size limits are all attributed to — so "the Export is too large" is always a statement about what it names, never about how big its files turned out. It names two counts that are never added together: its **Observations** and its **Raster Layers**. A request identical to an unfinished Export, from the same **Subject** under the same **Export Limits**, joins it rather than starting another: both submissions name one Export. A caller with no Subject never joins one. Once an Export has finished, an identical request is a new Export, and neither supersedes the other.
_Avoid_: Download (the act of retrieving the **Export Bundle**, not of producing it), **Data Request** (a historical answer that is never recomputed — an Export is recomputed every time it is asked for), report, extract, query

**Preview table**:
The paged table on the Data Explorer page that shows one **Dataset**'s soil data for one **Soil Property** within a **Filter**: one row per **Observation**, or, for a raster Dataset, one row per pixel of a matching **Raster Layer** that touches the **AOI**.
_Avoid_: Preview (the **Capability** that gates it), tabular preview, data table, soil data table (plugins read the same rows but are not the Preview table)

**Export Limit**:
An administrator-set bound on an **Export**'s size, protecting server load rather than the data: its **Filter**'s area (the sum of its geometries' areas; no geometries exceeds any area limit), its **Observations**, or its **Raster Layers**. Any combination may be set, and none means unlimited. Judged twice: a request over any one is refused at submission, before it becomes an **Export**, when that can be judged quickly; every Export is judged again when it starts running, and fails if over. A refused request leaves no Export behind. Applies to **Privileged callers** too, unless administrators (the data-admin and super-admin scopes) are exempted. Distinct from the XLSX record cap, which belongs to one format and is not set by administrators, but is judged at the same two moments.
_Avoid_: Quota (implies a per-caller allowance over time), export size (ambiguous with the **Export Bundle**'s bytes), count limit (there are two counts)

**Export Bundle**:
The single ZIP an **Export** produces: a readme PDF, one file or worksheet per **Soil Property**, and one folder per exported **Raster Layer**. It is the artifact, never the request — its size is measured in bytes and its shape depends on the chosen formats, while the Export that produced it is measured in **Observations** and **Raster Layers**. An Export that fails produces no Export Bundle at all; there is no partial one.
_Avoid_: **Export** (the execution that produces it), the ZIP/the archive (names the container, and "archive" already means the reversible retirement of a **Dataset**), the download, output files

**Ingestion Status**:
The lifecycle stage of a Dataset — `PENDING`, `ONGOING`, `STAGED`, `LOADED`, `PUBLISHED`, `ARCHIVED` — recording how far its data has progressed through ingestion. **Not** an access axis: it decides whether a Dataset exists for a caller who is not a **Privileged caller**, never what that caller may do with it. Access is governed by **Visibility** and **Entitlement** alone.
_Avoid_: State, stage, publication state, visibility (the access attribute), "active"/"live" (already taken — see Flagged ambiguities)

**Published**:
The Ingestion Status a Dataset must hold to exist for a caller who is not a **Privileged caller**: to be listed, and for its data to be readable on any path. An unpublished Dataset is absent to such a caller, not forbidden, whatever its **Visibility**.
_Avoid_: Live, public (that is a **Visibility** value), released, available, approved

**Data catalogue**:
The page listing every **Published** Dataset, public and private, the same for every visitor: a **Privileged caller** is not shown unpublished ones there.
_Avoid_: Dataset list (the Availability sidebar's list, which follows the **Filter**), datasets page

**Map link**:
Home's URL once the visitor has changed something, reproducing the map for anyone who opens it, signed in or not: the **Filters** it names, the **Viewport**, the selection and the ticked **Datasets**. It works only while those Filters exist.
_Avoid_: Share link (an **Invite**'s avoided term), permalink (it stops working when its Filters go), saved view, bookmark (a **Saved Search** is a Map link kept under a name)

**Saved Search**:
A **Map link** a signed-in person keeps under a name, to open the map again as it was, from their profile or, if they choose, from the map's filter panel. Only that person can see, change or delete it.
_Avoid_: Favourite search, bookmark, saved view, saved filter (it keeps the whole map, not only the **Filter**)

**Area name**:
What the map calls the area it shows data for: the searched place's name, "My polygon" for a drawn or uploaded shape, "My map cell" for an H3 cell, or "Map view" when nothing is selected. Never empty.
_Avoid_: Location (a **Feature**'s avoided name), location name (only a searched place has one), AOI (the geometry, not what it is called)

**Filter description**:
The names of what a **Filter** picks, joined by ", ": soil properties, then Land & environment classes, horizons, the sampling period and licenses. It leaves out Data type, Data access and depth, and is empty when nothing is picked.
_Avoid_: Filter name (a Filter has none), filter summary, label

**Queued**:
A Dataset with a Bulk Load, Raster Load or **Purge** submitted but not yet started, or waiting to start again after an **Interruption**. A fact about its pending work, not an **Ingestion Status**: it holds alongside whatever status the Dataset has, and ends when the work starts or is withdrawn (docs/adr/0042).
_Avoid_: QUEUED status, pending (an Ingestion Status), waiting

**Attempt**:
One go at running a job, from a worker taking it until that worker finishes, fails or goes away. A job can take several Attempts, all under the same id.
_Avoid_: Retry (the wait between Attempts), run (a **Run** is the whole job), execution

**Interruption**:
The end of an **Attempt** because the worker running it went away (crash, OOM kill, eviction, deploy, scale-down), not because the job failed. Users see it as "interrupted".
_Avoid_: Pod crash (one cause of several), heartbeat timeout (how one is noticed), failure

**Privileged caller**:
A caller acting under an internal-request, data-admin or super-admin token scope — the single notion of privilege in the system, bypassing both the **Entitlement** checks and the **Published** requirement. No privilege bypasses a **Plugin**'s own Entitlements. It does not bypass **Export Limits** unless administrators are exempted from them. Not an **Entitlement** and not a **Subject** attribute: privilege comes from the token's scopes, while Entitlements are keyed by Subject. A **Plugin token** is never one, whatever its user's scopes, unless the deployment lists its Plugin, and never with internal-request.
_Avoid_: Admin (ambiguous across the three scopes, and "data admin" also names the human role that curates Datasets), role, superuser, owner

**Archive**:
The reversible retirement of a Dataset: it stops appearing in every query, but all of its soil data, **Raster Layers** and **Entitlements** remain intact. A Dataset can be un-archived and be exactly what it was — which is why an Archive destroys nothing, and why a failed **Purge** falls back to one.
_Avoid_: Delete (says nothing about reversibility — see Flagged ambiguities), soft delete (a mechanism), deactivate, retire

**Purge**:
The irreversible destruction of one Dataset's data: its **DatasetLayers** or **Raster Layers** and their **Observations**, every **Feature** and **Layer** no longer referenced by any other Dataset, and every locally held **Entitlement** to it. Always preceded by an **Archive**, and if the Purge fails the Archive is undone — so a Dataset is either wholly present or wholly gone, never half-purged. The Dataset's own record and its slug history survive a Purge, so its slugs are never reissued.
_Avoid_: Bulk delete (the job queue that performs it — see Flagged ambiguities), hard delete (a mechanism), bulk load's counterpart (Bulk Load is named for what it consumes; a Purge is scoped to a Dataset), wipe

**Band**:
One of the pixel planes of a raster file, identified by a 1-based number. The unit a Raster Ingest consumes: every Raster Layer names exactly one Band of exactly one file. Bands of a file share its resolution and geographic extent, but each carries its own values and its own nodata marker, and therefore its own footprints. Distinct from a Layer — a Band is a property of the file, not of the soil model.
_Avoid_: Layer (the soil data depth/date slice), channel, raster layer (the catalog record that points at a Band)

**Band Statistics**:
The summary of one **Band**'s own pixel values — minimum, maximum, mean, standard deviation and the share of valid pixels — carried inside the raster file that holds those pixels rather than in any database record. Describes exactly the pixels of the file it travels in, so the same Band summarised over a different extent has different Band Statistics. Never soil data and never derived from **Observations**: a raster **Dataset** has Band Statistics and no **Soil Statistics**, and the two are never compared. Carried by every Band regardless of what it measures, so a categorical Band has them too — there its extremes are the class codes present and its mean is arithmetic over codes, meaningful to no one.
_Avoid_: Pixel statistics (they summarise a Band, not individual pixels), raster statistics (says nothing about the per-Band grain), **Soil Statistics** (computed over Observations per Aggregation Unit — see Flagged ambiguities), min/max (two of the five members, often meant for the whole file)

**Plugin**:
An externally hosted module-federation remote that the frontend loads at runtime into a page, a new tab, or the map's info card. Has two distinct, unrelated contract halves: the data the host feeds *into* the Plugin (its **Plugin Context**), and the metadata the Plugin exposes *back* to the host describing how to mount it (a **Remote Plugin**). Never assume "plugin" alone disambiguates which half is meant.
_Avoid_: Module, remote, extension (all name one aspect — the file, the transport mechanism, the capability — not the concept as a whole)

**Plugin Context** (`PluginContext`):
The data and host-injected query hooks a Plugin receives as its one prop: the signed-in user's profile, theme, and hooks for filters, coverage, soil properties, soil data, **Data Requests**, showing notifications in the host's toast stack, and calling the Plugin's own **Plugin Backend**. Defined in `frontend-plugin-types`, decoupled from the host's own domain types. The host-to-Plugin half of the contract. The profile's name and email are for showing to people and are not the user's **Subject**; a Plugin that needs to tie a record to a person does it in its Plugin Backend, by the **Plugin token**'s `sub`.
_Avoid_: Plugin props, context (too generic — always say "Plugin Context")

**Plugin Backend**:
The HTTP API that a **Plugin**'s own deployment may serve next to its remote. The Plugin's frontend calls it straight from the browser, at the folder of the Plugin's manifest unless the Plugin names another address, and a **Signed-in user**'s calls carry a **Plugin token**, never the user's own token (docs/adr/0065). It reads core data as the user by sending that token back to the core.
_Avoid_: Plugin API (the client for it that the **Plugin Context** hands out, `usePluginApi`), plugin server

**Remote Plugin** (`RemotePlugin`):
The metadata a Plugin exposes describing how the host should mount it: its `PluginType` (`single-page`, `new-tab`, or `map-info-card`), whether it gets a menu item, its route, its `Page` component, and whether it checks access (see **Restricted**). Defined in the host's `src/types/plugins.ts`, not in `frontend-plugin-types`. The Plugin-to-host half of the contract — the mirror image of Plugin Context, not an overlapping concept.
_Avoid_: Plugin (too generic when the mounting metadata specifically is meant), plugin config

**Plugin Connection**:
A deployment's link to one **Plugin**: the address it is loaded from, whether it is enabled, and whether the deployment requires login to use it.
_Avoid_: Plugin config, plugin settings (both read as a plugin **Config item**), registration, installation

**Config item**:
A JSON document the platform stores under a freeform id chosen by whoever first writes it, belonging either to the host or to one **Plugin** (see **Plugin Namespace**). It has no **Visibility**; every read and write consults its **Entitlements**, except `email-settings`, which holds people's addresses and is read and changed only by a caller with the super-admin scope, whatever Entitlements exist. What the deployment reports about its own auth and storage setup is *not* a config item: that comes from the environment, is never stored, has no id and consults no Entitlement.
_Avoid_: Config bare (see Flagged ambiguities), setting, preference

**Plugin Namespace**:
The `plugin:{pluginId}:` prefix that marks a config item as owned by one **Plugin**; a config id without it belongs to the host.
_Avoid_: Plugin prefix

**Restricted** (of a **Plugin**):
A Plugin that only the **Subjects** holding an **Entitlement** on it may use. Only a **Privileged caller** restricts a Plugin or opens it again; it stays Restricted, even with no Subject left, until one does, and opening it removes every Entitlement on it. Follows the Plugin's pluginId, not its **Plugin Connection**. Only a Plugin that says it checks access can be Restricted, and never a new-tab one, whose page is outside the host.
_Avoid_: Private (a Dataset's **Visibility**), ACL

**Config Kind**:
What a config item represents, carried as a `{kind}:` prefix on its id right after the **Plugin Namespace**, if any (`plugin:{pluginId}:dashboards:{id}`); `dashboards` is the only kind today.
_Avoid_: Subkey, subkey prefix, scope (reserved for the `datasets`/`configs` storage namespaces), convention prefix

**Leave** (a config item):
A **Subject** giving up all of its own **Entitlements** on a plugin config item at once. The item stays for every other Subject that holds one. While `everyone` holds an Entitlement on the item, no Subject can leave it, except the last one holding its own, whose Leave Deletes it.
_Avoid_: Soft delete (see Flagged ambiguities), unshare (a `write` holder taking someone else's access away), remove access

**Delete** (a config item):
The end of a config item for every **Subject**. A plugin config item goes with its **Entitlements**, its place in pending **Invites**, and its attached **Data Requests** and Soil Index **Runs**.
_Avoid_: Hard delete, soft delete (see Flagged ambiguities), **Leave** (the item stays for the others)

## Relationships

- An **Export** *is scoped by* exactly one **Filter** and one or more **Datasets**, and *produces* at most one **Export Bundle**
- An **Export Bundle** can be downloaded any number of times, but only while its **Export** is still known; once the Export is forgotten the Bundle is unreachable, though nothing deletes it
- While administrators require it, an **Export** is refused to a caller with no token: judged once, at submission and before its **Datasets** are checked, so an Export already queued still runs. The frontend asks a signed-out visitor who clicks a download button to log in first
- A **Preview table** shows the soil data that touches the **AOI**, not the contents of an **Export Bundle**: for a raster Dataset it can list pixels along the AOI's edge that the Bundle leaves out
- A **Dataset** *references* one or more **Features** through its **DatasetLayers**; it does not contain them, and the same **Feature** may be referenced by several **Datasets**
- A **Feature** has one or more **DatasetLayers**
- A **DatasetLayer** links a **Feature** to a **Layer** and a **Soil Property**
- A **DatasetLayer** has one or more **Observations**
- A **Layer** carries the `sampling_date`, `min_depth`, and `max_depth` for its associated **Observations** — there is no date on **Observation** itself
- A **Filter** defines the scope for **DAI** computation; the effective **AOI** is the intersection of the Filter's geometries with the map viewport
- A **Map link** names the **Filters** behind the map and uses them as they are: opening one creates no Filter, and one whose Filters are gone opens plain Home with a warning
- The **Area name** followed by the **Filter description** says what the map shows in a few words, as in "My polygon, pH, Trees". The Filter description names every pick, however many
- A **Saved Search** keeps one **Map link** and names its two **Filters**, of any owner, which can't be deleted while it lasts. Deleting a Saved Search leaves its Filters
- A **Saved Search** is its owner's alone: no other caller, a **Privileged caller** included, can read, change or delete it, and a **Plugin token** can't read it
- A **Subject** keeps at most one **Saved Search** per full **Filter**, and at most 100 in all. Saving the same Filter again is refused with the saved one's id, so the map offers to update that one
- A **Raster Load** is scoped to one **Dataset** and performs one **Raster Ingest** per **Band** named by each raster File's **Band Mapping**; a **Bulk Load** is the equivalent for point and polygonal **Datasets**
- A PUBLISHED **Dataset** has at most one open **Dataset Version**; data is added to it only through one. Publishing the Version moves its **DatasetLayers**, **Raster Layers** and **Dataset File Mappings** into the Dataset and increments its **Revision**; a DatasetLayer both already have keeps the Dataset's row and gains the Version's Observations
- A Spatial **File** has at most one **Georeference** and at most one **CRS**; it is georeferenced only with both, and a Georeference without a CRS cannot be placed on a map
- A **File** has one or more **Dataset File Mappings** per **Dataset** it belongs to, of which exactly one is **Current**; both loads consult only the Current one
- A **Raster Layer** belongs to one **Dataset** and names exactly one **Band** of exactly one **File**; a **File** has as many **Raster Layers** as it has mapped **Bands**
- A **Raster Layer** has zero or more **Raster Layer Assets**, each pointing at one **File**; the same **File** may be an asset of several **Raster Layers** (one per **Band** whose **Band Mapping** declares it)
- A **Filter** has a *set* of zero or more **UserGeometries** (duplicates in a submission collapse to one); each **UserGeometry** may belong to more than one **Filter**
- An **Aggregation Unit** *is* one **UserGeometry**; a **Derived Filter** has either one Aggregation Unit per geometry of its source file, equivalent geometries in that file collapsing to a single Unit, or one **Raster Filter Unit** per pixel value of its **Raster Filter** found in the **AOI**
- A **Raster Filter** cannot be deleted, deactivated or left without mappings while a **Run** taking its Units from it is queued or running; a finished Run never holds it back, because its **Raster Filter Units** are stored UserGeometries that never read the Raster Filter again
- A data-requests run has exactly one **Statistics Type** and one set of **Aggregation Units**; the Units are resolved identically for every type, and only what is computed over them differs
- A **Class Distribution** is computed for one variable, which narrows within the **Filter**'s criteria and never widens them; over a **Soil Index** Run's scores only the Filter's sampling dates narrow, and its other criteria are ignored
- A **Run** computes either one **Statistics Type** or one **Soil Index**, never both; either way it resolves its **Aggregation Units** from one **Filter** and at most one source file or **Raster Filter**, never both, and summarises exactly those Units or scores within them
- A Soil Index **Run** has zero or more **Scored Geometries**, each with one year; the same location may be scored in several years
- A **Model Runner** runs one or more **Models**, and each **Model** has exactly one Model Runner
- A **Model Runner** is pending from its registration until an operator approves it, and while pending it gets no **Runs** and reads no data; only an operator approves it, and decides whether it may read Observations
- A **Model Runner** may give up its own keys, but a new key, like a new Model Runner, works only once an operator approves it
- An approved **Model Runner** is available while the core has heard from it recently, silent once it has not for a few minutes, and disabled once an operator turns it off; only an available Model Runner gets new **Runs**, and silence alone never removes it
- Any signed-in user may start a **Run** of any **Model** of an available **Model Runner**; limiting a Model to some users would be an **Entitlement**, never a list kept on the Model Runner
- A **Model Runner** has at most one **Manifest** at a time; the core refuses a **Run** naming a **Model** or a soil property its runner's Manifest does not declare
- A **Model**'s output is one kind of result, so far always a **Soil Index**: every **Run** of the Model is a Soil Index Run, typed by the Model's id
- A Soil Index **Run** of a **Model** ends either with its **Scored Geometries** and their **Provenance**, or failed with the Model's reason, such as too little data in the area, never both; a sample the Model skips is listed in the Provenance and does not fail the Run
- A **Model** reads a **Run**'s Observations as the Run's submitter: only from **Datasets** they may preview, inside the Run's **Aggregation Units**, matching every criterion of its **Filter**, and only for the soil properties its Model's **Manifest** lists, as recorded on the Run at submission
- A **Model** keeps its id across versions while its scores keep their meaning; one whose scores mean something else, such as a new method or new thresholds, is a new Model. Every **Run** records the version of the Model it ran
- Each input a **Model** requires is met by one or more soil properties, in order of preference; a Model can run in an area when every input it requires has data there through at least one of them
- The core records which **Datasets** it served to a **Model** for each **Run**; that record, never the Model's **Provenance**, says which private Datasets the Run read
- A Soil Index **Run** keeps only the **Scored Geometries** whose year overlaps its **Filter**'s sampling dates, and records those dates, since the Filter may not outlive it; the Filter's other criteria never apply to scores
- On a map, a **Year Window** groups **Scored Geometries** and never merges them across years: a location scored in three years of one window appears three times, once per score
- On a map zoomed out past where a Run's **Scored Geometries** can be drawn one by one, those of the same year are summarised per grid cell (mean, extremes, count) rather than drawn; the summary never spans two years
- An **Entitlement** grants one **Capability** over one **Dataset**, config item or **Plugin** to one **Subject** (or to `everyone`); a Subject's effective Entitlements are the union of its own and `everyone`'s
- A **Dataset** named by any slug it has ever held is the same Dataset to every **Entitlement** check and every read of its data: an old slug never needs less than the current one, and reaches no less
- A **File** with a **Dataset File Mapping** is never the source of **Aggregation Units**: it holds that Dataset's data, which no **Entitlement** check would then cover
- Every caller is either a person or a **Machine caller**, and the kind decides which claim supplies its **Subject**; the kind is independent of whether the caller is **Privileged**, and a caller of unknown kind is treated as a person
- Whoever first saves a plugin-owned config item, a **Privileged caller** included, gains `write` on it, granted to its own **Subject** only; every other Entitlement write requires an existing `write` grant or a **Privileged caller** (see ADR 0035)
- A **Purge** is preceded by exactly one **Archive** and destroys every locally held **Entitlement** to the Dataset; an **Archive** on its own destroys none
- An **Invite** grants nothing until it is redeemed, and then only to the redeemer's own **Subject**, never to `everyone`; its creator may put into it only **Entitlements** they could grant directly
- Only a person whose **Subject** is their email can redeem an **Invite** or make a **User Request** of any kind: never a **Machine caller**, nor a person whose Subject is their `sub`. Creating an Invite and deciding or closing a User Request need no email
- Only a person whose **Subject** is their email has **Preferences**, and only they can change them
- An **Invite** naming a recipient can be redeemed only by the person whose **Subject** matches it; what is granted goes to that Subject. An attempt by anyone else leaves the Invite pending
- Every **Invite** expires. One naming a recipient is used up when that recipient redeems it; one naming none is used up by its first redemption, unless its creator made it reusable until it expires
- A **User Request** is of exactly one kind, and the four kinds are fixed in the core: a deployment or **Plugin** cannot add one
- A **User Request** of any kind is pending until it is finished or its requester withdraws it. An **Access Request** is finished when every Dataset in it is decided; any other kind when an admin closes it, with no outcome beyond a message the requester sees, if the admin writes one
- Approving an **Access Request** grants straight to the **Subject** that made it; it never becomes an **Invite**
- An **Access Request** names only private, published **Datasets** that take Access Requests, and asks for `preview`, `download` or both; it may be approved for less than it asks
- Nothing in a sent **User Request** changes but its admin note: not its kind, not what its requester wrote. Its requester may only withdraw it, and a finished or withdrawn request is never reopened
- A **User Request** has one admin note, seen and edited only by callers with the data-admin or super-admin scope, in any state; its requester never sees it, and it goes when the request does
- A **User Request** about wrong data names one or more **Datasets**, one for more data may name some, and a suggestion names none. Each Dataset they name is one the requester could read when they asked: with `preview`, or about wrong data with `preview` or `download`
- A **User Request** for more data always names the place it is about, in the requester's own words, which nothing checks. No other kind names a place
- A **User Request** for more data may carry the **Filters** the requester's map showed, so admins can open it as a **Map link**: the full one, and the one without Data type and Data access, which comes only with the full one. Each may be any Filter that exists, whoever owns it, and lasts as long as the request does. No other kind carries one
- A **Dataset** takes no **Access Requests** until an admin allows them. Turning that off stops new requests only: pending ones can still be approved or denied
- A deployment takes no **User Requests** about wrong data, for more data or with a suggestion until an admin turns that kind on, each kind on its own. Turning one off stops new requests only: pending ones can still be closed
- An **Access Request** is approved only for a **Dataset** still published, private and not archived, whatever it was when asked; denying it is always possible
- An **Access Request** is decided one **Dataset** at a time and is finished when every Dataset in it is decided; its requester may withdraw it before then. A denial is final for that request only: the same Subject may ask again
- An admin may add a message to each decision on an **Access Request**, an approval as well as a denial, and its requester sees it
- A **Subject** has at most one pending **Access Request** per **Dataset**, and a pending Access Request never expires
- A **Subject** has at most ten pending **User Requests** of each other kind, and these never expire either
- A **Subject** sends at most twenty **User Requests** in any 24 hours, over all kinds, withdrawn ones included, because each one may email the **Admin Recipients**
- Every **User Request** carries its requester's message, except one for more data, which carries what data it asks for and may say why. An **Access Request** also carries what they said about themselves: their name, their country and their organisation; the other kinds carry these only if given, and any kind carries the organisation's website only if given. Nothing checks them against the identity provider
- Withdrawing an **Invite** takes back nothing already redeemed: an **Entitlement** does not record how it was granted, so taking access back is always done on the Entitlements themselves
- An **Invite** is redeemed whole or not at all. Its config item grants hold only while its creator still holds `write` on those items; its **Dataset** grants, made by a **Privileged caller**, do not depend on the creator afterwards
- One **Invite** may hold grants on several config items and **Datasets** at once. A pending Invite, its recipient and who redeemed it are visible only to its creator and to those who could have created it, and only they may withdraw it
- Nothing pending outlives what a real **Entitlement** would: a **Purge**, or a **Delete** of a plugin config item, removes that Dataset or config item from every pending **Invite** and **Access Request**; an **Archive** removes nothing. A **Leave** removes the config item from the leaver's own pending Invites only, and pending Invites never keep a config item from being Deleted
- A **Purge** leaves every **User Request** that is not an **Access Request** alone, pending ones included: they keep naming the Dataset until an admin closes them
- A job is recorded under the **Subject** that submitted it, and resolves its Entitlements under that same Subject — so what a job may read is what its submitter may read, minus whatever only the external endpoint knows
- A **Plugin** receives exactly one **Plugin Context** (host → Plugin) and exposes exactly one **Remote Plugin** (Plugin → host); neither implies the other
- A **Plugin** has at most one **Plugin Backend**, and names the address of its own calls to it; a **Plugin token** for it is accepted only by that Plugin's backend and, for reads, by the core
- A **Plugin token** reads as its **Signed-in user**'s **Subject** and never writes — what a **Plugin Backend** may read is what the user may read, minus whatever only the external endpoint knows and the few reads that refuse Plugin tokens
- A **Plugin** reaches a deployment only through a **Plugin Connection**, at most one per address. Removing the connection leaves the Plugin's config items in place, back in use once the same Plugin is connected again
- A **Plugin Connection** is enabled, whether added enabled or turned on later, only if its **Plugin** loads from it at that moment; a disabled one is added unchecked
- A **Plugin** requires a **Signed-in user** if it says so itself (`requiresAuth`) or if its **Plugin Connection** says so (`mustBeLoggedIn`); neither can lift the other's requirement
- A **Plugin** that requires a **Signed-in user** keeps its menu entry for an anonymous visitor, and opening it asks them to sign in rather than showing the Plugin or sending them elsewhere; on a deployment with no identity system it is not available at all, menu entry and address included
- A new-tab **Plugin** is never gated on a **Signed-in user**, whatever its flags say: its page is outside the host, so it is listed and opens for everyone, on every deployment
- A **Plugin**'s menu entry and page never depend on its own **Entitlements**: the host shows them as for any Plugin, and the Plugin asks the core whether its caller may use it and decides what to show. They follow its pluginId, not its **Plugin Connection**, so they outlive the connection like its config items
- A **Plugin** that is not **Restricted** is open to everyone its sign-in rules let in. A Restricted one admits only the **Subjects** holding an **Entitlement** on it, and nobody when none do: losing the last of them, by an admin or by an account deletion, never opens it
- While a **Plugin** is **Restricted**, its **Plugin Connection** requires login, whatever the Plugin says itself
- An **Entitlement** on a **Plugin** is only ever `read`, and only a **Privileged caller** grants or removes one
- A **Plugin**'s Entitlements answer the same for its frontend and its **Plugin Backend**: a **Privileged caller** missing from them is refused like anyone else
- Whether a caller may use a **Plugin** is answered by the core, for signed-out callers too; a **Plugin token** may ask only about its own Plugin
- A config item has at most one **Config Kind**, and only when a non-empty id follows the `{kind}:` prefix; the **Plugin** chooses it, and the host adds and strips only the **Plugin Namespace**
- A **Data Request** is attached to at most one plugin config item, fixed at submission, which must already exist; a **Plugin** only ever submits attached Data Requests, and decides itself when each one is destroyed
- A Soil Index **Run** is attached to at most one plugin config item, fixed at submission, on the same terms as a **Data Request**; attaching protects it from being destroyed, not from being read
- Destroying a Soil Index **Run** leaves every **Data Request** that named it untouched: a completed one keeps its answer, and one not yet run fails for want of the Run
- When a **Subject** that is not a **Privileged caller** deletes a plugin config item, it **Leaves** it; when a Privileged caller does, it **Deletes** it. A Subject can Leave with `read` alone, but only if it holds an **Entitlement** of its own
- A plugin config item is **Deleted** when the last **Subject** holding an **Entitlement** of its own on it **Leaves**. `everyone`'s Entitlements never keep it, so those who reach it only through `everyone` lose it then
- A **Delete** of a plugin config item is final for every **Subject**: its **Entitlements**, attached **Data Requests** and attached Soil Index **Runs** go with it, so it leaves every listing and no non-privileged caller can save under its id again. A **Leave** takes away only the leaver's own Entitlements. A host config item is never left: deleting it is a Delete that keeps its Entitlements
- Every Dataset has exactly one **Ingestion Status**; only a **Published** one is listed, and only a **Privileged caller** is shown the rest
- An **Archive** both sets the Ingestion Status to `ARCHIVED` and removes the Dataset from every query — so no caller, **Privileged** or not, ever sees an archived Dataset
- A **Dataset** accepts no edits while it has a Bulk Load, Raster Load or **Purge** Queued or running; being **Queued** is only the first part of that window
- A **Run**, **Export** or **Data Request** is one job however many **Attempts** it takes, and keeps its id across them
- Only an **Interruption** earns another **Attempt**; any other failure is final. A **Notification Email** is the exception: it gets more Attempts, for up to about a day, unless the mail server refuses it for good
- A **Notification Email** is sent only if the action it is about is saved, and one that fails never undoes that action
- A **Bulk Load** or **Raster Load** has at most one **Email Event**, when it ends: Load finished if it had a File to load, or Load failed once no **Attempt** is left. An **Interruption** that earns another Attempt has none, nor has a load that was cancelled
- An email to an **Admin Recipient** about a **User Request** names its kind and its Datasets, never who made it or what they wrote
- An **Access Request** has one **Email Event** each time an admin decides some of its **Datasets**, with all those Datasets in it; a **User Request** of any other kind has one when an admin closes it. The email goes to the person who made the request and may carry the admin's message, never the requester's own text. A withdrawal has none
- An **Invite** has no **Email Event**: whoever creates it shares the link
- Only a caller with the super-admin scope reads or changes the main switch, the **Admin Recipients**, the user-side switches and the **Email Templates**; a caller with only the data-admin scope can't, even if their address is an Admin Recipient
- An **Email Template** can name only its own **Email Event**'s placeholders; one with any other can't be saved
- A person who turned off their **Notification Emails** gets none about their own requests, not even one already waiting to be sent, but still gets those sent to them as an **Admin Recipient**
- Turning off the main switch or a user-side **Email Event**, or taking an **Admin Recipient** off the list, also stops the **Notification Emails** still waiting to be sent
- **Ingestion Status**, **Visibility** and **Entitlement** are three independent attributes of a Dataset: the first decides whether it exists for a non-privileged caller, the other two decide what that caller may do with its data

## Example dialogue

> **Dev:** "When we compute the DAI, do we count observations or layers for the date signal?"
> **Domain expert:** "Layers — an observation has no date of its own. The sampling date lives on the layer, so we count distinct layers with a non-null date."

> **Dev:** "If a filter has no geometries, what's the AOI?"
> **Domain expert:** "The viewport bounding box is the AOI. Geometries clip the bbox; without them, the whole viewport is in scope."

> **Dev:** "An admin deletes a private **Dataset**. Do the people who were entitled to download it lose that?"
> **Domain expert:** "Depends which delete. An **Archive** changes nothing — the **Entitlements** are still there, because the data is still there and we might bring it back. A **Purge** takes them with it: once the **Observations** are gone there is nothing left to be entitled to. And only ours — if the external endpoint still hands out `download` for that Dataset, that is its business, not ours."

> **Dev:** "A **Dataset** is sitting at `LOADED` because the pH column was mis-mapped. Nobody outside can get at it, right?"
> **Domain expert:** "Right. It is not **Published**, so to anyone but a **Privileged caller** it does not exist: not in the catalog, not in any result, and its **Observations** cannot be read even with the slug. Public or private makes no difference until it is Published."

> **Dev:** "Two of my fields overlap, and there's one sampling point in the overlap. Does it count once or twice?"
> **Domain expert:** "Twice — once in each **Aggregation Unit**. 'Mean pH in this field' has to be the mean pH in that field, whatever else it overlaps. But the `overall` figure counts that **Observation** once, so don't expect the per-unit counts to add up to it."

> **Dev:** "I split my farm by land cover. A sampling point sits exactly on the edge between a cropland pixel and a grassland pixel. Does it count in both?"
> **Domain expert:** "No. Those are **Raster Filter Units**, and they split the **AOI**: the point goes to the lower pixel value, and a soil polygon goes to the Unit it overlaps most. Overlapping fields are different, because they are two places. Two land covers are two answers about one place, and only one can be right."

> **Dev:** "One farm sampled 0–30 cm and another 0–60. Why is the 0–60 one under 30–100, not 0–30?"
> **Domain expert:** "Each takes the **Standard Depth Range** holding more than half of it. 0–60 has exactly half on each side of 30, so it goes to the deeper range. A 0–300 sample has no range holding half of it, so it has none. The row's `depth_min`/`depth_max` still show what was sampled."

> **Dev:** "My three pH **Classes** add up to 94%. Where's the rest?"
> **Domain expert:** "In `unclassified`: values outside every Class. It counts toward the whole, so a field whose values mostly miss your Classes doesn't look like one where none do."

> **Dev:** "I filtered on 2018 and got LUCAS, but every row in the Preview table has a blank sampling date. Bug?"
> **Domain expert:** "No — its Layers recorded no date, so they matched through the **Dataset fallback** on the Dataset's 2018 period. The fallback decides what matches; the rows still show what was recorded. Filter `min_sampling_date: null` instead to see only the data with no recorded date."

> **Dev:** "Jane wants `download` on three private **Datasets**, and her identity provider doesn't put `email` in access tokens. Should the admin send her an **Invite**?"
> **Domain expert:** "Either an Invite or an **Access Request** works: she redeems or asks after signing in to the app, and from then on her **Subject** is her **Sign-in email**. Neither works if the provider gives no email at all: her Subject would be her `sub`, and a grant on it is one nobody can read."

**Preprocessing Steps** (`preprocessing_steps`):
An optional free-text field on a Dataset that documents the data cleaning and transformation steps applied to the raw source data prior to ingestion. Set by data admins; not computed by the system.
_Avoid_: Processing instructions, pipeline steps, ETL steps

**Related Resources** (`related_resources`):
An optional list of external URLs associated with a Dataset (e.g. publications, source repositories, data provider pages). Set by data admins; not computed by the system. Distinct from a Raster Layer Asset, which is a File attached to one Raster Layer rather than a URL recorded on a Dataset.
_Avoid_: Links, references, attachments, additional resources (the Band Mapping key that declares Raster Layer Assets)

## Flagged ambiguities

- **"Plugin config" and "plugin settings" named two things.** Resolved: a deployment's switches for one Plugin are its **Plugin Connection**; a document stored under a **Plugin Namespace** is a plugin **Config item**. Removing the first never removes the second.

- **"Config" names two things.** A **Config item** is stored, owned and entitlement-gated; the deployment's auth and storage configuration is derived from the environment and is neither. The API keeps the singular `config` for the latter and the plural `configs` for the collection of Config items.
- **"scope" names both storage namespaces and Config Kinds.** `GET /entitlements?scope=` accepts `datasets`, `configs` and `dashboards`, but only the first two are namespaces. Resolved: `dashboards` is a **Config Kind**, a filtered view over `configs`; the query param keeps its name because it is API.
- **"Published" was used to mean both "listed in the catalog" and "the data is released."** Resolved: for a non-privileged caller it means both, because an unpublished Dataset is absent everywhere. It was once "listed only" (ADR 0034), leaving `/soil-data` open by slug; that is superseded.
- **"Admin" names three different token scopes and one human role.** `internal-request`, `data-admin` and `super-admin` are collapsed into one **Privileged caller** predicate for both the Entitlement bypass and the **Published** requirement; "data admin" in prose elsewhere in this glossary means the *person* curating Datasets, not the scope. Say **Privileged caller** for the predicate and name the scope explicitly when the distinction matters.
- **"Version" names three things.** The Dataset's `version` field is free-text descriptive metadata an admin types in, such as "2.1" or "2024 release"; a **Dataset Version** is a Dataset row holding data not yet published; `version_number` is the **Revision**, counting publishes. The API keeps the field names; in domain discussions say **Dataset Version** and **Revision**, and "the version field" for the metadata.
- **"Pod crash" was used for every "job heartbeat timeout".** Resolved: the timeout only says the worker stopped checking in, and a deploy or scale-down is an Interruption too, so say **Interruption**.
- **"Preview" names both a Capability and a view.** Resolved: `preview` is the **Capability**; the table on the Data Explorer page is the **Preview table**, which needs that Capability. Never say "the preview" for the table.

- The UI's **"Access"** filter (options "Private"/"Public") filters by **Visibility** — the entitlement-agnostic Dataset attribute. Selecting "Private" means "datasets whose visibility is private", never "datasets I have access to". Likewise the UI's **"Type"** filter maps to the `data_types` criterion (`gis_datatype`). In domain discussions prefer **Visibility** and **data type**; "access" is a UI label only.

- **"ID" almost never means the primary key** — see **Public identifier**. "dataset ID" means the Dataset's `slug`: `GET /data-filters/{filterId}/datasets` returns the slug in the `id` field, and the `datasets` query parameter of `GET /soil-data` matches against slugs. The same holds inside a Band Mapping: an additional resource's `file_id` is a **File slug**, resolved through slug history, so a File renamed after the mapping was written still resolves. In domain discussions, say **slug** when you mean the public identifier and reserve "primary key" for the internal UUID — never bare "ID" for either.
- Export failure messages say **"records"** for **Observations**, the word a user sees as rows in their files. It is a UI label only; in domain discussions and on admin pages say Observations.
- The **Data catalogue**'s **"data points"** figure counts **Observations** across its Datasets, not point **Features**, and raster Datasets add nothing to it. It is a UI label only; in domain discussions say Observations.
- The Download Summary's **"soil samples"** count is not a count of **Observations**: it counts distinct (Feature, Layer) pairs per Dataset, so it is smaller by roughly the number of Soil Properties. An Export refused over its Observation limit quotes "records" beside a table that does not add up to them. Unresolved.
- The UI's **"Downloads"** menu lists **Exports**, not Downloads: each entry is one Export this browser started, and "download again" retrieves its **Export Bundle** once more. "Clearing the download queue" means the browser forgetting its finished Exports; it never touches the `export` job queue, which every caller shares.
- **The theme config's `exportLimits` holds more than Export Limits.** `exemptAdmins` says whom the limits spare, and `exportRequiresSignIn` refuses Exports to callers with no token. Neither bounds an **Export**'s size: only the area, Observation and Raster Layer limits are **Export Limits**.
- "layer" was used in the codebase to mean both the domain entity (depth/date slice) and Mapbox/map rendering layers — in domain discussions, **Layer** always refers to the soil data entity.
- "observation" was initially used loosely to mean any data point or measurement; resolved: **Observation** is specifically a row in the `observations` table with a numeric `value`, linked to a **DatasetLayer**.
- A **null** parameter criterion and an **absent** one mean different things and yield different Filters: `min_depth: null` means "match Layers with no recorded depth", while omitting `min_depth` means "no depth constraint" (same for `max_depth` and the sampling-date criteria). Never normalise null to absent (or vice versa) when comparing filter criteria. A null criterion sees what the Layer *recorded* and ignores the **Dataset fallback**, while a bounded one sees the fallback — so `min_sampling_date: null` finds exactly the data whose date match would otherwise rest on its Dataset's period.
- **A File with no metadata is not a category.** Absent metadata means one of three unrelated things: a **Non-spatial File** (never probed), a File created by the raster ingestion CLI (which describes the raster by other means), or a test fixture. Never treat "has no metadata" as a way to identify Non-spatial Files — the distinction is known to whoever uploaded the File, not recoverable from the File itself.
- **A data mapping means two different things depending on the Dataset's Data Type.** For a point or polygonal File its entries are *column references* — "the column named X supplies the sampling date". For a raster File its entries are a **Band Mapping**: keyed by Band number, and the values are *literal values* rather than references, because a Band has no columns to point at. The container is shared; the meaning is not. In domain discussions say **column mapping** or **Band Mapping**, never bare "mapping".

- **Features and Layers are shared, not owned** — and the glossary previously said otherwise ("a sampling location *within a Dataset*", "a depth/date slice *within a Feature*"). Both are identified purely by their own content, so two Datasets sampling the same place, or the same depth/date slice, reference the *same* row rather than each getting a copy. Consequences worth stating out loud: nothing can be attributed to a Dataset by looking at a Feature or a Layer alone — only a **DatasetLayer** carries that; and a count of distinct Features is a count of *places*, so it is only per-Dataset if the count is taken within one Dataset.

- **"sub" was used to mean both the token claim and the Subject** — and the two are different strings whenever a token carries an email. Resolved: the **Subject** is what Entitlements and `created_by` are keyed by; `sub` is one claim that only *sometimes* supplies it. The confusion was load-bearing, not cosmetic: the request path resolved Entitlements by email while the job path resolved them by `sub`, so a job saw only `everyone`'s Entitlements and silently skipped private Datasets its submitter was entitled to. Say **Subject** in domain discussions and reserve `sub` for the JWT claim.

- **"A person's email" is not always their Subject.** Where the identity provider leaves `email` out of access tokens, a person still has an email there, but the app learns it only when they sign in. Resolved: the access token's `email` counts first, then the person's **Sign-in email**; with neither, their Subject is their `sub`. **Invites** and **User Requests** need a Subject that is an email, so the email an Invite names and the Subject it grants to are the same address, ignoring case.

- **An Access Request's "country" could be the requester's, their organisation's or their study area's.** Resolved: it is the country the requester lives or works in. A study area belongs in the request's message.

- **"Additional data request" sounds like a Data Request.** Resolved: it is a **User Request** for more data, and its name never contains "data request", which stays a **Run**'s answer.

- **A User Request's `location_name` is not a location in the Feature sense.** "Location" is an avoided name for a **Feature**. Resolved: `location_name` is the requester's name for the place a request for more data is about, typed by them or taken from the map search, and it names no Feature.

- **The "search" in a Saved Search is not the Dataset list's search.** A **Saved Search** keeps the whole map: its **Filters**, **Viewport**, selection and ticked **Datasets**. The Dataset list's search text is only one of the things it keeps, stored as `search`.

- **"Self-signed token" named three different tokens** — the password-mode sign-in token, the job-to-API internal token and the presigned download token all came from one platform secret. Resolved: only the first is a domain concept, the **Password-grant token**, and of the three it is the only one whose key is published. The **Plugin token** is a fourth, signed with a key of its own and published apart.

- **"Coverage" names two unrelated things.** The **Coverage map** is the DAI heat layer. But `GET /data-filters/{filterId}/coverage` returns neither a map nor a DAI: it answers "which **Datasets** have data matching this **Filter**, and which raster values occur in its AOI". When someone says "the same filtering as coverage" they mean that endpoint's criteria handling, not the DAI's. In domain discussions say **Coverage map** for the picture, **DAI** for the score, and **data availability** for what the coverage endpoint reports.

- **"Soil data stats" is already taken, and it is not statistics.** `GET /datasets/{id}/dataset-file-mapping/{id}/soil-data/stats` (handler `getSoilDataStats`) returns a **Cleaning Report** — how many raw cells and rows were rejected or altered during ingestion. Scientific statistics over **Observations** are **Soil Statistics**, computed by the `data-requests` job. The two share no data, no consumer and no code. Never say "soil data stats" for either; say **Cleaning Report** or **Soil Statistics**.

- **"Request" is three things, and only one of them is a **Data Request**.** A **Data Request** is the persisted record of an answer already given — and the `data-requests` job queue is named for it, so queue and record mean the same concept on purpose. The `request` a caller makes to the API is an HTTP call and persists nothing. And what a **Filter** holds — AOI geometries plus criteria — is a *scope*, which people habitually call "the request" because it is what they typed. The three differ on ownership and reuse, which is exactly what matters: a Filter is owned and deduplicated per **Subject**, a Data Request is owned by nobody and deduplicated never. Say **Data Request** for the record (or for the queue that writes it), **Filter** for the scope, and name the endpoint for the call.

- **"Statistics" names three things, and the job queue is no longer one of them.** The queue that computes them is `data-requests`, named for the **Data Request** it writes rather than for any product, because it dispatches on **Statistics Type** and only `descriptive` yields **Soil Statistics** — so "the statistics job" now names nothing, and the thing to say is **Data Request** for the record, the **Statistics Type** for the product. The three that remain: **Soil Statistics** (over **Observations**, per **Aggregation Unit**); the **Cleaning Report**, which `getSoilDataStats` confusingly calls "soil data stats" and which is an ingest tally, not statistics; and **Band Statistics**, which shares nothing with either — it summarises the pixels of one **Band** inside a raster file, is written by GDAL rather than computed by any job, and never reaches the soil tables. A request to "run the statistics" is still under-specified: name the Statistics Type.

- **"Index" names four things, and only one of them is a **Soil Index**.** The **DAI** is an index, and it is computed by `refresh-dai-stats` — never by the `soil-indexes` queue, because it scores how much *data* covers a cell rather than what the soil there is like. An **H3 index** is a grid cell identifier. A Postgres index is infrastructure and not a domain term at all. A **Soil Index** is a set of **Scored Geometries** computed from soil data by a **Model**. The queue is `soil-indexes` and not `indexes` precisely so the DAI's absence from it needs no footnote. Never say "the index job": say **Soil Index** and name the **Model** (CREA's Physical Chemical model is one), or say **DAI**.

- **`related_resources` and `additional_resources` are unrelated.** `related_resources` is a Dataset column holding external URLs; `additional_resources` is a Band Mapping key declaring that Band's **Raster Layer Assets**, which are Files. The near-identical names are the only thing they share. In domain discussions say **Related Resources** for the Dataset's URLs and **Raster Layer Asset** for an attached File — never "resources" bare.

- The Dataset field holding its soil properties is called **`measured_properties`** in code but stored in a column named `variables_measured` (an older name, retained). They are one field, not two. Prefer **measured properties** in discussion.

- **"Soft delete" and "hard delete" of a config item are used the opposite way round.** SP-5990 calls a **Leave** "soft deletion" and a **Delete** "hard delete", but in the code the Delete is the one that sets `deleted_at` (`softDelete`). Resolved: say **Leave** and **Delete**, never soft or hard delete. `DELETE /configs/{id}` performs either one, depending on the caller.

- **"Delete a Dataset" is never a single operation, and the code's names invert the distinction.** `DatasetService.deleteDataset` performs an **Archive**, not a delete; the **Purge** is the `bulk-delete` job, whose first step is to call `deleteDataset`. So "we do X on delete" is always under-specified — an Archive keeps everything and can be undone, a Purge destroys soil data and **Entitlements** and cannot. Say **Archive** or **Purge**; reserve "bulk-delete" for the queue, never for the concept. Note also that the published `DELETE /datasets/{id}` endpoint is an Archive alone: it reaches no Purge, so a Dataset deleted through it keeps all of its data and Entitlements.

- `docs/frontend/module-federation.md` describes Plugin loading as a hardcoded, top-level-await `loadRemotesConfig()` and registration by `path`. The actual code (`src/utilities/moduleFederation.ts`, `src/contexts/RemotesContext.tsx`) loads Plugins on demand via `loadRemotes(configs)`, sourced from the backend-driven `themeConfig.plugins`, and registers by `route` — the doc is stale. `frontend/remotes.json` is dead leftover configuration from before this change (unreferenced by any code, and its port doesn't match the example Plugin's actual dev port) — do not treat it as a source of truth for anything.

- "active" is used in two unrelated senses in the raster filtering code: the persisted `active` column on `raster_filters` (admin-controlled catalog availability — see **Raster Filter**), and query-time variables/comments like `hasActiveFilters` in `FilteringMasks.ts` (whether the current Filter's `raster_filters` criterion has non-empty selected values for a given raster table). Toggling a Raster Filter's `active` flag has no effect on the query-time check, and vice versa. In domain discussions, say "active Raster Filter" for the catalog flag and "selected raster filter values" for the query-time notion.

- **"Extent" names three Dataset fields.** `spatial_extent` is the **Spatial extent** queries test, `bbox` is the **Bounding box** maps show, and `geographical_extent` is free text set by data admins. The first two differ only when the Bounding box crosses the antimeridian. A Raster Layer's `bbox` column is its **Spatial extent**, despite the name; the raster **File** holds the **Bounding box**. Never say "extent" bare.

- "slug" was used for a Raster Filter's id. Resolved: a Raster Filter has no slug. Its id is the name of its backing table, derived from its name when the Raster Filter is created, then never changed (a rename leaves it alone) and never reused, even after a delete.

- "georef" was used both for a File's four corner points and for the File being placeable on a map. Resolved: the points are its **Georeference**; the File is *georeferenced* only when it also has a CRS. A raster with a CRS but no geotransform is not georeferenced, and supplying a CRS cannot make it so.

- "Soil Index Provider" and "provider" named the services that compute Soil Indexes outside the core, and "model type" named the kind of result a Model gives. Resolved: the service is a **Model Runner**, and a Model's output is named by what the core makes of it, so far always a **Soil Index**.
