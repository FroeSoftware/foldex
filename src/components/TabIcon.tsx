import React from 'react';
import {
  Antenna,
  BookOpen,
  Camera,
  Clapperboard,
  Disc3,
  Film,
  Folder,
  Gamepad2,
  Globe,
  Headphones,
  Heart,
  Joystick,
  Library,
  LucideIcon,
  Mic,
  Music,
  Newspaper,
  Play,
  Podcast,
  Radio,
  Rocket,
  Sparkles,
  Star,
  Trophy,
  Tv,
} from 'lucide-react';
import { TabIcon } from '../types';

/** Lucide component per tab icon name (allowlist lives in types.ts). */
export const TAB_ICON_COMPONENTS: Record<TabIcon, LucideIcon> = {
  gamepad: Gamepad2,
  film: Film,
  tv: Tv,
  music: Music,
  folder: Folder,
  sparkles: Sparkles,
  antenna: Antenna,
  globe: Globe,
  play: Play,
  clapperboard: Clapperboard,
  radio: Radio,
  podcast: Podcast,
  book: BookOpen,
  newspaper: Newspaper,
  trophy: Trophy,
  star: Star,
  heart: Heart,
  headphones: Headphones,
  disc: Disc3,
  camera: Camera,
  mic: Mic,
  joystick: Joystick,
  rocket: Rocket,
  library: Library,
};

export function renderTabIcon(icon: TabIcon, size = 16): React.ReactNode {
  const Icon = TAB_ICON_COMPONENTS[icon] ?? Folder;
  return <Icon size={size} />;
}
