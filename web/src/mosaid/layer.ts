// The Mosaid layer (status shape inside the reference pill, pictures, speaker) is OFF on copied screens
// until Block 4 (plan W-D4b §1). One switch: the `data-mo-layer` attribute on <html>; CSS draws the layer
// only under it. Turning it on = build with VITE_MO_LAYER=1 (Block 4), nothing else.
export function moLayerOn(): boolean {
  return import.meta.env.VITE_MO_LAYER === '1';
}

export function applyMoLayer(doc: Document, on: boolean = moLayerOn()): void {
  doc.documentElement.toggleAttribute('data-mo-layer', on);
}
