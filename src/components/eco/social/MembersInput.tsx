"use client";
import { useState } from "react";

/** Pick members from your "watched with" people, or type a new name. */
export function MembersInput({ value, onChange, people }: { value: string[]; onChange: (v: string[]) => void; people: string[] }) {
  const [typed, setTyped] = useState("");
  const has = (n: string) => value.some((v) => v.toLowerCase() === n.toLowerCase());
  const toggle = (n: string) => onChange(has(n) ? value.filter((v) => v.toLowerCase() !== n.toLowerCase()) : [...value, n]);
  const addTyped = () => {
    const n = typed.trim();
    if (n && !has(n)) onChange([...value, n]);
    setTyped("");
  };
  const extra = value.filter((v) => !people.some((p) => p.toLowerCase() === v.toLowerCase()));
  return (
    <fieldset className="members-input">
      <legend className="label">Members</legend>
      <div className="chip-row">
        {[...people, ...extra].map((n) => (
          <button key={n} type="button" className="chip" aria-pressed={has(n)} onClick={() => toggle(n)}>
            {has(n) ? "✓ " : ""}
            {n}
          </button>
        ))}
      </div>
      <div className="toolbar">
        <input
          className="input grow"
          value={typed}
          maxLength={80}
          placeholder="Someone new"
          aria-label="Add a member by name"
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addTyped();
            }
          }}
        />
        <button type="button" className="btn small" onClick={addTyped} disabled={!typed.trim()}>
          Add
        </button>
      </div>
    </fieldset>
  );
}
