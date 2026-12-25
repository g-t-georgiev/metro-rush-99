import type { RemoteVehicleComponent } from './presentationComponents';

/** A wreck's paint is scorched, and its nose is pushed in at least this far. */
export const TINT_WRECK: [number, number, number, number] = [0.42, 0.4, 0.39, 1];
const WRECK_NOSE = 0.8;

type Dents = [number, number, number, number];

/** Shows a car's dents on its body; a wreck's nose is always pushed in. */
export function dent(item: { deform?: Dents }, dents: Readonly<Dents>, wrecked: boolean): void {
  const deform = (item.deform ??= [0, 0, 0, 0]);
  for (let k = 0; k < 4; k++) deform[k] = dents[k];
  if (wrecked) deform[0] = Math.max(deform[0], WRECK_NOSE);
}

/** Makes a car drawn from a recording look as damaged as it was. Its lamps go by `remote.wrecked`. */
export function showDamage(remote: RemoteVehicleComponent, dents: Readonly<Dents>, wrecked: boolean): void {
  remote.wrecked = wrecked;
  const body = remote.renderItems[0];
  for (let k = 0; k < 3; k++) body.tint[k] = remote.color[k] * (wrecked ? TINT_WRECK[k] : 1);
  dent(body, dents, wrecked);
}
