# Datasets publication

## Introduction

The SoilHive Data Management Portal gives anyone who owns soil data a straightforward way to upload, harmonise, and publish datasets in a standardised, interoperable format, with full control over who can access them.

Soil data has long suffered from fragmentation: datasets produced by different laboratories, projects, and countries rarely share a common vocabulary, unit system, or metadata structure, which makes them difficult to combine, compare, or put to full use for sustainable agriculture.

SoilHive addresses this by guiding users through a step-by-step workflow for loading data into the platform that requires no technical expertise. The workflow maps fields to a standardised vocabulary aligned with existing ontologies (GloSIS and AGROVOC), applies automatic unit conversions, and captures rich analytical metadata, giving every datapoint the context it needs to be genuinely useful for further analysis and decision-making.

### Who Is This Documentation For?

This documentation is intended for:

- Developers extending or integrating with the platform
- Scientists and data managers looking for a reference on the supported vocabulary, metadata schema, and unit conversion rules
- Data contributors uploading and publishing soil datasets

### Getting Started

1. Sign up to the platform.
2. Make sure you've been assigned the **Data Administrator** role. Only users with this role can load data into the platform.
3. Sign in to the platform, navigate to your profile, and select **Admin console**.
4. Open the **Data Publication** panel.
5. Click **Add a Dataset** in the top-right corner to begin.

What follows depends on the kind of file you uploaded, because vector data and raster data are described in different ways.

Once your data is loaded, you can publish it, either publicly or privately to selected users. Publication works the same way for both kinds of data and is described [below](#publication).

---

## How to Upload Data Into the Platform

### General Info — Describe the Dataset

Provide basic descriptive information about the dataset you're about to create. This forms the core of the metadata record; many additional fields are inferred automatically by the system, reducing the amount of manual input required.

The following fields are requested at this stage:

- **Name**: a concise, descriptive name for the dataset.
- **Full Name**: the extended or formal name of the dataset.
- **Description**: a brief description covering content, purpose, methodology, soil properties measured, and temporal and geographic coverage.
- **Author**: the person or organisation responsible for creating the dataset.

### Soil Data — Upload Your File(s)

Upload one or more files to associate with your dataset.

**Supported formats**

GeoJSON, GPKG, CSV, XLSX, GML, KML and KMZ are accepted as vector data and can be uploaded directly. Shapefiles and File Geodatabases are accepted only inside a ZIP: a shapefile needs all its associated files (`.shp`, `.shx`, `.dbf`, `.prj`) in one archive, and a `.gdb` is a folder rather than a file. A lone `.shp` or `.gdb` is rejected by the upload box, because a file picker cannot collect either in one selection. GeoTIFF (`.tif`, `.tiff`) is accepted as raster data.

**Several files in one ZIP**

A ZIP can hold up to 500 rasters, or up to 500 vector files, in any folders. Each one becomes a file of its own in the list, named after its path in the ZIP, such as `clay/0-5cm.tif`. A shapefile with its parts, or a `.gdb` folder, counts as one file. A ZIP with a single vector file at its top level, or a single shapefile in its only folder, is listed under the ZIP's own name.

- Rasters and vector data can't share a ZIP. CSV and XLSX files next to rasters, or next to other vector formats, are taken for legends and left out, like documents and images. The upload box names the files that were left out, so you can see if data is missing.
- A ZIP that holds another archive, or a raster in a format other than GeoTIFF, is refused, and the message names those files.
- Hidden files, everything in hidden folders such as `.ipynb_checkpoints`, and the `~$` files Excel makes while a workbook is open are passed over.
- A ZIP is refused if two parts of a shapefile have the same path apart from upper and lower case, such as `EU/soil.shp` and `eu/soil.shp`. Rename one of them.
- If one file can't be read, nothing from the ZIP is kept. Fix that file and upload the ZIP again.

The upload box lists the same set, and rejects anything else before the file leaves your browser.

The maximum size of a single upload is set by the platform administrator and is shown underneath the upload box. The same limit applies to every file the Admin console accepts, including the platform logo, and to each file in a ZIP once unpacked. All the files of a ZIP together can take up to 10 times that limit once unpacked.

**One dataset holds one kind of data**

A dataset is either vector or raster, never both. The first file you upload decides which, and any later file of the other kind is rejected with a message saying so. The decision comes from reading the file rather than from its extension: SoilHive asks GDAL to describe every upload, and a file that reports raster bands is treated as raster.

**Coordinate Reference System**

After upload, the portal shows the coordinate reference system it read from each file, and asks you to supply one where it could not read any. When you pick one for a file, you can apply it at once to all the others that have none. Where the CRS comes from, whether you can override it, and whether the data is reprojected all differ between the two kinds of data:

- Vector data is always reprojected to EPSG:4326 (WGS 84) on load. See [Vector: coordinate reference system](1a-loading-vector-data.md#coordinate-reference-system).
- Raster data is kept in whatever CRS it arrives in, and is only reprojected where a specific output needs it. See [Raster: coordinate reference system](1b-loading-raster-data.md#coordinate-reference-system).

### The Remaining Steps

Continue in the guide for the kind of data you uploaded:

- **[Loading vector data](1a-loading-vector-data.md)**: field mapping, the cleaning rules applied at load, and the preview.
- **[Loading raster data](1b-loading-raster-data.md)**: band mapping, what the load does to your raster file, and what can make it fail.

Both end with the data in the SoilHive database and the dataset marked **Loaded**, ready to publish.

---

## Publication

Loading your data and publishing it are two separate things. Once the load finishes, the dataset exists in the SoilHive database but users can't see it: it does not appear in their search results, on their map, in downloads, or in any statistics. Data administrators can: a loaded dataset shows on their map and in the data explorer, marked **Unpublished**, so they can review the data before it goes live. **Publishing is the step that makes a dataset live.**

**Finding your dataset in the list**

Every dataset you have created is listed in the Admin console, with a status that tells you where it is in the process. Loaded datasets, the ones waiting to be published, are highlighted so they are easy to spot. You can search by name and filter by data type (Point, Polygonal, Raster) and by visibility (Public, Private).

| Status | What it means | What you can do |
|---|---|---|
| **Draft** | The dataset was created but the upload wizard was never completed | Edit (resumes the wizard at the furthest step you reached), Delete |
| **Queued** | A load has been submitted and is waiting to start | Wait for it to start; nothing can be edited meanwhile |
| **Loading** | The file is being processed and loaded. The dataset keeps the status it had | Wait for it to finish |
| **Loaded** | The data is in the database but is not visible to users | **Publish**, Delete |
| **Published** | The dataset is live | Edit (opens the settings page), **Add files** (opens a new version, see [Adding data to a published dataset](#adding-data-to-a-published-dataset)), Delete |

A published dataset with a version in progress shows that version in a row of its own just below it, with the version's own status and actions.

If something went wrong during loading, the row is marked with a warning icon and an **Error details** link that opens a summary of what failed and how to fix it. Deleting a dataset requires the delete entitlement, so the bin icon is not shown to every administrator.

**Dataset settings**

Clicking **Publish** on a Loaded dataset opens the *Dataset settings* page. Nothing is published until you confirm from this page, and the page has two sections.

*1. Metadata preview*

The **Check your metadata** link opens the dataset's public metadata page in a new tab. As an administrator you can edit each field directly on that page.

The metadata page is always visible to everyone, **even when the dataset is private**. That is intentional: people can discover that the data exists and see how it was produced, and then request access. Only the data itself is restricted.

Publishing is blocked until every mandatory metadata field is filled in. The **Publish** button stays disabled and a warning tells you what is missing. The mandatory fields are:

| Mandatory metadata | Notes |
|---|---|
| Name, Full name, Version, Description, Author | Name, Full name, Description and Author are collected in the General Info step; Version and the fields below are edited on the metadata page |
| Citation | How the dataset should be cited by whoever uses it |
| GIS data type | Point, Polygonal or Raster |
| Spatial resolution | Raster datasets only |
| Min and max soil depth | The depth range covered by the dataset |
| Reference coverage start and end | The period the measurements refer to |
| License | At least one |
| Variables measured | At least one soil property |

Several of these are filled in for you by the load. License is mandatory and never derived. For raster datasets in particular, spatial resolution, spatial extent, depth range, reference period and variables measured are all derived from the layers that were loaded. See [what the load writes at dataset level](1b-loading-raster-data.md#what-the-load-writes-to-the-dataset).

*2. Data visibility*

Choose one of the two cards:

| Choice | Who can see the metadata | Who can preview and download the data |
|---|---|---|
| **Public dataset** | Everyone | Everyone, subject to the license terms you specify |
| **Private dataset** | Everyone | Data administrators, plus the users you list explicitly |

Choosing **Private** opens the *Who can access this dataset* panel, where you add the email addresses of the people allowed in. Each address you add is granted preview and download rights on this dataset only. The list is saved as a whole when you publish: whatever is on screen replaces the previous list, so removing an address here revokes that person's access.

Below the list, the **Allow access requests** toggle decides whether other users can ask for access to this dataset themselves, with an access request that a data administrator then approves or denies (see [Access requests](#access-requests)). It is off for a new dataset, and it is saved when you publish. Turning it off stops new requests only: requests already sent can still be approved or denied. A public dataset takes no requests, so publishing a dataset as public turns the toggle off.

> **Note:** Granting access by email only works if your platform signs users in with an identifiable email address. If it doesn't, the panel is disabled and a warning explains that no one on the list will actually be granted access, and a private dataset then stays restricted to data administrators. Users can't request access either, so the **Allow access requests** toggle is disabled too and keeps its saved value while the dataset stays private. Contact your platform administrator if per-user access is required.

**Confirming publication**

Press **Publish** to confirm. If the platform has no Terms & Conditions and Privacy Policy configured, a dialog warns you first: a dataset license covers the data, but not how users of the platform may access, use, and handle it. You can either cancel and configure those documents (see the Look & Feel section of the Admin console) or proceed anyway.

On confirmation the platform sets the status to **Published**, records today's date as the publication date (only the first time, so re-publishing later does not overwrite the original date), saves the access list and the **Allow access requests** choice if the dataset is private, and returns you to the dataset list.

**After publication**

The dataset is now included in everything the consumer portal does: search, preview, downloads. Users are only ever shown published datasets; data administrators also see loaded ones, marked **Unpublished**.

Publication is not final. Clicking the edit icon on a published dataset takes you straight back to the same settings page, where you can correct metadata, switch between public and private, or change who has access. Press **Publish** again to save your changes. There is no separate "unpublish" action: to withdraw a dataset from circulation, either switch it to private or delete it.

The dataset's metadata page shows two dates: **Last update**, when anything about the dataset last changed, metadata included, and **Last data update**, when its published data last changed. It also shows the dataset's **Revision**: 1 when first published, and one more each time a version is published into it. Revision is unrelated to the **Version** field, which is free text you fill in yourself.

---

## Adding data to a published dataset

A published dataset's data is never loaded into directly, so its users never see it half-loaded. New data goes into a **version** of the dataset instead: a working copy that only data administrators can see, loaded and reviewed like any new dataset, and published into the dataset when it's ready. Until then, the dataset stays exactly as it was.

**Opening a version**

Click **Add files** on a published dataset. This opens a version, named after the dataset with "v2 increment" (or the next revision number) added, and takes you straight to its **Soil data** step. A dataset has at most one version at a time.

**Loading it**

The version goes through the usual steps, with a few differences:

- **General Info** shows the dataset's information, read-only. To change it, edit the dataset itself.
- **Soil data** lists the dataset's own files too, read-only, above the files you upload to the version. A file already in the dataset can't be removed from a version; remove a loaded raster file from the dataset itself (see [Loading again](1b-loading-raster-data.md#loading-again-new-files-and-correcting-a-loaded-file)).
- **Field mapping** for point and polygonal data is the dataset's, read-only: every file you add must have the columns that mapping uses, and a file missing one is flagged until you remove it. Band mappings for raster files start from those of the dataset's files with the same bands, and you can change them.

Loading the version is the same as loading any dataset. While the version is in progress, its row under the dataset shows its status: **Pending**, **Queued**, **Loading**, **Loaded**, and also **Resetting** or **Publishing** while one of those runs.

**Reviewing it**

A loaded version is visible to data administrators only. Check its data in the soil-data table, or on the map, where it appears alongside the dataset's published data, marked **Unpublished**.

To correct a version, use **Reset version data** in the mapping or preview step. It removes everything loaded into the version and takes you back to the mapping step, with its files waiting to be loaded again. For point and polygonal data this is the only way to fix a wrong file: remove it after the reset, then load the rest again.

**Publishing it**

Click **Publish** on the version's row. The settings page opens, filled in with the dataset's current settings. Change them if you need to, then press **Publish**. A dialog asks you to confirm: it lists the settings that will change on the dataset, and reminds you that the version's data will go live for the dataset's users.

Publishing runs in the background. While it runs, the version shows **Publishing**, and the dataset keeps serving its current data, with its actions disabled. When it finishes:

- the version's data is part of the dataset: records the dataset already had are kept once, not twice;
- the dataset takes the settings you confirmed, its **Revision** goes up by one, and its **Last data update** is set;
- the version is gone.

A version's data must be of the dataset's type: points into a point dataset, polygons into a polygon one, rasters into a raster one. A version holding another type can't be published: reset it, remove the files of the other type, and load it again.

Publishing can't be undone: there's no going back to the dataset's previous data. If publishing fails, nothing changes: the version stays **Loaded**, with an error you can open, and you can publish it again.

**Discarding it**

Click **Discard** on the version's row to drop it. The version disappears from the list at once, and its files and data are removed in the background. The dataset is untouched, and you can open a new version straight away.

---

## Access requests

When a private dataset allows access requests, users who can't open it can ask for access from the map's list of datasets. Data administrators answer them in the Admin console, under **User requests**, on the **Private datasets** tab.

**The list**

Each row is one dataset that one user asked for: a request for several datasets shows one row for each, and each is answered on its own. A row shows who asked, the dataset, when they asked and where it stands:

| Status | Meaning |
|---|---|
| **Pending** | Waiting for an answer |
| **Approved** | A data administrator gave access |
| **Declined** | A data administrator refused it |
| **Withdrawn** | The user took the request back before it was answered |

Pending requests come first, newest first; click a column heading to sort by it instead. Search by the user's name or email, and filter by status and by dataset.

**Answering a request**

Click **Review** to open a row. It shows what the user wrote in the form: their name and email, country, organisation (a link to its website when they gave one) and what they want to use the data for. The copy button next to the name copies these details as plain text, for example to send them on to the data owner.

Write an optional message to the user, up to 180 characters, then click **Accept access** or **Decline access**. Your message is saved with the decision, but no page shows it to the user yet.

- **Accept access** gives the user what they asked for (preview, download or both) on this dataset straight away. Their email then shows in the dataset's access list on its settings page.
- **Decline access** gives nothing. The user can ask again later.

A request can only be accepted while its dataset is still private and published. If the dataset was made public, unpublished or deleted since the user asked, the row says so and the request can only be declined. If another data administrator answered the same request first, your answer is refused with a message saying so, and the list shows their answer.

**After the answer**

An answer is final for that request. To take back access given through a request, or to give access to someone without one, remove or add their email in the dataset's access list: the **dataset settings page** link in the open row goes there. A deleted dataset has no access list left, so its rows have no link.
