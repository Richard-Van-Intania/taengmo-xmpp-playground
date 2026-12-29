import { useState } from "react";
import type { MucSession } from "@/xmpp/muc";

const button = "rounded border px-3 py-1 text-sm cursor-pointer disabled:opacity-50";
type Room = Awaited<ReturnType<MucSession["listRooms"]>>[number];
type Info = Awaited<ReturnType<MucSession["inspectRoom"]>>;

function RoomDetails({ session, jid }: { session: MucSession; jid: string }) {
  const [info, setInfo] = useState<Info>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function inspect() {
    setLoading(true);
    setError("");
    try {
      setInfo(await session.inspectRoom(jid));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Room details unavailable");
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <button className={button} type="button" disabled={loading} onClick={() => (info ? setInfo(undefined) : void inspect())}>
        {loading ? "Loading…" : info ? "Hide details" : "Details"}
      </button>
      {error && <span role="alert">{error}</span>}
      {info && (
        <div className="w-full space-y-1 text-sm">
          {info.name && <strong>{info.name}</strong>}
          {info.description && <p>{info.description}</p>}
          <p>Participants: {info.occupants ?? "Unknown"}</p>
          <p>{info.labels.join(" · ")}</p>
        </div>
      )}
    </>
  );
}

export default function RoomBrowser({ session, current, select }: { session: MucSession; current: string | null; select: (name: string) => void }) {
  const [rooms, setRooms] = useState<Room[] | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  async function browse() {
    setLoading(true);
    setRooms(null);
    setError("");
    try {
      setRooms(await session.listRooms());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load rooms");
    } finally {
      setLoading(false);
    }
  }
  const query = search.trim().toLowerCase();
  const results = rooms?.filter((r) => [r.name, r.jid].some((v) => v.toLowerCase().includes(query)));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={loading} className={button} onClick={() => void browse()}>
          {loading ? "Loading rooms…" : rooms ? "Refresh rooms" : "Browse rooms"}
        </button>
        {rooms && (
          <button
            type="button"
            className={button}
            onClick={() => {
              setRooms(null);
              setSearch("");
            }}
          >
            Close
          </button>
        )}
      </div>
      {error && <p role="alert">Room discovery failed — {error}</p>}
      {rooms && results && (
        <>
          <input type="search" className="w-full rounded border p-2" aria-label="Search rooms" placeholder="Search by room name or JID" value={search} onChange={(e) => setSearch(e.target.value)} />
          <p className="text-sm" role="status">
            {!rooms.length ? "No rooms listed by this service." : !results.length ? "No matching rooms." : `Showing ${results.length} of ${rooms.length} rooms`}
          </p>
          <ul className="max-h-72 divide-y overflow-y-auto">
            {results.map(({ jid, name }) => (
              <li key={jid} className="flex flex-wrap items-center gap-2 py-3 break-all">
                <div className="min-w-0 flex-1">
                  <strong>{name}</strong>
                  <p className="text-sm">{jid}</p>
                </div>
                {current === jid ? (
                  <span>Joined</span>
                ) : (
                  !current && (
                    <button
                      type="button"
                      className={button}
                      onClick={() => {
                        select(jid);
                        setRooms(null);
                        setSearch("");
                      }}
                    >
                      Select room
                    </button>
                  )
                )}
                <RoomDetails session={session} jid={jid} />
              </li>
            ))}
          </ul>
          {current && <p className="text-sm">Leave your current room before joining another.</p>}
        </>
      )}
    </div>
  );
}
