import { portableArchiveMaxBytes } from "../shared/portable-archive";
import { decodePortableZip } from "./context-layer/portable-zip";
import { DomainError } from "./core";
export async function readPortableArchive(request: Request) {
  if (
    request.headers.get("content-type")?.split(";")[0].trim() !==
    "application/zip"
  )
    throw new DomainError(
      415,
      "请选择完整备份 ZIP 文件。",
      "portable_archive_type",
    );
  const length = request.headers.get("content-length");
  if (
    length !== null &&
    (!/^[0-9]+$/.test(length) || Number(length) > portableArchiveMaxBytes)
  ) {
    await request.body?.cancel();
    throw new DomainError(
      413,
      "完整备份超过本次恢复容量。",
      "portable_archive_limit",
    );
  }
  const reader = request.body?.getReader();
  if (!reader)
    throw new DomainError(
      400,
      "请选择完整备份文件。",
      "portable_archive_invalid",
    );
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > portableArchiveMaxBytes) {
        await reader.cancel();
        throw new DomainError(
          413,
          "完整备份超过本次恢复容量。",
          "portable_archive_limit",
        );
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (length !== null && Number(length) !== bytes)
    throw new DomainError(
      400,
      "文件接收不完整，请重新上传。",
      "portable_archive_invalid",
    );
  return decodePortableZip(Buffer.concat(chunks, bytes));
}
