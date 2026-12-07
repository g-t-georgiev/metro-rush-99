/**
 * Who this browser tab plays as online, from its URL. `bun run dev:mp` opens
 * each client as `/?room=dev-mp&name=Driver-2&color=2f9ef0&rtc=0`, so several
 * tabs on one machine are different drivers in the same room. With no
 * parameters the game uses its usual room and the saved callsign.
 */
export interface NetSessionParams {
  roomId: string | null;
  callsign: string | null;
  color: [number, number, number] | null;
  /**
   * Direct WebRTC links from the URL: `rtc=1` turns them on, `rtc=0` off for
   * this tab; null (no parameter) uses the player's saved setting, off by default.
   */
  rtc: boolean | null;
}

/** Each city has one open room everyone on it joins by default, e.g. `chicago-open`. */
export function openRoomId(levelId: string): string {
  return `${levelId}-open`;
}

export function readNetSessionParams(search: string): NetSessionParams {
  const q = new URLSearchParams(search);
  const text = (key: string, max: number): string | null => {
    const v = q.get(key)?.trim();
    return v ? v.slice(0, max) : null;
  };
  const rtc = q.get('rtc');
  return {
    roomId: text('room', 48),
    callsign: text('name', 24),
    color: parseHexColor(q.get('color')),
    rtc: rtc === '1' || rtc === 'on' || rtc === 'true' ? true : rtc === '0' || rtc === 'off' || rtc === 'false' ? false : null,
  };
}

/** `rrggbb` or `#rrggbb` to 0..1 channels; null for anything else. */
export function parseHexColor(value: string | null): [number, number, number] | null {
  const m = value?.trim().match(/^#?([0-9a-f]{6})$/i);
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
