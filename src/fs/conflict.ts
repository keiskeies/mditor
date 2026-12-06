/**
 * FR-file-09 conflict state: a dirty tab whose file changed on disk gets a
 * banner (reload / keep mine / compare-placeholder) instead of an auto reload.
 */
import { create } from "zustand";

export interface Conflict {
  tabId: string;
  path: string;
}

interface ConflictStore {
  list: Conflict[];
  add(tabId: string, path: string): void;
  clear(tabId: string): void;
  forTab(tabId: string): Conflict | undefined;
}

export const useConflict = create<ConflictStore>()((set, get) => ({
  list: [],
  add(tabId, path) {
    if (get().list.some((c) => c.tabId === tabId)) return;
    set((s) => ({ list: [...s.list, { tabId, path }] }));
  },
  clear(tabId) {
    set((s) => ({ list: s.list.filter((c) => c.tabId !== tabId) }));
  },
  forTab(tabId) {
    return get().list.find((c) => c.tabId === tabId);
  },
}));
