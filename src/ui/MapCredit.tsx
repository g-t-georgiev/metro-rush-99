/** The web page a credit names in brackets, "(openstreetmap.org/copyright)", and the words before it. */
export function splitCredit(text: string): { words: string; page: string | null } {
  const [, words, page] = /^(.*?)\s*\(([a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[\w./-]*)?)\)$/i.exec(text) ?? [];
  return page ? { words, page } : { words: text, page: null };
}

/**
 * Where a city's map comes from, as its level says it. The license of
 * OpenStreetMap's data asks for this credit: it is on the loading screen, the
 * Map page and in the Settings, and off the driving screen (Georgi, Dec 2026).
 */
export function MapCredit({ text, className = '' }: { text: string | undefined; className?: string }) {
  if (!text) return null;
  const { words, page } = splitCredit(text);
  return (
    <p className={className} data-testid="map-attribution">
      {words}
      {page && (
        <>
          {' '}
          <a href={`https://${page}`} target="_blank" rel="noopener noreferrer" className="pointer-events-auto underline underline-offset-2 hover:text-white">
            {page}
          </a>
        </>
      )}
    </p>
  );
}
