import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { TextInput } from 'components/UI';
import { useRasterMappingStep } from 'hooks/useRasterMappingStep';
import { MappingsStep } from './MappingsStep';
import { MappingsTable } from './MappingsTable';
import { MappingRow } from './MappingRow';
import { RasterMappingRowDetails } from './RasterMappingRowDetails';
import { RASTER_INGESTION_DOCS_URL } from 'configuration/ingestion';
import { DataLoadingStartedPanel } from 'pages/AdminPortal/DatasetsPreviewStep/DataLoadingStartedPanel';
import { ADMIN_PATHS } from 'configuration/admin';
import styles from './MappingRow.module.scss';

const DOCS_URL = `${RASTER_INGESTION_DOCS_URL}#field-mapping--match-your-data`;

interface Props {
  id?: string;
}

export function RasterMappingsStep({ id }: Props) {
  const { t } = useTranslation('admin');
  const navigate = useNavigate();

  const {
    datasetName,
    isImporting,
    showLoadingPanel,
    isSaveEnabled,
    isContinueEnabled,
    columnMappings,
    conceptOptionsByColumn,
    unitOptionsByConcept,
    detailOptions,
    mappedCount,
    unmappedCount,
    depthErrors,
    depthValidationMessage,
    referencePeriodErrors,
    referencePeriodValidationMessage,
    expandedRows,
    toggleRow,
    handleConceptChange,
    handleUnitChange,
    handleMinDepthChange,
    handleMaxDepthChange,
    handleDetailChange,
    handleReferencePeriodStartChange,
    handleReferencePeriodStopChange,
    handleLayerDescriptionChange,
    handleAdditionalResourcesChange,
    handlePrevious,
    handleSaveAndContinueLater,
    handleContinue,
  } = useRasterMappingStep(id);

  // Raster loading is a background job with no meaningful in-progress UI of its own, so both
  // an explicit "continue" trigger (showLoadingPanel) and the backend still reporting an
  // in-flight import on mount/reload (isImporting) route to the same "started" panel.
  if (showLoadingPanel || isImporting) {
    return <DataLoadingStartedPanel onContinue={() => navigate(ADMIN_PATHS.DATASETS)} />;
  }

  const columnMappingByRowId = Object.fromEntries(columnMappings.map(m => [m.rowId, m]));

  return (
    <MappingsStep
      datasetName={datasetName}
      title={t('datasets.mappings.title_raster')}
      subtitle={t('datasets.mappings.subtitle_raster')}
      docsLink={DOCS_URL}
      isRaster={true}
      mappedCount={mappedCount}
      unmappedCount={unmappedCount}
      messages={[depthValidationMessage, referencePeriodValidationMessage]}
      isSaveEnabled={isSaveEnabled}
      isContinueEnabled={isContinueEnabled}
      onPrevious={handlePrevious}
      onSaveAndContinueLater={handleSaveAndContinueLater}
      onContinue={handleContinue}
    >
      <MappingsTable
        dataTestId="sh-raster-mappings-table"
        hasExtraColumn
        headerCells={[
          t('datasets.mappings.table.detected_layers'),
          t('datasets.mappings.table.map_to'),
          t('datasets.mappings.table.original_unit'),
          t('datasets.mappings.table.min_max_depth'),
        ]}
        columnMappings={columnMappings}
        renderRow={rowId => {
          const mapping = columnMappingByRowId[rowId];
          const unitOptions = mapping.conceptId ? (unitOptionsByConcept[mapping.conceptId] ?? []) : [];
          const isDetailsEnabled = mapping.conceptId !== null;
          return (
            <MappingRow
              key={rowId}
              rowId={rowId}
              columnName={mapping.columnName}
              isMapped={mapping.conceptId !== null}
              conceptOptions={conceptOptionsByColumn[rowId] ?? []}
              unitOptions={unitOptions}
              conceptValue={mapping.conceptId}
              unitValue={mapping.unitId}
              isExpanded={expandedRows.has(rowId)}
              isUnitEnabled={mapping.conceptId !== null && unitOptions.length > 0}
              isDetailsEnabled={isDetailsEnabled}
              isGeometryDetectedField={mapping.isGeometryDetectedField}
              isReadOnly={mapping.isReadOnly}
              onToggle={toggleRow}
              onConceptChange={handleConceptChange}
              onUnitChange={handleUnitChange}
              extraCell={
                <div className={styles.DepthCell}>
                  <TextInput
                    className={styles.DepthInput}
                    size="small"
                    type="number"
                    placeholder={t('datasets.mappings.row.depth_from_placeholder')}
                    value={mapping.minDepth ?? ''}
                    isError={depthErrors[rowId]?.min ?? false}
                    isReadOnly={mapping.isReadOnly}
                    onChange={value => handleMinDepthChange(rowId, value)}
                  />
                  <TextInput
                    className={styles.DepthInput}
                    size="small"
                    type="number"
                    placeholder={t('datasets.mappings.row.depth_to_placeholder')}
                    value={mapping.maxDepth ?? ''}
                    isError={depthErrors[rowId]?.max ?? false}
                    isReadOnly={mapping.isReadOnly}
                    onChange={value => handleMaxDepthChange(rowId, value)}
                  />
                </div>
              }
              detailsContent={
                <RasterMappingRowDetails
                  rowId={rowId}
                  details={mapping.details}
                  detailOptions={detailOptions}
                  referencePeriodStart={mapping.referencePeriodStart}
                  referencePeriodStop={mapping.referencePeriodStop}
                  referencePeriodErrors={referencePeriodErrors[rowId] ?? { start: false, stop: false }}
                  layerDescription={mapping.layerDescription}
                  additionalResources={mapping.additionalResources}
                  onDetailChange={handleDetailChange}
                  onReferencePeriodStartChange={handleReferencePeriodStartChange}
                  onReferencePeriodStopChange={handleReferencePeriodStopChange}
                  onLayerDescriptionChange={handleLayerDescriptionChange}
                  onAdditionalResourcesChange={handleAdditionalResourcesChange}
                  isReadOnly={mapping.isReadOnly}
                />
              }
            />
          );
        }}
      />
    </MappingsStep>
  );
}
