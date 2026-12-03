import fs from 'node:fs/promises';

export async function inspectStorage(directory, store, { maxStorageBytes, minFreeBytes }) {
  const stats = await fs.statfs(directory);
  const totalBytes = Number(stats.blocks) * Number(stats.bsize);
  const availableBytes = Number(stats.bavail) * Number(stats.bsize);
  const reservedBytes = store?.getReservedBytes() || 0;
  return {
    directory,
    filesystemTotalBytes: totalBytes,
    availableBytes,
    reservedBytes,
    maxStorageBytes,
    minFreeBytes,
    canAcceptDownload: availableBytes > minFreeBytes && reservedBytes < maxStorageBytes,
  };
}

export async function assertStorageAvailable(directory, store, limits, expectedBytes = 0, excludeGid = null) {
  const storage = await inspectStorage(directory, store, limits);
  if (storage.availableBytes - expectedBytes < limits.minFreeBytes) {
    const error = new Error('Espace libre insuffisant : la marge minimale configurée doit être conservée');
    error.code = 'INSUFFICIENT_STORAGE';
    throw error;
  }
  const excludedBytes = excludeGid ? Number(store?.getTask(excludeGid)?.total_bytes || 0) : 0;
  if (storage.reservedBytes - excludedBytes + expectedBytes > limits.maxStorageBytes) {
    const error = new Error('La limite de stockage Yatte configurée serait dépassée');
    error.code = 'STORAGE_LIMIT';
    throw error;
  }
}
