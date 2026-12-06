/**
 * MDitor HarmonyOS SAF (File Access) module.
 *
 * Implements `@ohos.file.picker`-based document access.
 * On HarmonyOS NEXT, the app must use the system document picker
 * to get access to user files — there is no equivalent of Android SAF
 * that grants persistent directory access without user interaction.
 *
 * This module wraps the picker API into the MBridge surface:
 *   - openFolder()     → directory picker
 *   - openMarkdownFile() → file picker with .md/.txt filter
 *   - saveAs()         → save-location picker
 *
 * All paths returned are file:// URIs that @ohos.file.fs can
 * read/write within the picker-granted scope.
 */
import { picker } from '@kit.FilePickerKit';
import { common } from '@kit.AbilityKit';
import { hilog } from '@kit.PerformanceAnalysisKit';

const DOMAIN = 0x8000;
const TAG = 'MDitorSAF';

/** Markdown / text file extensions recognized by MDitor. */
const MD_EXTENSIONS = ['.md', '.markdown', '.mdown', '.mdx', '.txt'];

/**
 * Open a folder via the system document picker.
 * Returns the selected folder URI, or null if the user cancels.
 */
export async function pickFolder(context: common.UIAbilityContext): Promise<string | null> {
  try {
    const docPicker = new picker.DocumentPicker(context);
    const result = await docPicker.select({
      maxSelectNumber: 1,
      newFilePicker: false,
    });
    if (result.length === 0) return null;
    hilog.info(DOMAIN, TAG, 'pickFolder: %{public}s', result[0]);
    return result[0];
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'pickFolder failed: %{public}s', JSON.stringify(e));
    return null;
  }
}

/**
 * Open a single markdown file via the system document picker.
 * Returns the selected file URI, or null if the user cancels.
 */
export async function pickMarkdownFile(context: common.UIAbilityContext): Promise<string | null> {
  try {
    const docPicker = new picker.DocumentPicker(context);
    const result = await docPicker.select({
      maxSelectNumber: 1,
      newFilePicker: true,
      filter: new picker.DocumentPickerFilter({
        fileSuffixes: MD_EXTENSIONS,
      }),
    });
    if (result.length === 0) return null;
    hilog.info(DOMAIN, TAG, 'pickMarkdownFile: %{public}s', result[0]);
    return result[0];
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'pickMarkdownFile failed: %{public}s', JSON.stringify(e));
    return null;
  }
}

/**
 * Open a save-location picker (for "Save As").
 * Returns the destination URI, or null if the user cancels.
 */
export async function pickSaveLocation(
  context: common.UIAbilityContext,
  suggestedName: string = 'untitled.md'
): Promise<string | null> {
  try {
    const savePicker = new picker.DocumentSavePicker(context);
    const result = await savePicker.save({
      name: suggestedName,
      newFilePicker: true,
    });
    if (result.length === 0) return null;
    hilog.info(DOMAIN, TAG, 'pickSaveLocation: %{public}s', result[0]);
    return result[0];
  } catch (e) {
    hilog.error(DOMAIN, TAG, 'pickSaveLocation failed: %{public}s', JSON.stringify(e));
    return null;
  }
}
