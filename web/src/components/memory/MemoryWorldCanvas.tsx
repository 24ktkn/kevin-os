'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MEMORY_SOURCE_LABELS,
  MEMORY_TOPICS,
  MEMORY_TOPIC_MAP,
  MemoryBankStats,
  MemoryTopic,
  SharedMemoryItem,
} from '@/types/memory';

export type WorldViewMode = 'biome' | 'tiles';

interface MemoryWorldCanvasProps {
  memories: SharedMemoryItem[];
  stats: MemoryBankStats | null;
  viewMode: WorldViewMode;
  selectedMemoryId: string | null;
  highlightedTopic: MemoryTopic | null;
  showStars: boolean;
  showPortal: boolean;
  zoom: number;
  resetSignal: number;
  onZoomChange: (next: number) => void;
  onSelectMemory: (mem: SharedMemoryItem) => void;
  onSelectTopic: (topic: MemoryTopic | null) => void;
}

interface HexTileNode {
  kind: 'memory' | 'bridge';
  id: string;
  q: number;
  r: number;
  topic: MemoryTopic;
  memory?: SharedMemoryItem;
  elevation: number; // px lift
  depth: number; // extrusion height
  stalactite: number; // underside spire depth
  landmark: 'none' | 'crystal' | 'spire' | 'obelisk' | 'beacon' | 'tree';
}

interface ProjectedTile {
  node: HexTileNode;
  sx: number;
  sy: number;
  radius: number;
  sortKey: number;
}

interface StarNodeScreen {
  topic: MemoryTopic;
  label: string;
  subline: string;
  color: string;
  starX: number;
  starY: number;
  anchorX: number;
  anchorY: number;
  align: 'left' | 'right';
}

// Organic archipelago biome anchors on an axial hex grid (matching Nebulearn's multi-biome floating continent)
const BIOME_ANCHORS: Record<MemoryTopic, { q: number; r: number }> = {
  med_school: { q: 0, r: -3 },       // North Frost Glacier (large luminous snow-ice peninsula)
  schedule_rules: { q: 3, r: -2 },   // Northeast Astral Terrace
  health: { q: -3, r: 0 },           // West Emerald Grove
  projects: { q: 0, r: 1 },          // Central Ember Canyon
  preferences: { q: -1, r: 4 },      // South Amethyst Peaks
  people: { q: 3, r: 2 },            // Southeast Lagoon Isles
  facts_inventory: { q: -3, r: 3 },  // Southwest Solar Dunes
};

const HEX_DIRS: Array<[number, number]> = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
];

function hexKey(q: number, r: number): string {
  return `${q},${r}`;
}

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

/**
 * Deterministically grows a contiguous floating hexagonal island archipelago:
 * every saved memory spawns its own 3D hex tile inside its topic biome,
 * with subtle bridge tiles linking continents together.
 */
function buildArchipelagoLayout(memories: SharedMemoryItem[]): HexTileNode[] {
  const occupied = new Set<string>();
  const nodes: HexTileNode[] = [];
  const byTopic = new Map<MemoryTopic, SharedMemoryItem[]>();
  for (const t of MEMORY_TOPICS) byTopic.set(t.key, []);
  for (const m of memories) {
    const arr = byTopic.get(m.topic) || [];
    arr.push(m);
    byTopic.set(m.topic, arr);
  }

  const pickFreeSpiral = (centerQ: number, centerR: number, seed: number): [number, number] => {
    if (!occupied.has(hexKey(centerQ, centerR))) return [centerQ, centerR];
    for (let ring = 1; ring <= 14; ring += 1) {
      const ringCells: Array<[number, number]> = [];
      let q = centerQ + HEX_DIRS[4][0] * ring;
      let r = centerR + HEX_DIRS[4][1] * ring;
      for (let side = 0; side < 6; side += 1) {
        const [dq, dr] = HEX_DIRS[side];
        for (let step = 0; step < ring; step += 1) {
          ringCells.push([q, r]);
          q += dq;
          r += dr;
        }
      }
      const offset = seed % ringCells.length;
      for (let i = 0; i < ringCells.length; i += 1) {
        const [cq, cr] = ringCells[(i + offset) % ringCells.length];
        if (!occupied.has(hexKey(cq, cr))) return [cq, cr];
      }
    }
    return [centerQ, centerR];
  };

  // Place real memory tiles first (highest importance & pinned at biome heart!)
  for (const topicMeta of MEMORY_TOPICS) {
    const list = [...(byTopic.get(topicMeta.key) || [])].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.importance !== b.importance) return b.importance - a.importance;
      return b.recallCount - a.recallCount;
    });
    const anchor = BIOME_ANCHORS[topicMeta.key];
    list.forEach((mem, idx) => {
      const seed = hashStr(mem.id);
      const [q, r] = pickFreeSpiral(anchor.q, anchor.r, seed + idx);
      occupied.add(hexKey(q, r));
      const baseDepth = 15 + mem.importance * 5 + Math.min(10, Math.floor(mem.recallCount / 2));
      const landmark: HexTileNode['landmark'] =
        mem.pinned
          ? 'beacon'
          : mem.importance === 3
          ? 'obelisk'
          : topicMeta.key === 'health' && idx % 2 === 0
          ? 'tree'
          : topicMeta.key === 'med_school' || topicMeta.key === 'preferences'
          ? idx % 2 === 0
            ? 'crystal'
            : 'none'
          : idx % 3 === 0
          ? 'spire'
          : 'none';
      nodes.push({
        kind: 'memory',
        id: mem.id,
        q,
        r,
        topic: mem.topic,
        memory: mem,
        elevation: (mem.pinned ? 8 : mem.importance === 3 ? 4 : 0) + (seed % 3),
        depth: baseDepth,
        stalactite: 14 + (seed % 26),
        landmark,
      });
    });
  }

  // Add subtle connecting terrain hexes between populated biomes so the archipelago feels rich & united
  const bridgeSeeds: Array<{ q: number; r: number; topic: MemoryTopic }> = [
    { q: 0, r: -1, topic: 'med_school' },
    { q: 0, r: 0, topic: 'projects' },
    { q: 1, r: -1, topic: 'med_school' },
    { q: 2, r: -1, topic: 'schedule_rules' },
    { q: -1, r: 0, topic: 'health' },
    { q: -2, r: 1, topic: 'health' },
    { q: -1, r: 2, topic: 'projects' },
    { q: 0, r: 3, topic: 'preferences' },
    { q: 1, r: 2, topic: 'people' },
    { q: 2, r: 1, topic: 'people' },
    { q: -2, r: 2, topic: 'facts_inventory' },
    { q: 1, r: -2, topic: 'med_school' },
    { q: -1, r: -2, topic: 'med_school' },
  ];

  for (const b of bridgeSeeds) {
    if (occupied.has(hexKey(b.q, b.r))) continue;
    occupied.add(hexKey(b.q, b.r));
    const seed = hashStr(`${b.q}:${b.r}`);
    nodes.push({
      kind: 'bridge',
      id: `bridge_${b.q}_${b.r}`,
      q: b.q,
      r: b.r,
      topic: b.topic,
      elevation: -3,
      depth: 10 + (seed % 6),
      stalactite: 10 + (seed % 18),
      landmark: 'none',
    });
  }

  return nodes;
}

function getIsoPoint(q: number, r: number, hexRadius: number): { x: number; y: number } {
  // Flat-ish pointy-top isometric hex grid with 0.56 vertical foreshortening for authentic 3D island perspective
  const x = hexRadius * Math.sqrt(3) * (q + r / 2);
  const y = hexRadius * 1.5 * r * 0.58;
  return { x, y };
}

function hexCorners(cx: number, cy: number, radius: number, squash = 0.58): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle) * squash]);
  }
  return pts;
}

function drawPolygon(
  ctx: CanvasRenderingContext2D,
  pts: Array<[number, number]>,
  fill: string | CanvasGradient,
  stroke?: string,
  lineWidth = 1
) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

export default function MemoryWorldCanvas({
  memories,
  stats,
  viewMode,
  selectedMemoryId,
  highlightedTopic,
  showStars,
  showPortal,
  zoom,
  resetSignal,
  onZoomChange,
  onSelectMemory,
  onSelectTopic,
}: MemoryWorldCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: -30, y: 12 });
  const [hoveredTile, setHoveredTile] = useState<{
    memory: SharedMemoryItem;
    x: number;
    y: number;
  } | null>(null);
  const [hoveredStar, setHoveredStar] = useState<MemoryTopic | null>(null);

  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const hoveredIdRef = useRef<string | null>(null);
  const projectedRef = useRef<ProjectedTile[]>([]);
  const starNodesRef = useRef<StarNodeScreen[]>([]);
  const draggingRef = useRef<{ active: boolean; startX: number; startY: number; origX: number; origY: number; moved: boolean }>({
    active: false,
    startX: 0,
    startY: 0,
    origX: 0,
    origY: 0,
    moved: false,
  });

  useEffect(() => {
    panRef.current = pan;
  }, [pan]);

  useEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);

  useEffect(() => {
    setPan({ x: -30, y: 12 });
  }, [resetSignal]);

  const nodes = useMemo(() => buildArchipelagoLayout(memories), [memories]);

  // Ambient twinkling cosmic stars (stable across renders)
  const bgStars = useMemo(() => {
    const arr: Array<{ x: number; y: number; r: number; phase: number; speed: number; tint: string; sparkle: boolean }> = [];
    const tints = ['#ffffff', '#e0f2fe', '#e9d5ff', '#a5f3fc', '#fde68a'];
    for (let i = 0; i < 210; i += 1) {
      const h = hashStr(`star_${i}`);
      arr.push({
        x: ((h % 10000) / 10000),
        y: (((h >> 5) % 10000) / 10000),
        r: 0.55 + ((h % 17) / 10),
        phase: (h % 628) / 100,
        speed: 0.7 + ((h % 15) / 10),
        tint: tints[h % tints.length],
        sparkle: i % 16 === 0,
      });
    }
    return arr;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    let rafId = 0;
    let width = container.clientWidth;
    let height = container.clientHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      if (!container || !canvas) return;
      width = container.clientWidth;
      height = container.clientHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(container);

    const draw = (timeMs: number) => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const t = timeMs / 1000;

      ctx.save();
      ctx.scale(dpr, dpr);

      // 1. Deep Cosmic Space Background
      const bgGrad = ctx.createRadialGradient(
        width * 0.52,
        height * 0.45,
        20,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.78
      );
      bgGrad.addColorStop(0, '#140c2e');
      bgGrad.addColorStop(0.45, '#090718');
      bgGrad.addColorStop(1, '#04040a');
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Soft indigo/cyan nebula clouds behind the island
      const neb1 = ctx.createRadialGradient(width * 0.46, height * 0.44, 10, width * 0.46, height * 0.44, Math.min(width, height) * 0.45);
      neb1.addColorStop(0, 'rgba(99, 102, 241, 0.14)');
      neb1.addColorStop(0.55, 'rgba(56, 189, 248, 0.05)');
      neb1.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = neb1;
      ctx.fillRect(0, 0, width, height);

      // 2. Twinkling Starfield
      for (const s of bgStars) {
        const sx = s.x * width;
        const sy = s.y * height;
        const alpha = 0.25 + 0.75 * (0.5 + 0.5 * Math.sin(t * s.speed + s.phase));
        ctx.globalAlpha = alpha;
        ctx.fillStyle = s.tint;
        if (s.sparkle) {
          const arm = s.r * 3.8;
          ctx.beginPath();
          ctx.moveTo(sx, sy - arm);
          ctx.lineTo(sx + s.r * 0.65, sy - s.r * 0.65);
          ctx.lineTo(sx + arm, sy);
          ctx.lineTo(sx + s.r * 0.65, sy + s.r * 0.65);
          ctx.lineTo(sx, sy + arm);
          ctx.lineTo(sx - s.r * 0.65, sy + s.r * 0.65);
          ctx.lineTo(sx - arm, sy);
          ctx.lineTo(sx - s.r * 0.65, sy - s.r * 0.65);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(sx, sy, s.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;

      const curZoom = zoomRef.current;
      const curPan = panRef.current;
      const cx = width * 0.5 + curPan.x;
      const cy = height * 0.52 + curPan.y;

      // 3. Swirling Purple Supernova Portal Ring (right flank, iconic Nebulearn centerpiece!)
      if (showPortal) {
        const px = cx + 275 * curZoom;
        const py = cy - 90 * curZoom;
        const pr = 92 * curZoom;

        const outerGlow = ctx.createRadialGradient(px, py, pr * 0.25, px, py, pr * 2.0);
        outerGlow.addColorStop(0, 'rgba(192, 132, 252, 0.22)');
        outerGlow.addColorStop(0.45, 'rgba(147, 51, 234, 0.24)');
        outerGlow.addColorStop(0.75, 'rgba(88, 28, 135, 0.08)');
        outerGlow.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = outerGlow;
        ctx.beginPath();
        ctx.arc(px, py, pr * 2.0, 0, Math.PI * 2);
        ctx.fill();

        // Swirling plasma arcs around the ring
        ctx.save();
        ctx.translate(px, py);
        for (let ringIdx = 0; ringIdx < 3; ringIdx += 1) {
          ctx.save();
          ctx.rotate(t * (0.28 + ringIdx * 0.14) * (ringIdx % 2 === 0 ? 1 : -1));
          const rRing = pr * (0.86 + ringIdx * 0.07);
          ctx.strokeStyle =
            ringIdx === 1 ? 'rgba(232, 121, 249, 0.65)' : 'rgba(168, 85, 247, 0.45)';
          ctx.lineWidth = (3.4 - ringIdx * 0.7) * curZoom;
          ctx.shadowColor = '#c084fc';
          ctx.shadowBlur = 18 * curZoom;
          ctx.setLineDash([22 * curZoom, 9 * curZoom, 46 * curZoom, 12 * curZoom]);
          ctx.beginPath();
          ctx.arc(0, 0, rRing, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
        ctx.setLineDash([]);
        ctx.shadowBlur = 0;

        // Luminous white-violet core star inside portal
        const corePulse = 1 + 0.12 * Math.sin(t * 2.6);
        const coreGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, 22 * curZoom * corePulse);
        coreGrad.addColorStop(0, 'rgba(255,255,255,0.95)');
        coreGrad.addColorStop(0.3, 'rgba(232,121,249,0.55)');
        coreGrad.addColorStop(1, 'rgba(147,51,234,0)');
        ctx.fillStyle = coreGrad;
        ctx.beginPath();
        ctx.arc(0, 0, 22 * curZoom * corePulse, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 4. Project & Painter-Sort All 3D Isometric Hex Tiles
      const hexR = 29 * curZoom;
      const floatWave = Math.sin(t * 1.15) * 3.5 * curZoom;
      const projected: ProjectedTile[] = nodes.map((node) => {
        const p = getIsoPoint(node.q, node.r, hexR);
        const localBob = Math.sin(t * 1.3 + node.q * 0.45 + node.r * 0.35) * 1.6 * curZoom;
        const isHovered = hoveredIdRef.current === node.id;
        const isSelected = selectedMemoryId === node.id;
        const lift = (node.elevation + (isHovered ? 8 : 0) + (isSelected ? 10 : 0)) * curZoom;
        const sx = cx + p.x;
        const sy = cy + p.y + floatWave + localBob - lift;
        return {
          node,
          sx,
          sy,
          radius: hexR * 0.96,
          sortKey: p.y + p.x * 0.001,
        };
      });

      projected.sort((a, b) => a.sortKey - b.sortKey);
      projectedRef.current = projected;

      // Compute biome centroid anchors for constellation leader lines
      const biomeCenters = new Map<MemoryTopic, { sumX: number; sumY: number; count: number }>();

      // Draw each 3D isometric hex prism back-to-front
      for (const item of projected) {
        const { node, sx, sy, radius } = item;
        const meta = MEMORY_TOPIC_MAP[node.topic];
        const isBridge = node.kind === 'bridge';
        const isSelected = selectedMemoryId === node.id;
        const isHovered = hoveredIdRef.current === node.id;
        const activeFilter = highlightedTopic || hoveredStar;
        const isDimmed = Boolean(activeFilter && node.topic !== activeFilter);

        if (!isBridge) {
          const prev = biomeCenters.get(node.topic) || { sumX: 0, sumY: 0, count: 0 };
          biomeCenters.set(node.topic, {
            sumX: prev.sumX + sx,
            sumY: prev.sumY + sy,
            count: prev.count + 1,
          });
        }

        ctx.save();
        if (isDimmed) ctx.globalAlpha = 0.24;
        else if (isBridge) ctx.globalAlpha = viewMode === 'tiles' ? 0.42 : 0.85;

        const topPts = hexCorners(sx, sy, radius, 0.58);
        const depth = node.depth * curZoom;
        const botPts: Array<[number, number]> = topPts.map(([x, y]) => [x, y + depth]);

        // Underside hanging crystalline/rock spire (Nebulearn floating island look!)
        if (node.stalactite > 0 && !isDimmed) {
          const spireLen = node.stalactite * curZoom;
          const tipX = sx + ((hashStr(node.id) % 7) - 3) * curZoom;
          const tipY = sy + depth + radius * 0.58 + spireLen;
          const underColorL =
            viewMode === 'tiles'
              ? 'rgba(203, 213, 225, 0.55)'
              : node.topic === 'med_school'
              ? 'rgba(186, 230, 253, 0.65)'
              : 'rgba(100, 116, 139, 0.55)';
          const underColorR =
            viewMode === 'tiles'
              ? 'rgba(148, 163, 184, 0.42)'
              : node.topic === 'med_school'
              ? 'rgba(125, 211, 252, 0.42)'
              : 'rgba(51, 65, 85, 0.52)';
          drawPolygon(ctx, [botPts[2], botPts[1], [tipX, tipY]], underColorL);
          drawPolygon(ctx, [botPts[1], botPts[0], [tipX, tipY]], underColorR);
          drawPolygon(ctx, [botPts[3], botPts[2], [tipX, tipY]], underColorR);
        }

        // 3D Extruded Side Walls (front-facing edges: 3->2, 2->1, 1->0)
        const wallLeftColor =
          viewMode === 'tiles'
            ? '#cbd5e1'
            : isBridge
            ? '#64748b'
            : meta.leftColor;
        const wallMidColor =
          viewMode === 'tiles'
            ? '#f1f5f9'
            : isBridge
            ? '#94a3b8'
            : meta.accentColor;
        const wallRightColor =
          viewMode === 'tiles'
            ? '#94a3b8'
            : isBridge
            ? '#475569'
            : meta.rightColor;

        drawPolygon(ctx, [topPts[3], topPts[2], botPts[2], botPts[3]], wallLeftColor);
        drawPolygon(ctx, [topPts[2], topPts[1], botPts[1], botPts[2]], wallMidColor);
        drawPolygon(ctx, [topPts[1], topPts[0], botPts[0], botPts[1]], wallRightColor);

        // Top Hex Surface
        const topGrad = ctx.createLinearGradient(sx - radius, sy - radius * 0.6, sx + radius, sy + radius * 0.6);
        if (viewMode === 'tiles') {
          topGrad.addColorStop(0, meta.topColor);
          topGrad.addColorStop(0.55, meta.color);
          topGrad.addColorStop(1, meta.accentColor);
        } else if (isBridge) {
          topGrad.addColorStop(0, '#dbeafe');
          topGrad.addColorStop(1, '#93c5fd');
        } else {
          topGrad.addColorStop(0, meta.topColor);
          topGrad.addColorStop(1, meta.color);
        }

        if (isSelected || isHovered) {
          ctx.shadowColor = meta.color;
          ctx.shadowBlur = (isSelected ? 22 : 14) * curZoom;
        }
        drawPolygon(
          ctx,
          topPts,
          topGrad,
          isSelected
            ? '#ffffff'
            : isHovered
            ? 'rgba(255,255,255,0.85)'
            : 'rgba(255,255,255,0.32)',
          isSelected ? 2.2 : 1
        );
        ctx.shadowBlur = 0;

        // Inner Biome Surface Details & 3D Mini Landmarks (Biome World mode!)
        if (viewMode === 'biome' && !isBridge) {
          // Subtle inner hex terrace
          const innerPts = hexCorners(sx, sy, radius * 0.72, 0.58);
          drawPolygon(ctx, innerPts, 'rgba(255,255,255,0.12)');

          if (node.landmark === 'beacon') {
            // Glowing Pinned Core Memory Crystal Spire + Halo
            const hSpire = 22 * curZoom;
            const pulse = 0.8 + 0.2 * Math.sin(t * 3 + node.q);
            ctx.fillStyle = meta.glowColor;
            ctx.beginPath();
            ctx.ellipse(sx, sy, radius * 0.44 * pulse, radius * 0.24 * pulse, 0, 0, Math.PI * 2);
            ctx.fill();

            drawPolygon(
              ctx,
              [
                [sx, sy - hSpire],
                [sx + 5.5 * curZoom, sy - 6 * curZoom],
                [sx, sy],
                [sx - 5.5 * curZoom, sy - 6 * curZoom],
              ],
              '#ffffff',
              meta.color,
              1
            );
          } else if (node.landmark === 'obelisk' || node.landmark === 'crystal') {
            const hOb = (node.landmark === 'obelisk' ? 16 : 11) * curZoom;
            drawPolygon(
              ctx,
              [
                [sx, sy - hOb],
                [sx + 4 * curZoom, sy - 2 * curZoom],
                [sx, sy + 1 * curZoom],
              ],
              '#ffffff'
            );
            drawPolygon(
              ctx,
              [
                [sx, sy - hOb],
                [sx - 4 * curZoom, sy - 2 * curZoom],
                [sx, sy + 1 * curZoom],
              ],
              meta.accentColor
            );
          } else if (node.landmark === 'tree') {
            ctx.fillStyle = '#065f46';
            ctx.fillRect(sx - 1.5 * curZoom, sy - 7 * curZoom, 3 * curZoom, 7 * curZoom);
            ctx.fillStyle = '#34d399';
            ctx.beginPath();
            ctx.arc(sx, sy - 10 * curZoom, 6 * curZoom, 0, Math.PI * 2);
            ctx.fill();
          } else if (node.landmark === 'spire') {
            ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
            ctx.beginPath();
            ctx.arc(sx, sy, 5 * curZoom, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#fef08a';
            ctx.beginPath();
            ctx.arc(sx, sy - 2 * curZoom, 2.5 * curZoom, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // In Topic Tiles mode, add tiny crisp white star dot on pinned/core tiles
        if (viewMode === 'tiles' && node.memory?.pinned) {
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(sx, sy, 3.2 * curZoom, 0, Math.PI * 2);
          ctx.fill();
        }

        ctx.restore();
      }

      // 5. Constellation Star Nodes & Leader Lines Around the Island (matching 00:00–00:06!)
      const nextStarNodes: StarNodeScreen[] = [];
      if (showStars && viewMode === 'biome' && stats && width >= 680) {
        const activeTopics = stats.topicDistribution.filter((d) => d.count > 0);
        const leftItems = activeTopics.filter((_, i) => i % 2 === 0);
        const rightItems = activeTopics.filter((_, i) => i % 2 === 1);

        const layoutSide = (items: typeof activeTopics, align: 'left' | 'right') => {
          items.forEach((item, idx) => {
            const center = biomeCenters.get(item.topic);
            if (!center || center.count === 0) return;
            const anchorX = center.sumX / center.count;
            const anchorY = center.sumY / center.count;
            const spreadH = Math.min(height * 0.62, Math.max(240, items.length * 82));
            const startY = height * 0.52 - spreadH / 2 + 28;
            const stepY = items.length > 1 ? spreadH / (items.length - 1) : 0;
            const starY = startY + idx * stepY;
            const starX = align === 'left' ? Math.max(150, width * 0.16) : Math.min(width - 150, width * 0.84);

            nextStarNodes.push({
              topic: item.topic,
              label: item.label,
              subline: `${item.starTier} · ${item.count} ${item.count === 1 ? 'MEMORY' : 'MEMORIES'} · ${item.recalls} RECALLS`,
              color: item.color,
              starX,
              starY,
              anchorX,
              anchorY,
              align,
            });
          });
        };

        layoutSide(leftItems, 'left');
        layoutSide(rightItems, 'right');

        for (const sn of nextStarNodes) {
          const isHot = highlightedTopic === sn.topic || hoveredStar === sn.topic;
          ctx.save();
          ctx.globalAlpha = highlightedTopic && highlightedTopic !== sn.topic ? 0.3 : 1;

          // Subtle horizontal + angled leader line connecting star to biome
          const elbowX = sn.align === 'left' ? sn.starX + 44 : sn.starX - 44;
          ctx.strokeStyle = isHot ? sn.color : 'rgba(226, 232, 240, 0.24)';
          ctx.lineWidth = isHot ? 1.5 : 1;
          ctx.beginPath();
          ctx.moveTo(sn.starX, sn.starY);
          ctx.lineTo(elbowX, sn.starY);
          ctx.lineTo(sn.anchorX, sn.anchorY);
          ctx.stroke();

          // Glowing 4-point Constellation Star emblem
          const starSize = isHot ? 9 : 6.5;
          ctx.shadowColor = sn.color;
          ctx.shadowBlur = isHot ? 18 : 10;
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.moveTo(sn.starX, sn.starY - starSize);
          ctx.lineTo(sn.starX + starSize * 0.28, sn.starY - starSize * 0.28);
          ctx.lineTo(sn.starX + starSize, sn.starY);
          ctx.lineTo(sn.starX + starSize * 0.28, sn.starY + starSize * 0.28);
          ctx.lineTo(sn.starX, sn.starY + starSize);
          ctx.lineTo(sn.starX - starSize * 0.28, sn.starY + starSize * 0.28);
          ctx.lineTo(sn.starX - starSize, sn.starY);
          ctx.lineTo(sn.starX - starSize * 0.28, sn.starY - starSize * 0.28);
          ctx.closePath();
          ctx.fill();
          ctx.shadowBlur = 0;

          // Crisp Nebula-style label + monospace subtitle
          const textX = sn.align === 'left' ? sn.starX - 14 : sn.starX + 14;
          ctx.textAlign = sn.align === 'left' ? 'right' : 'left';
          ctx.font = '700 12px Inter, system-ui, sans-serif';
          ctx.fillStyle = isHot ? '#ffffff' : '#e2e8f0';
          ctx.fillText(sn.label, textX, sn.starY - 2);

          ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
          ctx.fillStyle = isHot ? sn.color : 'rgba(148, 163, 184, 0.85)';
          ctx.fillText(sn.subline, textX, sn.starY + 11);

          ctx.restore();
        }
      }
      starNodesRef.current = nextStarNodes;

      ctx.restore();
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  }, [bgStars, highlightedTopic, hoveredStar, nodes, selectedMemoryId, showPortal, showStars, stats, viewMode]);

  const hitTestTile = (clientX: number, clientY: number): ProjectedTile | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;

    // Reverse painter order (front-most tiles first!)
    const list = projectedRef.current;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      if (item.node.kind !== 'memory' || !item.node.memory) continue;
      const dx = (mx - item.sx) / item.radius;
      const dy = (my - item.sy) / (item.radius * 0.62);
      if (dx * dx + dy * dy <= 0.92) {
        return item;
      }
    }
    return null;
  };

  const hitTestStar = (clientX: number, clientY: number): MemoryTopic | null => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const mx = clientX - rect.left;
    const my = clientY - rect.top;
    for (const sn of starNodesRef.current) {
      const inStar = Math.hypot(mx - sn.starX, my - sn.starY) <= 18;
      const inLabel =
        sn.align === 'left'
          ? mx >= sn.starX - 180 && mx <= sn.starX + 12 && Math.abs(my - sn.starY) <= 18
          : mx >= sn.starX - 12 && mx <= sn.starX + 180 && Math.abs(my - sn.starY) <= 18;
      if (inStar || inLabel) return sn.topic;
    }
    return null;
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    draggingRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: panRef.current.x,
      origY: panRef.current.y,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingRef.current.active) {
      const dx = e.clientX - draggingRef.current.startX;
      const dy = e.clientY - draggingRef.current.startY;
      if (Math.hypot(dx, dy) > 4) draggingRef.current.moved = true;
      setPan({ x: draggingRef.current.origX + dx, y: draggingRef.current.origY + dy });
      return;
    }

    const starHit = hitTestStar(e.clientX, e.clientY);
    if (starHit) {
      setHoveredStar(starHit);
      hoveredIdRef.current = null;
      setHoveredTile(null);
      return;
    }
    if (hoveredStar) setHoveredStar(null);

    const hit = hitTestTile(e.clientX, e.clientY);
    if (hit?.node.memory) {
      hoveredIdRef.current = hit.node.id;
      const rect = canvasRef.current?.getBoundingClientRect();
      setHoveredTile({
        memory: hit.node.memory,
        x: e.clientX - (rect?.left || 0),
        y: e.clientY - (rect?.top || 0),
      });
    } else {
      hoveredIdRef.current = null;
      setHoveredTile(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const wasMoved = draggingRef.current.moved;
    draggingRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (wasMoved) return;

    const starHit = hitTestStar(e.clientX, e.clientY);
    if (starHit) {
      onSelectTopic(highlightedTopic === starHit ? null : starHit);
      return;
    }

    const hit = hitTestTile(e.clientX, e.clientY);
    if (hit?.node.memory) {
      onSelectMemory(hit.node.memory);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.1 : -0.1;
    const next = Math.min(2.1, Math.max(0.55, Number((zoomRef.current + delta).toFixed(2))));
    onZoomChange(next);
  };

  return (
    <div ref={containerRef} className="relative w-full h-full overflow-hidden select-none">
      <canvas
        ref={canvasRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          hoveredIdRef.current = null;
          setHoveredTile(null);
          setHoveredStar(null);
        }}
        onWheel={handleWheel}
        className={`w-full h-full block ${
          hoveredTile || hoveredStar ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'
        }`}
      />

      {/* Crisp Glass Hover Tooltip */}
      {hoveredTile && (
        <div
          className="pointer-events-none absolute z-30 max-w-xs rounded-xl bg-[#0B0D18]/92 backdrop-blur-md border border-white/15 px-3 py-2 shadow-2xl shadow-purple-950/60"
          style={{
            left: Math.min(
              (containerRef.current?.clientWidth || 600) - 270,
              Math.max(12, hoveredTile.x + 16)
            ),
            top: Math.max(16, hoveredTile.y - 78),
          }}
        >
          <div className="flex items-center gap-1.5 text-[10px] font-semibold">
            <span
              className="h-2 w-2 rounded-full shrink-0"
              style={{ backgroundColor: MEMORY_TOPIC_MAP[hoveredTile.memory.topic]?.color }}
            />
            <span style={{ color: MEMORY_TOPIC_MAP[hoveredTile.memory.topic]?.color }}>
              {MEMORY_TOPIC_MAP[hoveredTile.memory.topic]?.label}
            </span>
            <span className="text-zinc-500">·</span>
            <span className="text-zinc-400">
              {MEMORY_SOURCE_LABELS[hoveredTile.memory.sourceAi]?.label}
            </span>
            {hoveredTile.memory.pinned && (
              <span className="ml-auto px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[9px]">
                CORE
              </span>
            )}
          </div>
          <div className="text-xs font-bold text-white mt-0.5 line-clamp-1">
            {hoveredTile.memory.title}
          </div>
          <div className="text-[11px] text-zinc-300 mt-0.5 line-clamp-2 leading-snug">
            {hoveredTile.memory.content}
          </div>
          <div className="text-[9.5px] text-zinc-500 mt-1 font-mono">
            Click tile to inspect or edit · {hoveredTile.memory.recallCount} AI recalls
          </div>
        </div>
      )}
    </div>
  );
}
