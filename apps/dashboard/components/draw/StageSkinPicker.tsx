"use client";

import { useEffect, useState } from "react";

export interface StageSkinOption<K extends string> {
  key: K;
  label: string;
}

// The stage look is a per-browser choice. The first option is the default, and it is
// what renders until mount because the server cannot read localStorage.
export function useStageSkin<K extends string>(
  storageKey: string,
  options: readonly StageSkinOption<K>[]
): [K, (next: K) => void] {
  const [skin, setSkin] = useState<K>(options[0].key);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(storageKey);
      const known = options.find((o) => o.key === stored);
      if (known) setSkin(known.key);
    } catch {
      // Storage blocked: keep the default.
    }
  }, [storageKey, options]);

  function choose(next: K) {
    setSkin(next);
    try {
      window.localStorage.setItem(storageKey, next);
    } catch {
      // Storage blocked: the choice lasts for this visit.
    }
  }

  return [skin, choose];
}

export function StageSkinPicker<K extends string>({
  options,
  value,
  onChange,
}: {
  options: readonly StageSkinOption<K>[];
  value: K;
  onChange: (next: K) => void;
}) {
  return (
    <div className="mb-3 flex items-center justify-end gap-1" role="group" aria-label="무대 스킨">
      <span className="mr-1.5 text-[12.5px] text-muted">스킨</span>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          className={`rounded-lg px-3 py-1.5 text-[13px] font-bold ${
            value === o.key ? "bg-accent text-white" : "bg-raised text-fg-2 hover:bg-raised-hover"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
