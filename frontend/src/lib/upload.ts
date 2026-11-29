import { api } from "./api";

/** Resumable chunked upload: survives flaky mobile networks (retries each chunk,
 *  resumes from the server's offset). */
export async function uploadFile(
  file: File,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<string> {
  const init = await api<{ upload_id: string; chunk_size: number }>("/api/uploads", { method: "POST" });
  const id = init.upload_id;
  const size = init.chunk_size;
  let offset = 0;
  let failures = 0;
  while (offset < file.size) {
    if (signal?.aborted) throw new DOMException("Upload cancelled", "AbortError");
    const end = Math.min(offset + size, file.size);
    const final = end >= file.size;
    try {
      const r = await api<{ offset: number; complete: boolean }>(
        `/api/uploads/${id}?offset=${offset}&final=${final}`,
        { method: "PUT", body: file.slice(offset, end), signal, headers: { "Content-Type": "application/octet-stream" } },
      );
      offset = r.offset;
      failures = 0;
      onProgress(Math.min(offset / file.size, 1));
      if (r.complete) break;
    } catch (e) {
      if ((e as Error).name === "AbortError") throw e;
      failures += 1;
      if (failures > 6) throw e;
      await new Promise((r) => setTimeout(r, 1000 * failures));
      try {
        const st = await api<{ offset: number; complete: boolean }>(`/api/uploads/${id}`);
        offset = st.offset;
        if (st.complete) break;
      } catch {
        /* keep retrying from the same offset */
      }
    }
  }
  return id;
}
