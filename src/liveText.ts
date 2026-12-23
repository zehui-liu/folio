/*
 * Copyright 2026 Folio contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { useCallback, useSyncExternalStore } from "react";

export type LiveTextSnapshot = {
  text: string;
  thinking: string;
  version: number;
};

const EMPTY: LiveTextSnapshot = { text: "", thinking: "", version: 0 };
const snapshots = new Map<string, LiveTextSnapshot>();
const listeners = new Map<string, Set<() => void>>();

export function getLiveText(runId: string | null | undefined): LiveTextSnapshot {
  if (!runId) return EMPTY;
  return snapshots.get(runId) ?? EMPTY;
}

export function subscribeLiveText(runId: string, listener: () => void) {
  let subscribers = listeners.get(runId);
  if (!subscribers) {
    subscribers = new Set();
    listeners.set(runId, subscribers);
  }
  subscribers.add(listener);
  return () => {
    subscribers?.delete(listener);
    if (!subscribers?.size) listeners.delete(runId);
  };
}

export function setLiveText(
  runId: string,
  text: string,
  thinking: string,
): void {
  const previous = snapshots.get(runId);
  if (previous?.text === text && previous.thinking === thinking) return;
  snapshots.set(runId, {
    text,
    thinking,
    version: (previous?.version ?? 0) + 1,
  });
  const subscribers = listeners.get(runId);
  if (subscribers) {
    for (const listener of [...subscribers]) listener();
  }
}

export function appendLiveText(
  runId: string,
  text: string,
  thinking: string,
): void {
  if (!text && !thinking) return;
  const previous = getLiveText(runId);
  setLiveText(
    runId,
    previous.text + text,
    previous.thinking + thinking,
  );
}

export function clearLiveText(runId: string): void {
  if (!snapshots.delete(runId)) return;
  const subscribers = listeners.get(runId);
  if (subscribers) {
    for (const listener of [...subscribers]) listener();
  }
}

export function pruneLiveText(activeRunIds: ReadonlySet<string>): void {
  for (const runId of [...snapshots.keys()]) {
    if (!activeRunIds.has(runId)) clearLiveText(runId);
  }
}

/**
 * Streaming text lives outside App state: a token update only re-renders the
 * live assistant body (and the scroll coordinator), never the whole shell.
 */
export function useLiveText(runId: string | null | undefined): LiveTextSnapshot {
  const subscribe = useCallback(
    (listener: () => void) =>
      runId ? subscribeLiveText(runId, listener) : () => undefined,
    [runId],
  );
  const read = useCallback(() => getLiveText(runId), [runId]);
  return useSyncExternalStore(subscribe, read, read);
}
