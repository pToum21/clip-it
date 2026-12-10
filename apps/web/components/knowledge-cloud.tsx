"use client";

import { Canvas, ThreeEvent, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import * as THREE from "three";
import { KIND_COLOR } from "@/components/knowledge-kind-colors";

export type CloudParticle = {
  id: string;
  mentorHandle: string;
  kind: string;
  text: string | null;
  hasMedia: boolean;
  whyTag: string | null;
  whyReason: string | null;
  parentText: string | null;
  metrics: {
    likeCount?: number;
    replyCount?: number;
    repostCount?: number;
    quoteCount?: number;
    impressionCount?: number;
  };
  createdAtOnX: string | null;
  ingestedAt: string;
  position: [number, number, number];
};

export { KIND_COLOR };

const KIND_HUE: Record<string, number> = {
  post: 217,
  quote: 350,
  reply: 172,
  repost: 280,
  like_signal: 38,
};

function hash01(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function colorFor(p: CloudParticle) {
  const baseHue = KIND_HUE[p.kind] ?? 210;
  const mentorShift = (hash01(p.mentorHandle) - 0.5) * 28;
  const hue = (baseHue + mentorShift + 360) % 360;
  const sat = p.hasMedia ? 0.86 : 0.74;
  const light = p.hasMedia ? 0.58 : 0.52;
  return new THREE.Color().setHSL(hue / 360, sat, light);
}

function engagementScale(p: CloudParticle) {
  const likes = p.metrics.likeCount ?? 0;
  const replies = p.metrics.replyCount ?? 0;
  const reposts = p.metrics.repostCount ?? 0;
  const score = Math.log10(1 + likes + replies * 2 + reposts);
  return 0.9 + Math.min(1.6, score * 0.42) + (p.hasMedia ? 0.2 : 0);
}

function ParticleField({
  particles,
  selectedId,
  hoverId,
  onSelect,
  onHover,
  filterMentor,
  filterKind,
}: {
  particles: CloudParticle[];
  selectedId: string | null;
  hoverId: string | null;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
  filterMentor: string | "all";
  filterKind: string | "all";
}) {
  const group = useRef<THREE.Group>(null);
  const mats = useRef<Map<string, THREE.MeshStandardMaterial>>(new Map());
  const visible = useMemo(
    () =>
      particles.filter((p) => {
        if (filterMentor !== "all" && p.mentorHandle !== filterMentor) return false;
        if (filterKind !== "all" && p.kind !== filterKind) return false;
        return true;
      }),
    [particles, filterMentor, filterKind],
  );

  useFrame(({ clock }, delta) => {
    if (!group.current) return;
    group.current.rotation.y += delta * 0.06;
    const t = clock.elapsedTime;
    for (const p of visible) {
      const mat = mats.current.get(p.id);
      if (!mat) continue;
      const active = p.id === selectedId;
      const hovered = p.id === hoverId;
      const pulse = 0.12 + Math.sin(t * 2.1 + hash01(p.id) * 12) * 0.08;
      mat.emissiveIntensity = active ? 0.75 : hovered ? 0.42 : pulse;
    }
  });

  return (
    <group ref={group}>
      {visible.map((p) => {
        const active = p.id === selectedId;
        const hovered = p.id === hoverId;
        const base = engagementScale(p);
        const scale = active ? base * 1.7 : hovered ? base * 1.35 : base;
        const col = colorFor(p);
        return (
          <mesh
            key={p.id}
            position={p.position}
            scale={scale}
            onClick={(e: ThreeEvent<MouseEvent>) => {
              e.stopPropagation();
              onSelect(p.id === selectedId ? null : p.id);
            }}
            onPointerOver={(e: ThreeEvent<PointerEvent>) => {
              e.stopPropagation();
              onHover(p.id);
              document.body.style.cursor = "pointer";
            }}
            onPointerOut={() => {
              onHover(null);
              document.body.style.cursor = "auto";
            }}
          >
            <sphereGeometry args={[0.085, 16, 16]} />
            <meshStandardMaterial
              ref={(m) => {
                if (m) mats.current.set(p.id, m);
                else mats.current.delete(p.id);
              }}
              color={active ? "#fbbf24" : col}
              emissive={active ? "#f59e0b" : col}
              emissiveIntensity={0.18}
              roughness={0.28}
              metalness={0.18}
              transparent
              opacity={active || hovered ? 1 : 0.92}
            />
          </mesh>
        );
      })}
    </group>
  );
}

function DustField() {
  const positions = useMemo(() => {
    const arr = new Float32Array(240 * 3);
    for (let i = 0; i < 240; i++) {
      const r = 2.2 + Math.random() * 5.5;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(2 * Math.random() - 1);
      arr[i * 3] = r * Math.sin(phi) * Math.cos(theta);
      arr[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta) * 0.65;
      arr[i * 3 + 2] = r * Math.cos(phi);
    }
    return arr;
  }, []);
  const ref = useRef<THREE.Points>(null);
  useFrame((_, delta) => {
    if (ref.current) ref.current.rotation.y += delta * 0.02;
  });
  return (
    <points ref={ref}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      <pointsMaterial size={0.035} color="#94a3b8" transparent opacity={0.55} sizeAttenuation />
    </points>
  );
}

function DriftLight({ target }: { target: MutableRefObject<THREE.Group | null> }) {
  useFrame(({ clock }) => {
    if (!target.current) return;
    const t = clock.elapsedTime * 0.28;
    target.current.position.x = Math.sin(t) * 2.6;
    target.current.position.y = 0.4 + Math.cos(t * 0.7) * 0.5;
    target.current.position.z = Math.cos(t) * 2.6;
  });
  return null;
}

export function KnowledgeCloud({
  particles,
  selectedId,
  onSelect,
  filterMentor,
  filterKind,
}: {
  particles: CloudParticle[];
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  filterMentor: string | "all";
  filterKind: string | "all";
}) {
  const [hoverId, setHoverId] = useState<string | null>(null);
  const lightRef = useRef<THREE.Group>(null);

  return (
    <div className="knowledge-cloud-shell h-[min(68vh,620px)] w-full border border-ink/30 overflow-hidden relative">
      <div className="pointer-events-none absolute inset-0 z-[1] knowledge-cloud-vignette" />
      <Canvas
        camera={{ position: [0, 1.8, 9.4], fov: 46 }}
        dpr={[1, 1.75]}
        onPointerMissed={() => onSelect(null)}
      >
        <color attach="background" args={["#12141a"]} />
        <fog attach="fog" args={["#12141a", 10, 22]} />
        <ambientLight intensity={0.55} />
        <directionalLight position={[5, 7, 3]} intensity={0.9} color="#e2e8f0" />
        <hemisphereLight args={["#7dd3fc", "#1e1b4b", 0.45]} />
        <group ref={lightRef}>
          <pointLight color="#f43f5e" intensity={1.1} distance={14} />
          <pointLight color="#38bdf8" intensity={0.85} distance={12} position={[1.2, 0.4, -1]} />
          <pointLight color="#a855f7" intensity={0.55} distance={10} position={[-1, -0.3, 1]} />
        </group>
        <DriftLight target={lightRef} />
        <DustField />
        <ParticleField
          particles={particles}
          selectedId={selectedId}
          hoverId={hoverId}
          onSelect={onSelect}
          onHover={setHoverId}
          filterMentor={filterMentor}
          filterKind={filterKind}
        />
        <OrbitControls
          enablePan={false}
          minDistance={5.5}
          maxDistance={16}
          autoRotate
          autoRotateSpeed={0.35}
        />
      </Canvas>
    </div>
  );
}
