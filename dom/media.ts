/**
 * Where the files a comment carries are kept: a picture, a voice note, a document. A message
 * names each by `blob`, and whoever shows the message asks for it back as a URL. An app with a
 * store of its own (a server, a desktop app's disk) keeps them there; a page with none keeps
 * them for as long as it is open.
 */

/** A keeper of a message's files. */
export interface ThreadMedia {
  /** Keep `file`, answering the name a message part carries for it. Absent where files are
   *  shown but none are taken, and a message is written in words. */
  keep?(file: Blob): Promise<string>;
  /** A kept file as a URL this page can load, or `null` where it holds none by that name. */
  url(blob: string): string | null;
  /** A file kept for a message that was never posted. */
  forget?(blob: string): void;
}

/**
 * Files kept in this page's memory, named by their SHA-256: the same file kept twice is one,
 * and every drawing on the page that shares this keeper reads what another kept. Gone when the
 * page is.
 */
export function memoryMedia(): Required<ThreadMedia> {
  const urls = new Map<string, string>();
  return {
    async keep(file) {
      const name = await sha256(file);
      if (!urls.has(name)) urls.set(name, URL.createObjectURL(file));
      return name;
    },
    url: (blob) => urls.get(blob) ?? null,
    forget(blob) {
      const url = urls.get(blob);
      if (url === undefined) return;
      URL.revokeObjectURL(url);
      urls.delete(blob);
    },
  };
}

async function sha256(file: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
