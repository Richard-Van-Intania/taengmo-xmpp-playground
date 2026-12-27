"use client";

interface BlocklistPanelProps {
  blockedJids: ReadonlySet<string>;
  loading: boolean;
  loaded: boolean;
  error: string | null;
  onUnblock: (jid: string) => void;
  onUnblockAll: () => void;
  onRefresh: () => void;
}

export default function BlocklistPanel({ blockedJids, loading, loaded, error, onUnblock, onUnblockAll, onRefresh }: BlocklistPanelProps) {
  const users = Array.from(blockedJids).sort();

  return (
    <section className="w-full max-w-2xl rounded-xl border border-gray-200 bg-white p-4 text-gray-900">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Blocked users ({users.length})</h2>

        <div className="flex gap-3">
          <button type="button" disabled={loading} onClick={onRefresh} className="cursor-pointer text-sm text-blue-600 disabled:opacity-50">
            Refresh
          </button>

          {users.length > 0 && (
            <button type="button" disabled={loading || !loaded} onClick={onUnblockAll} className="cursor-pointer text-sm text-red-600 disabled:opacity-50">
              Unblock all
            </button>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      )}

      {!loaded && !error && <p className="mt-4 text-sm text-gray-500">Loading blocklist...</p>}

      {loaded && users.length === 0 && <p className="mt-4 text-sm text-gray-500">You haven't blocked anyone.</p>}

      <div className="mt-3 flex flex-col gap-2">
        {users.map((jid) => (
          <div key={jid} className="flex items-center justify-between gap-3 rounded-lg bg-gray-50 p-3">
            <span className="min-w-0 wrap-anywhere text-sm">{jid}</span>

            <button type="button" disabled={loading || !loaded} onClick={() => onUnblock(jid)} className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-100 disabled:opacity-50">
              Unblock
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
