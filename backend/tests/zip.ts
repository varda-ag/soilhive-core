import archiver from 'archiver';
import { buffer } from 'stream/consumers';

/** A ZIP holding the given entries, by path. */
export const buildZip = async (entries: Record<string, Buffer | string>): Promise<Buffer> => {
  const archive = archiver('zip');
  for (const [name, content] of Object.entries(entries)) {
    archive.append(content, { name });
  }
  const [bytes] = await Promise.all([buffer(archive), archive.finalize()]);
  return bytes;
};
