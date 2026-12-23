import { useEffect, useRef, useState } from 'react';
import { ENGINE_REDLINE_NORM } from '@metro/sim/engine/physics';
import { useTelemetry } from '../useTelemetry';

/**
 * The twin-dial gauge cluster: a big tachometer with gear and speed cut into
 * its right side, a coolant dial at its lower left, and a nitrous arc on top.
 * Drawn as SVG over sprites in `public/assets/hud/`: the two bezels
 * (`bezel_main`, `bezel_temp`), the needle and the coolant symbol.
 */
/** Relative to the page's base, so it also loads under a Pages preview path. */
const HUD_ASSETS = `${import.meta.env.BASE_URL}assets/hud/`;
const MAIN_CX = 206;
const MAIN_CY = 132;
const MAIN_BEZEL_R = 98;
const MAIN_DIAL_R = 88;
const TACH_TICK_OUTER_R = 88.5;
const TACH_TICK_INNER_R = 78.5;
const TACH_LABEL_R = 64.5;

const TEMP_CX = 73;
const TEMP_CY = 181;
const TEMP_BEZEL_R = 51;
const TEMP_DIAL_R = 43.5;
const TEMP_SCALE_R = 37;

/** Bezel sprite sizing derived from pixel outer-rim radius (bezel_main: rOut=73/150, bezel_temp: rOut=33.5/71). */
const MAIN_BEZEL_IMG_SIZE = (MAIN_BEZEL_R / 73) * 150;
const TEMP_BEZEL_IMG_SIZE = (TEMP_BEZEL_R / 33.5) * 71;

/** Needle sprite sizing (56x104, pivot at (28, 79), tip at y=16 => 63px reach above pivot). */
const NEEDLE_MAIN_SCALE = 84 / 63;
const NEEDLE_TEMP_SCALE = 38.5 / 63;

/** 225-degree sweep clockwise: 0 at 90° (6 o'clock), 4 at 180°, 8 at 270° (12 o'clock), 10 at 315°. */
const START_DEG = 90;
const SWEEP_DEG = 225;
const MAX_RPM_NUM = 10;
const REDLINE_DEG = START_DEG + 0.9 * SWEEP_DEG; // 292.5° (tick 9)

const N2O_SEGMENTS = 7;
const N2O_START_DEG = 165;
const N2O_END_DEG = 314;
const N2O_GAP_DEG = 1.8;

const MAJOR_TICKS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const TEMP_TICKS_DEG = [105, 135, 165, 195, 225, 255, 285, 315];

function polarToXY(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180;
  return { x: cx + Math.cos(rad) * r, y: cy + Math.sin(rad) * r };
}

function arcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const start = polarToXY(cx, cy, r, startDeg);
  const end = polarToXY(cx, cy, r, endDeg);
  const delta = Math.abs(endDeg - startDeg);
  const largeArc = delta > 180 ? 1 : 0;
  const sweep = endDeg >= startDeg ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

function wedgeSegmentPath(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startDeg: number,
  endDeg: number,
): string {
  const p1 = polarToXY(cx, cy, rOuter, startDeg);
  const p2 = polarToXY(cx, cy, rOuter, endDeg);
  const p3 = polarToXY(cx, cy, rInner, endDeg);
  const p4 = polarToXY(cx, cy, rInner, startDeg);
  const largeArc = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function healthTextClass(health: number): string {
  if (health > 65) return 'text-sky-300';
  if (health > 32) return 'text-amber-300';
  return 'text-red-400';
}

/** Smooth spring-damped value so 15 Hz telemetry animates smoothly at 60 fps. */
function useDampedValue(target: number, rate = 20): number {
  const [display, setDisplay] = useState(target);
  const currentRef = useRef(target);
  const targetRef = useRef(target);
  targetRef.current = target;

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const cur = currentRef.current;
      const tgt = targetRef.current;
      const diff = tgt - cur;
      if (Math.abs(diff) > 0.001) {
        const next = cur + diff * (1 - Math.exp(-rate * dt));
        currentRef.current = next;
        setDisplay(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [rate]);

  return display;
}

/** Bottom-right Classic Street Tuner double-dial cluster (NFSU2 Blue Edition). */
export function Dashboard() {
  const t = useTelemetry((s) => ({
    speedKmh: s.speedKmh,
    speedMph: s.speedMph,
    gear: s.gear,
    transmissionMode: s.transmissionMode,
    rpmNorm: s.rpmNorm,
    engineTempC: s.engineTempC,
    nitro: s.nitro,
    nitroActive: s.nitroActive,
    health: s.health,
    engineHealth: s.engineHealth,
    engineHeat: s.engineHeat,
    overRevving: s.overRevving,
    propsSmashed: s.propsSmashed,
    totalProps: s.totalProps,
    airborne: s.airborne,
    isDrifting: s.isDrifting,
    surface: s.surface,
    topSpeedKmh: s.topSpeedKmh,
  }));

  const rpm = Math.max(0, Math.min(1, useDampedValue(t.rpmNorm, 22)));
  // Coolant temp 65°C (C) -> 130°C (H); normal ~85°C sits around 10 o'clock above C.
  const tempNormTarget = Math.max(0, Math.min(1, (t.engineTempC - 65) / 65));
  const tempNorm = Math.max(0, Math.min(1, useDampedValue(tempNormTarget, 8)));

  const needleDeg = START_DEG + rpm * SWEEP_DEG;
  // Temp needle sweeps clockwise from 172° (just below C tick) through 218° (~85°C) up to 320° (H).
  const tempDeg = 172 + tempNorm * 148;

  const redlineShiftFlash = t.transmissionMode === 'manual' && (t.overRevving || rpm >= ENGINE_REDLINE_NORM);

  const combinedIntegrity = Math.min(t.health, t.engineHealth);
  const engineOverheating = t.engineHeat >= 0.72 || t.engineTempC >= 116;
  const engineBlown = t.engineHealth <= 45;
  const engineLowPower = t.engineHealth < 85;

  const statusLabel = engineOverheating
    ? 'OVERHEAT'
    : engineBlown
      ? 'BLOWN'
      : t.nitroActive
        ? 'N2O BOOST'
        : engineLowPower
          ? 'LOW PWR'
          : t.airborne
            ? 'AIRBORNE'
            : t.isDrifting
              ? 'DRIFT'
              : t.surface !== 'asphalt'
                ? t.surface.toUpperCase()
                : `MAX ${t.topSpeedKmh}`;

  const statusTone = engineOverheating || engineBlown
    ? 'text-red-400 animate-pulse'
    : t.nitroActive
      ? 'text-sky-300 animate-pulse'
      : engineLowPower
        ? 'text-amber-300'
        : t.airborne
          ? 'text-cyan-300'
          : t.isDrifting
            ? 'text-amber-300'
            : t.surface === 'water'
              ? 'text-sky-300'
              : t.surface === 'grass'
                ? 'text-emerald-300'
                : 'text-slate-400';

  const n2oTotalSpan = N2O_END_DEG - N2O_START_DEG;
  const n2oSegSpan = (n2oTotalSpan - N2O_GAP_DEG * (N2O_SEGMENTS - 1)) / N2O_SEGMENTS;
  const n2oLitCount = Math.round(Math.max(0, Math.min(1, t.nitro)) * N2O_SEGMENTS);

  // Flared N2O nameplate badge extending seamlessly from N2O_END_DEG (314°) to 348°
  const badgeInnerR = MAIN_BEZEL_R + 1.5;
  const badgeOuterR = MAIN_BEZEL_R + 23.5;
  const badgePath = wedgeSegmentPath(MAIN_CX, MAIN_CY, badgeInnerR, badgeOuterR, N2O_END_DEG + 1, 348);

  // Tilted right-side Gear / Speedo cutout geometry:
  // Top horizontal edge at CY-25, bold ~29° left slant through (CX+18, CY+1) down to prow (CX-5, CY+42),
  // then lower diagonal down-right to (CX+32, CY+84) clearing 0 cleanly.
  const cutoutTopY = MAIN_CY - 25;
  const cutoutMidY = MAIN_CY + 1;
  const cutoutTopLeftX = MAIN_CX + 32;
  const cutoutProwX = MAIN_CX - 5;
  const cutoutProwY = MAIN_CY + 42;
  const cutoutBotX = MAIN_CX + 32;
  const cutoutBotY = MAIN_CY + 84;
  const cutoutMidX =
    cutoutTopLeftX + ((cutoutProwX - cutoutTopLeftX) * (cutoutMidY - cutoutTopY)) / (cutoutProwY - cutoutTopY);

  return (
    <div className="ml-auto flex flex-col items-end gap-1 select-none">
      <div className="relative w-[274px] h-[200px] sm:w-[322px] sm:h-[234px]">
        <svg viewBox="14 2 322 234" className="w-full h-full drop-shadow-[0_14px_28px_rgba(0,0,0,0.85)]">
          <defs>
            <linearGradient id="nfsu2-gusset" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#3c6794" />
              <stop offset="55%" stopColor="#2b527a" />
              <stop offset="100%" stopColor="#162d47" />
            </linearGradient>

            <radialGradient id="nfsu2-main-face" cx="46%" cy="50%" r="54%">
              <stop offset="0%" stopColor="#0b203d" />
              <stop offset="56%" stopColor="#08172d" />
              <stop offset="100%" stopColor="#040b16" />
            </radialGradient>
            <radialGradient id="nfsu2-temp-face" cx="50%" cy="50%" r="52%">
              <stop offset="0%" stopColor="#0c1f3a" />
              <stop offset="68%" stopColor="#071326" />
              <stop offset="100%" stopColor="#040a14" />
            </radialGradient>
            <linearGradient id="nfsu2-cutout-grad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#07111e" />
              <stop offset="55%" stopColor="#050c17" />
              <stop offset="100%" stopColor="#03070e" />
            </linearGradient>
            <linearGradient id="nfsu2-n2o-tab" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#38bdf8" />
              <stop offset="50%" stopColor="#0284c7" />
              <stop offset="100%" stopColor="#1b436b" />
            </linearGradient>
            <linearGradient id="nfsu2-cring-grad" x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.62" />
              <stop offset="50%" stopColor="#1d4ed8" stopOpacity="0.54" />
              <stop offset="100%" stopColor="#0284c7" stopOpacity="0.65" />
            </linearGradient>
            <radialGradient id="nfsu2-hub-grad" cx="42%" cy="38%" r="60%">
              <stop offset="0%" stopColor="#263344" />
              <stop offset="55%" stopColor="#101824" />
              <stop offset="100%" stopColor="#04070c" />
            </radialGradient>

            <filter id="nfsu2-blue-glow" x="-35%" y="-35%" width="170%" height="170%">
              <feGaussianBlur stdDeviation="3.2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            <filter id="nfsu2-red-glow" x="-40%" y="-40%" width="180%" height="180%">
              <feGaussianBlur stdDeviation="3" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            <clipPath id="nfsu2-main-clip">
              <circle cx={MAIN_CX} cy={MAIN_CY} r={MAIN_DIAL_R} />
            </clipPath>
            <clipPath id="nfsu2-temp-clip">
              <circle cx={TEMP_CX} cy={TEMP_CY} r={TEMP_DIAL_R} />
            </clipPath>
          </defs>

          {/* 1. Molded connecting bridge gusset along bottom baseline between TEMP and Main dials */}
          <path
            d={`M ${TEMP_CX} ${TEMP_CY + TEMP_BEZEL_R - 1}
                L ${MAIN_CX - 2} ${MAIN_CY + MAIN_BEZEL_R - 1}
                L ${MAIN_CX - 34} ${MAIN_CY + 14}
                L ${TEMP_CX + 22} ${TEMP_CY - 8} Z`}
            fill="url(#nfsu2-gusset)"
            stroke="#0b1829"
            strokeWidth="1.5"
          />
          <line
            x1={TEMP_CX + 10}
            y1={TEMP_CY + TEMP_BEZEL_R - 2.5}
            x2={MAIN_CX - 14}
            y2={MAIN_CY + MAIN_BEZEL_R - 2.5}
            stroke="rgba(186,230,253,0.45)"
            strokeWidth="1.1"
          />

          {/* 2. Top-Left-to-Top-Right Curved N2O Boost Bar + Flared N2O Badge */}
          <path
            d={wedgeSegmentPath(MAIN_CX, MAIN_CY, MAIN_BEZEL_R + 0.5, MAIN_BEZEL_R + 17.5, N2O_START_DEG - 1.5, N2O_END_DEG + 2)}
            fill="#07162b"
            stroke="#38bdf8"
            strokeWidth="1.4"
            filter="url(#nfsu2-blue-glow)"
          />
          {Array.from({ length: N2O_SEGMENTS }, (_, i) => {
            const segStart = N2O_START_DEG + i * (n2oSegSpan + N2O_GAP_DEG);
            const segEnd = segStart + n2oSegSpan;
            const lit = i < n2oLitCount;
            return (
              <path
                key={`n2o-seg-${i}`}
                d={wedgeSegmentPath(MAIN_CX, MAIN_CY, MAIN_BEZEL_R + 3, MAIN_BEZEL_R + 15, segStart, segEnd)}
                fill={lit ? (t.nitroActive ? '#a5f3fc' : '#38bdf8') : '#0c2340'}
                stroke={lit ? '#bae6fd' : '#163b61'}
                strokeWidth="0.65"
                filter={lit ? 'url(#nfsu2-blue-glow)' : undefined}
              />
            );
          })}
          {/* Flared N2O tab badge */}
          <path d={badgePath} fill="url(#nfsu2-n2o-tab)" stroke="#7dd3fc" strokeWidth="1.2" />
          <path
            d={wedgeSegmentPath(MAIN_CX, MAIN_CY, badgeInnerR + 2.2, badgeOuterR - 2.2, N2O_END_DEG + 2.5, 346.5)}
            fill="#1f4970"
            stroke="rgba(186,230,253,0.45)"
            strokeWidth="0.65"
          />
          <g transform={`translate(${MAIN_CX}, ${MAIN_CY}) rotate(61)`}>
            <text
              x="0"
              y={-(MAIN_BEZEL_R + 7)}
              textAnchor="middle"
              fill={t.nitroActive ? '#f0f9ff' : '#082540'}
              stroke={t.nitroActive ? '#bae6fd' : '#7dd3fc'}
              strokeWidth="0.95"
              paintOrder="stroke"
              fontSize="14.5"
              fontWeight="900"
              fontStyle="italic"
              fontFamily="'Archivo', sans-serif"
              letterSpacing="0.03em"
            >
              N2O
            </text>
          </g>

          {/* 3. Bottom-Left TEMP °C Sub-Dial (rendered behind main dial so main bezel overlaps cleanly) */}
          <circle cx={TEMP_CX} cy={TEMP_CY} r={TEMP_DIAL_R} fill="url(#nfsu2-temp-face)" />
          <g clipPath="url(#nfsu2-temp-clip)">
            {/* Blue backlit scale across top of TEMP sub-dial */}
            <path
              d={arcPath(TEMP_CX, TEMP_CY, TEMP_SCALE_R, 135, 285)}
              fill="none"
              stroke="#0284c7"
              strokeWidth="9"
              strokeOpacity="0.48"
              filter="url(#nfsu2-blue-glow)"
            />
            {/* Hot upper-right red zone (H) */}
            <path
              d={arcPath(TEMP_CX, TEMP_CY, TEMP_SCALE_R + 0.5, 285, 326)}
              fill="none"
              stroke="#dc2626"
              strokeWidth="8.5"
              strokeOpacity="0.88"
              filter="url(#nfsu2-red-glow)"
            />
            {/* Bottom-left red zone */}
            <path
              d={arcPath(TEMP_CX, TEMP_CY, TEMP_SCALE_R + 0.5, 98, 135)}
              fill="none"
              stroke="#b91c1c"
              strokeWidth="8.5"
              strokeOpacity="0.82"
            />

            {/* 8 evenly spaced white radial scale ticks (30° intervals) */}
            {TEMP_TICKS_DEG.map((deg) => {
              const p1 = polarToXY(TEMP_CX, TEMP_CY, TEMP_SCALE_R + 5.5, deg);
              const p2 = polarToXY(TEMP_CX, TEMP_CY, TEMP_SCALE_R - 4.2, deg);
              return <line key={`temp-t-${deg}`} x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#f8fafc" strokeWidth="1.75" />;
            })}

            {/* Spritesheet Coolant Thermometer+Waves Icon */}
            <image
              href={`${HUD_ASSETS}icon_temp.png`}
              x={TEMP_CX - 9.5}
              y={TEMP_CY - 23}
              width="19"
              height="17.5"
              preserveAspectRatio="xMidYMid meet"
            />

            {/* C & H upright markers */}
            <text
              x={TEMP_CX - 25}
              y={TEMP_CY - 2}
              textAnchor="middle"
              fill="#f1f5f9"
              fontSize="9.5"
              fontWeight="700"
              fontFamily="'Archivo', sans-serif"
            >
              C
            </text>
            <text
              x={TEMP_CX + 23.5}
              y={TEMP_CY - 8}
              textAnchor="middle"
              fill="#f1f5f9"
              fontSize="9.5"
              fontWeight="700"
              fontFamily="'Archivo', sans-serif"
            >
              H
            </text>

            {/* Upright TEMP °C label */}
            <text
              x={TEMP_CX}
              y={TEMP_CY + 24.5}
              textAnchor="middle"
              fill="#f8fafc"
              fontSize="8.5"
              fontWeight="700"
              fontFamily="'Archivo', sans-serif"
              letterSpacing="0.04em"
            >
              TEMP
            </text>
            <text
              x={TEMP_CX}
              y={TEMP_CY + 34}
              textAnchor="middle"
              fill="#cbd5e1"
              fontSize="8"
              fontWeight="600"
              fontFamily="'Archivo', sans-serif"
            >
              °C
            </text>

            {/* Recessed dark center hub under coolant needle */}
            <circle cx={TEMP_CX} cy={TEMP_CY} r="7" fill="url(#nfsu2-hub-grad)" stroke="#1e293b" strokeWidth="0.9" />

            {/* Spritesheet Glowing Orange Coolant Needle */}
            <g transform={`translate(${TEMP_CX}, ${TEMP_CY}) rotate(${tempDeg + 90})`}>
              <image
                href={`${HUD_ASSETS}needle_orange.png`}
                x={-28 * NEEDLE_TEMP_SCALE}
                y={-79 * NEEDLE_TEMP_SCALE}
                width={56 * NEEDLE_TEMP_SCALE}
                height={104 * NEEDLE_TEMP_SCALE}
              />
              <line x1="0" y1="3.5" x2="0" y2="-36" stroke="#fff9f0" strokeOpacity="0.85" strokeWidth="1.15" strokeLinecap="round" />
            </g>
          </g>
          {/* Spritesheet brushed-silver TEMP bezel */}
          <image
            href={`${HUD_ASSETS}bezel_temp.png`}
            x={TEMP_CX - TEMP_BEZEL_IMG_SIZE / 2}
            y={TEMP_CY - TEMP_BEZEL_IMG_SIZE / 2}
            width={TEMP_BEZEL_IMG_SIZE}
            height={TEMP_BEZEL_IMG_SIZE}
          />

          {/* 4. Main Tachometer Face & Scale */}
          <circle
            cx={MAIN_CX}
            cy={MAIN_CY}
            r={MAIN_DIAL_R}
            fill="url(#nfsu2-main-face)"
            stroke={redlineShiftFlash ? '#ef4444' : '#081426'}
            strokeWidth={redlineShiftFlash ? '3' : '1.2'}
          />

          <g clipPath="url(#nfsu2-main-clip)">
            {/* Backlit electric royal-blue scale track (extends cleanly past 0 to cutout edge at 74°) */}
            <path
              d={arcPath(MAIN_CX, MAIN_CY, TACH_TICK_INNER_R + 3, 74, REDLINE_DEG)}
              fill="none"
              stroke="#0284c7"
              strokeWidth="18"
              strokeOpacity="0.48"
              filter="url(#nfsu2-blue-glow)"
            />
            {rpm > 0.01 && (
              <path
                d={arcPath(MAIN_CX, MAIN_CY, TACH_TICK_INNER_R + 3, START_DEG, Math.min(needleDeg, REDLINE_DEG))}
                fill="none"
                stroke="#2563eb"
                strokeWidth="18"
                strokeOpacity="0.52"
                filter="url(#nfsu2-blue-glow)"
              />
            )}
            {/* Subtle outer sky-blue hairline rim along blue zone */}
            <path
              d={arcPath(MAIN_CX, MAIN_CY, TACH_TICK_OUTER_R - 0.5, 74, REDLINE_DEG)}
              fill="none"
              stroke="#38bdf8"
              strokeWidth="1.4"
              strokeOpacity="0.55"
            />

            {/* Two-tone Glowing Redline zone: 9..10 incandescent orange-red, 10..325° deep crimson */}
            <path
              d={arcPath(MAIN_CX, MAIN_CY, TACH_TICK_INNER_R + 5.5, REDLINE_DEG, START_DEG + SWEEP_DEG)}
              fill="none"
              stroke="#fb923c"
              strokeWidth="11"
              strokeOpacity="0.92"
              filter="url(#nfsu2-red-glow)"
            />
            <path
              d={arcPath(MAIN_CX, MAIN_CY, TACH_TICK_INNER_R + 5.5, REDLINE_DEG, START_DEG + SWEEP_DEG)}
              fill="none"
              stroke="#ef4444"
              strokeWidth="13"
              strokeOpacity="0.45"
              filter="url(#nfsu2-red-glow)"
            />
            <path
              d={arcPath(MAIN_CX, MAIN_CY, TACH_TICK_INNER_R + 5.5, START_DEG + SWEEP_DEG, START_DEG + SWEEP_DEG + 10)}
              fill="none"
              stroke="#b91c1c"
              strokeWidth="11"
              strokeOpacity="0.88"
            />

            {/* Signature NFSU2 Inner Blue C-Ring (open toward right tilted cutout) */}
            <path
              d={arcPath(MAIN_CX, MAIN_CY, 33, 68, 305)}
              fill="none"
              stroke="url(#nfsu2-cring-grad)"
              strokeWidth="16"
            />
            <path
              d={arcPath(MAIN_CX, MAIN_CY, 41.2, 68, 305)}
              fill="none"
              stroke="#38bdf8"
              strokeWidth="1.9"
              strokeOpacity="0.88"
            />

            {/* Tilted Smoked-Glass Gear & Speedo Cutout Plate */}
            <path
              d={`M ${cutoutTopLeftX} ${cutoutTopY}
                  L ${MAIN_CX + MAIN_DIAL_R + 4} ${cutoutTopY}
                  L ${MAIN_CX + MAIN_DIAL_R + 4} ${cutoutBotY + 6}
                  L ${cutoutBotX} ${cutoutBotY}
                  L ${cutoutProwX} ${cutoutProwY}
                  L ${cutoutTopLeftX} ${cutoutTopY} Z`}
              fill="url(#nfsu2-cutout-grad)"
              stroke="#0a192c"
              strokeWidth="0.9"
            />
            {/* Horizontal divider between Gear window and Speed readout */}
            <line
              x1={cutoutMidX}
              y1={cutoutMidY}
              x2={MAIN_CX + MAIN_DIAL_R - 1}
              y2={cutoutMidY}
              stroke="#122742"
              strokeWidth="1.4"
            />
            <line
              x1={cutoutMidX}
              y1={cutoutMidY + 1.3}
              x2={MAIN_CX + MAIN_DIAL_R - 1}
              y2={cutoutMidY + 1.3}
              stroke="#02060c"
              strokeWidth="0.9"
            />

            {/* Recessed dark center hub ring & cap under tachometer needle */}
            <circle cx={MAIN_CX} cy={MAIN_CY} r="15.5" fill="none" stroke="#1d2b3c" strokeWidth="1.4" />
            <circle cx={MAIN_CX} cy={MAIN_CY} r="12.5" fill="url(#nfsu2-hub-grad)" stroke="#0f1722" strokeWidth="1.2" />

            {/* Major radial white tick marks & italic Archivo numerals 0..10 (no half-ticks, matching ref) */}
            {MAJOR_TICKS.map((n) => {
              const deg = START_DEG + (n / MAX_RPM_NUM) * SWEEP_DEG;
              const p1 = polarToXY(MAIN_CX, MAIN_CY, TACH_TICK_OUTER_R, deg);
              const p2 = polarToXY(MAIN_CX, MAIN_CY, TACH_TICK_INNER_R, deg);
              const labelPos = polarToXY(MAIN_CX, MAIN_CY, TACH_LABEL_R, deg);
              return (
                <g key={`maj-${n}`}>
                  <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} stroke="#f8fafc" strokeWidth="2.15" />
                  <text
                    x={labelPos.x}
                    y={labelPos.y + 4.8}
                    textAnchor="middle"
                    fill="#f8fafc"
                    fontSize="14.2"
                    fontWeight="700"
                    fontStyle="italic"
                    fontFamily="'Archivo', sans-serif"
                  >
                    {n}
                  </text>
                </g>
              );
            })}

            {/* Digital Gear & Speed KM/H inside tilted cutout */}
            <text
              x={MAIN_CX + 66}
              y={MAIN_CY - 4.5}
              textAnchor="end"
              fill={redlineShiftFlash ? '#fca5a5' : '#dbeafe'}
              fontSize="19"
              fontWeight="800"
              fontStyle="italic"
              fontFamily="'Archivo', sans-serif"
            >
              {t.gear}
            </text>
            <text
              x={MAIN_CX + 73}
              y={MAIN_CY + 34}
              textAnchor="end"
              fill="#dbeafe"
              fontSize="33"
              fontWeight="900"
              fontStyle="italic"
              fontFamily="'Archivo', sans-serif"
              letterSpacing="-0.02em"
              style={{ fontVariantNumeric: 'tabular-nums' }}
            >
              {t.speedKmh}
            </text>
            <text
              x={MAIN_CX + 49}
              y={MAIN_CY + 51.5}
              textAnchor="middle"
              fill="#cfe4f8"
              fontSize="12.5"
              fontWeight="600"
              fontStyle="normal"
              fontFamily="'Archivo', sans-serif"
              letterSpacing="0.06em"
            >
              KM/H
            </text>

            {/* Spritesheet Glowing Orange Tachometer Needle + White-Hot Core */}
            <g transform={`translate(${MAIN_CX}, ${MAIN_CY}) rotate(${needleDeg + 90})`}>
              <image
                href={`${HUD_ASSETS}needle_orange.png`}
                x={-28 * NEEDLE_MAIN_SCALE}
                y={-79 * NEEDLE_MAIN_SCALE}
                width={56 * NEEDLE_MAIN_SCALE}
                height={104 * NEEDLE_MAIN_SCALE}
              />
              <line
                x1="0"
                y1="9.5"
                x2="0"
                y2="-81"
                stroke={redlineShiftFlash ? '#fef08a' : '#fffaf0'}
                strokeOpacity="0.92"
                strokeWidth="2.0"
                strokeLinecap="round"
              />
            </g>
          </g>

          {/* Spritesheet brushed-silver Main Bezel (overlaps TEMP bezel cleanly at 7-8 o'clock) */}
          <image
            href={`${HUD_ASSETS}bezel_main.png`}
            x={MAIN_CX - MAIN_BEZEL_IMG_SIZE / 2}
            y={MAIN_CY - MAIN_BEZEL_IMG_SIZE / 2}
            width={MAIN_BEZEL_IMG_SIZE}
            height={MAIN_BEZEL_IMG_SIZE}
          />
        </svg>
      </div>

      {/* Compact single-row status footer beneath the instrument pod */}
      <div className="bg-slate-950/85 backdrop-blur-sm border border-sky-400/25 px-3 py-1 flex items-center gap-2.5 text-[11px] font-mono-tabular">
        <span className={`font-semibold ${healthTextClass(combinedIntegrity)}`}>INT {combinedIntegrity}%</span>
        <span className="text-slate-600">·</span>
        <span className="text-slate-300">
          PROPS {t.propsSmashed}/{t.totalProps}
        </span>
        <span className="text-slate-600">·</span>
        <span className={`font-semibold ${statusTone}`}>{statusLabel}</span>
      </div>
    </div>
  );
}

/** 104x104px Classic Street Tuner mini gauge for narrow mobile touch viewports. */
export function CompactSpeedo() {
  const t = useTelemetry((s) => ({
    speedKmh: s.speedKmh,
    gear: s.gear,
    health: s.health,
    rpmNorm: s.rpmNorm,
    nitro: s.nitro,
    nitroActive: s.nitroActive,
  }));
  const rpm = Math.max(0, Math.min(1, useDampedValue(t.rpmNorm, 20)));
  const endDeg = START_DEG + rpm * SWEEP_DEG;

  return (
    <div className="sm:hidden [@media(max-height:560px)]:block relative w-[104px] h-[104px] shrink-0">
      <svg viewBox="0 0 104 104" className="w-full h-full drop-shadow-[0_4px_12px_rgba(0,0,0,0.75)]">
        <circle cx={52} cy={52} r={47} fill="#071222" />
        <path d={arcPath(52, 52, 39, START_DEG, START_DEG + SWEEP_DEG)} fill="none" stroke="rgba(30,41,59,0.9)" strokeWidth="5.5" />
        {rpm > 0.01 && (
          <path
            d={arcPath(52, 52, 39, START_DEG, endDeg)}
            fill="none"
            stroke={rpm > 0.9 ? '#ef4444' : '#0ea5e9'}
            strokeWidth="5.5"
          />
        )}
        <path d={arcPath(52, 52, 39, 15, 75)} fill="none" stroke="rgba(30,41,59,0.9)" strokeWidth="3.5" />
        {t.nitro > 0.02 && (
          <path
            d={arcPath(52, 52, 39, 15, 15 + Math.min(1, t.nitro) * 60)}
            fill="none"
            stroke={t.nitroActive ? '#a5f3fc' : '#38bdf8'}
            strokeWidth="3.5"
          />
        )}
        <image href={`${HUD_ASSETS}bezel_main.png`} x={1.5} y={1.5} width={101} height={101} />
      </svg>
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
        <div className="font-gauge italic text-xl font-black leading-none text-white">{t.speedKmh}</div>
        <div className="font-gauge text-[9px] font-semibold text-sky-300 mt-0.5">
          KM/H · {t.gear}
        </div>
        <div className={`text-[9px] font-mono-tabular ${healthTextClass(t.health)}`}>{t.health}%</div>
      </div>
    </div>
  );
}

/** Tow countdown while the car is wrecked. */
export function DisabledNotice() {
  // Round to tenths so this re-renders only when the shown number changes.
  const seconds = useTelemetry((s) => Math.ceil(s.disabledTimer * 10) / 10);
  if (seconds <= 0) return null;
  return (
    <div className="self-center bg-red-950/90 border border-red-400 px-4 py-2 text-xs font-mono-tabular font-bold text-red-100">
      VEHICLE DISABLED — ROADSIDE REPAIR ({seconds.toFixed(1)}s)
    </div>
  );
}
