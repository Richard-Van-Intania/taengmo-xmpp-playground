"use client";

import { type FormEvent, useRef, useState } from "react";

export interface ConnectCredentials {
  username: string;
  password: string;
  recipient: string;
}

interface ConnectDialogProps {
  onConnect: (credentials: ConnectCredentials) => void;
  disabled?: boolean;
}

export default function ConnectDialog({
  onConnect,
  disabled = false,
}: ConnectDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [recipient, setRecipient] = useState("");

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const user = username.trim();
    const target = recipient.trim();

    if (!user || !password || !target) return;

    onConnect({
      username: user,
      password,
      recipient: `${target}@localhost`,
    });

    dialogRef.current?.close();
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => dialogRef.current?.showModal()}
        className="cursor-pointer rounded-lg bg-green-600 px-5 py-2.5 font-medium text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Connect
      </button>

      <dialog
        ref={dialogRef}
        onClose={() => setPassword("")}
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl bg-white p-6 text-gray-900 shadow-xl backdrop:bg-black/50 dark:bg-neutral-900 dark:text-white"
      >
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div>
            <h2 className="text-xl font-semibold">Connect to XMPP</h2>

            <p className="mt-1 text-sm text-gray-500">
              Sign in using your ejabberd account.
            </p>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="username" className="text-sm font-medium">
              Username
            </label>

            <div className="flex overflow-hidden rounded-lg border border-gray-300 focus-within:ring-2 focus-within:ring-blue-500 dark:border-neutral-700">
              <input
                id="username"
                type="text"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="alice"
                autoComplete="username"
                pattern="[^@\/\s]+"
                required
                className="min-w-0 flex-1 px-3 py-2.5 outline-none"
              />

              <span className="bg-gray-100 px-3 py-2.5 text-gray-500 dark:bg-neutral-800">
                @localhost
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="password" className="text-sm font-medium">
              Password
            </label>

            <input
              id="password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
              autoComplete="current-password"
              required
              className="rounded-lg border border-gray-300 px-3 py-2.5 outline-none focus:ring-2 focus:ring-blue-500 dark:border-neutral-700"
            />
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor="recipient" className="text-sm font-medium">
              Recipient
            </label>

            <div className="flex overflow-hidden rounded-lg border border-gray-300 focus-within:ring-2 focus-within:ring-blue-500 dark:border-neutral-700">
              <input
                id="recipient"
                type="text"
                value={recipient}
                onChange={(event) => setRecipient(event.target.value)}
                placeholder="bob"
                autoComplete="off"
                pattern="[^@\/\s]+"
                required
                className="min-w-0 flex-1 px-3 py-2.5 outline-none"
              />

              <span className="bg-gray-100 px-3 py-2.5 text-gray-500 dark:bg-neutral-800">
                @localhost
              </span>
            </div>
          </div>

          <div className="mt-2 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="cursor-pointer rounded-lg border border-gray-300 px-4 py-2 dark:border-neutral-700"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={
                disabled || !username.trim() || !password || !recipient.trim()
              }
              className="cursor-pointer rounded-lg bg-blue-600 px-5 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              Connect
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
