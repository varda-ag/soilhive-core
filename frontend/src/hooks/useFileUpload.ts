import { useRef, useState, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { BACKEND_BASE_URL } from '../configuration/api';
import { getToken } from '../auth/tokenStore';
import { ALLOWED_EXTENSIONS } from './useDatasetsSoilData';
import { useStorageConfig } from './useStorageConfig';
import { formatUploadSize } from 'utilities/formatUploadSize';
import { hasCustomCrs } from 'utilities/crs';
import { georeferenceOf } from 'utilities/georeference';
import { inBatches } from 'utilities/inBatches';
import type { SoilDataFile } from '../types/soilDataFile';
import type { FilesUploadResponse } from 'types/backend';

// A cloud-only file (e.g. OneDrive with its app closed) can't be read, and XHR
// would report that as a network error. Reading one byte fails fast instead.
async function isReadable(file: File): Promise<boolean> {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

export function useFileUpload(
  onFileUploaded: (file: SoilDataFile) => void | Promise<void>,
  allowedExtensions: string[] = ALLOWED_EXTENSIONS,
) {
  const { t } = useTranslation('admin');
  const { storageConfig } = useStorageConfig();
  const maxUploadSizeMB = storageConfig?.maxUploadSizeMB;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploadingFiles, setUploadingFiles] = useState<File[]>([]);
  const [uploadProgress, setUploadProgress] = useState<Record<string, number[]>>({});
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  // One message per ZIP with files that were left out
  const [uploadWarnings, setUploadWarnings] = useState<string[]>([]);

  const uploadFile = useCallback(
    (file: File): Promise<FilesUploadResponse> => {
      return new Promise((resolve, reject) => {
        const formData = new FormData();
        formData.append('file', file);
        const xhr = new XMLHttpRequest();

        xhr.upload.addEventListener('progress', event => {
          if (event.lengthComputable) {
            const percent = Math.round((event.loaded / event.total) * 100);
            setUploadProgress(prev => ({ ...prev, [file.name]: [percent] }));
          }
        });

        xhr.onreadystatechange = () => {
          if (xhr.readyState === XMLHttpRequest.DONE) {
            if (xhr.status >= 200 && xhr.status < 300) {
              resolve(JSON.parse(xhr.responseText));
            } else if (xhr.status === 0) {
              // Network failure
              reject(new Error(t('datasets.soil_data.network_error')));
            } else {
              // Real server error
              let message;
              try {
                const body = JSON.parse(xhr.responseText);
                message = body.message || body.error || body.detail || t('datasets.soil_data.upload_error');
              } catch {
                message = t('datasets.soil_data.upload_error');
              }
              reject(new Error(`${message}`));
            }
          }
        };

        xhr.open('POST', `${BACKEND_BASE_URL}/files`);
        xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`);
        // Request started: FileUploadBox stops showing the file as being read
        setUploadProgress(prev => ({ ...prev, [file.name]: [0] }));
        xhr.send(formData);
      });
    },
    [t],
  );

  const handleFiles = useCallback(
    async (files: FileList | File[] | null) => {
      if (!files || files.length === 0) return;
      setUploadErrors([]);
      setUploadWarnings([]);

      const fileArray = Array.from(files);
      const validFiles: File[] = [];
      const extensionErrors: string[] = [];

      fileArray.forEach(file => {
        const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
        if (!allowedExtensions.includes(extension)) {
          extensionErrors.push(`${file.name}: ${t('datasets.soil_data.invalid_file_type')}`);
          return;
        }
        if (maxUploadSizeMB !== undefined && file.size > maxUploadSizeMB * 1024 * 1024) {
          extensionErrors.push(`${file.name}: ${t('datasets.soil_data.file_too_large', { size: formatUploadSize(maxUploadSizeMB) })}`);
          return;
        }
        validFiles.push(file);
      });

      if (extensionErrors.length > 0) setUploadErrors(extensionErrors);
      if (validFiles.length === 0) return;

      setUploadingFiles(validFiles);
      // Drop progress left from an earlier upload of the same name, so these show as being read
      setUploadProgress(prev => Object.fromEntries(Object.entries(prev).filter(([name]) => !validFiles.some(file => file.name === name))));

      await Promise.allSettled(
        validFiles.map(async file => {
          try {
            if (!(await isReadable(file))) throw new Error(t('datasets.soil_data.file_not_readable'));
            const { files: uploaded, skipped } = await uploadFile(file);
            if (skipped.length > 0) {
              const names = skipped.join(', ');
              const warning = t('datasets.soil_data.files_left_out', { zip: file.name, count: skipped.length, names });
              setUploadWarnings(prev => [...prev, warning]);
            }
            // A ZIP of several sources comes back as one File per source, named after its path in the ZIP
            await inBatches(uploaded, ({ id, name, metadata }) =>
              onFileUploaded({
                id,
                file,
                name: file.name.toLowerCase().endsWith('.zip') ? name : file.name,
                sizeBytes: metadata?.size_bytes,
                // Null on upload: it means "the user chose this"
                crs: null,
                inferredCrs: metadata?.epsg ? `EPSG:${metadata.epsg}` : undefined,
                hasCustomCrs: hasCustomCrs(metadata),
                fieldNames: metadata && !metadata.is_raster ? metadata.field_names : undefined,
                isRaster: metadata?.is_raster === true,
                rasterBands: metadata?.is_raster ? metadata.raster_bands : undefined,
                ...georeferenceOf(metadata),
                progress: 100,
              }),
            );
          } catch (err) {
            const message = err instanceof Error && err.message ? err.message : t('datasets.soil_data.upload_error');
            setUploadErrors(prev => [...prev, `${file.name}: ${message}`]);
          }
        }),
      );

      setUploadingFiles([]);
      if (fileInputRef.current) fileInputRef.current.value = '';
    },
    [uploadFile, onFileUploaded, t, maxUploadSizeMB, allowedExtensions],
  );

  return { fileInputRef, uploadingFiles, uploadProgress, uploadErrors, uploadWarnings, handleFiles };
}
