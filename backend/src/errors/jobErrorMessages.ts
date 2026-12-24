export interface JobErrorMessage {
  message: string;
  actions: string[];
}

// To reference a param in a message or action, use {paramName}.
// The value is drawn from the `params` object passed to JobError:
//
//   throw new JobError('BL_DUPLICATE_COLUMN', { file_id: 'ex.csv', column: 'ph' });
//
//   BL_DUPLICATE_COLUMN: {
//     message: "Column '{column}' is mapped to more than one soil property.",
//     actions: ["Open the mapping for file '{file_id}' and remove the duplicate."],
//   },

// The per-data-type ingestion guides. Actions embed these as bare URLs or as [label](url) links,
// which the frontend renders as links. The guide states the conditions a load enforces; these
// messages state the remedies - so a remedy lives here and nowhere else, and the guide links back
// rather than restating it.
const DOCS_BASE_URL = 'https://github.com/varda-ag/soilhive-core/blob/main/docs/loading-data';
const VECTOR_DOCS_URL = `${DOCS_BASE_URL}/1a-loading-vector-data.md`;
const RASTER_DOCS_URL = `${DOCS_BASE_URL}/1b-loading-raster-data.md`;
const RASTER_FILTER_DOCS_URL = 'https://github.com/varda-ag/soilhive-core/blob/main/docs/map-based-filters.md';

const CORRELATION_TOO_LARGE_MESSAGE =
  'This correlation would send {points} points in {rows} rows. This server sends at most {max_points} points and {max_rows} rows.';

export const JOB_ERROR_MESSAGES: Record<string, JobErrorMessage> = {
  FTD_FILE_NOT_FOUND: {
    message: 'Your file was removed from storage before processing could start.',
    actions: ['Re-upload the file and start the staging job again.'],
  },
  FTD_GDAL_PARSE_ERROR: {
    message: "The file format isn't recognised or the file is corrupted.",
    actions: [
      'Verify the file is a valid CSV, GeoJSON, GeoPackage, or Shapefile (with all .dbf / .shx / .prj components), then re-upload.',
    ],
  },
  FTD_NO_DATA_COLUMNS: {
    message: 'Your file contains only geometry - no soil measurement columns were found.',
    actions: ['Open the file and confirm it has at least one numeric data column besides the coordinate or geometry field.'],
  },
  FTD_MISSING_LAYER_NAME: {
    message: "File metadata is incomplete and can't be processed.",
    actions: ['Delete the file and re-upload it to regenerate its metadata. If this happens again, contact support.'],
  },
  FTD_MISSING_COLUMN_MAPPING: {
    message: "The column mapping for '{file_name}' has not been configured yet.",
    actions: ["Go to the dataset's mapping step, configure the columns of '{file_name}', save, then retry file staging."],
  },
  FTD_RASTER_NOT_SUPPORTED: {
    message: "This file is a raster and can't be loaded through file staging yet.",
    actions: ['Raster ingestion is not yet available through this pipeline.'],
  },
  FTD_INVALID_DEPTH_RANGE: {
    message: 'Column mapped to depth did not contain a valid range.',
    actions: [
      'Review your mapping to ensure you have mapped the depth related columns to depth if range, or min depth and max depth if separate values.',
      `Check your file is compliant with the [guidelines](${VECTOR_DOCS_URL}#what-your-file-should-contain).`,
    ],
  },
  FTD_FILE_ALREADY_LOADED: {
    message: "'{file_name}' is already loaded, so it can't be staged again.",
    actions: ['Only files that are not loaded yet go through staging. To add more data, upload a new file.'],
  },
  FTD_DATASET_LOADING: {
    message: "'{file_name}' can't be staged while its dataset is loading.",
    actions: ['Wait for the data load to finish, then retry file staging.'],
  },
  FTD_REFERENCE_SAMPLING_FAILED: {
    message: "The reference values that the unit conversions of '{file_name}' need couldn't be read from the public maps.",
    actions: ['Retry file staging. If it keeps failing, contact support.'],
  },
  FTD_STALE_STAGING_TABLE: {
    message: 'A previous import attempt left behind incomplete staging data.',
    actions: ['Wait a few minutes for automatic cleanup, then try again. If it persists, contact support.'],
  },
  FTD_LONG_TABLE_NOT_FOUND: {
    message: "The rows of '{file_name}' have not been read yet, or were removed.",
    actions: ["Open the mapping step of '{file_name}' and wait for its rows to be read again, then retry file staging."],
  },
  FTD_LONG_STAGING_RUNNING: {
    message: "The rows of '{file_name}' are still being read.",
    actions: ['Wait for it to finish, then retry file staging.'],
  },
  FTD_LONG_COLUMN_NOT_FOUND: {
    message: "Column '{column}' of the mapping was not found in '{file_name}'.",
    actions: ["Open the mapping step of '{file_name}', check the role of each column, save, then retry file staging."],
  },
  FTD_LONG_NO_VALUE_COLUMN: {
    message: "The mapping of '{file_name}' does not say which column holds the measured values.",
    actions: ["Open the mapping step of '{file_name}', set the value column, save, then retry file staging."],
  },
  FTD_LONG_NO_MEASUREMENT_TYPES: {
    message: "No measurement type of '{file_name}' is mapped to a soil property.",
    actions: ["Open the mapping step of '{file_name}', map at least one measurement type, save, then retry file staging."],
  },
  FTD_LONG_TOO_MANY_MEASUREMENT_TYPES: {
    message: "'{file_name}' has more than {max} measurement types.",
    actions: [
      'Check that the property, unit and procedure columns are the right ones: a column with a different value on every row makes one measurement type per row.',
      'If they are right, split the file into smaller files and upload each one.',
    ],
  },
  LS_GDAL_PARSE_ERROR: {
    message: "The file format isn't recognised or the file is corrupted.",
    actions: [
      'Verify the file is a valid CSV, GeoJSON, GeoPackage, or Shapefile (with all .dbf / .shx / .prj components), then re-upload.',
    ],
  },
  LS_FILE_ALREADY_LOADED: {
    message: "'{file_name}' is already loaded, so its rows can't be read again.",
    actions: ['Only files that are not loaded yet are read. To add more data, upload a new file.'],
  },
  LS_COLUMN_NOT_FOUND: {
    message: "Column '{column}' was given as the geometry of '{file_name}', but the file has no such column.",
    actions: ["Open the mapping step of '{file_name}', set the geometry or the latitude and longitude columns again, then retry."],
  },
  LS_GEOMETRY_NOT_FOUND: {
    message: "No geometry was found in '{file_name}', so its rows can't be read.",
    actions: ["Open the mapping step of '{file_name}', set the geometry column or the latitude and longitude columns, then retry."],
  },
  LS_FILE_STAGING: {
    message: "The rows of '{file_name}' can't be read again while the file is being staged.",
    actions: ['Wait for file staging to finish, then try again.'],
  },
  BL_DATASET_PUBLISHED: {
    message: "Dataset '{dataset_name}' is published, so data can't be loaded into it.",
    actions: ['Open a new version of the dataset and add the data to it.'],
  },
  BL_RAW_TABLE_NOT_FOUND: {
    message: "One or more files haven't been staged yet and can't be loaded.",
    actions: [
      'Go to Files, check the status of each file in this dataset. Re-run file staging for any files showing an error, then retry data loading.',
    ],
  },
  BL_REFERENCE_SOURCE_UNAVAILABLE: {
    message:
      "Some unit conversions of '{file_name}' use reference values taken from {source}, which is no longer a published public dataset.",
    actions: [
      "Go back to the mapping step and continue: '{file_name}' is staged again, with reference values from the maps available now. Then retry data loading.",
    ],
  },
  BL_MISSING_COLUMN_MAPPING: {
    message: "The column mapping for '{file_name}' has not been configured yet.",
    actions: ["Go to the dataset's mapping step, configure the columns of '{file_name}', save, then retry data loading."],
  },
  BL_RECORD_WRITE_FAILED: {
    message: 'An error occurred while writing soil records to the database.',
    actions: [
      'Try starting data loading again.',
      `If it keeps failing, double check your data against the guidelines in the documentation at: ${VECTOR_DOCS_URL}#what-your-file-should-contain`,
    ],
  },
  RL_DATASET_PUBLISHED: {
    message: "Dataset '{dataset_name}' is published, so files can't be loaded into it.",
    actions: ['Open a new version of the dataset and add the files to it.'],
  },
  RL_MAPPING_NOT_CONFIGURED: {
    message: "The band mapping for '{file_name}' has not been configured yet.",
    actions: [
      "Go to the dataset's mapping step, declare what each band of '{file_name}' measures, save, then retry data loading.",
      `What a band mapping declares, and how to fill it in: ${RASTER_DOCS_URL}#field-mapping--match-your-data`,
    ],
  },
  RL_INVALID_BAND: {
    message: "The band mapping for '{file_name}' refers to band {band}, which the file does not have (it has {band_count}).",
    actions: [
      "Open the mapping for '{file_name}' and map only bands 1 to {band_count}.",
      'If you expected more bands, re-upload the file and check it converted correctly.',
      `Which bands are loaded, and how they are numbered: ${RASTER_DOCS_URL}#field-mapping--match-your-data`,
    ],
  },
  RL_INVALID_REFERENCE_PERIOD: {
    message: "Band {band} of '{file_name}' declares a {field} of '{value}', which is not a valid date.",
    actions: [
      "Open the mapping for '{file_name}' and give band {band} a valid date in any of supported formats (YYYY, YYYY-MM, YYYY-MM-DD).",
    ],
  },
  RL_INVALID_DEPTH: {
    message: "Band {band} of '{file_name}' declares a {field} of {value}, which is not a whole number of centimetres from 0 to {limit}.",
    actions: [
      "Open the mapping for '{file_name}' and give band {band} a whole number of centimetres, from 0 to {limit}, as its {field}.",
      'Depths are stored as whole centimetres below the surface, so a fraction cannot be kept as written.',
    ],
  },
  RL_INVALID_DEPTH_RANGE: {
    message: "Band {band} of '{file_name}' declares a min depth of {min_depth}, which is not less than its max depth of {max_depth}.",
    actions: ["Open the mapping for '{file_name}' and give band {band} a min depth below its max depth."],
  },
  RL_ASSET_URL_UNSUPPORTED: {
    message: "An additional resource for band {band} of '{file_name}' is declared by URL, which cannot be loaded yet.",
    actions: [
      "Upload the resource as a file, then reference it in the band mapping by that file's id as file_id instead of a url.",
      'Downloading a resource straight from a URL is not implemented yet.',
    ],
  },
  RL_MISSING_ASSET_REFERENCE: {
    message: "An additional resource for band {band} of '{file_name}' names neither a file_id nor a url.",
    actions: ["Open the mapping for '{file_name}' and give every additional resource a file id as file_id, or remove the empty entry."],
  },
  RL_ASSET_FILE_NOT_FOUND: {
    message: "An additional resource for band {band} of '{file_name}' points at file '{file_id}', which does not exist.",
    actions: [
      "Check that '{file_id}' is the id of an uploaded file, and correct it in the band mapping.",
      'The referenced file may have been deleted since the mapping was written.',
    ],
  },
  RL_CONVERSION_FAILED: {
    message: "'{file_name}' could not be normalized for ingestion ({reasons}).",
    actions: [
      'Check if the raster opens in QGIS or with gdalinfo, then retry data loading.',
      'If it keeps failing, convert it to a Cloud Optimized GeoTIFF yourself, then re-upload it.',
      `What normalizing a raster involves: ${RASTER_DOCS_URL}#what-the-load-does-to-your-raster`,
    ],
  },
  RL_SOURCE_FILE_NOT_FOUND: {
    message:
      "The band mapping for '{file_name}' changed how its pixels are converted, but the file as originally uploaded can no longer be found.",
    actions: [
      "Re-upload '{file_name}', map its bands again, then retry data loading.",
      `What the load does to your raster: ${RASTER_DOCS_URL}#what-the-load-does-to-your-raster`,
    ],
  },
  RL_UNIT_NOT_CONVERTIBLE: {
    message:
      "Band {band} of '{file_name}' is in '{original_unit}' but '{soil_property}' is stored in '{standard_unit}', and the conversion '{formula}' cannot be applied: {explanation}.",
    actions: [
      'If the conversion needs a depth or an extraction ratio, give the band a depth, or map it to an extraction ratio (expressed as "1:n").',
      'If it needs values of another soil property, add more raster maps to the platform of that soil property for that depth.',
      'Convert the raster yourself so its values are already in {standard_unit}, then re-upload the file.',
      `What the load does to pixel values: ${RASTER_DOCS_URL}#what-the-load-does-to-your-raster`,
    ],
  },
  RFI_FILTER_NOT_FOUND: {
    message: "Map-based filter '{raster_filter_id}' no longer exists, so there was nothing to install.",
    actions: ['If you still need it, create the filter again.'],
  },
  RFI_FILE_NOT_FOUND: {
    message: "The file for map-based filter '{raster_filter_id}' was removed before it could be installed.",
    actions: ['Delete the filter, re-upload the file, then create the filter again.'],
  },
  RFI_NOT_GEOREFERENCED: {
    message: "'{file_name}' has no coordinate reference system or no georeference, so it cannot be placed on the map.",
    actions: [
      'Add the missing georeferencing to the raster (it should open in the right place in QGIS), then re-upload it.',
      'If only its coordinate reference system is missing, choose one when you upload it, then create the filter again.',
      `What a filter raster needs: ${RASTER_FILTER_DOCS_URL}#preparing-the-raster`,
    ],
  },
  RFI_INVALID_BAND: {
    message: "Band {band} was chosen, but '{file_name}' has {band_count} band(s).",
    actions: ['Delete the filter and create it again with a band from 1 to {band_count}.'],
  },
  RFI_CONTINUOUS_NOT_SUPPORTED: {
    message:
      "Band {band} of '{file_name}' holds {pixel_type} values, which are continuous. Only categorical rasters can be installed as filters.",
    actions: [
      'Classify the raster into whole-number classes yourself, then re-upload it.',
      `What a filter raster needs: ${RASTER_FILTER_DOCS_URL}#preparing-the-raster`,
    ],
  },
  RFI_UNSUPPORTED_PIXEL_TYPE: {
    message: "Band {band} of '{file_name}' holds {pixel_type} values, which the database cannot store as a raster.",
    actions: [
      'Convert the band to a 32-bit or narrower whole-number type (for example with gdal_translate -ot Int32), then re-upload it.',
      `What a filter raster needs: ${RASTER_FILTER_DOCS_URL}#preparing-the-raster`,
    ],
  },
  RFI_NODATA_REQUIRED: {
    message:
      "Band {band} of '{file_name}' declares no nodata value. It has to be reprojected to EPSG:4326, which adds pixels outside the original raster that would otherwise read as a real class.",
    actions: [
      'Set a nodata value on the band that is not one of its classes (for example with gdal_edit.py -a_nodata), then re-upload it.',
      `What the install does to your raster: ${RASTER_FILTER_DOCS_URL}#what-the-install-does-to-your-raster`,
    ],
  },
  RFI_WARP_FAILED: {
    message: "Band {band} of '{file_name}' could not be extracted or reprojected to EPSG:4326.",
    actions: ['Check if the raster opens in QGIS or with gdalinfo, then re-upload it.'],
  },
  RFI_DB_LOAD_FAILED: {
    message: "Map-based filter '{raster_filter_id}' could not be written to the database.",
    actions: ['Contact your system administrator: the database user may lack permissions, or the database may be out of space.'],
  },
  RFI_NO_VALID_PIXELS: {
    message: "Band {band} of '{file_name}' contains only nodata pixels.",
    actions: ['Check that you chose the right band, and that its nodata value is not one of its classes.'],
  },
  RFI_NAME_TAKEN: {
    message: "The database already has a table named like map-based filter '{raster_filter_id}' ('{table}').",
    actions: ['Delete the filter and create it again: it gets a new id.'],
  },
  BL_RECORD_VALIDATION_FAILED: {
    message: "A record was rejected because field '{field}' {issue}.",
    actions: [
      "Check your source file: the '{field}' field contains an invalid value.",
      'Correct the data and re-upload the file, then retry data loading.',
    ],
  },
  RUN_FILE_NOT_FOUND: {
    message: 'The file supplying the aggregation areas could not be found.',
    actions: ['Re-upload the file and start the job again.'],
  },
  RUN_FILE_NOT_SPATIAL: {
    message: 'The file was uploaded as non-spatial, so no aggregation areas can be read from it.',
    actions: ['Re-upload the file as a spatial file, then start the job again.'],
  },
  RUN_FILE_IS_RASTER: {
    message: 'Aggregation areas must come from a vector file, but this file is a raster.',
    actions: ['Supply a file of polygon boundaries (GeoJSON, GeoPackage, or Shapefile) instead.'],
  },
  RUN_MISSING_EPSG: {
    message: 'The file has no coordinate reference system, so its boundaries cannot be positioned on the map.',
    actions: ['Open the file in the admin portal and set its EPSG code, then start the job again.'],
  },
  RUN_UNKNOWN_LABEL_FIELD: {
    message: "The file has no field named '{label_field}'.",
    actions: ['Check the field name against the file’s columns and start the job again with a name that exists.'],
  },
  RUN_NO_UNITS: {
    message: 'The file contains no geometries to aggregate over.',
    actions: ['Check the file contains polygon boundaries, then start the job again.'],
  },
  RUN_TOO_MANY_UNITS: {
    message: 'This job would report on more than {max_units} aggregation areas, which is the most one job can report on.',
    actions: [
      'Use fewer areas: split the file or the drawn areas into batches of at most {max_units} and run one job per batch, or select fewer values of the map-based filter.',
      'Alternatively, ask your administrator to raise the limit.',
    ],
  },
  RUN_NON_POLYGON_GEOMETRY: {
    message: "{count} of the file's geometries are not polygons, so they cannot define an aggregation area.",
    actions: ['Remove the point and line geometries from the file, or supply a polygon-only file, then start the job again.'],
  },
  RUN_NO_GEOMETRIES: {
    message: 'The selected filter has no area of interest, so there is nothing to aggregate over.',
    actions: ['Draw or upload an area of interest, save the filter, then start the job again.'],
  },
  // Aggregation areas from a map-based filter (docs/adr/0086)
  RUN_RASTER_FILTER_UNAVAILABLE: {
    message: "Map-based filter '{raster_filter_id}' is no longer available, so no aggregation areas can be made from it.",
    actions: [
      'Choose another map-based filter and start the job again.',
      'Alternatively, ask your administrator to activate this one and give it labels.',
    ],
  },
  RUN_RASTER_UNITS_AOI_TOO_LARGE: {
    message:
      "The area of interest is too large or too spread out to make aggregation areas from map-based filter '{raster_filter_id}': the box around it covers more than {max_pixels} of its pixels, even at its coarsest level.",
    actions: [
      'Draw a smaller area of interest, or keep its areas closer together, and start the job again.',
      'Alternatively, ask your administrator to raise the limit.',
    ],
  },
  RUN_NO_RASTER_UNITS: {
    message: "Map-based filter '{raster_filter_id}' has no labelled values inside the area of interest.",
    actions: [
      'Check that the area of interest overlaps the map-based filter, and that your filter does not exclude every value found there, then start the job again.',
    ],
  },
  DR_DATASET_NOT_ENTITLED: {
    message: "You do not have preview access to dataset '{dataset_id}'.",
    actions: ['Remove that dataset from the request, or request preview access to it.'],
  },
  DR_UNKNOWN_STATISTICS_TYPE: {
    message: "'{statistics_type}' is not a kind of statistics this server can compute.",
    actions: ['Start the job again with one of: {supported}.'],
  },
  DR_INVALID_PARAMETERS: {
    message: 'The request parameters cannot be used: {reason}.',
    actions: ['Correct the parameters and submit the request again.'],
  },
  DR_UNKNOWN_SOIL_PROPERTY: {
    message: "Soil property '{soil_property}' no longer exists.",
    actions: ['Submit the request again with a soil property that exists.'],
  },
  DR_UNKNOWN_SOIL_INDEX_RUN: {
    message: "Soil index run '{run}' no longer has any scores to read.",
    actions: ['Run the soil index again, then submit the request with the new run id.'],
  },
  DR_SOIL_STATISTICS_TOO_LARGE: {
    message: 'These statistics would have {rows} rows, more than the {max_rows} this server returns.',
    actions: [
      'Group more years per window with a larger time_aggregation or none, or pool depths with depth_ranges none.',
      'Alternatively, use fewer areas or fewer datasets.',
    ],
  },
  DR_CORRELATION_TOO_LARGE: {
    message: CORRELATION_TOO_LARGE_MESSAGE,
    actions: ['Use fewer areas or fewer datasets.', 'Alternatively, pool the years with time_aggregation none.'],
  },
  // DR_CORRELATION_TOO_LARGE for a request that already pools the years with time_aggregation none
  DR_CORRELATION_TOO_LARGE_POOLED: {
    message: CORRELATION_TOO_LARGE_MESSAGE,
    actions: ['Use fewer areas or fewer datasets.'],
  },
  DR_CLASS_DISTRIBUTION_TOO_LARGE: {
    message: 'This class distribution would have {rows} rows ({entries} class values), more than the {max_entries} this server returns.',
    actions: [
      'Group more years per window with a larger time_aggregation, or pool depths with depth_ranges none.',
      'Alternatively, use fewer classes, fewer areas or fewer datasets.',
    ],
  },
  SI_UNKNOWN_INDEX_TYPE: {
    message: "'{soil_index_type}' is not a soil index this server can compute.",
    actions: ['Start the job again with one of: {supported}.'],
  },
  SI_MOCK_DATA_UNAVAILABLE: {
    message: 'The soil index data this server is configured with could not be loaded.',
    actions: ['Contact your administrator.'],
  },
  EX_XLSX_TOO_MANY_RECORDS: {
    message: 'Your selection contains {record_count} records, more than the {max_records} Excel limit.',
    actions: [
      'Export as CSV or GeoPackage instead: neither has this limit.',
      'Alternatively, narrow the area of interest, the date or depth range, or the selected datasets until the selection is under {max_records} records.',
    ],
  },
  EX_AREA_LIMIT_EXCEEDED: {
    message: 'Your area of interest covers {area_km2} km², more than the {max_area_km2} km² allowed per export.',
    actions: ['Draw a smaller area of interest.'],
  },
  EX_AREA_LIMIT_NO_AOI: {
    message: 'Exports are limited to {max_area_km2} km², and your selection has no area of interest.',
    actions: ['Draw an area of interest on the map and export again.'],
  },
  EX_RASTER_LAYER_LIMIT_EXCEEDED: {
    message: 'Your selection contains {layer_count} raster layers, more than the {max_layers} allowed per export.',
    actions: ['Narrow the area of interest, the date or depth range, the soil properties, or the selected datasets.'],
  },
  EX_OBSERVATION_LIMIT_EXCEEDED: {
    message: 'Your selection contains {record_count} records, more than the {max_records} allowed per export.',
    actions: ['Narrow the area of interest or the selected datasets.'],
  },
  EX_NO_DATA: {
    message: 'There is no data to export for your selection.',
    actions: ['Check that the selected datasets have data in your area of interest.'],
  },
  BD_TIMEOUT: {
    message: "Deleting '{dataset_name}' took too long and was stopped partway through.",
    actions: ['Try deleting again; if it keeps timing out, contact support'],
  },
  VERSION_NOT_A_VERSION: {
    message: "Dataset '{dataset_name}' is not a version of another dataset.",
    actions: ['Delete the dataset instead.'],
  },
  VERSION_TIMEOUT: {
    message: "Removing the data of '{dataset_name}' took too long and was stopped. Nothing was removed.",
    actions: ['Try again; if it keeps timing out, contact support'],
  },
  VERSION_NOT_PUBLISHABLE: {
    message: "Version '{version_name}' can't be published into '{dataset_name}': {reason}.",
    actions: ['Open the version, load its files, then publish it again.'],
  },
  VERSION_DATA_TYPES_MIXED: {
    message:
      "Version '{version_name}' can't be published into '{dataset_name}': together they would hold {data_types} data, and a dataset holds one data type.",
    actions: ["Reset the version, remove its files that aren't of the dataset's data type, then load it and publish it again."],
  },
  VERSION_PUBLISH_TIMEOUT: {
    message: "Publishing '{version_name}' into '{dataset_name}' took too long and was stopped. Nothing was published.",
    actions: ['Try publishing again; if it keeps timing out, contact support'],
  },
  // Not thrown as a JobError: see QUEUE_REAP_CODES. Any Interruption, not only a heartbeat timeout.
  QUEUE_HEARTBEAT_TIMEOUT: {
    message: 'The job was interrupted before it could finish.',
    actions: ['Please try again.'],
  },
  QUEUE_JOB_TIMED_OUT: {
    message: 'The job ran for longer than allowed and was stopped.',
    actions: ['Try again; if it keeps timing out, contact support'],
  },
  // FTD_GDAL_NOT_INSTALLED: reserved for future use - GdalCLI already emits a
  // 'GDAL_NOT_INSTALLED:' prefix on ENOENT so the code is detectable, but by
  // the time fileToDB runs GDAL has already been used (ogrinfo during metadata
  // extraction), making this condition practically unreachable there.
  // FTD_GDAL_NOT_INSTALLED: {
  //   message: 'File staging failed due to a server configuration problem.',
  //   action: 'Contact your system administrator - the GDAL geo-processing tools are missing from this server.',
  // },
};

const FALLBACK: JobErrorMessage = {
  message: 'An unexpected error occurred during processing.',
  actions: ['Try again. If the problem persists, contact support.'],
};

// The code recorded for a failure that is not a JobError (check-constraint violation, statement timeout, dropped connection)
export const UNEXPECTED_JOB_ERROR_CODE = 'UNEXPECTED_ERROR';

// pg-boss fails jobs that stopped checking in (heartbeatSeconds), that outlived its expiry (expireInSeconds),
// or that were still running when the process stopped, without running our code, so nothing lands in data.errors.
// These raw strings in the job's output are the only explanation: here we map them to a code in JOB_ERROR_MESSAGES.
const INTERRUPTED = 'QUEUE_HEARTBEAT_TIMEOUT';
const TIMED_OUT = 'QUEUE_JOB_TIMED_OUT';
const QUEUE_REAP_CODES: Record<string, string> = {
  'job heartbeat timeout': INTERRUPTED,
  'pg-boss shut down while active': INTERRUPTED,
  // pg-boss fails a job again after a shutdown: failWip's abort resolves the handler's race with nothing,
  // and this overwrites the shutdown message. Our handler always returns an array, so only a shutdown sends it.
  'perJobResults handler must resolve with an array of job results': INTERRUPTED,
  'job timed out': TIMED_OUT,
};
// The same expiry when the worker is alive: its own timer ends the job first, and the message goes on with the seconds
const IN_PROCESS_EXPIRY = 'handler execution exceeded ';

// The raw output messages of an Interruption: the only failures that are retried (docs/adr/0079)
export const INTERRUPTION_MESSAGES = Object.keys(QUEUE_REAP_CODES).filter(message => QUEUE_REAP_CODES[message] === INTERRUPTED);

// The raw message in a failed job's output: an Error's own, the monitor's nested one, or a plain string from fail()
export const outputMessage = (output: unknown): string | undefined => {
  const o = output as { message?: unknown; value?: unknown } | null | undefined;
  const value = o?.value as { message?: unknown } | string | null | undefined;
  const raw = o?.message ?? (typeof value === 'string' ? value : value?.message);
  return typeof raw === 'string' ? raw : undefined;
};

// SQL LIKE patterns for the raw output messages that queueReapCode knows
export const QUEUE_REAP_PATTERNS = [...Object.keys(QUEUE_REAP_CODES), `${IN_PROCESS_EXPIRY}%`];

// The error code for a pg-boss reap, or undefined when the message is not one
export const queueReapCode = (message: string): string | undefined =>
  message.startsWith(IN_PROCESS_EXPIRY) ? TIMED_OUT : QUEUE_REAP_CODES[message];

const interpolate = (template: string, params: Record<string, unknown>): string =>
  template.replace(/\{(\w+)\}/g, (_, key) => (params[key] !== undefined ? String(params[key]) : `{${key}}`));

export const translateJobError = (code: string, params: Record<string, unknown> = {}): JobErrorMessage => {
  const { message, actions } = JOB_ERROR_MESSAGES[code] ?? FALLBACK;
  return {
    message: interpolate(message, params),
    actions: actions.map(a => interpolate(a, params)),
  };
};

// Returns user-facing copy for a pg-boss reap, or the message unchanged when it is not one.
export const translateQueueMessage = (message: string): string => {
  const code = queueReapCode(message);
  if (!code) return message;
  const translated = translateJobError(code);
  return [translated.message, ...translated.actions].join(' ');
};
