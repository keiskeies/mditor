/**
 * F-09 chord chip (artboard 1's `.kbd`): the one place a shortcut is printed as key caps.
 * Two rules it exists to enforce, both from 《01》 §5.6:
 *
 * — Never hardcode a shortcut. The text comes from the *live* binding table for the
 *   current `keymapStyle`, so rebinding or a second keymap preset updates every hint.
 * — Format per platform. `chordFor` yields one `+`-joined string (`Ctrl+Shift+P`,
 *   `⌘⇧P`); the chip splits it back into keys so each printed key gets its own box. That
 *   is one box per modifier on Win/Linux and one box for the whole macOS glyph cluster,
 *   which is how the artboard prints its own button hints (`.btn .kbd` = `⌘⇧O`) and it is
 *   what `aria-label` spells out with real separators either way.
 *
 * `MenuAccel` below is the same rule for the surfaces that print a chord as plain text
 * rather than as caps (F-19): the desktop menus, where the row is a label and a right-aligned
 * accelerator column, not a button.
 */
import { bindingsForStyle, displayAccelerator, displayAcceleratorMac } from "../app/keymapModel.js";
import { chordFor, type ChordPlatform } from "../app/welcomeLayout.js";
import { useChordPlatform } from "../app/chordPlatform.js";
import { useSettings } from "../app/settings.js";

/** The live chord for `command`, spelled for the platform running the app. */
export function useChord(command: string): string {
  return useChordWithPlatform(command)[0];
}

/** `[chord, platform]` — the chip needs the platform for its `data-platform` marker. */
export function useChordWithPlatform(command: string): [string, ChordPlatform] {
  const style = useSettings((s) => s.settings.keymapStyle);
  const platform = useChordPlatform();
  return [chordFor(command, bindingsForStyle(style), platform), platform];
}

export function Chord({ command, className }: { command: string; className?: string }) {
  const [chord, platform] = useChordWithPlatform(command);
  if (!chord) return null;
  const keys = chord.split("+");
  return (
    <span
      className={"chord" + (className ? " " + className : "")}
      data-command={command}
      data-platform={platform}
      aria-label={keys.join(" + ")}
    >
      {keys.map((k) => (
        <span key={k} className="chord__key">
          {k}
        </span>
      ))}
    </span>
  );
}

/**
 * One row of the desktop menus' accelerator column (F-19).
 *
 * `accel` is the chord in the keymap's own spelling — `Mod+S`, `Mod+Shift+=`, `F3` — never
 * a printed string, because `Mod` is what the dispatcher actually matches on (`ctrlKey ||
 * metaKey`). Appendix A's frozen columns are what `displayAccelerator`/`…Mac` turn that
 * spelling into, so a menu row and the 键位 panel cannot drift apart, and a mac host reads
 * ⌘S rather than a promised-but-unbound `Ctrl+S`.
 */
export function MenuAccel({ accel }: { accel?: string }) {
  const platform = useChordPlatform();
  if (!accel) return null;
  return (
    <span className="menu__accel" data-platform={platform}>
      {platform === "macos" ? displayAcceleratorMac(accel) : displayAccelerator(accel)}
    </span>
  );
}
