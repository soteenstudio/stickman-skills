// Ambient declarations for browser globals the runtime publishes.
// The player page installs these on `window`; declaring them here keeps the
// engine code readable (`window.__frame(...)`) without `any` casts.

export {};

declare global {
  interface Window {
    // Playback API (src/playback.ts), called by pipeline/raster.ts.
    __init?: any;
    __renderTime?: any;
    __frame?: any;
    __auditScene?: any;
    __state?: any;
    __ready?: any;

    // Blender export API (src/playback.ts), called by pipeline/blender.ts.
    __blenderOpen?: any;
    __blenderFrame?: any;
    __overview?: any;

    // Profiling counters (set by scripts; read by the engines).
    __prof?: any;
    __profOn?: any;
    __lastUpload?: any;

    // Babylon backend scratch values.
    __skyKey?: any;
    __FPX?: any;
  }
}
