/**
 * Local type shims for markdown-it plugins that ship no type declarations
 * (@types packages for them do not exist on npm). The signatures are the real
 * plugin signatures: a plugin receives the markdown-it instance and optionally
 * an options object.
 */
declare module "markdown-it-task-lists" {
  import type { MarkdownIt } from "markdown-it";
  interface TaskListsOptions {
    enabled?: boolean;
    label?: boolean;
    labelAfter?: boolean;
    checkboxAttributes?: string | Record<string, string> | null;
  }
  const taskLists: (md: MarkdownIt, options?: TaskListsOptions) => void;
  export default taskLists;
}

declare module "markdown-it-footnote" {
  import type { MarkdownIt } from "markdown-it";
  const footnotes: (md: MarkdownIt) => void;
  export default footnotes;
}
