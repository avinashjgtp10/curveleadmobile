import React, { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, DimensionValue, Pressable, PressableProps, StyleProp, Text, TextProps, View, ViewStyle } from "react-native";
import Animated, {
  Easing, SharedValue, cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withRepeat, withSequence, withTiming,
} from "react-native-reanimated";

/**
 * Shared animation building blocks. Every one-off animation stays between 80 and 700 ms (a staggered entrance included:
 * its last card finishes by 680 ms); only pulses and skeleton loaders loop. Everything here animates transform/opacity on
 * the UI thread, and turns itself off when the phone's "Reduce motion" setting is on.
 */
export const MOTION = {
  press: 90,
  release: 160,
  enter: 320,
  stagger: 45,
  /** Cards after this many start together, so a long list never waits on its tail. */
  maxStagger: 8,
  countUp: 600,
  pulse: 700,
} as const;

const EASE_OUT = Easing.out(Easing.cubic);
const EASE_IN_OUT = Easing.inOut(Easing.ease);

// One subscription to the system setting for the whole app, instead of one per animated row.
let reduceMotion: boolean | null = null;
let subscribed = false;
const listeners = new Set<() => void>();
function setReduceMotion(value: boolean) {
  if (value === reduceMotion) return;
  reduceMotion = value;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!subscribed) {
    subscribed = true;
    AccessibilityInfo.isReduceMotionEnabled().then(setReduceMotion).catch(() => {});
    AccessibilityInfo.addEventListener("reduceMotionChanged", setReduceMotion);
  }
  return () => { listeners.delete(listener); };
}

/** True while the phone asks for reduced motion. Follows the setting live, without reopening the app. */
export function useReduceMotion() {
  // Reanimated knows the setting synchronously at start-up, so the first frame is already right.
  const initial = useReducedMotion();
  if (reduceMotion === null) reduceMotion = initial;
  return useSyncExternalStore(subscribe, () => reduceMotion ?? initial);
}

// ---------------------------------------------------------------------------------------------------------------------
// Staggered entrance

type EntranceState = { open: boolean; done: boolean; next: number };
export type EntranceGroup = React.MutableRefObject<EntranceState>;

/**
 * Cards play their entrance only during the first moment after the screen's data is first ready, once per screen.
 * Rows that mount later (scrolling a virtualized list, loading more, a refresh, coming back to the tab) appear at once,
 * so scrolling never replays animations.
 */
export function useEntranceGroup(ready: boolean): EntranceGroup {
  const group = useRef<EntranceState>({ open: false, done: false, next: 0 });
  // Opened during render, so the cards rendered in this same pass see it.
  if (ready && !group.current.done) group.current.open = true;
  useEffect(() => {
    if (!ready || group.current.done) return;
    const timer = setTimeout(() => { group.current.open = false; group.current.done = true; }, MOTION.maxStagger * MOTION.stagger + MOTION.enter + 200);
    return () => clearTimeout(timer);
  }, [ready]);
  return group;
}

/** Fades and lifts its content in, a little after the card before it in the same group. */
export function Entrance({ group, style, children }: { group: EntranceGroup; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const reduce = useReduceMotion();
  // Decided once, when the card mounts.
  const [delay] = useState(() => {
    const state = group.current;
    if (!state.open || reduce) return -1;
    return Math.min(state.next++, MOTION.maxStagger) * MOTION.stagger;
  });
  // Most cards (every list row after the first screenful, later pages, refreshes) don't animate: they get a plain
  // View and never set up an animation, which keeps long lists light while scrolling.
  if (delay < 0) return <View style={style}>{children}</View>;
  return <EntranceAnimated delay={delay} style={style}>{children}</EntranceAnimated>;
}

function EntranceAnimated({ delay, style, children }: { delay: number; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withDelay(delay, withTiming(1, { duration: MOTION.enter, easing: EASE_OUT }));
  }, [delay, progress]);
  const animated = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateY: (1 - progress.value) * 12 }],
  }));
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

// ---------------------------------------------------------------------------------------------------------------------
// Press feedback

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

type PressableScaleProps = Omit<PressableProps, "style"> & {
  style?: StyleProp<ViewStyle>;
  /** How far it shrinks while held (1 = not at all). */
  scaleTo?: number;
  /** Optional dimming while held, for controls that already dimmed when pressed. */
  pressedOpacity?: number;
};

/** A Pressable that dips slightly while held and springs back on release. With reduced motion it only dims (if asked to). */
export function PressableScale({ style, scaleTo = 0.96, pressedOpacity = 1, onPressIn, onPressOut, ...props }: PressableScaleProps) {
  const reduce = useReduceMotion();
  const pressed = useSharedValue(0);
  const scaleTarget = reduce ? 1 : scaleTo;
  const dims = pressedOpacity < 1;
  const animated = useAnimatedStyle(() => {
    const scale = { transform: [{ scale: 1 - (1 - scaleTarget) * pressed.value }] };
    return dims ? { ...scale, opacity: 1 - (1 - pressedOpacity) * pressed.value } : scale;
  });
  return (
    <AnimatedPressable
      {...props}
      style={[style, animated]}
      onPressIn={(event) => { pressed.value = withTiming(1, { duration: reduce ? 0 : MOTION.press, easing: EASE_OUT }); onPressIn?.(event); }}
      onPressOut={(event) => { pressed.value = withTiming(0, { duration: reduce ? 0 : MOTION.release, easing: EASE_OUT }); onPressOut?.(event); }}
    />
  );
}

// ---------------------------------------------------------------------------------------------------------------------
// Count-up numbers

/**
 * The number to show while counting up to `value`: from 0 the first time, then from whatever is on screen to the new
 * value (e.g. after changing the period). Shows the exact value at once with reduced motion.
 */
export function useCountUp(value: number, duration: number = MOTION.countUp) {
  const reduce = useReduceMotion();
  const target = Number.isFinite(value) ? value : 0;
  const [shown, setShown] = useState(reduce ? target : 0);
  const current = useRef(shown);
  useEffect(() => {
    if (reduce) { current.current = target; setShown(target); return; }
    const from = current.current;
    if (from === target) { setShown(target); return; }
    const start = Date.now();
    let frame = 0;
    const tick = () => {
      const t = Math.min(1, (Date.now() - start) / duration);
      const next = t >= 1 ? target : from + (target - from) * (1 - Math.pow(1 - t, 3));
      current.current = next;
      setShown(t >= 1 ? target : Math.round(next));
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, reduce, duration]);
  return shown;
}

const defaultFormat = (value: number) => Number(value || 0).toLocaleString("en-IN");

/** A Text whose number counts up. Can sit inside another Text. */
export function CountUpText({ value, format = defaultFormat, ...props }: Omit<TextProps, "children"> & { value: number; format?: (value: number) => string }) {
  const shown = useCountUp(value);
  return <Text {...props}>{format(shown)}</Text>;
}

// ---------------------------------------------------------------------------------------------------------------------
// Pulses and skeletons

/**
 * A 0 → 1 → 0 breathing value (700 ms each way) while `active`. `iterations` -1 loops until inactive. Several views can
 * share one, so a screen full of pulsing icons runs a single animation. Rests at 0 with reduced motion.
 */
export function usePulse(active: boolean, iterations = -1): SharedValue<number> {
  const reduce = useReduceMotion();
  const progress = useSharedValue(0);
  useEffect(() => {
    if (!active || reduce) {
      cancelAnimation(progress);
      progress.value = reduce ? 0 : withTiming(0, { duration: MOTION.release });
      return;
    }
    progress.value = withRepeat(
      withSequence(
        withTiming(1, { duration: MOTION.pulse, easing: EASE_IN_OUT }),
        withTiming(0, { duration: MOTION.pulse, easing: EASE_IN_OUT }),
      ),
      iterations,
    );
    return () => cancelAnimation(progress);
  }, [active, reduce, iterations, progress]);
  return progress;
}

/** Grows (and optionally fades) its content with a pulse value from usePulse. */
export function PulseView({ progress, scaleTo = 1.15, fadeTo, style, children }: {
  progress: SharedValue<number>; scaleTo?: number; fadeTo?: number; style?: StyleProp<ViewStyle>; children?: React.ReactNode;
}) {
  const animated = useAnimatedStyle(() => {
    const scale = { transform: [{ scale: 1 + (scaleTo - 1) * progress.value }] };
    return fadeTo === undefined ? scale : { ...scale, opacity: 1 + (fadeTo - 1) * progress.value };
  });
  return <Animated.View style={[style, animated]}>{children}</Animated.View>;
}

const SkeletonPulse = createContext<SharedValue<number> | null>(null);

/** Wraps a loading layout: all its Skeleton blocks shimmer together on one animation, and screen readers hear `label`. */
export function SkeletonGroup({ label, style, children }: { label: string; style?: StyleProp<ViewStyle>; children: React.ReactNode }) {
  const pulse = usePulse(true);
  return (
    <SkeletonPulse.Provider value={pulse}>
      <View style={style} accessible accessibilityRole="progressbar" accessibilityLabel={label}>{children}</View>
    </SkeletonPulse.Provider>
  );
}

/** A grey placeholder block standing in for text, an avatar or a button until the data arrives. */
export function Skeleton({ width, height, radius = 6, color = "#e3e9e6", style }: {
  width: DimensionValue; height: DimensionValue; radius?: number; color?: string; style?: StyleProp<ViewStyle>;
}) {
  const pulse = useContext(SkeletonPulse);
  const animated = useAnimatedStyle(() => ({ opacity: pulse ? 1 - 0.45 * pulse.value : 1 }));
  return <Animated.View style={[{ width, height, borderRadius: radius, backgroundColor: color }, style, animated]} />;
}
