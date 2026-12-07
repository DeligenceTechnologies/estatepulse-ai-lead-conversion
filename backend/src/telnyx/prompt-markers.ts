/**
 * The app was called EstatePulse before it was renamed RealtyVA (December 2026). Telnyx assistants
 * set up before the rename still have sections marked "[EstatePulse: …]" … "[End of EstatePulse …]"
 * in their instructions. Every function that finds, replaces or removes one of our sections calls
 * this first, so an old section is replaced in place, not left behind next to a new copy.
 */
export function withCurrentMarkers(instructions: string): string {
  return instructions.replace(/\[EstatePulse: /g, '[RealtyVA: ').replace(/\[End of EstatePulse /g, '[End of RealtyVA ');
}
