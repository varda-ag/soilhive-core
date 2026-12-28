import { useCallback } from 'react';
import { useRequest } from '../api-client';
import { BACKEND_BASE_URL } from '../configuration/api';
import { useParams } from 'react-router';

export function useFileManagement() {
  const { request } = useRequest();
  const { id: datasetId } = useParams();

  // A file already gone counts as deleted: an earlier request can have deleted it with its answer lost
  const deleteFile = useCallback(
    async (id: string) => {
      await request({
        url: `${BACKEND_BASE_URL}/files/${id}`,
        method: 'DELETE',
        showErrorNotification: true,
        notFoundAsNull: true,
      });
    },
    [request],
  );

  const deleteFileAndMapping = useCallback(
    async (id: string) => {
      await request({
        url: `${BACKEND_BASE_URL}/datasets/${datasetId}/dataset-file-mapping?fileId=${id}`,
        method: 'DELETE',
        showErrorNotification: true,
        notFoundAsNull: true,
      });
      await deleteFile(id);
    },
    [request, datasetId, deleteFile],
  );

  return { deleteFile, deleteFileAndMapping };
}
