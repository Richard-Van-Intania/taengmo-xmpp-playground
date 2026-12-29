import { type RefObject, useEffect, useMemo, useRef, useState } from "react";

export type SearchEntry = { key: string; sender: string; text: string; time: number; file?: string };
type Props = {
  scope: string;
  entries: SearchEntry[];
  container: RefObject<HTMLDivElement | null>;
  loading: boolean;
  more: boolean;
  load: () => Promise<string | null | undefined> | undefined;
};
const button = "rounded-md border px-3 py-1 text-sm disabled:opacity-50 cursor-pointer";
function filename(url: string) {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
  } catch {
    return "";
  }
}
function excerpt(text: string, query: string) {
  const start = text.toLowerCase().indexOf(query);
  if (start < 0) return text.slice(0, 105);
  const left = Math.max(0, start - 40);
  const right = start + query.length;
  return (
    <>
      {left > 0 ? "…" : ""}
      {text.slice(left, start)}
      <mark className="bg-yellow-200 text-black">{text.slice(start, right)}</mark>
      {text.slice(right, right + 65)}
      {right + 65 < text.length ? "…" : ""}
    </>
  );
}
export default function MessageSearch({ scope, entries, container, loading, more, load }: Props) {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState("");
  const [selected, setSelected] = useState("");
  const [scanning, setScanning] = useState(false);
  const [notice, setNotice] = useState("");
  const [limit, setLimit] = useState(20);
  const version = useRef(0);
  const query = term.trim().toLowerCase();
  const results = useMemo(() => {
    if (!query) return [];
    return entries
      .flatMap((entry) => {
        const text = entry.file ? [filename(entry.file), entry.text === entry.file ? "" : entry.text].join(" ").trim() : entry.text;
        return text.toLowerCase().includes(query) || entry.sender.toLowerCase().includes(query) ? [{ ...entry, text }] : [];
      })
      .reverse();
  }, [entries, query]);
  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  function stop() {
    version.current++;
    setScanning(false);
    setNotice("");
  }
  function clear() {
    stop();
    setTerm("");
    setSelected("");
    setLimit(20);
  }
  async function searchOlder() {
    const run = ++version.current;
    setScanning(true);
    setNotice("");
    const seen = new Set<string>();
    try {
      for (let n = 0; n < 10; n++) {
        const cursor = await load();
        if (run !== version.current || cursor === null) return;
        if (!cursor || seen.has(cursor)) {
          setNotice("History stopped loading. Try again.");
          return;
        }
        seen.add(cursor);
      }
    } catch {
      if (run === version.current) setNotice("Could not load older messages. Try again.");
    } finally {
      if (run === version.current) setScanning(false);
    }
  }
  function jump(key: string) {
    const view = container.current;
    if (!view) return;
    const row = Array.from(view.querySelectorAll<HTMLElement>("[data-message-key],[data-line]")).find((el) => (el.dataset.messageKey ?? el.dataset.line) === key);
    if (!row) return;
    stop();
    setSelected(key);
    row.scrollIntoView({ block: "center", behavior: "instant" });
    row.animate?.([{ outline: "3px solid #f59e0b" }, { outline: "3px solid transparent" }], { duration: 2200 });
  }
  return (
    <div className="space-y-2 text-sm">
      <button
        type="button"
        className={button}
        aria-expanded={open}
        onClick={() => {
          clear();
          setOpen(!open);
        }}
      >
        {open ? "Close search" : "Search messages"}
      </button>
      {open && (
        <div className="space-y-2 rounded-xl border p-3">
          <label className="block">
            Search in {scope}
            <input
              type="search"
              className="mt-1 w-full rounded-md border px-3 py-2"
              placeholder="Message, sender or filename"
              value={term}
              onChange={(e) => {
                clear();
                setTerm(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Escape") {
                  clear();
                  setOpen(false);
                }
                if (e.key === "Enter" && results.length) {
                  e.preventDefault();
                  const index = results.findIndex((item) => item.key === selected);
                  const next = index < 0 ? 0 : (index + (e.shiftKey ? -1 : 1) + results.length) % results.length;
                  setLimit((old) => Math.max(old, next + 1));
                  jump(results[next].key);
                }
              }}
            />
          </label>
          {query && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span role="status">
                  {results.length} {results.length === 1 ? "match" : "matches"} in loaded messages{scanning ? " · Searching…" : ""}
                </span>
                {scanning ? (
                  <button type="button" className={button} onClick={stop}>
                    Stop
                  </button>
                ) : (
                  more && (
                    <button type="button" className={button} disabled={loading} onClick={() => void searchOlder()}>
                      Search older messages
                    </button>
                  )
                )}
              </div>
              {more && <p className="opacity-75">Search up to 10 older pages at a time.</p>}
              {notice && <p role="alert">{notice}</p>}
              {results.length > 0 && (
                <div className="max-h-56 divide-y overflow-auto">
                  {results.slice(0, limit).map((entry) => (
                    <button type="button" key={entry.key} aria-pressed={selected === entry.key} className="block w-full cursor-pointer rounded p-2 text-left hover:bg-blue-500/10 aria-pressed:bg-blue-500/20" onClick={() => jump(entry.key)}>
                      <strong>{excerpt(entry.sender, query)}</strong> <small>{new Date(entry.time).toLocaleString()}</small>
                      <span className="block break-words">{excerpt(entry.text, query)}</span>
                    </button>
                  ))}
                  {results.length > limit && (
                    <button type="button" className={button} onClick={() => setLimit(limit + 20)}>
                      Show more matches
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
