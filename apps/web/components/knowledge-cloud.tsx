"use client";

import { Canvas, ThreeEvent, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import * as THREE from "three";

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

const KIND_COLOR: Record<string, string> = {
  post: "#0a0a0a",
  quote: "#c1121f",
  reply: "#5c5a54",
  repost: "#8a8680",
  like_signal: "#a39e94",
};

function colorFor(p: CloudParticle) {
  return KIND_COLOR[p.kind] ?? "#0a0a0a";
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
  const visible = useMemo(
    () =>
      particles.filter((p) => {
        if (filterMentor !== "all" && p.mentorHandle !== filterMentor) return false;
        if (filterKind !== "all" && p.kind !== filterKind) return false;
        return true;
      }),
    [particles, filterMentor, filterKind],
  );

  useFrame((_, delta) => {
    if (!group.current) return;
    group.current.rotation.y += delta * 0.08;
  });

  return (
    <group ref={group}>
      {visible.map((p) => {
        const active = p.id === selectedId;
        const hovered = p.id === hoverId;
        const scale = active ? 1.85 : hovered ? 1.45 : p.hasMedia ? 1.15 : 1;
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
            <sphereGeometry args={[0.07, 12, 12]} />
            <meshStandardMaterial
              color={active ? "#c1121f" : colorFor(p)}
              roughness={0.5}
              metalness={0.02}
            />
          </mesh>
        );
      })}
    </group>
  );
}

function DriftLight({ target }: { target: MutableRefObject<THREE.Group | null> }) {
  useFrame(({ clock }) => {
    if (!target.current) return;
    const t = clock.elapsedTime * 0.25;
    target.current.position.x = Math.sin(t) * 2.2;
    target.current.position.z = Math.cos(t) * 2.2;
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
    <div className="h-[min(62vh,560px)] w-full border border-ink/25 bg-white/40">
      <Canvas
        camera={{ position: [0, 1.2, 7.5], fov: 48 }}
        dpr={[1, 1.75]}
        onPointerMissed={() => onSelect(null)}
      >
        <color attach="background" args={["#f2f0ea"]} />
        <ambientLight intensity={0.85} />
        <directionalLight position={[4, 6, 2]} intensity={0.65} />
        <group ref={lightRef}>
          <pointLight color="#c1121f" intensity={0.55} distance={10} />
        </group>
        <DriftLight target={lightRef} />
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
          minDistance={4}
          maxDistance={14}
          autoRotate={false}
        />
      </Canvas>
    </div>
  );
}
