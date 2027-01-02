import { useEffect } from "react";
import { Image, StyleSheet, View, useWindowDimensions } from "react-native";
import Animated, { Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Circle, Defs, Ellipse, G, Path, RadialGradient, Stop } from "react-native-svg";

// A realistic, slowly rotating 3D Earth for the login background, in the upper-right corner.
// The planet is a seamless world texture scrolling inside a circle, with sphere shading,
// a blue atmosphere and glow on top so it reads as a lit globe. Thin orbit lines link it to
// small customer icons. It sits behind the form and never takes touches.

const EARTH = require("../../assets/login-earth.jpg");
const ROTATION_MS = 90000; // one full turn: slow and calm

// Orbit rings around the globe: size as a fraction of the globe diameter, tilt in degrees,
// and where the customer icons sit on each ring (angle along the ring, in degrees).
const ORBITS = [
  { rx: 0.66, ry: 0.24, tilt: 24, nodes: [120] },
  { rx: 0.62, ry: 0.2, tilt: 62, nodes: [45, 90] },
  { rx: 0.6, ry: 0.18, tilt: -28, nodes: [100, 240] },
];

function orbitPoint(cx: number, cy: number, D: number, orbit: (typeof ORBITS)[number], angle: number) {
  const t = (angle * Math.PI) / 180;
  const tilt = (orbit.tilt * Math.PI) / 180;
  const x = orbit.rx * D * Math.cos(t);
  const y = orbit.ry * D * Math.sin(t);
  return { x: cx + x * Math.cos(tilt) - y * Math.sin(tilt), y: cy + x * Math.sin(tilt) + y * Math.cos(tilt) };
}

function PersonNode({ x, y, r }: { x: number; y: number; r: number }) {
  return (
    <G>
      <Circle cx={x} cy={y} r={r * 1.55} fill="#3d7bff" opacity={0.22} />
      <Circle cx={x} cy={y} r={r} fill="#1d4fd8" stroke="#cfe6ff" strokeOpacity={0.9} strokeWidth={1.3} />
      <Circle cx={x} cy={y - r * 0.24} r={r * 0.28} fill="#ffffff" />
      <Path d={`M${x - r * 0.5} ${y + r * 0.58} a${r * 0.5} ${r * 0.42} 0 0 1 ${r} 0 Z`} fill="#ffffff" />
    </G>
  );
}

export function LoginGlobe() {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();

  // Responsive size, capped on tablets. The globe hangs off the top-right corner and ends
  // above the logo text, so it never sits over the login content.
  const D = Math.round(Math.min(Math.max(width * 0.64, 200), 330));
  const cx = width - D * 0.2;
  const cy = insets.top + 122 - D / 2;
  const S = D * 2; // drawing area for the glow, orbits and icons around the globe
  const left = cx - S / 2;
  const top = cy - S / 2;
  const gc = S / 2; // globe centre inside the drawing area
  const nodeR = Math.max(10, Math.round(D * 0.052));

  const spin = useSharedValue(0);
  const breathe = useSharedValue(0);
  useEffect(() => {
    spin.value = withRepeat(withTiming(1, { duration: ROTATION_MS, easing: Easing.linear }), -1, false);
    breathe.value = withRepeat(withTiming(1, { duration: 3600, easing: Easing.inOut(Easing.sin) }), -1, true);
  }, [spin, breathe]);

  // Earth turns west to east, so the surface drifts left to right. The texture is two copies
  // side by side; moving one copy's width and starting over is seamless.
  const spinStyle = useAnimatedStyle(() => ({ transform: [{ translateX: -2 * D + spin.value * 2 * D }] }));
  const glowStyle = useAnimatedStyle(() => ({ opacity: 0.75 + breathe.value * 0.25 }));

  const nodes = ORBITS.flatMap((orbit) => orbit.nodes.map((angle) => orbitPoint(gc, gc, D, orbit, angle)));

  return (
    <View pointerEvents="none" style={[styles.wrap, { left, top, width: S, height: S }]}>
      {/* Electric-blue glow and the orbit rings, behind the planet. */}
      <Animated.View style={[StyleSheet.absoluteFill, glowStyle]}>
        <Svg width={S} height={S}>
          <Defs>
            <RadialGradient id="earthHalo" cx="50%" cy="50%" r="50%">
              <Stop offset="0.3" stopColor="#3d7bff" stopOpacity={0.55} />
              <Stop offset="0.48" stopColor="#3d7bff" stopOpacity={0.22} />
              <Stop offset="0.75" stopColor="#3d7bff" stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Circle cx={gc} cy={gc} r={S / 2} fill="url(#earthHalo)" />
          {ORBITS.map((orbit) => (
            <Ellipse
              key={orbit.tilt}
              cx={gc}
              cy={gc}
              rx={orbit.rx * D}
              ry={orbit.ry * D}
              rotation={orbit.tilt}
              originX={gc}
              originY={gc}
              fill="none"
              stroke="#8fdcff"
              strokeOpacity={0.4}
              strokeWidth={1}
            />
          ))}
        </Svg>
      </Animated.View>

      {/* The planet: rotating texture clipped to a circle, then shading and atmosphere on top. */}
      <View style={[styles.globe, { left: gc - D / 2, top: gc - D / 2, width: D, height: D, borderRadius: D / 2 }]}>
        <Animated.View style={[styles.textureRow, { width: D * 4, height: D }, spinStyle]}>
          <Image source={EARTH} style={{ width: D * 2, height: D }} resizeMode="stretch" fadeDuration={0} />
          <Image source={EARTH} style={{ width: D * 2, height: D }} resizeMode="stretch" fadeDuration={0} />
        </Animated.View>
        <Svg width={D} height={D} style={StyleSheet.absoluteFill}>
          <Defs>
            <RadialGradient id="earthShade" cx="38%" cy="34%" r="66%">
              <Stop offset="0.45" stopColor="#020619" stopOpacity={0} />
              <Stop offset="0.8" stopColor="#020619" stopOpacity={0.5} />
              <Stop offset="1" stopColor="#020619" stopOpacity={0.85} />
            </RadialGradient>
            <RadialGradient id="earthShine" cx="32%" cy="28%" r="42%">
              <Stop offset="0" stopColor="#ffffff" stopOpacity={0.26} />
              <Stop offset="1" stopColor="#ffffff" stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="earthAtmosphere" cx="50%" cy="50%" r="50%">
              <Stop offset="0.8" stopColor="#4da3ff" stopOpacity={0} />
              <Stop offset="0.95" stopColor="#4da3ff" stopOpacity={0.45} />
              <Stop offset="1" stopColor="#a8e4ff" stopOpacity={0.9} />
            </RadialGradient>
          </Defs>
          <Circle cx={D / 2} cy={D / 2} r={D / 2} fill="#1e5bff" opacity={0.14} />
          <Circle cx={D / 2} cy={D / 2} r={D / 2} fill="url(#earthShade)" />
          <Circle cx={D / 2} cy={D / 2} r={D / 2} fill="url(#earthShine)" />
          <Circle cx={D / 2} cy={D / 2} r={D / 2} fill="url(#earthAtmosphere)" />
        </Svg>
      </View>

      {/* Connection lines and customer icons, in front of the planet. */}
      <Svg width={S} height={S} style={StyleSheet.absoluteFill}>
        <Circle cx={gc} cy={gc} r={D / 2 + 1.5} fill="none" stroke="#8fe3ff" strokeOpacity={0.55} strokeWidth={1.2} />
        {nodes.map((node, index) => {
          const dx = node.x - gc;
          const dy = node.y - gc;
          const length = Math.hypot(dx, dy) || 1;
          const tx = gc + (dx / length) * D * 0.36;
          const ty = gc + (dy / length) * D * 0.36;
          const mx = (node.x + tx) / 2 + (-dy / length) * D * 0.06;
          const my = (node.y + ty) / 2 + (dx / length) * D * 0.06;
          return (
            <G key={index}>
              <Path d={`M${tx} ${ty} Q${mx} ${my} ${node.x} ${node.y}`} fill="none" stroke="#a6ecff" strokeOpacity={0.6} strokeWidth={1} />
              <Circle cx={tx} cy={ty} r={2.2} fill="#ffffff" />
            </G>
          );
        })}
        {nodes.map((node, index) => (
          <PersonNode key={index} x={node.x} y={node.y} r={nodeR} />
        ))}
      </Svg>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute" },
  globe: { position: "absolute", overflow: "hidden", backgroundColor: "#06194d" },
  textureRow: { flexDirection: "row" },
});
