import { useEffect, useRef } from 'react';
import { CityMapLayout } from '../game/cityBuilder';
import { MinimapPeerPose } from '../game/gameWorld';
import { MissionHudState } from '../game/missions';

interface Minimap2DProps {
  layout: CityMapLayout | null;
  playerX: number;
  playerZ: number;
  playerHeadingRad: number;
  drawbridgeOpenRatio: number;
  mission: MissionHudState;
  remotePeers: MinimapPeerPose[];
}

export function Minimap2D({
  layout,
  playerX,
  playerZ,
  playerHeadingRad,
  drawbridgeOpenRatio,
  mission,
  remotePeers,
}: Minimap2DProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !layout) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = canvas.width;
    const worldSpan = layout.halfExtent * 2;
    const scale = size / worldSpan;

    const toPxX = (wx: number) => (wx + layout.halfExtent) * scale;
    const toPxY = (wz: number) => (wz + layout.halfExtent) * scale;

    // 1. Background urban ground
    ctx.fillStyle = '#181c23';
    ctx.fillRect(0, 0, size, size);

    // 2. Central Park, Plazas, and River base layers
    for (const block of layout.blocks) {
      if (block.kind === 'building' || block.kind === 'bridge') continue;
      ctx.fillStyle = block.color;
      ctx.fillRect(
        toPxX(block.x - block.w * 0.5),
        toPxY(block.z - block.d * 0.5),
        Math.max(2, block.w * scale),
        Math.max(2, block.d * scale),
      );
    }

    // 3. Road Grid
    ctx.fillStyle = '#333944';
    const roadPx = Math.max(3, 20 * scale);
    for (const ax of layout.avenuesX) {
      ctx.fillRect(toPxX(ax) - roadPx * 0.5, 0, roadPx, size);
    }
    for (const sz of layout.streetsZ) {
      ctx.fillRect(0, toPxY(sz) - roadPx * 0.5, size, roadPx);
    }

    // 4. Bridges (drawbridge highlights amber when lifted)
    for (const block of layout.blocks) {
      if (block.kind !== 'bridge') continue;
      ctx.fillStyle =
        block.z === 60 && drawbridgeOpenRatio > 0.15 ? '#f59e0b' : '#cbd5e1';
      ctx.fillRect(
        toPxX(block.x - block.w * 0.5),
        toPxY(block.z - block.d * 0.5),
        Math.max(4, block.w * scale),
        Math.max(3, block.d * scale),
      );
    }

    // 5. Skyscraper & Building Footprints
    for (const block of layout.blocks) {
      if (block.kind !== 'building') continue;
      ctx.fillStyle = block.color;
      ctx.fillRect(
        toPxX(block.x - block.w * 0.5),
        toPxY(block.z - block.d * 0.5),
        Math.max(2, block.w * scale),
        Math.max(2, block.d * scale),
      );
    }

    const px = toPxX(playerX);
    const py = toPxY(playerZ);

    // 6. Active Mission Target & Bearing Line
    if (mission.targetPosition && mission.status === 'active') {
      const tx = toPxX(mission.targetPosition.x);
      const ty = toPxY(mission.targetPosition.z);

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.75)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.restore();

      const pulse = 5 + Math.sin(performance.now() * 0.008) * 1.8;
      ctx.strokeStyle = '#fbbf24';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(tx, ty, pulse, 0, Math.PI * 2);
      ctx.stroke();

      ctx.fillStyle = '#fbbf24';
      ctx.beginPath();
      ctx.arc(tx, ty, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7. Remote Multiplayer Peers
    for (const peer of remotePeers) {
      const rx = toPxX(peer.x);
      const ry = toPxY(peer.z);
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(rx, ry, 3, 0, Math.PI * 2);
      ctx.fill();
    }

    // 8. Player Heading Arrow
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(playerHeadingRad);
    ctx.fillStyle = '#ef4444';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, -6);
    ctx.lineTo(4.5, 4.5);
    ctx.lineTo(0, 2);
    ctx.lineTo(-4.5, 4.5);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }, [layout, playerX, playerZ, playerHeadingRad, drawbridgeOpenRatio, mission, remotePeers]);

  return (
    <div className="bg-slate-950/85 backdrop-blur-sm border border-white/15 p-1.5">
      <div className="relative">
        <canvas
          ref={canvasRef}
          width={176}
          height={176}
          className="w-[128px] h-[128px] sm:w-[164px] sm:h-[164px] block"
        />
        <span className="absolute top-1 left-1.5 text-[10px] font-mono-tabular font-bold text-slate-300 pointer-events-none">
          N
        </span>
        {mission.targetPosition && mission.status === 'active' && (
          <span className="absolute bottom-1 right-1.5 bg-slate-950/85 px-1 text-[10px] font-mono-tabular font-semibold text-amber-400 pointer-events-none">
            {mission.distanceMeters}m
          </span>
        )}
      </div>
    </div>
  );
}
