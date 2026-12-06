/**
 * §6.4 live-mode configuration for one document: the marker treatment comes from
 * settings, and image resolution needs the document's own directory (FR-pv-03)
 * plus the bridge's asset-URL conversion. Kept as a tiny provider so the kernel,
 * the sessions registry and the open pipeline all agree on one shape.
 */
import { dirname } from "../fs/pathUtil.js";
import { bridge } from "../bridge/index.js";
import { useSettings } from "../app/settings.js";
import type { LiveOptions } from "./livePreview.js";

export function liveOptionsFor(path?: string): LiveOptions {
  const settings = useSettings.getState().settings;
  return {
    markers: settings.liveHideMarkers,
    docDir: path ? dirname(path) : undefined,
    assetUrl: (absPath) => bridge().assetUrl(absPath),
  };
}
