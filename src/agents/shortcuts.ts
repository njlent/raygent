import type { Keyboard } from "@raycast/api";

export const APPROVE_ONCE_SHORTCUT: Keyboard.Shortcut = {
  macOS: { modifiers: ["cmd", "shift"], key: "a" },
  Windows: { modifiers: ["ctrl", "shift"], key: "a" },
};

export const APPROVE_SESSION_SHORTCUT: Keyboard.Shortcut = {
  macOS: { modifiers: ["cmd", "opt"], key: "a" },
  Windows: { modifiers: ["ctrl", "alt"], key: "a" },
};
